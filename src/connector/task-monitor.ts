import { homedir } from 'node:os';
import { resolve, relative, isAbsolute, basename } from 'node:path';
import { watch, type FSWatcher } from 'node:fs';
import { open, realpath, stat } from 'node:fs/promises';

import { noticeTitle } from '../shared/notice-title.js';
type Row = { id: string; rollout_path: string; title?: string };
type Event = {
  thread: string;
  turn: string;
  status: 'completed' | 'failed' | 'cancelled' | 'active';
  at: number;
  title?: string;
};
type Config = { since: number; global: boolean; titles: boolean; once: { thread: string; turn: string }[] };
const valid = /^[a-f0-9-]{32,48}$/i;
const statuses: Record<string, Event['status']> = {
  task_started: 'active',
  task_complete: 'completed',
  task_failed: 'failed',
  turn_error: 'failed',
  turn_aborted: 'cancelled',
};

// Read only lifecycle rows. In particular an assistant can quote a JSON event
// in its answer without it being mistaken for a new task.
export async function taskEvents(path: string, thread: string, since: number, max = 1024 * 1024) {
  const handle = await open(path, 'r');
  const events: Event[] = [];
  try {
    const size = (await handle.stat()).size;
    let end = size;
    let rowEnd = size;
    let rest = Buffer.alloc(0);
    while (end > 0 && size - end < max) {
      const start = Math.max(0, end - 65536);
      const b = Buffer.alloc(end - start);
      if ((await handle.read(b, 0, b.length, start)).bytesRead !== b.length) break;
      const bytes = Buffer.concat([b, rest]);
      let cursor = bytes.length;
      while (cursor > 0) {
        const nl = bytes.lastIndexOf(10, cursor - 1);
        if (nl < 0 && start > 0) break;
        const prefix = bytes.subarray(nl + 1, Math.min(cursor, nl + 513)).toString();
        const match =
          /^\{"timestamp":"([^"]+)",(?:"ordinal":[^,]{1,64},)?"type":"event_msg","payload":\{"type":"(task_started|task_complete|task_failed|turn_error|turn_aborted)"/.exec(
            prefix,
          );
        if (match) {
          const at = Date.parse(match[1]);
          if (at < since) return events;
          // A terminal record can be split across reads, or still be getting
          // appended. Never report success until the complete row is valid.
          const pos = start + nl + 1;
          const length = rowEnd - pos;
          if (length > 0 && length <= 4 * 1024 * 1024) {
            let raw = bytes.subarray(nl + 1, cursor);
            if (raw.length !== length) {
              raw = Buffer.alloc(length);
              if ((await handle.read(raw, 0, length, pos)).bytesRead !== length) break;
            }
            let payload;
            try {
              payload = JSON.parse(raw.toString()).payload;
            } catch {
              /* Incomplete lifecycle row. */
            }
            const turn = payload?.turn_id;
            if (typeof turn === 'string' && valid.test(turn) && Number.isFinite(at) && payload.type === match[2]) {
              const status = match[2] === 'task_complete' && payload.error ? 'failed' : statuses[match[2]];
              events.push({ thread, turn, status, at });
              if (!since || events.length >= 16) return events;
            }
          }
        }
        rowEnd = start + nl;
        cursor = nl;
      }
      rest = Buffer.from(bytes.subarray(0, Math.max(0, Math.min(cursor, 512))));
      end = start;
    }
    return events;
  } finally {
    await handle.close();
  }
}

