import { ownerAttachmentPath } from './attachments.js';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { appendFile, mkdir, open, opendir, realpath, stat } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import {
  basename, dirname, isAbsolute, join, resolve, win32,
} from 'node:path';
import { secretMatches } from '../shared/protocol.js';
import { describeTextPreviewFile } from '../shared/text-preview.js';
import { isPathWithinRoot } from './path-policy.js';
import { decodePreviewText, fileSnapshot, readBoundedFile, sameFileSnapshot, type FileSnapshot } from './bounded-file.js';

export const DOWNLOAD_CHUNK_BYTES = 384 * 1024;
export const MAX_MARKDOWN_PREVIEW_BYTES = 2 * 1024 * 1024;
export const MAX_TEXT_PREVIEW_BYTES = MAX_MARKDOWN_PREVIEW_BYTES;
const DOWNLOAD_SESSION_TTL_MS = 30 * 60_000;
const DEFAULT_RATE_WINDOW_MS = 10_000;
const DEFAULT_MAX_CHUNKS_PER_WINDOW = 200;
const MAX_AUDIT_BYTES = 1024 * 1024;

type DownloadPayload = Record<string, any>;
type DownloadManagerOptions = {
  clock?: () => number;
  ttlMs?: number;
  rateWindowMs?: number;
  maxChunksPerWindow?: number;
  auditPath?: string | null;
  allowedRoots?: unknown[];
  allowAnyFileDownload?: boolean;
};
type DownloadChunk = {
  offset: number;
  nextOffset: number;
  done: boolean;
  data: string;
};
type DownloadSession = {
  slot: string;
  seek?: boolean;
  id: string;
  token: string;
  clientId: string;
  path: string;
  handle: FileHandle | null;
  name: string;
  snapshot: FileSnapshot;
  nextOffset: number;
  expiresAt: number;
  busy: boolean;
  completed: boolean;
  lastChunk: DownloadChunk | null;
};
type ClientRate = { updatedAt: number; credits: number };

export class DownloadManager {
  clock: () => number;
  ttlMs: number;
  rateWindowMs: number;
  maxChunksPerWindow: number;
  auditPath: string | null;
  allowedRoots: string[];
  allowAnyFileDownload: boolean;
  sessions: Map<string, DownloadSession>;
  clientRates: Map<string, ClientRate>;
  private readonly openingClients = new Set<string>();
  private closed = false;

  constructor(options: DownloadManagerOptions = {}) {
    this.clock = options.clock || (() => Date.now());
    this.ttlMs = positiveInteger(options.ttlMs, DOWNLOAD_SESSION_TTL_MS);
    this.rateWindowMs = positiveInteger(options.rateWindowMs, DEFAULT_RATE_WINDOW_MS);
    this.maxChunksPerWindow = positiveInteger(
      options.maxChunksPerWindow,
      DEFAULT_MAX_CHUNKS_PER_WINDOW,
    );
    this.auditPath = options.auditPath === undefined ? defaultAuditPath() : options.auditPath;
    this.allowedRoots = Array.isArray(options.allowedRoots)
      ? options.allowedRoots.map(resolveDownloadPath)
      : [];
    this.allowAnyFileDownload = options.allowAnyFileDownload === true;
    this.sessions = new Map();
    this.clientRates = new Map();
  }

  async browse(payload: DownloadPayload, cwd: string) {
    if (!cwd || !this.allowAnyFileDownload || this.closed) throw Error('download_path_not_allowed');
    const requested = resolveDownloadPath(payload.path);
    const root = resolveDownloadPath(cwd);
    if (!isPathWithinRoot(requested,root) || !isPathWithinRoot(await realpath(requested),await realpath(root))) throw Error('download_path_not_allowed');
    const offset=Number(payload.cursor ?? 0);
    if(!Number.isSafeInteger(offset) || offset<0 || offset>10000) throw Error('download_offset_invalid');
    const folders:string[]=[], files:string[]=[];
    let i=0;
    for await(const entry of await opendir(requested)) {
      if (i++ < offset) continue;
      if (i>offset+80) return {folders,files,nextCursor: i<=10001 ? String(i-1) : null};
      if (entry.name.startsWith('.') || entry.isSymbolicLink() || /[\x00-\x1f]/.test(entry.name)) continue;
      if(entry.isDirectory()) folders.push(join(requested,entry.name));
      if(entry.isFile()) files.push(join(requested,entry.name));
    }
    return {folders,files,nextCursor:null};
  }

