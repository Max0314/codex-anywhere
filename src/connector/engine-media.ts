import { randomUUID } from "node:crypto";
import { lstat, open } from "node:fs/promises";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { LRUCache } from "lru-cache";
import { fileTypeFromBuffer } from "file-type";
import { ownerAttachmentPath } from "./attachments.js";
import { fileSnapshot, sameFileSnapshot, type FileSnapshot } from "./bounded-file.js";
import { DOWNLOAD_CHUNK_BYTES } from "./file-downloads.js";
import { previewTransform } from "./image-previews.js";

type Source = { path: string } | { data: string };
type Original = { data: string } | { path: string; snapshot: FileSnapshot };
type Ticket = { key: string; original: Original; size: number; mime: string; name: string };
type Lookup = { load: () => Promise<string | undefined> };
const legacyLimit = 4 * 1024 * 1024;

function byteLength(data: string) {
  return Math.floor(data.length * 3 / 4) - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0);
}

async function readRange(source: Original, offset: number, length: number) {
  if ("data" in source) {
    // Decode only the quartet-aligned region containing the requested range.
    const start = Math.floor(offset / 3), end = Math.ceil((offset + length) / 3);
    return Buffer.from(source.data.slice(start * 4, end * 4), "base64").subarray(offset % 3, offset % 3 + length);
  }
  const handle = await open(source.path, "r");
  try {
    const unchanged = async () => sameFileSnapshot(source.snapshot, fileSnapshot(await handle.stat()));
    if (!(await unchanged())) throw Error("image_changed");
    const bytes = Buffer.alloc(length);
    let read = 0;
    while (read < length) {
      const part = await handle.read(bytes, read, length - read, offset + read);
      if (!part.bytesRead) throw Error("image_changed");
      read += part.bytesRead;
    }
    if (!(await unchanged())) throw Error("image_changed");
    return bytes;
  } finally { await handle.close(); }
}

export class EngineMedia {
  private sources = new LRUCache<string, Source | Lookup>({ max: 2048 });
  private recent = new LRUCache<string, string>({
    maxSize: 24 * 1024 * 1024, sizeCalculation: data => data.length,
  });
  private transfers = new LRUCache<string, Ticket>({ max: 16, ttl: 120000, ttlAutopurge: true, updateAgeOnGet: true });

  remember(session: string, id: string, source: Source, load?: Lookup["load"]) {
    const key = JSON.stringify([session, id]);
    if ("data" in source) {
      if (!source.data) return undefined;
      if (load) {
        this.recent.set(key, source.data);
        this.sources.set(key, { load });
        return id;
      }
    }
    this.sources.set(key, source);
    return id;
  }

  private async original(key: string): Promise<Ticket> {
    let source = this.sources.get(key);
    if (!source) throw Error("image_expired");
    if ("load" in source) {
      const data = this.recent.get(key) || await source.load();
      if (!data) throw Error("image_expired");
      source = { data };
    }
    let original: Original, size: number;
    if ("data" in source) {
      original = source;
      size = byteLength(source.data);
    } else {
      const path = await ownerAttachmentPath(source.path);
      const stat = await lstat(path);
      if (!stat.isFile()) throw Error("image_unavailable");
      original = { path, snapshot: fileSnapshot(stat) };
      size = stat.size;
    }
    if (!Number.isSafeInteger(size) || size <= 0) throw Error("image_unavailable");
    const kind = await fileTypeFromBuffer(await readRange(original, 0, Math.min(size, 4100)));
    if (!kind || !["image/png", "image/jpeg", "image/webp"].includes(kind.mime)) throw Error("image_unavailable");
    return { key, original, size, mime: kind.mime, name: "image." + kind.ext };
  }

  async read(session: string, id: string, thumbnail = false) {
    const { original, size, name, mime } = await this.original(JSON.stringify([session, id]));
    if (thumbnail) {
      async function* parts() {
        for (let offset = 0; offset < size; offset += DOWNLOAD_CHUNK_BYTES)
          yield await readRange(original, offset, Math.min(DOWNLOAD_CHUNK_BYTES, size - offset));
      }
      const preview = previewTransform(320, 68);
      const [bytes] = await Promise.all([preview.toBuffer(), pipeline(Readable.from(parts()), preview)]);
      return { name: "preview.webp", mime: "image/webp", data: bytes.toString("base64") };
    }
    // Older web clients expect a single encrypted frame.
    if (size > legacyLimit) throw Error("image_needs_chunked_read");
    return { name, mime, data: (await readRange(original, 0, size)).toString("base64") };
  }

  async chunk(session: string, id: string, offset: number, token?: string) {
    const key = JSON.stringify([session, id]);
    if (!Number.isSafeInteger(offset) || offset < 0 || (!token && offset !== 0)) throw Error("download_offset_invalid");
    const ticket = token ? this.transfers.get(token) : await this.original(key);
    if (!ticket || ticket.key !== key) throw Error("image_expired");
    if (offset >= ticket.size) throw Error("download_offset_invalid");
    const bytes = await readRange(ticket.original, offset, Math.min(ticket.size - offset, DOWNLOAD_CHUNK_BYTES));
    const nextOffset = offset + bytes.length;
    if (!token && nextOffset < ticket.size) {
      token = randomUUID();
      this.transfers.set(token, ticket);
    }
    return { name: ticket.name, mime: ticket.mime, size: ticket.size, offset, nextOffset,
      token, data: bytes.toString("base64") };
  }

  finish(session: string, id: string, token: string) {
    if (this.transfers.peek(token)?.key === JSON.stringify([session, id])) this.transfers.delete(token);
  }

  hasTransfers() {
    this.transfers.purgeStale();
    return this.transfers.size > 0;
  }
  clear() { this.sources.clear(); this.recent.clear(); this.transfers.clear(); }
}
