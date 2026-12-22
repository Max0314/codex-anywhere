import type { BulkLink, Direct, PathFailure } from './bulk-link.js';
import type { DataPath } from './transfer-sample.js';
type Signal = Record<string, any>;
const max = 4 * 1024 * 1024 + 38;
const fragment = 16380;
export const iceServers = [{ urls: 'stun:stun.cloudflare.com:3478' }];
export const retryServers = [...iceServers, { urls: 'stun:stun.l.google.com:19302' }];

// Only forward single, bounded candidates for our one data channel.
export function candidateLine(value: unknown): value is string {
  return typeof value === 'string' && value.length < 1024 && /^candidate:[^\r\n]+$/.test(value);
}
export function sendCandidates(pc: any, send: (candidate: string) => void) {
  let sent = 0;
  pc.onicecandidate = ({ candidate }: any) => {
    const line = candidate?.candidate;
    if (candidateLine(line) && sent++ < 32) send(line);
  };
}
export function candidateQueue(pc: any) {
  let waiting: string[] | undefined = [];
  let count = 0;
  const add = (candidate: string) => {
    void pc.addIceCandidate({ candidate, sdpMLineIndex: 0 }).catch(() => {});
  };
  return {
    push(line: unknown) {
      if (!candidateLine(line) || ++count > 32) return;
      if (waiting) waiting.push(line);
      else add(line);
    },
    flush() {
      waiting?.forEach(add);
      waiting = undefined;
    },
  };
}

// Reliable ordered data channel. Fragment below both the negotiated max
// and 16 KiB so a large image cannot monopolize an SCTP message.
export class PacketStream {
  private queue: Uint8Array[] = [];
  private head = 0;
  private bytes = 0;
  private receiving?: Uint8Array;
  private offset = 0;
  private poll?: ReturnType<typeof setTimeout>;
  private stopped = false;
  constructor(
    private channel: any,
    private receive: (packet: Uint8Array) => void,
    private fail: () => void,
    private size = fragment,
  ) {
    this.size = Math.min(fragment, size);
    channel.bufferedAmountLowThreshold = 96 * 1024;
    channel.onbufferedamountlow = () => {
      if (this.stopped || !this.queue.length) return;
      clearTimeout(this.poll);
      this.poll = undefined;
      this.pump();
    };
    channel.binaryType = 'arraybuffer';
    channel.onmessage = ({ data }: any) => {
      if (this.stopped) return;
      try {
        const b = new Uint8Array(data);
        if (b.length < 5 || b.length > fragment + 4) throw Error();
        const length = new DataView(b.buffer).getUint32(0);
        if (length > max || length < 39) throw Error();
        const dst = (this.receiving ??= new Uint8Array(length));
        if (dst.length !== length) throw Error();
        dst.set(b.subarray(4), this.offset);
        this.offset += b.length - 4;
        if (this.offset === length) {
          this.receiving = undefined;
          this.offset = 0;
          this.receive(dst);
        }
      } catch {
        this.fail();
      }
    };
    channel.onclose = channel.onerror = () => {
      if (!this.stopped) this.fail();
    };
  }
  send(packet: Uint8Array) {
    if (
      this.stopped ||
      this.size < 1 ||
      this.channel.readyState !== 'open' ||
      this.bytes + packet.length > max * 2
    )
      return false;
    this.queue.push(packet);
    this.bytes += packet.length;
    this.pump();
    return true;
  }
  private pump() {
    if (this.poll || this.stopped) return;
    try {
      let burst = 0;
      while (this.queue.length) {
        if (this.channel.bufferedAmount > 256 * 1024 || ++burst > 12) {
          this.poll = setTimeout(
            () => {
              this.poll = undefined;
              this.pump();
            },
            this.channel.bufferedAmount > 256 * 1024 ? 35 : 0,
          );
          return;
        }
        const src = this.queue[0];
        const part = src.subarray(this.head, this.head + this.size);
        const out = new Uint8Array(4 + part.length);
        new DataView(out.buffer).setUint32(0, src.length);
        out.set(part, 4);
        this.channel.send(out.buffer);
        this.head += part.length;
        if (this.head === src.length) {
          this.head = 0;
          this.queue.shift();
          this.bytes -= src.length;
        }
      }
    } catch {
      this.fail();
    }
  }
  close() {
    this.stopped = true;
    clearTimeout(this.poll);
    this.channel.onbufferedamountlow = null;
    this.queue = [];
    this.receiving = undefined;
  }
}

