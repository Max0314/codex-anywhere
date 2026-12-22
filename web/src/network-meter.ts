import {
  transferSample,
  recentTransfers,
  type PathEvent,
  type TransferEvent,
  type DataPath,
} from '../../src/shared/transfer-sample';

type Frame = Record<string, any>;
type Metric = 'listMs' | 'openMs' | 'liveMs' | 'olderMs' | 'chunk' | 'upload';
const now = () => performance.now();

// One in-memory window per secure connection. The browser only returns
// counters when the authenticated administrator requests a sample.
export class NetworkMeter {
  private stats = transferSample({ path: 'unknown' })!;
  private start = now();
  binaryEnabled = false;
  private reads = new Map<string, { at: number; kind: Metric; binary: boolean; transfer: number }>();
  private route: DataPath = 'p2p';
  private remoteRetries = 0;
  private localRetries = 0;
  private seen = new WeakSet<object>();
  private transfer = 0;
  private saving = false;
  private connect = 0;
  private key?: string;
  private history: TransferEvent[] = [];
  private rateStart = 0;
  private rateBytes = 0;
  private lastByte = 0;
  private lastDirect?: boolean;
  scope(browser: string, route: string) {
    this.key = 'ca:transfers:' + JSON.stringify([browser, route]);
    try {
      this.history = recentTransfers(JSON.parse(sessionStorage.getItem(this.key) || '[]'));
      if (!this.history.length) sessionStorage.removeItem(this.key);
    } catch {
      /* Private browsing may not provide storage. */
    }
  }
  pathEvent(event: PathEvent, ms = 0, bytes = 0) {
    if (event === 'starting') {
      this.data.attempts++;
      return;
    }
    if (event === 'ready') this.data.directMs = ms;
    const at = Date.now();
    const last = this.history.at(-1);
    if (last?.event === event && at - last.at < 3000 && event !== 'download') return;
    const path = event === 'ready' ? this.route : this.data.path;
    this.history = recentTransfers([...this.history, { at, event, path, bytes, ms }], at);
    if (this.key) {
      try {
        sessionStorage.setItem(this.key, JSON.stringify(this.history));
      } catch {
        /* In-memory only. */
      }
    }
  }
  private get data() {
    if (now() - this.start > 30 * 60_000) {
      this.stats = transferSample({ path: 'unknown' })!;
      this.start = now();
      this.lastDirect = undefined;
    }
    return this.stats;
  }
  opening() {
    this.connect = now();
  }
  ready() {
    if (this.connect) this.data.reconnectMs = Math.round(now() - this.connect);
  }
  render(ms: number) {
    this.data.renderMs = Math.max(1, Math.round(ms));
  }
  video(kind: 'frame' | 'error' | 'stall', ms: number) {
    if (kind === 'frame') this.data.firstFrameMs = Math.max(1, Math.round(ms));
    else if (kind === 'error') this.data.videoErrors++;
    else {
      this.data.stalls++;
      this.pathEvent('stall');
    }
  }
  selected(path: DataPath) {
    this.route = path;
    const last = this.history.at(-1);
    if (last?.event === 'ready' && last.path === 'p2p') last.path = path;
    if (this.data.path === 'p2p' && path !== 'p2p') this.data.path = path;
  }
  request(frame: Frame) {
    const { requestId: id, action, payload: p } = frame;
    if (!id) return;
    if (action === 'file.download.open') {
      this.transfer = now();
      this.saving = !p?.media;
      return;
    }
    const kind: Metric | undefined =
      action === 'sessions.list'
        ? 'listMs'
        : action === 'session.turns.list'
          ? p?.cursor
            ? 'olderMs'
            : p?.mode === 'live'
              ? 'liveMs'
              : 'openMs'
          : action === 'file.download.chunk' || action === 'attachment.read' || action === 'engine.image.read'
            ? 'chunk'
            : action === 'file.upload.chunk' || action === 'attachment.upload'
              ? 'upload'
              : undefined;
    if (kind)
      this.reads.set(id, { kind, at: now(), binary: action === 'file.download.chunk', transfer: this.transfer });
    if (this.reads.size > 128) this.reads.delete(this.reads.keys().next().value!);
  }
  decoded(frame: Frame, n: number, direct: boolean, retries: number) {
    this.body(n, direct, retries);
    this.seen.add(frame);
    return (
      frame.type === 'response' &&
      this.reads.get(frame.requestId)?.binary === true &&
      Number.isSafeInteger(frame.data?.offset) &&
      Number.isSafeInteger(frame.data?.nextOffset) &&
      typeof frame.data?.done === 'boolean'
    );
  }
  response(frame: Frame) {
    const item = this.reads.get(frame.requestId);
    if (!item || frame.type !== 'response') return;
    this.reads.delete(frame.requestId);
    if (!frame.ok) return;
    if (item.kind === 'chunk') {
      const chunk = frame.data;
      if (!this.seen.has(frame) && typeof chunk?.data === 'string' && chunk.data) {
        const path = this.binaryEnabled ? 'relay' : 'legacy';
        this.data[path] +=
          Math.floor((chunk.data.length * 3) / 4) -
          (chunk.data.endsWith('==') ? 2 : chunk.data.endsWith('=') ? 1 : 0);
        if (!this.binaryEnabled || this.data.path === 'unknown') this.data.path = path;
      }
      if (
        this.saving &&
        item.binary &&
        item.transfer === this.transfer &&
        chunk?.done &&
        Number.isSafeInteger(chunk.nextOffset) &&
        chunk.nextOffset > 0
      ) {
        this.data.downloadBytes = chunk.nextOffset;
        this.data.downloadMs = Math.max(1, Math.round(now() - this.transfer));
        this.pathEvent('download', this.data.downloadMs, this.data.downloadBytes);
        if (chunk.done) this.saving = false;
      }
    } else if (item.kind !== 'upload') this.data[item.kind] = Math.max(1, Math.round(now() - item.at));
  }
  body(n: number, direct: boolean, retries = 0) {
    const d = this.data;
    const t = now();
    if (this.lastDirect !== undefined && direct !== this.lastDirect) d.switches++;
    this.lastDirect = direct;
    if (!this.lastByte || t - this.lastByte > 3000) {
      this.rateStart = t;
      this.rateBytes = 0;
      d.recentBps = 0;
    } else this.rateBytes += n;
    this.lastByte = t;
    if (t - this.rateStart >= 1000) {
      d.recentBps = Math.round((this.rateBytes * 1000) / (t - this.rateStart));
      this.rateStart = t;
      this.rateBytes = 0;
    }
    d[direct ? 'direct' : 'relay'] += n;
    d.path = direct ? this.route : 'relay';
    if (Number.isSafeInteger(retries) && retries > this.remoteRetries) {
      d.retries += retries - this.remoteRetries;
      this.remoteRetries = retries;
    }
  }
  snapshot(retries = 0) {
    const data = this.data;
    if (retries > this.localRetries) data.retries += retries - this.localRetries;
    this.localRetries = retries;
    return {
      ...data,
      recentBps: now() - this.lastByte < 3000 ? data.recentBps : 0,
      recent: recentTransfers(this.history),
    };
  }
}
