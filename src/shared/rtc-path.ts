import type { BulkLink, Direct } from './bulk-link.js';
import type {DataPath} from './transfer-sample.js';
type Signal = Record<string, any>;
const max = 4 * 1024 * 1024 + 38;
const fragment = 16380;
export const iceServers = [{ urls: 'stun:stun.cloudflare.com:3478' }];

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
    if (this.stopped || this.size < 1 || this.channel.readyState !== 'open' || this.bytes + packet.length > max * 2)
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
          this.poll = setTimeout(() => {
            this.poll = undefined;
            this.pump();
          }, 4);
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
export function dataPath(candidate?:{address?:string;ip?:string;candidateType?:string}):DataPath {
  const host=candidate?.address||candidate?.ip||'';
  if(!host)return 'p2p';
  if(host.includes(':'))return /^(?:f[cd][0-9a-f]{2}|fe[89ab][0-9a-f]):/i.test(host)?'lan6':'ipv6';
  if(!/^\d+\.\d+\.\d+\.\d+$/.test(host))return 'p2p';
  return /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.)/.test(host)?'lan4':'ipv4';
}
export function createBrowserPath(link: BulkLink, Peer: any,selected?:(path:DataPath)=>void): Direct {
  let pc: any,
    pipe: PacketStream | undefined,
    attempt = '',
    retryAt = 0,
    failures = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function close() {
    clearTimeout(timer);
    pipe?.close();
    pipe = undefined;
    attempt = '';
    const previous = pc;
    pc = undefined;
    previous?.close();
  }
  function slow() {
    close();
    retryAt = Date.now() + Math.min(120000, 5000 * 2 ** Math.min(failures++, 5));
  }
  function touch() {
    clearTimeout(timer);
    timer = setTimeout(close, 90000);
  }
  async function start() {
    const id = (attempt = crypto.randomUUID());
    try {
      const next = (pc = new Peer({ iceServers, iceCandidatePoolSize: 0 }));
      timer = setTimeout(slow, 12000);
      const channel = next.createDataChannel('files-v1', { ordered: true });
      next.onconnectionstatechange = () => {
        if (pc === next && ['failed', 'disconnected', 'closed'].includes(next.connectionState)) slow();
      };
      channel.onopen = () => {
        if (pc !== next) return;
        failures = 0;
        touch();
        if(selected && typeof next.getStats==='function'){
          const inspect=async()=>{
            try{
              const stats=await next.getStats();
              const values=Array.from(stats.values()) as any[];
              const selectedId=values.find(s=>s.type==='transport'&&s.selectedCandidatePairId)?.selectedCandidatePairId;
              const pair=stats.get(selectedId) || values.find(s=>s.type==='candidate-pair' && s.nominated && s.state==='succeeded');
              if(pc===next)selected(dataPath(stats.get(pair?.remoteCandidateId)));
            }catch{/* Stats are optional on mobile. */}
          };
          selected('p2p');
          void inspect();
          next.sctp?.transport?.iceTransport?.addEventListener?.('selectedcandidatepairchange',inspect);
        }
        pipe = new PacketStream(
          channel,
          (b) => {
            touch();
            link.receive(b, true);
          },
          slow,
          (next.sctp?.maxMessageSize || 16384) - 4,
        );
      };
      channel.onerror = () => {
        if (pc === next) slow();
      };
      await next.setLocalDescription(await next.createOffer());
      if (next.iceGatheringState !== 'complete')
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
      if (pc === next && !link.signal({ id, offer: next.localDescription.sdp })) slow();
    } catch {
      if (attempt === id) slow();
    }
  }
  return {
    warm() {
      if (!pc && Date.now() >= retryAt) void start();
    },
    signal(msg: Signal) {
      if (!pc || msg?.id !== attempt || !dataOnly(msg.answer)) return;
      const current = pc;
      void pc.setRemoteDescription({ type: 'answer', sdp: msg.answer }).catch(() => {
        if (current === pc) slow();
      });
    },
    send(packet) {
      if (!pipe) return false;
      touch();
      return pipe.send(packet);
    },
    close,
    slow,
  };
}