  async open(payload: DownloadPayload, clientId: unknown) {
    const owner = requireClientId(clientId);
    if (payload?.confirmed !== true) throw new Error('download_confirmation_required');
    if (this.closed) throw new Error('download_manager_closed');
    if (this.openingClients.has(owner)) throw new Error('download_in_progress');
    this.openingClients.add(owner);
    try { return await this.#open(payload, owner); }
    finally { this.openingClients.delete(owner); }
  }

  async #open(payload: DownloadPayload, owner: string) {
    await this.#pruneExpired();
    const slot = typeof payload.transferSlot === 'string' && payload.transferSlot.length <= 64 ? payload.transferSlot : '';

    const requestedPath = resolveDownloadPath(payload?.path);
    const path = await canonicalDownloadPath(await ownerAttachmentPath(requestedPath));
    if (!this.allowAnyFileDownload && !await pathAllowedByRoots(path, this.allowedRoots)) {
      throw new Error('download_path_not_allowed');
    }
    const handle = await open(path, 'r').catch((error) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('download_file_not_found');
      throw error;
    });
    let stats;
    try {
      stats = await handle.stat();
      if (!stats.isFile()) throw new Error('download_not_a_file');
      await this.#revokeClientSessions(owner, slot, 'replaced');
      if (this.closed) throw new Error('download_manager_closed');
    } catch (error) {
      await handle.close().catch(() => {});
      throw error;
    }

