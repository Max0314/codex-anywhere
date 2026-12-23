// A visible restore owns one deadline, including reading the response and
// preparing the browser identity. Periodic checks must never overtake it.
export class AccessCheck {
  private pending?: { controller: AbortController; timer: ReturnType<typeof setTimeout>; end: number; restore: boolean };

  cancel() {
    const active = this.pending;
    if (!active) return;
    this.pending = undefined;
    clearTimeout(active.timer);
    active.controller.abort();
  }

  begin(restore: boolean, changed: boolean, expired: () => void) {
    const active = this.pending;
    if (active && !changed && (!restore || active.restore)) return;
    // A real identity change invalidates any earlier result, even while the
    // request is pending. Repeated changes cannot restart the waiting period.
    const end = active?.restore ? active.end : Date.now() + 9000;
    this.cancel();
    const controller = new AbortController();
    const timer = setTimeout(() => {
      if (this.pending?.controller !== controller) return;
      this.cancel();
      expired();
    }, Math.max(0, end - Date.now()));
    this.pending = { controller, timer, end, restore };
    return {
      signal: controller.signal,
      finish: () => {
        if (this.pending?.controller !== controller) return;
        clearTimeout(timer);
        this.pending = undefined;
      },
    };
  }
}
