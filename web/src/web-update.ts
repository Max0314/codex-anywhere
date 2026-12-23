import { useEffect, useRef } from 'react';

// Vite fingerprints both entry files. Ignore login pages, network errors and
// dev-server HTML. Never execute or insert markup from the update check.
export function webBuild(html: string) {
  const js = html.match(/<script\b[^>]*\bsrc="\/assets\/index-([\w-]+)\.js"/i)?.[1];
  const css = html.match(/<link\b[^>]*\bhref="\/assets\/index-([\w-]+)\.css"/i)?.[1];
  return js && css ? js + '.' + css : '';
}

export function claimReload(build: string, storage: Pick<Storage, 'getItem' | 'setItem'>, now = Date.now()) {
  const key = 'ca:web-update';
  const [id, time] = (storage.getItem(key) || '').split(':');
  if ((id === build && now - Number(time) < 600_000) || now - Number(time) < 60_000) return false;
  storage.setItem(key, build + ':' + now);
  return true;
}

export function useWebUpdate(enabled: boolean, epoch: number, hasWork: () => boolean) {
  const blocked = useRef(hasWork);
  blocked.current = hasWork;
  const check = useRef<() => void>(undefined);
  useEffect(() => {
    if (!enabled) return;
    const current = webBuild(document.head.innerHTML);
    if (!current) return;
    let pending = '';
    let lastCheck = -Infinity;
    let active: AbortController | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    let touched = performance.now();
    const activity = () => { touched = performance.now(); };
    const apply = () => {
      clearTimeout(retry);
      if (stopped || !pending || document.visibilityState !== 'visible' || !navigator.onLine) return;
      if (performance.now() - touched < 3000 || blocked.current() ||
          document.querySelector('dialog[open], [aria-modal="true"], [data-waiting="true"], video, audio') ||
          location.hash.startsWith('#notice=')) {
        retry = setTimeout(apply, 3000);
        return;
      }
      // A long edit or transfer can outlive a deployment, rollback or network.
      if (performance.now() - lastCheck > 30_000) {
        pending = '';
        void probe();
        return;
      }
      try {
        if (claimReload(pending, sessionStorage)) location.reload();
      } catch { /* Storage-disabled browsers can still reload manually. */ }
      pending = '';
    };
    const probe = async () => {
      if (stopped || active || document.visibilityState !== 'visible') return;
      if (pending) return apply();
      if (performance.now() - lastCheck < 30_000) return;
      lastCheck = performance.now();
      const request = new AbortController();
      active = request;
      const timeout = setTimeout(() => request.abort(), 6000);
      try {
        const response = await fetch('/', { cache:'no-store', redirect:'error', signal:request.signal });
        if (!response.ok || !response.headers.get('content-type')?.includes('text/html')) return;
        const build = webBuild(await response.text());
        if (build && build !== current && !stopped) {
          pending = build;
          apply();
        }
      } catch { /* The next foreground or connection event retries. */ }
      finally { clearTimeout(timeout); active = undefined; }
    };
    const checkNow = () => {
      if (performance.now() - lastCheck > 3000) lastCheck = -Infinity;
      void probe();
    };
    check.current = checkNow;
    window.addEventListener('ca:chunk-failed', checkNow);
    window.addEventListener('vite:preloadError', checkNow);
    const events = ['pointerdown', 'keydown', 'input', 'scroll'];
    for (const name of events) document.addEventListener(name, activity, {capture:true, passive:true});
    document.addEventListener('visibilitychange', probe);
    window.addEventListener('pageshow', probe);
    window.addEventListener('online', probe);
    const interval = setInterval(probe, 120_000);
    return () => {
      stopped = true;
      check.current = undefined;
      window.removeEventListener('ca:chunk-failed', checkNow);
      window.removeEventListener('vite:preloadError', checkNow);
      active?.abort();
      clearTimeout(retry);
      clearInterval(interval);
      for (const name of events) document.removeEventListener(name, activity, true);
      document.removeEventListener('visibilitychange', probe);
      window.removeEventListener('pageshow', probe);
      window.removeEventListener('online', probe);
    };
  }, [enabled]);
  useEffect(() => { if (epoch > 0) check.current?.(); }, [epoch, enabled]);
}
