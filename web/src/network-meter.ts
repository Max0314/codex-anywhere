import { transferSample, type DataPath } from '../../src/shared/transfer-sample';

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
  private get data() {
    if (now() - this.start > 30 * 60_000) {
      this.stats = transferSample({ path: 'unknown' })!;
      this.start = now();
      this.saving = false;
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
    else this.data.stalls++;
  }
  selected(path: DataPath) {
    this.route = path;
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
        if (chunk.done) this.saving = false;
      }
    } else if (item.kind !== 'upload') this.data[item.kind] = Math.max(1, Math.round(now() - item.at));
  }
  body(n: number, direct: boolean, retries = 0) {
    const d = this.data;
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
    return { ...data };
  }
}
