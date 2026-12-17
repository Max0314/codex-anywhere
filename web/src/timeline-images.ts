import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { BridgeRequest } from './bridge-request-manager';
import type { DownloadedImage } from './app-types';
import type { ImageAttachment } from './history-utils';
import { isValidImagePayload } from './image-utils';

// Bound retained base64 data as well as row count. Keep visible thumbnails to
// avoid a load/evict loop while the browser lays out a grid of images.
export function cachePreview(urls: Record<string, string>, path: string, url: string, visible: ReadonlySet<string>) {
  const next = { ...urls };
  delete next[path];
  next[path] = url;
  const keys = Object.keys(next);
  let count = keys.length;
  let chars = keys.reduce((sum, key) => sum + next[key].length, 0);
  for (const key of keys) {
    if (count <= 48 && chars <= 16 * 1024 * 1024) break;
    if (key === path || visible.has(key)) continue;
    chars -= next[key].length;
    count--;
    delete next[key];
  }
  return next;
}

/** Bound transfers so paging through image-heavy history cannot flood the socket. */
export async function loadTimelineImages(
  attachments: ImageAttachment[], request: BridgeRequest, signal: AbortSignal,
  publish: (path: string, url: string) => void,
  needed?: (path: string) => boolean,
) {
  let index = 0;
  await Promise.all(Array.from({ length: Math.min(3, attachments.length) }, async () => {
    while (!signal.aborted && index < attachments.length) {
      const attachment = attachments[index++];
      if (needed && !needed(attachment.path)) continue;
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
  const demand = useRef({ scope, paths: new Map<string, number>() });
  if (demand.current.scope !== scope) demand.current = { scope, paths: new Map() };
  const schedule = useRef<() => void>(() => {});
  const observer = useRef<IntersectionObserver | null>(null);
  const observed = useRef(new Map<Element, (visible: boolean) => void>());
  const observeImage = useCallback((path: string, node: Element) => {
    if (typeof IntersectionObserver === 'undefined') return;
    let inside = false;
    const requested = (visible: boolean) => {
      if (demand.current.scope !== scope || visible === inside) return;
      inside = visible;
      const paths = demand.current.paths;
      const count = (paths.get(path) || 0) + (visible ? 1 : -1);
      if (count > 0) paths.set(path, count);
      else paths.delete(path);
    };
    if (!observer.current) {
      observer.current = new IntersectionObserver(entries => {
        for (const entry of entries) {
          observed.current.get(entry.target)?.(entry.isIntersecting);
        }
        schedule.current();
      }, { root: node.closest('.message-list'), rootMargin: '240px 0px' });
    }
    observed.current.set(node, requested);
    observer.current.observe(node);
    return () => {
      requested(false);
      observed.current.delete(node);
      observer.current?.unobserve(node);
      if (!observed.current.size) {
        observer.current?.disconnect();
        observer.current = null;
      }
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
    if (demand.current.scope !== scope) return;
    const visible = new Set(demand.current.paths.keys());
    setCache(current => ({ scope, urls: cachePreview(current.scope === scope ? current.urls : {}, path, url, visible) }));
  }, [scope]);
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
          const batch: ImageAttachment[] = [];
          for (const attachment of stableAttachments) {
            const { path } = attachment;
            if ((!eager && !paths.has(path)) || urls[path] || attempted.has(path)) continue;
            batch.push(attachment);
            attempted.add(path);
          }
          if (!batch.length) return;
          await loadTimelineImages(batch, request, controller.signal, rememberImage, path => eager || paths.has(path));
        }
      } finally { running = false; }
    }
    schedule.current = () => {
      if (!eager) for (const path of attempted) if (!paths.has(path)) attempted.delete(path);
      void flush();
    };
    schedule.current();
    return () => {
      controller.abort();
      schedule.current = () => {};
    };
  }, [scope, online, epoch, retry, request, stableAttachments, rememberImage]);
  return { attachmentUrls: cache.scope === scope ? cache.urls : {}, rememberImage, retryImages, observeImage };
}
