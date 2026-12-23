import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { randomBytes } from '@noble/ciphers/utils.js';
import { base64, base64urlnopad } from '@scure/base';

type Frame = Record<string, any>;
export type PathFailure = 'timeout' | 'slow' | 'lost' | 'ice' | 'busy' | 'switch' | 'unsupported';
const enc = new TextEncoder();
const dec = new TextDecoder();
const MAX = 4 * 1024 * 1024 + 16;
const limit = MAX * 2;
const tag = /^[a-zA-Z0-9_-]{22}$/;
const ascii = /^[a-zA-Z0-9_.:-]{1,128}$/;
export function wire(route: string, body: Uint8Array) {
  if (!ascii.test(route) || body.length > MAX + 22) throw Error('bulk_route');
  const packet = new Uint8Array(1 + route.length + body.length);
  packet[0] = route.length;
  packet.set(enc.encode(route), 1);
  packet.set(body, 1 + route.length);
  return packet;
}
export function unpack(packet: Uint8Array) {
  const n = packet[0];
  if (!n || n > 128 || packet.length < n + 40 || packet.length > n + 23 + MAX) throw Error('bulk_frame');
  const route = dec.decode(packet.subarray(1, n + 1));
  if (!ascii.test(route)) throw Error('bulk_route');
  return { route, body: packet.subarray(n + 1) };
}
export type Direct = {
  preheat?: () => void;
  send: (body: Uint8Array) => boolean;
  warm: () => void;
  signal: (data: Frame) => void;
  close: () => void;
  slow: (reason?: PathFailure) => void;
  prefer?: (ms: number, signal: AbortSignal) => Promise<void>;
  changed?: (force: boolean) => void;
  ready?: () => boolean;
};
type Meta = { id: string; key: string; nonce: string; size: number; retries?: number; history?: 1 };
type Waiting = {
  body?: Uint8Array;
  meta?: Meta;
  frame?: Frame;
  timer: ReturnType<typeof setTimeout>;
  direct?: boolean;
};
type Pending = { packet: Uint8Array; timer: ReturnType<typeof setTimeout>; at: number };
export const bulkActions = new Set([
  'file.download.chunk',
  'file.upload.chunk',
  'attachment.upload',
  'attachment.read',
  'engine.image.read',
]);

// Control frames always retain their strict authenticated sequence. A payload
// has its own one-use key sent ONLY inside that envelope. The same ciphertext
// may race a relay retry, but can never dispatch a request without its envelope.
export class BulkLink {
  private inbound = new Map<string, Waiting>();
  private outgoing = new Map<string, Pending>();
  private probes = new Map<string, { at: number; size: number }>();
  private relaySpeed = 0;
  private slowSamples = 0;
  private lastSlow = 0;
  private ackMs = 0;
  private lastDirectAck = 0;
  private misses = 0;
  private lastMiss = 0;
  get fastPath() {
    return !!this.direct?.ready?.() && this.lastDirectAck > 0 && Date.now() - this.lastDirectAck < 5000;
  }
  // A peer was retired. Reuse each unacknowledged ciphertext once, never
  // reissue the application request or disturb the authenticated sequence.
  directLost() {
    this.lastDirectAck = this.ackMs = this.slowSamples = this.misses = this.lastMiss = this.lastSlow = 0;
    this.relaySpeed = 0;
    this.probes.clear();
    for (const id of this.outgoing.keys()) this.retry(id);
  }
  private retry(id: string) {
    const item = this.outgoing.get(id);
    if (!item) return;
    this.release(id);
    this.counts.fallback++;
    this.sendRelay(item.packet);
  }
  private received = new Set<string>();
  private uploads: Frame[] = [];
  private enqueue(frame: Frame) {
    if (this.uploads.length >= 8) throw Error('bulk_limit');
    this.uploads.push(frame);
    this.flush();
  }
  private flush() {
    while (this.uploads[0]?.payload?.data) this.deliver(this.uploads.shift()!);
  }
  private buffered = 0;
  private sending = 0;
  private closed = false;
  direct?: Direct;
  receiveHistory = false;
  readonly counts = { direct: 0, relay: 0, fallback: 0 };
  onBody?: (length:number,direct:boolean,retries:number,frame:Frame)=>boolean;
  onSent?: (length:number,direct:boolean)=>void;
  constructor(
    private control: (frame: Frame) => boolean,
    private relay: (bytes: Uint8Array) => boolean,
    private deliver: (frame: Frame) => void,
    private fail: () => void,
  ) {}
  signal = (data: Frame) => !this.closed && this.control({ type: 'bulk.signal', data });
  send(frame: Frame) {
    const object = frame.type === 'response' ? frame.data : frame.payload;
    if (
      !object ||
      typeof object.data !== 'string' ||
      object.data.length < 8192 ||
      object.data.length > Math.ceil((MAX - 16) / 3) * 4
    )
      return false;
    const raw =
      typeof Buffer !== 'undefined'
        ? Buffer.from(object.data, 'base64')
        : ((Uint8Array as any).fromBase64?.(object.data) ?? base64.decode(object.data));
    if (raw.length > MAX - 16) return false;
    const field = frame.type === 'response' ? 'data' : 'payload';
    return this.sendBytes({ ...frame, [field]: { ...object, data: '' } }, raw, false);
  }

