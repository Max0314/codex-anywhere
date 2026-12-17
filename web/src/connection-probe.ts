// A suspended timer belongs to one socket. A wake-up can join a heartbeat
// probe, but neither its timeout nor a late pong may affect a replacement.
export class ConnectionProbe {
  private pending?: { socket: WebSocket; wake: boolean; timer: ReturnType<typeof setTimeout> };
  private lastWake?: number;

  start(socket: WebSocket, wake: boolean, timeout: () => void, delay = 4500) {
    if (this.pending?.socket === socket) {
      this.pending.wake ||= wake;
      return false;
    }
    this.cancel();
    const timer = setTimeout(() => {
      if (this.pending?.timer !== timer) return;
      this.pending = undefined;
      timeout();
    }, delay);
    this.pending = { socket, wake, timer };
    return true;
  }

  received(socket: WebSocket, now = Date.now()) {
    if (this.pending?.socket !== socket) return;
    const wake = this.pending.wake;
    this.cancel();
    if (!wake || (this.lastWake !== undefined && now - this.lastWake < 3000)) return 'alive';
    this.lastWake = now;
    return 'resume';
  }

  cancel() {
    if (this.pending) clearTimeout(this.pending.timer);
    this.pending = undefined;
  }
}