    const now = this.clock();
    const session = {
      seek: payload.media === true && /\.(?:mp4|webm|m4v|mov|mp3|m4a|ogg|opus|wav|aac|flac)$/i.test(path),
      id: randomUUID(),
      token: randomBytes(32).toString('base64url'),
      clientId: owner,
      slot,
      path,
      handle,
      name: fileName(path),
      snapshot: fileSnapshot(stats),
      nextOffset: 0,
      expiresAt: now + this.ttlMs,
      busy: false,
      completed: false,
      lastChunk: null,
    };
    this.sessions.set(session.id, session);
    await this.#audit('opened', session);
    if (this.closed) throw new Error('download_manager_closed');
    return {
      downloadId: session.id,
      downloadToken: session.token,
      name: session.name,
      size: session.snapshot.size,
      ...(session.seek ? {seek:true} : {}),
    };
  }

  async read(payload: DownloadPayload, clientId: unknown, direct = false) {
    await this.#pruneExpired();
    const session = this.#authorize(payload, clientId);
    if (!this.allowAnyFileDownload && !await pathAllowedByRoots(session.path, this.allowedRoots)) {
      if (session.handle) await session.handle.close();
      this.sessions.delete(session.id);
      throw new Error('download_path_not_allowed');
    }
    if (session.busy) throw new Error('download_in_progress');
    session.busy = true;
    try {
      // Refill continuously. Only a recent direct receipt on this channel
      // earns the faster pacing. Never take this flag from the file payload.
      const interval = this.rateWindowMs / (this.maxChunksPerWindow * (direct ? 4 : 1));
      const paced = payload.waitForSlot === true;
      let rate = this.#budget(session.clientId, interval, paced);
      if (rate.credits < 1) {
        const delay = Math.ceil((1 - rate.credits) * interval);
        if (payload.waitForSlot !== true || delay > DEFAULT_RATE_WINDOW_MS) throw Error('download_rate_limited');
        await new Promise<void>(resolve => setTimeout(resolve, delay + 1));
        await this.#pruneExpired();
        if (this.closed || this.#authorize(payload, clientId) !== session) throw Error('download_capability_invalid');
        rate = this.#budget(session.clientId, interval, paced);
      }
      if (rate.credits < 1) throw Error('download_rate_limited');
      rate.credits--;
      return await this.#readSession(session, payload);
    } finally {
      session.busy = false;
    }
  }

  async readMarkdown(payload: DownloadPayload) {
    const requestedPath = resolveDownloadPath(payload?.path);
    if (!/\.(?:md|markdown)$/i.test(fileName(requestedPath))) {
      throw new Error('markdown_preview_type_not_allowed');
    }
    const document = await this.#readTextFile(requestedPath, 'markdown_preview');
    if (!/\.(?:md|markdown)$/i.test(document.name)) {
      throw new Error('markdown_preview_type_not_allowed');
    }
    return document;
  }

  async readText(payload: DownloadPayload) {
    const requestedPath = resolveDownloadPath(payload?.path);
    if (!describeTextPreviewFile(fileName(requestedPath))) {
      throw new Error('text_preview_type_not_allowed');
    }
    let assetRoot: string | undefined;
    if (payload.htmlSource !== undefined) {
      const source = await realpath(await ownerAttachmentPath(resolveDownloadPath(payload.htmlSource)));
      if (!/\.html?$/i.test(source) || !/\.(css|js)$/i.test(requestedPath) || !(await stat(source)).isFile()) {
        throw Error('text_preview_type_not_allowed');
      }
      assetRoot = dirname(source);
    }
    const document = await this.#readTextFile(requestedPath, 'text_preview', assetRoot);
    const descriptor = describeTextPreviewFile(document.name);
    if (!descriptor) throw new Error('text_preview_type_not_allowed');
    return { ...document, ...descriptor };
  }

  async #readTextFile(requestedPath: string, errorPrefix: string, assetRoot?:string) {
    const path = await canonicalDownloadPath(await ownerAttachmentPath(requestedPath)).catch((error) => {
      if (error instanceof Error && error.message === 'download_file_not_found') {
        throw new Error(`${errorPrefix}_not_found`);
      }
      throw error;
    });
    if (assetRoot && (!isPathWithinRoot(path, assetRoot) || !/\.(css|js)$/i.test(path))) throw Error('download_path_not_allowed');
    // Explicit text previews may read any file available to this connector's OS user.
    // Workspace roots still govern task directories and the separate download policy.
    const handle = await open(path, 'r').catch((error) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error(`${errorPrefix}_not_found`);
      throw error;
    });
    try {
      const bytes = await readBoundedFile(handle, assetRoot ? 512*1024 : MAX_TEXT_PREVIEW_BYTES, errorPrefix);
      const content = decodePreviewText(bytes, errorPrefix);
      return { name: fileName(path), size: bytes.length, content };
    } finally {
      await handle.close().catch(() => {});
    }
  }

  async #readSession(session: DownloadSession, payload: DownloadPayload) {
    const offset = Number(payload?.offset);
    if (!Number.isSafeInteger(offset) || offset < 0) {
      throw new Error('download_offset_invalid');
    }
    if (session.lastChunk?.offset === offset) return session.lastChunk;
    if (session.completed || offset > session.snapshot.size || (!session.seek && offset !== session.nextOffset) || !session.handle) {
      throw new Error('download_offset_invalid');
    }

    const current = fileSnapshot(await session.handle.stat());
    if (!sameFileSnapshot(session.snapshot, current)) {
      await this.#finish(session, 'file_changed');
      throw new Error('download_file_changed');
    }

    const length = Math.min(DOWNLOAD_CHUNK_BYTES, session.snapshot.size - offset);
    if (length === 0) {
      const result = { offset, nextOffset: offset, done: true, data: '' };
      session.lastChunk = result;
      await this.#complete(session);
      return result;
    }

    const buffer = Buffer.allocUnsafe(length);
    const { bytesRead } = await session.handle.read(buffer, 0, length, offset);
    if (!sameFileSnapshot(session.snapshot, fileSnapshot(await session.handle.stat()))) {
      await this.#finish(session, 'file_changed');
      throw new Error('download_file_changed');
    }
    if (bytesRead <= 0) {
      await this.#finish(session, 'read_failed');
      throw new Error('download_read_failed');
    }
    session.nextOffset = offset + bytesRead;
    session.expiresAt = this.clock() + this.ttlMs;
    const done = session.nextOffset >= session.snapshot.size;
    const result = {
      offset,
      nextOffset: session.nextOffset,
      done,
      data: buffer.subarray(0, bytesRead).toString('base64'),
    };
    session.lastChunk = result;
    if (done && !session.seek) await this.#complete(session);
    return result;
  }

  async close(payload: DownloadPayload, clientId: unknown) {
    await this.#pruneExpired();
    const session = this.#authorize(payload, clientId);
    if (session.busy) throw new Error('download_in_progress');
    await this.#finish(session, session.completed ? 'closed' : 'canceled');
    return { closed: true };
  }

  async closeAll() {
    this.closed = true;
    await Promise.all([...this.sessions.values()].map((session) => this.#finish(session, 'shutdown')));
    this.clientRates.clear();
  }

  #authorize(payload: DownloadPayload, clientId: unknown) {
    const session = this.sessions.get(String(payload?.downloadId || ''));
    if (!session) throw new Error('download_capability_invalid');
    const owner = requireClientId(clientId);
    if (session.clientId !== owner || !secretMatches(payload?.downloadToken, session.token)) {
      throw new Error('download_capability_invalid');
    }
    return session;
  }

  #budget(clientId: string, interval: number, paced: boolean) {
    const now = this.clock();
    const burst = paced ? Math.min(this.maxChunksPerWindow, 16) : this.maxChunksPerWindow;
    const rate = this.clientRates.get(clientId) || { updatedAt: now, credits: burst };
    rate.credits = Math.min(burst,rate.credits + Math.max(0,now - rate.updatedAt) / interval);
    rate.updatedAt = now;
    this.clientRates.set(clientId,rate);
    return rate;
  }

  async #pruneExpired() {
    const now = this.clock();
    const expired = [...this.sessions.values()].filter((session) => !session.busy && session.expiresAt <= now);
    await Promise.all(expired.map((session) => this.#finish(session, 'expired')));
    for (const [clientId, rate] of this.clientRates) {
      if (now - rate.updatedAt >= this.rateWindowMs) this.clientRates.delete(clientId);
    }
  }

  async #revokeClientSessions(clientId: string, slot: string, reason: string) {
    const sessions = [...this.sessions.values()].filter(session => session.clientId === clientId);
    const previous = sessions.filter(session => session.slot === slot);
    if (!previous.length && sessions.length >= 8) throw new Error('download_in_progress');
    if (previous.some((session) => session.busy)) throw new Error('download_in_progress');
    await Promise.all(previous.map((session) => this.#finish(session, reason)));
  }

  async #finish(session: DownloadSession, event: string) {
    if (this.sessions.get(session.id) !== session) return;
    this.sessions.delete(session.id);
    await session.handle?.close().catch(() => {});
    session.handle = null;
    await this.#audit(event, session);
  }

  async #complete(session: DownloadSession) {
    if (session.completed) return;
    session.completed = true;
    session.expiresAt = this.clock() + this.ttlMs;
    await session.handle?.close().catch(() => {});
    session.handle = null;
    await this.#audit('completed', session);
  }

  async #audit(event: string, session: DownloadSession) {
    if (!this.auditPath) return;
    const record = {
      at: new Date(this.clock()).toISOString(),
      event,
      downloadId: session.id,
      clientHash: shortHash(session.clientId),
      pathHash: shortHash(session.path),
      size: session.snapshot.size,
      transferred: session.nextOffset,
    };
    try {
      await mkdir(dirname(this.auditPath), { recursive: true });
      const existing = await stat(this.auditPath).catch((error) => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
      });
      if (existing && existing.size >= MAX_AUDIT_BYTES) return;
      await appendFile(this.auditPath, `${JSON.stringify(record)}\n`, { encoding: 'utf8', mode: 0o600 });
    } catch {
      // Audit availability must not block an otherwise authorized local download.
    }
  }
}