  // Keep small responses and cold starts on the existing ordered channel.
  // Only the response data moves. Its authenticated descriptor still binds
  // the body to the original request, browser and selected computer.
  sendHistory(frame: Frame) {
    if (this.closed || !this.direct?.ready?.() || frame.type !== 'response' || !frame.ok || !frame.data)
      return false;
    const json = JSON.stringify(frame.data);
    if (json.length < 4096 || json.length > MAX - 16) return false;
    const raw = enc.encode(json);
    if (raw.length > MAX - 16 || this.sending + raw.length + 38 > limit) return false;
    return this.sendBytes({ ...frame, data: null }, raw, true);
  }

  private sendBytes(frame: Frame, raw: Uint8Array, history: boolean) {
    const id = base64urlnopad.encode(randomBytes(16));
    const key = randomBytes(32),
      nonce = randomBytes(24);
    const encrypted = xchacha20poly1305(key, nonce, enc.encode(id)).encrypt(raw);
    const meta: Meta = {
      id,
      key: base64urlnopad.encode(key),
      nonce: base64urlnopad.encode(nonce),
      size: encrypted.length,
      ...(history ? {history: 1} : {}),
      ...(this.counts.fallback ? {retries:this.counts.fallback}:{}),
    };
    key.fill(0);
    const packet = new Uint8Array(22 + encrypted.length);
    packet.set(enc.encode(id));
    packet.set(encrypted, 22);
    if (!this.control({ type: 'bulk.body', meta, frame }))
      throw Error('bulk_control');
    if (!history) this.direct?.warm();
    if (this.sending + packet.length <= limit && this.direct?.send(packet)) {
      const timer = setTimeout(
        () => {
          if (!this.outgoing.has(id)) return;
          this.retry(id);
          // A window of simultaneous misses is one outage, not four.
          const now = Date.now();
          if (!this.misses || now - this.lastMiss >= 750) {
            this.lastMiss = now;
            if (++this.misses >= 2) this.direct?.slow('timeout');
          }
        },
        // A slow relay should not cause us to duplicate the full window
        // whenever a mobile ACK takes a little longer than two seconds.
        history ? Math.min(3200, Math.max(3 * this.ackMs, 650 + packet.length / 850))
          : Math.min(6500, Math.max(3 * this.ackMs, 1500 + packet.length / Math.min(850,this.relaySpeed || 850))),
      );
      this.sending += packet.length;
      this.outgoing.set(id, { timer, packet, at: Date.now() });
    } else this.sendRelay(packet);
    return true;
  }
  private sendRelay(packet: Uint8Array) {
    if (this.closed) return;
    if (packet.length >= 65536) {
      const id = dec.decode(packet.subarray(0, 22));
      this.probes.set(id, { at: Date.now(), size: packet.length });
      if (this.probes.size > 16) this.probes.delete(this.probes.keys().next().value!);
    }
    if (!this.relay(packet)) this.fail();
    else {
      this.counts.relay += packet.length;
      this.onSent?.(packet.length-38,false);
    }
  }
  private release(id: string) {
    const item = this.outgoing.get(id);
    if (item) {
      clearTimeout(item.timer);
      this.sending -= item.packet.length;
      this.outgoing.delete(id);
    }
  }
  accept(frame: Frame) {
    if (this.closed) return;
    if (frame.type === 'bulk.signal') {
      this.direct?.signal(frame.data);
      return;
    }
    if (frame.type === 'bulk.ack') {
      const item = this.outgoing.get(frame.id);
      const probe = this.probes.get(frame.id);
      if (item) {
        this.release(frame.id);
        this.misses = 0;
        this.lastDirectAck = Date.now();
        this.counts.direct += item.packet.length;
        this.onSent?.(item.packet.length-38,true);
        const elapsed = Math.max(1, this.lastDirectAck - item.at);
        if (item.packet.length >= 65536) {
          this.ackMs = this.ackMs ? this.ackMs * 0.8 + elapsed * 0.2 : elapsed;
          // Includes acknowledgement time on both paths. Ignore brief jitter.
          if (elapsed > 250 && this.relaySpeed > (2 * item.packet.length) / elapsed) {
            if (!this.slowSamples || this.lastDirectAck - this.lastSlow >= 800) {
              this.lastSlow = this.lastDirectAck;
              if (++this.slowSamples >= 3) {
                this.slowSamples = 0;
                this.direct?.slow('slow');
              }
            }
          } else this.slowSamples = 0;
        }
      } else if (probe) {
        const speed = probe.size / Math.max(1, Date.now() - probe.at);
        this.relaySpeed = this.relaySpeed ? this.relaySpeed * 0.7 + speed * 0.3 : speed;
        this.probes.delete(frame.id);
      }
      return;
    }
    if (frame.type !== 'bulk.body') {
      if (frame.action === 'file.upload.chunk' && this.uploads.length) this.enqueue(frame);
      else this.deliver(frame);
      return;
    }
    const meta = frame.meta as Meta;
    if (
      !meta ||
      !tag.test(meta.id) ||
      !Number.isInteger(meta.size) ||
      meta.size < 17 ||
      meta.size > MAX ||
      !['response', 'request'].includes(frame.frame?.type) ||
      (meta.history !== undefined && (meta.history !== 1 || !this.receiveHistory ||
        frame.frame.type !== 'response' || frame.frame.ok !== true || frame.frame.data !== null)) ||
      (frame.frame.type === 'request' && !['attachment.upload', 'file.upload.chunk'].includes(frame.frame.action))
    )
      throw Error('bulk_control');
    if (this.received.has(meta.id)) return;
    const slot = this.slot(meta.id);
    if (slot.meta) throw Error('duplicate_descriptor');
    slot.meta = meta;
    slot.frame = frame.frame;
    if (frame.frame.action === 'file.upload.chunk') {
      if (frame.frame.payload?.data !== '') throw Error('bulk_control');
      this.enqueue(frame.frame);
    }
    this.complete(meta.id, slot);
  }
  private slot(id: string) {
    let item = this.inbound.get(id);
    if (!item) {
      if (this.inbound.size >= 24) throw Error('bulk_limit');
      item = {
        timer: setTimeout(() => {
          const old = this.inbound.get(id);
          if (!old) return;
          this.inbound.delete(id);
          this.buffered -= old.body?.length || 0;
          // A late response can outlive its request, including a successful retry.
          // Uploads still fail closed because the next chunk depends on their order.
          if (old.meta && old.frame?.type === 'response') {
            this.retire(id);
            this.deliver({ type: 'response', requestId: old.frame.requestId, ok: false, error: 'request_timeout' });
          } else if (old.meta) this.fail();
        }, 30000),
      };
      this.inbound.set(id, item);
    }
    return item;
  }
  private retire(id: string) {
    this.received.add(id);
    if (this.received.size > 128) this.received.delete(this.received.values().next().value!);
  }
  receive = (packet: Uint8Array, direct = false) => {
    if (this.closed || packet.length < 39 || packet.length > MAX + 22) return;
    const id = dec.decode(packet.subarray(0, 22));
    if (!tag.test(id) || this.received.has(id)) return;
    try {
      const item = this.slot(id);
      if (item.body) return;
      if (this.buffered + packet.length - 22 > limit) throw Error('bulk_limit');
      item.body = packet.subarray(22);
      item.direct = direct;
      this.buffered += item.body.length;
      this.complete(id, item);
    } catch {
      this.fail();
    }
  };
  private complete(id: string, item: Waiting) {
    if (!item.meta || !item.body || !item.frame) return;
    const { key, nonce, size } = item.meta;
    if (size !== item.body.length) throw Error('bulk_size');
    const bytes = xchacha20poly1305(
      base64urlnopad.decode(key),
      base64urlnopad.decode(nonce),
      enc.encode(id),
    ).decrypt(item.body);
    clearTimeout(item.timer);
    this.inbound.delete(id);
    this.buffered -= size;
    this.retire(id);
    const frame = item.frame;
    const binary = this.onBody?.(bytes.length,!!item.direct,item.meta.retries || 0,frame);
    if (item.meta.history) frame.data = JSON.parse(dec.decode(bytes));
    else (frame.type === 'response' ? frame.data : frame.payload).data =
      binary ? bytes : typeof Buffer !== 'undefined'
        ? Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')
        : ((bytes as any).toBase64?.() ?? base64.encode(bytes));
    if (item.direct || size + 22 >= 65536) this.control({ type: 'bulk.ack', id });
    if (frame.action === 'file.upload.chunk') this.flush();
    else this.deliver(frame);
  }
  close() {
    this.uploads = [];
    this.closed = true;
    this.direct?.close();
    for (const item of this.inbound.values()) clearTimeout(item.timer);
    for (const item of this.outgoing.values()) clearTimeout(item.timer);
    this.outgoing.clear();
    this.inbound.clear();
    this.received.clear();
    this.probes.clear();
  }
}