export class TaskMonitor {
  private watcher?: FSWatcher;
  private sweep?: NodeJS.Timeout;
  private config?: Config;
  private dirty = new Set<string>();
  private seen = new Set<string>();
  private positions = new Map<string, { size: number; mtime: number }>();
  private busy = false;
  private rescan = false;
  private timer?: NodeJS.Timeout;
  private journal: string;
  constructor(
    private emit: (event: Event) => boolean,
    private home = process.env.CODEX_HOME || resolve(homedir(), '.codex'),
  ) {
    this.journal = resolve(home, 'sessions');
  }
  private async rows(ids: string[], titles = false) {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(resolve(this.home, 'state_5.sqlite'), { readOnly: true });
    try {
      const columns = 'id,rollout_path' + (titles ? ',substr(title,1,512) AS title' : '');
      const query =
        'SELECT ' + columns + " FROM threads WHERE archived=0 AND source IN ('vscode','cli','appServer','exec') ";
      const exact = db.prepare(query + ' AND id=?');
      return (
        ids.length
          ? ids.map((id) => exact.get(id)).filter(Boolean)
          : db.prepare(query + ' ORDER BY updated_at DESC LIMIT 12').all()
      ) as Row[];
    } finally {
      db.close();
    }
  }
  private async read(row: Row, since = 0) {
    const [path, root] = await Promise.all([realpath(row.rollout_path), realpath(this.journal)]);
    const local = relative(root, path);
    if (isAbsolute(local) || local.startsWith('..') || !basename(path).endsWith(row.id + '.jsonl')) return [];
    if (!since) return taskEvents(path, row.id, 0, 32 * 1024 * 1024);
    const { size, mtimeMs: mtime } = await stat(path);
    const previous = this.positions.get(path);
    if (mtime < since || (previous && previous.size === size && previous.mtime === mtime)) return [];
    const budget =
      previous && size > previous.size ? Math.min(4 * 1024 * 1024, 65536 + size - previous.size) : 1024 * 1024;
    const events = await taskEvents(path, row.id, since, budget);
    this.positions.set(path, { size, mtime });
    if (this.positions.size > 128) this.positions.delete(this.positions.keys().next().value!);
    return events;
  }
  async current(thread: string) {
    if (!valid.test(thread)) return '';
    const [row] = await this.rows([thread]);
    const latest = row && (await this.read(row))[0];
    return latest?.status === 'active' ? latest.turn : '';
  }
  configure(config?: Config) {
    this.close();
    if (!config?.since || !Array.isArray(config.once) || (!config.global && !config.once.length)) return;
    this.config = config;
    try {
      this.watcher = watch(this.journal, { recursive: true, persistent: false }, (_, file) => {
        const id = file && /([\da-f-]{36})\.jsonl$/i.exec(file)?.[1];
        if (!id || !this.wanted(id) || this.dirty.size >= 32) return;
        this.dirty.add(id);
        if (!this.timer)
          this.timer = setTimeout(() => {
            this.timer = undefined;
            void this.scan();
          }, 1000);
      });
      this.watcher.on('error', () => {
        this.watcher?.close();
      });
    } catch {
      /* Read-only periodic reconciliation also covers missed file events. */
    }
    this.sweep = setInterval(() => void this.scan(true), 45000);
    this.sweep.unref();
    void this.scan(true);
  }
  private wanted(thread: string, turn?: string) {
    return this.config?.global || this.config?.once.some((o) => o.thread === thread && (!turn || o.turn === turn));
  }
  private async scan(recent = false) {
    const config = this.config;
    if (!config) return;
    if (this.busy) {
      this.rescan ||= recent;
      return;
    }
    this.busy = true;
    try {
      const ids = recent ? config.once.map((o) => o.thread) : [...this.dirty];
      if (!recent) this.dirty.clear();
      const rows = ids.length ? await this.rows(ids, config.titles) : [];
      if (recent && config.global) rows.push(...(await this.rows([], config.titles)));
      for (const row of rows) {
        if (this.config !== config) return;
        if (!this.wanted(row.id)) continue;
        const events = await this.read(row, Math.max(config.since, Date.now() - 15 * 60_000)).catch(() => []);
        for (const event of events.reverse()) {
          if (this.config !== config) return;
          if (event.status !== 'active')
            this.report({ ...event, ...(config.titles && row.title ? { title: row.title } : {}) });
        }
      }
    } catch {
      /* Desktop schema temporarily unavailable. Never infer completion from a missing task. */
    } finally {
      this.busy = false;
      const rescan = this.rescan;
      this.rescan = false;
      if (this.config && (rescan || this.dirty.size)) void this.scan(rescan);
    }
  }
  async ended(event: Event) {
    const config = this.config;
    if (!config || !this.wanted(event.thread, event.turn)) return;
    if (config.titles) {
      const rows = await this.rows([event.thread], true).catch(() => []);
      if (this.config !== config) return;
      if (rows[0]?.title) event = { ...event, title: rows[0].title };
    }
    this.report(event);
  }
  report(event: Event) {
    if(event.title)event={...event,title:noticeTitle(event.title)};
    if (!this.wanted(event.thread, event.turn) || this.seen.has(event.turn) || !this.emit(event)) return;
    this.seen.add(event.turn);
    if (this.seen.size > 512) this.seen.delete(this.seen.values().next().value!);
  }
  close() {
    this.config = undefined;
    this.watcher?.close();
    this.watcher = undefined;
    this.dirty.clear();
    this.positions.clear();
    this.seen.clear();
    clearInterval(this.sweep);
    clearTimeout(this.timer);
    this.timer = undefined;
  }
}
