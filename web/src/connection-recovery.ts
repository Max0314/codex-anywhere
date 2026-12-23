// A restored tab can fire pageshow and visibilitychange together. Probe the
// existing connection once and leave the channel and image queue intact.
export function watchConnection(events: {
  wake: () => void;
  offline: () => void;
  suspend: () => void;
  heartbeat: () => void;
}) {
  let lastWake = -Infinity;
  const resume = (event: Event) => {
    if (event.type === 'pageshow' && !(event as PageTransitionEvent).persisted) return;
    if (document.visibilityState === 'hidden') {
      lastWake = -Infinity;
      events.suspend();
      return;
    }
    if (navigator.onLine === false || performance.now() - lastWake < 500) return;
    lastWake = performance.now();
    events.wake();
  };
  const offline = () => {
    lastWake = -Infinity;
    events.offline();
  };
  window.addEventListener('online', resume);
  window.addEventListener('offline', offline);
  window.addEventListener('pageshow', resume);
  document.addEventListener('visibilitychange', resume);
  const timer = setInterval(() => {
    if (document.visibilityState === 'visible' && navigator.onLine !== false) events.heartbeat();
  }, 20_000);
  return () => {
    clearInterval(timer);
    window.removeEventListener('online', resume);
    window.removeEventListener('offline', offline);
    window.removeEventListener('pageshow', resume);
    document.removeEventListener('visibilitychange', resume);
  };
}
