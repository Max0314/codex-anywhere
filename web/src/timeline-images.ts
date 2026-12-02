import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { BridgeRequest } from './bridge-request-manager';
import type { DownloadedImage } from './app-types';
import type { ImageAttachment } from './history-utils';
import { isValidImagePayload } from './image-utils';

/** Bound transfers so paging through image-heavy history cannot flood the socket. */
export async function loadTimelineImages(
  attachments: ImageAttachment[], request: BridgeRequest, signal: AbortSignal,
  publish: (path: string, url: string) => void,
) {
  let index = 0;
  await Promise.all(Array.from({ length: Math.min(3, attachments.length) }, async () => {
    while (!signal.aborted && index < attachments.length) {
      const attachment = attachments[index++];
      try {
        const image = await request<DownloadedImage>('attachment.read', {
          path: attachment.path, source: attachment.source,
        }, { signal });
        if (!isValidImagePayload(image.mimeType, image.data)) throw new Error('attachment_content_mismatch');
        if (!signal.aborted) publish(attachment.path, `data:${image.mimeType};base64,${image.data}`);
      } catch {
        // Aborted/offline reads are not proof that the image has expired.
        if (!signal.aborted) publish(attachment.path, '');
      }
    }
  }));
}

export function useTimelineImages(
  scope: string, attachments: ImageAttachment[], online: boolean, epoch: number, request: BridgeRequest,
) {
  const [cache, setCache] = useState<{ scope: string; urls: Record<string, string> }>({ scope, urls: {} });
  const cacheRef = useRef(cache);
  cacheRef.current = cache;
  const [retry, setRetry] = useState(0);
  const retryImages = useCallback(() => setRetry((value) => value + 1), []);
  const demand = useRef({ scope, paths: new Set<string>() });
  if (demand.current.scope !== scope) demand.current = { scope, paths: new Set() };
  const schedule = useRef<() => void>(() => {});
  const observer = useRef<IntersectionObserver | null>(null);
  const observed = useRef(new Map<Element, () => void>());
  const observeImage = useCallback((path: string, node: Element) => {
    if (typeof IntersectionObserver === 'undefined' || demand.current.paths.has(path)) return;
    const requested = () => {
      if (demand.current.scope !== scope) return;
      demand.current.paths.add(path);
    };
    if (!observer.current) {
      observer.current = new IntersectionObserver(entries => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const start = observed.current.get(entry.target);
          observed.current.delete(entry.target);
          observer.current?.unobserve(entry.target);
          start?.();
        }
        schedule.current();
      }, { root: node.closest('.message-list'), rootMargin: '240px 0px' });
    }
    observed.current.set(node, requested);
    observer.current.observe(node);
    return () => {
      observed.current.delete(node);
      observer.current?.unobserve(node);
    };
  }, [scope]);
  useEffect(() => () => {
    observer.current?.disconnect();
    observer.current = null;
    observed.current.clear();
  }, []);
  const key = JSON.stringify(attachments.map(({ path, source }) => ({ path, source })));
  const stableAttachments: ImageAttachment[] = useMemo(() => JSON.parse(key), [key]);
  const rememberImage = useCallback((path: string, url: string) => {
    setCache((current) => ({ scope, urls: { ...(current.scope === scope ? current.urls : {}), [path]: url } }));
  }, [scope]);
  useEffect(() => {
    const resume = () => { if (document.visibilityState === 'visible') retryImages(); };
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('pageshow', resume);
    return () => {
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('pageshow', resume);
    };
  }, [retryImages]);
  useEffect(() => {
    if (!online) return;
    const controller = new AbortController();
    const attempted = new Set<string>();
    const paths = demand.current.paths;
    const eager = typeof IntersectionObserver === 'undefined';
    let running = false;
    async function flush() {
      if (running) return;
      running = true;
      try {
        while (!controller.signal.aborted) {
          const urls = cacheRef.current.scope === scope ? cacheRef.current.urls : {};
          const batch = stableAttachments.filter(({ path }) =>
            (eager || paths.has(path)) && !urls[path] && !attempted.has(path));
          if (!batch.length) return;
          batch.forEach(({ path }) => attempted.add(path));
          await loadTimelineImages(batch, request, controller.signal, rememberImage);
        }
      } finally { running = false; }
    }
    schedule.current = () => void flush();
    schedule.current();
    return () => {
      controller.abort();
      schedule.current = () => {};
    };
  }, [scope, online, epoch, retry, request, stableAttachments, rememberImage]);
  return { attachmentUrls: cache.scope === scope ? cache.urls : {}, rememberImage, retryImages, observeImage };
}