function resolveDownloadPath(value: unknown) {
  let path = String(value || '').trim();
  if (/^\/[A-Za-z]:[\\/]/.test(path)) path = path.slice(1);
  if (isAbsolute(path)) return resolve(path);
  if (win32.isAbsolute(path)) return win32.normalize(path);
  throw new Error('download_path_must_be_absolute');
}

async function canonicalDownloadPath(path: string) {
  return realpath(path).catch((error) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('download_file_not_found');
    throw error;
  });
}

async function pathAllowedByRoots(path: string, roots: string[]) {
  for (const root of roots) {
    const canonicalRoot = await realpath(root).catch(() => root);
    if (isPathWithinRoot(path, canonicalRoot)) return true;
  }
  return false;
}

function fileName(path: string) {
  return (win32.isAbsolute(path) ? win32.basename(path) : basename(path)) || 'download';
}

function requireClientId(value: unknown) {
  const clientId = String(value || '').trim();
  if (!clientId) throw new Error('download_client_required');
  return clientId;
}

function positiveInteger(value: unknown, fallback: number) {
  return Number.isSafeInteger(value) && Number(value) > 0 ? Number(value) : fallback;
}

function shortHash(value: string) {
  return createHash('sha256').update(String(value)).digest('hex').slice(0, 24);
}

function defaultAuditPath() {
  const base = process.env.LOCALAPPDATA || join(tmpdir(), 'personal-codex-bridge');
  return join(base, 'PersonalCodexBridge', 'download-audit.jsonl');
}