export function dataOnly(sdp: unknown): sdp is string {
  return (
    typeof sdp === 'string' &&
    sdp.length < 32768 &&
    sdp.match(/^m=/gm)?.length === 1 &&
    /^m=application \d+ UDP\/DTLS\/SCTP webrtc-datachannel\r?$/m.test(sdp) &&
    /^a=fingerprint:sha-256 /im.test(sdp)
  );
}

// Inspect only the selected pair. Never retain candidate addresses or SDP.
export function dataPath(candidate?: { address?: string; ip?: string; candidateType?: string }): DataPath {
  const host = candidate?.address || candidate?.ip || '';
  if (!host) return 'p2p';
  if (host.includes(':')) return /^(?:f[cd][0-9a-f]{2}|fe[89ab][0-9a-f]):/i.test(host) ? 'lan6' : 'ipv6';
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(host)) return 'p2p';
  return /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.)/.test(host) ? 'lan4' : 'ipv4';
}
export type PathEvent = PathFailure | 'starting' | 'ready';
export const retryDelays = [2000, 5000, 10000, 20000, 30000, 60000];
type Timer = ReturnType<typeof setTimeout>;

export function createBrowserPath(
  link: BulkLink,
  Peer: any,
  selected?: (path: DataPath) => void,
  observe?: (event: PathEvent, ms?: number) => void,
): Direct {
  let pc: any,
    pipe: PacketStream | undefined,
    attempt = '',
    failures = 0,
    retryAt = 0;
  let timer: Timer | undefined, retry: Timer | undefined, grace: Timer | undefined;
  let candidates: ReturnType<typeof candidateQueue> | undefined;
  let trickle = false,
    disabled = false,
    activeUntil = 0,
    answered = false;
  const waiters = new Set<() => void>();
  const settle = () => {
    for (const done of waiters) done();
  };
  const visible = () =>
    (globalThis as { document?: { visibilityState: string } }).document?.visibilityState !== 'hidden';
  function retire() {
    clearTimeout(timer);
    clearTimeout(grace);
    clearTimeout(retry);
    retry = grace = undefined;
    pipe?.close();
    pipe = undefined;
    candidates = undefined;
    attempt = '';
    answered = false;
    const previous = pc;
    pc = undefined;
    previous?.close();
    settle();
  }
  function schedule() {
    if (pc || disabled || retry || !visible()) return;
    const delay = retryAt - Date.now();
    if (delay <= 0) void start();
    else if (activeUntil > Date.now()) {
      retry = setTimeout(() => {
        retry = undefined;
        if (activeUntil > Date.now()) schedule();
      }, delay);
    }
  }
  function warm() {
    if (!pc && activeUntil <= Date.now()) {
      clearTimeout(retry);
      retry = undefined;
      retryAt = 0;
    }
    activeUntil = Date.now() + 12000;
    schedule();
  }
  function slow(reason: PathFailure = 'lost') {
    if (!pc) return;
    retire();
    link.directLost();
    observe?.(reason);
    const delay = retryDelays[Math.min(failures++, retryDelays.length - 1)];
    retryAt = Date.now() + (reason === 'slow' ? Math.max(delay, 10000) : delay);
    schedule();
  }
  function touch() {
    clearTimeout(timer);
    timer = setTimeout(retire, 90000);
  }
  async function start() {
    const id = (attempt = crypto.randomUUID());
    const began = Date.now();
    const incremental = trickle;
    observe?.('starting');
    try {
      const next = (pc = new Peer({ iceServers: failures ? retryServers : iceServers, iceCandidatePoolSize: 0 }));
      timer = setTimeout(() => slow('ice'), 12000);
      const channel = next.createDataChannel('files-v1', { ordered: true });
      const connectionChanged = () => {
        if (pc !== next) return;
        const state = next.connectionState ?? next.iceConnectionState;
        if (state === 'disconnected') {
          if (!grace)
            grace = setTimeout(() => {
              if (pc === next) slow('lost');
            }, 1200);
        } else {
          clearTimeout(grace);
          grace = undefined;
          if (['failed', 'closed'].includes(state)) slow(pipe ? 'lost' : 'ice');
        }
      };
      if ('connectionState' in next) next.onconnectionstatechange = connectionChanged;
      else next.oniceconnectionstatechange = connectionChanged;
      channel.onopen = () => {
        if (pc !== next) return;
        failures = retryAt = 0;
        touch();
        pipe = new PacketStream(
          channel,
          (b) => {
            touch();
            link.receive(b, true);
          },
          () => {
            if (pc === next) slow();
          },
          (next.sctp?.maxMessageSize || 16384) - 4,
        );
        selected?.('p2p');
        observe?.('ready', Math.max(1, Date.now() - began));
        settle();
        if (selected && typeof next.getStats === 'function') {
          const inspect = async () => {
            try {
              const stats = await next.getStats();
              const values = Array.from(stats.values()) as any[];
              const selectedId = values.find(
                (s) => s.type === 'transport' && s.selectedCandidatePairId,
              )?.selectedCandidatePairId;
              const pair =
                stats.get(selectedId) ||
                values.find((s) => s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded');
              if (pc === next) selected(dataPath(stats.get(pair?.remoteCandidateId)));
            } catch {
              /* Optional on mobile. */
            }
          };
          void inspect();
          next.sctp?.transport?.iceTransport?.addEventListener?.('selectedcandidatepairchange', inspect);
        }
      };
      channel.onerror = () => {
        if (pc === next) slow('ice');
      };
      const queued: string[] = [];
      let sent = false;
      if (incremental) {
        candidates = candidateQueue(next);
        sendCandidates(next, (candidate) => {
          if (pc !== next) return;
          if (sent) link.signal({ id, candidate });
          else queued.push(candidate);
        });
      }
      await next.setLocalDescription(await next.createOffer());
      if (pc !== next) return;
      if (!incremental && next.iceGatheringState !== 'complete')
        await new Promise<void>((resolve) => {
          const done = () => {
            clearTimeout(timeout);
            next.onicegatheringstatechange = null;
            resolve();
          };
          const timeout = setTimeout(done, 2200);
          next.onicegatheringstatechange = () => {
            if (next.iceGatheringState === 'complete') done();
          };
        });
      if (pc !== next) return;
      const offer = next.localDescription.sdp;
      if (!link.signal({ id, offer, ...(incremental && { trickle: 1, backup: failures > 0 }) }))
        return slow('ice');
      sent = true;
      for (const candidate of queued) if (!offer.includes(candidate)) link.signal({ id, candidate });
    } catch {
      if (attempt !== id) return;
      if (pc) slow('ice');
      else {
        disabled = true;
        observe?.('unsupported');
        settle();
      }
    }
  }
  return {
    preheat: schedule,
    warm,
    ready: () => !!pipe && !grace,
    prefer(ms, signal) {
      warm();
      if (!pc || pipe || !ms || signal.aborted) return Promise.resolve();
      return new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timeout);
          waiters.delete(done);
          signal.removeEventListener('abort', done);
          resolve();
        };
        const timeout = setTimeout(done, ms);
        waiters.add(done);
        signal.addEventListener('abort', done, { once: true });
      });
    },
    changed(force) {
      // RTT estimates change frequently on mobile. Keep a working peer on
      // soft hints. A real interface transition invalidates the old ICE pair.
      if (disabled || !visible()) return;
      if (pc && !force) return;
      const wanted = !!pc || activeUntil > Date.now() || !!retry;
      if (!wanted) return;
      retire();
      link.directLost();
      failures = retryAt = 0;
      observe?.('switch');
      warm();
    },
    signal(msg: Signal) {
      if (msg?.support === 1) {
        trickle = true;
        if (!msg.available) {
          disabled = true;
          retire();
          observe?.('unsupported');
        }
        return;
      }
      if (!pc || msg?.id !== attempt) return;
      if (msg.lost) {
        const reason = msg.lost;
        slow(['slow', 'timeout', 'busy', 'ice'].includes(reason) ? reason : 'lost');
        return;
      }
      if (msg.candidate) return candidates?.push(msg.candidate);
      if (answered || !dataOnly(msg.answer)) return;
      answered = true;
      const current = pc;
      void current
        .setRemoteDescription({ type: 'answer', sdp: msg.answer })
        .then(() => {
          if (current === pc) candidates?.flush();
        })
        .catch(() => {
          if (current === pc) slow('ice');
        });
    },
    send(packet) {
      if (!pipe || grace) return false;
      touch();
      return pipe.send(packet);
    },
    close() {
      disabled = true;
      activeUntil = 0;
      retire();
    },
    slow,
  };
}
