import { BridgeResponseError } from './bridge-request-manager';

// Opening TCP or receiving a challenge does not mean the browser has joined
// the relay. Bound that phase separately from the encrypted PC handshake.
export function watchBrowserLogin(pending: () => boolean, retry: () => void) {
  const timer = setTimeout(() => { if (pending()) retry(); }, 12_000);
  return () => clearTimeout(timer);
}

export function computerState(known: boolean, present: boolean, connected: boolean) {
  if (!known) return '确认中';
  if (!present) return '离线';
  return connected ? '在线' : '连接中';
}

// A suspended timer belongs to one socket. A wake-up can join a heartbeat
// probe, but neither its timeout nor a late pong may affect a replacement.
export class ConnectionProbe {
  private pending?: { socket: WebSocket; wake: boolean; timer: ReturnType<typeof setTimeout>; computer?: AbortController };
  private lastWake?: number;

  get waking() { return this.pending?.wake === true; }

  start(socket: WebSocket, wake: boolean, timeout: () => void, delay = 4500, computer?: AbortController) {
    if (this.pending?.socket === socket && (!computer || this.pending.computer)) {
      this.pending.wake ||= wake;
      return false;
    }
    this.cancel();
    const timer = setTimeout(() => {
      if (this.pending?.timer !== timer) return;
      this.cancel();
      timeout();
    }, delay);
    this.pending = { socket, wake, timer, computer };
    return true;
  }

  // A relay pong (or another PC's presence update) cannot acknowledge a
  // round trip to the selected PC. Discard the read before any reconnect replay.
  verifyComputer(socket: WebSocket, read: (signal: AbortSignal) => Promise<unknown>,
    ready: (state: 'alive' | 'resume') => void, retry: () => void) {
    const computer = new AbortController();
    if (!this.start(socket, true, retry, 2000, computer)) return;
    const confirm = () => {
      const state = this.received(socket, Date.now(), computer);
      if (state) ready(state);
    };
    void read(computer.signal).then(confirm, error => {
      if (computer.signal.aborted) return;
      // An engine-only PC can reject session.subscribe on a healthy channel.
      // This verifies reachability only. The normal session read still runs.
      if (error instanceof BridgeResponseError) return confirm();
      this.cancel();
      retry();
    });
  }

  received(socket: WebSocket, now = Date.now(), computer?: AbortController) {
    if (this.pending?.socket !== socket || this.pending.computer !== computer) return;
    const wake = this.pending.wake;
    this.cancel();
    if (!wake || (this.lastWake !== undefined && now - this.lastWake < 3000)) return 'alive';
    this.lastWake = now;
    return 'resume';
  }

  cancel() {
    const pending = this.pending;
    this.pending = undefined;
    if (pending) {
      clearTimeout(pending.timer);
      pending.computer?.abort();
    }
  }
}
