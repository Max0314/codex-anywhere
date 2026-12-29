// A resumed connection may silently stall on the previous network. Retry
// only the read, once, inside the original deadline. HTTP denials are final.
export async function readAccess(signal: AbortSignal, accountMode: boolean, restoring: boolean) {
  const read = async (attempt: AbortSignal) => {
    const response = await fetch('/api/access', { cache: 'no-store', signal: attempt });
    const profile = response.ok && accountMode ? await response.json() : undefined;
    const detail = response.status === 403 ? await response.json().catch(() => ({})) : undefined;
    return { response, profile, revoked: detail?.error === 'device_revoked' };
  };
  if (!restoring || !accountMode || signal.aborted) return read(signal);

  const first = new AbortController();
  const cancel = () => first.abort();
  signal.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(cancel, 3000);
  try {
    const result = await read(first.signal);
    if (!result.response.ok || !first.signal.aborted) return result;
  } catch (error) {
    if (signal.aborted || (!first.signal.aborted && !(error instanceof TypeError))) throw error;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
  }
  if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
  return read(signal);
}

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
