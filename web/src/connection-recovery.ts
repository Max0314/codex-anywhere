// A restored tab can fire pageshow and visibilitychange together. Probe the
// existing connection once and leave the channel and image queue intact.
export function watchConnection(events: {
  wake: (stale: boolean) => void;
  offline: () => void;
  suspend: () => void;
  heartbeat: () => void;
}) {
  let lastWake = -Infinity;
  let hiddenAt: number | undefined;
  let networkChanged = false;
  const resume = (event: Event) => {
    if (event.type === 'pageshow' && !(event as PageTransitionEvent).persisted) return;
    if (event.type === 'pagehide' || document.visibilityState === 'hidden') {
      if (event.type === 'online') networkChanged = true;
      hiddenAt ??= Date.now();
      lastWake = -Infinity;
      events.suspend();
      return;
    }
    if (navigator.onLine === false || performance.now() - lastWake < 500) return;
    lastWake = performance.now();
    const stale = networkChanged || event.type === 'online' || (hiddenAt !== undefined && Date.now() - hiddenAt >= 30_000);
    hiddenAt = undefined;
    networkChanged = false;
    events.wake(stale);
  };
  const offline = () => {
    networkChanged = true;
    lastWake = -Infinity;
    events.offline();
  };
  window.addEventListener('online', resume);
  window.addEventListener('offline', offline);
  window.addEventListener('pageshow', resume);
  window.addEventListener('pagehide', resume);
  document.addEventListener('visibilitychange', resume);
  const timer = setInterval(() => {
    if (document.visibilityState === 'visible' && navigator.onLine !== false) events.heartbeat();
  }, 20_000);
  return () => {
    clearInterval(timer);
    window.removeEventListener('online', resume);
    window.removeEventListener('offline', offline);
    window.removeEventListener('pageshow', resume);
    window.removeEventListener('pagehide', resume);
    document.removeEventListener('visibilitychange', resume);
  };
}
