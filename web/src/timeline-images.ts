import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { BridgeRequest } from './bridge-request-manager';
import type { DownloadedImage } from './app-types';
import type { ImageAttachment } from './history-utils';
import { isValidImagePayload } from './image-utils';
import { persistentPreviewFailure, previewFailure } from './image-preview-error';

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

/** One queue per connection and conversation. New visible thumbnails can
 * use a free slot immediately, even while another request is retrying. */
export function timelineImageQueue(
  request: BridgeRequest, signal: AbortSignal, publish: (path: string, url: string, failure?: string, permanent?: boolean) => void,
  needed: (path: string) => boolean = () => true,
) {
  const pending = new Map<string, ImageAttachment>();
  const retry = new Map<string, ImageAttachment>();
  const active = new Set<string>();
  async function work() {
    while (!signal.aborted && active.size < 3) {
      const second = !pending.size;
      const queue = second ? retry : pending;
      const image = queue.values().next().value;
      if (!image) return;
      const { path, source } = image;
      queue.delete(path);
      if (!needed(path)) continue;
      active.add(path);
      try {
        const result = await request<DownloadedImage>('attachment.read', {path, source},
          {signal, timeoutMs: second ? 20_000 : 10_000});
        if (!isValidImagePayload(result.mimeType, result.data)) throw Error('attachment_content_mismatch');
        if (!signal.aborted) publish(path, `data:${result.mimeType};base64,${result.data}`);
      } catch (error) {
        if (signal.aborted) return;
        if (!second && error instanceof Error && error.message === 'request_timeout') retry.set(path, image);
        else publish(path, '', previewFailure(error), persistentPreviewFailure(error));
      } finally { active.delete(path); }
    }
  }
  return (images: ImageAttachment[]) => {
    for (const image of images) {
      if (!active.has(image.path) && !retry.has(image.path)) pending.set(image.path, image);
    }
    return Promise.all(Array.from({length: Math.min(3 - active.size, pending.size)}, () => work()));
  };
}

export function loadTimelineImages(
  images: ImageAttachment[], request: BridgeRequest, signal: AbortSignal,
  publish: (path: string, url: string) => void, needed?: (path: string) => boolean,
) {
  return timelineImageQueue(request, signal, publish, needed)(images);
}

// WebViews without IntersectionObserver still need to reload evicted previews
// when scrolling back. Read layout only once per frame, in the fallback path.
function legacyObserver(root: Element | null, nodes: Map<Element, (visible: boolean) => void>, schedule: () => void) {
  let frame = 0;
  const update = () => {
    frame = 0;
    const bounds = root?.getBoundingClientRect();
    for (const [node, setVisible] of nodes) {
      const rect = node.getBoundingClientRect();
      setVisible(rect.bottom >= (bounds?.top ?? 0) - 240 && rect.top <= (bounds?.bottom ?? window.innerHeight) + 240);
    }
    schedule();
  };
  const observe = () => { if (!frame) frame = window.requestAnimationFrame(update); };
  const target = root || window;
  target.addEventListener('scroll', observe, { passive: true });
  window.addEventListener('resize', observe);
  return { observe, unobserve() {}, disconnect() {
    if (frame) window.cancelAnimationFrame(frame);
    target.removeEventListener('scroll', observe);
    window.removeEventListener('resize', observe);
  } };
}

export function useTimelineImages(
  scope: string, attachments: ImageAttachment[], online: boolean, epoch: number, request: BridgeRequest,
) {
  type Cache = { scope: string; urls: Record<string, string>; failures: Record<string, string> };
  const [cache, setCache] = useState<Cache>({ scope, urls: {}, failures: {} });
  const cacheRef = useRef(cache);
  cacheRef.current = cache;
  const demand = useRef({ scope, paths: new Map<string, number>() });
  if (demand.current.scope !== scope) demand.current = { scope, paths: new Map() };
  const schedule = useRef<(retryPath?: string, retryFailures?: boolean) => void>(() => {});
  const retryImage = useCallback((path: string) => schedule.current(path), []);
  const retryVisibleImages = useCallback(() => schedule.current(undefined, true), []);
  const observer = useRef<Pick<IntersectionObserver, 'observe'|'unobserve'|'disconnect'> | null>(null);
  const unavailable = useMemo(() => new Map<string, number>(), [scope]);
  const observed = useRef(new Map<Element, (visible: boolean) => void>());
  const observeImage = useCallback((path: string, node: Element) => {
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
      const root = node.closest('.message-list');
      observer.current = typeof IntersectionObserver === 'undefined'
        ? legacyObserver(root, observed.current, () => schedule.current())
        : new IntersectionObserver(entries => {
          for (const entry of entries) observed.current.get(entry.target)?.(entry.isIntersecting);
          schedule.current();
        }, { root, rootMargin: '240px 0px' });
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
  const byPath = useMemo(() => new Map(attachments.map(item => [item.path, item])), [attachments]);
  const latest = useRef(byPath);
  latest.current = byPath;
  const rememberImage = useCallback((path: string, url: string, failure?: string, permanent?: boolean) => {
    if (demand.current.scope !== scope) return;
    unavailable.delete(path);
    if (permanent) {
      unavailable.set(path, Date.now() + 60_000);
      if (unavailable.size > 48) unavailable.delete(unavailable.keys().next().value!);
    }
    const visible = new Set(demand.current.paths.keys());
    setCache(current => {
      const urls = cachePreview(current.scope === scope ? current.urls : {}, path, url, visible);
      const failures = current.scope === scope ? { ...current.failures } : {};
      for (const key of Object.keys(failures)) if (urls[key] !== '') delete failures[key];
      if (failure) failures[path] = failure;
      return { scope, urls, failures };
    });
  }, [scope, unavailable]);
  useEffect(() => {
    if (!online) return;
    const controller = new AbortController();
    const attempted = new Set<string>();
    const paths = demand.current.paths;
    const eager = () => typeof IntersectionObserver === 'undefined' && !observer.current && !window.requestAnimationFrame;
    const enqueue = timelineImageQueue(request, controller.signal, rememberImage, path => eager() || paths.has(path));
    schedule.current = (retryPath, retryFailures) => {
      // Keep the queue and any other in-flight previews alive on manual retry.
      if (retryPath) {
        const image = latest.current.get(retryPath);
        if (!image || (!eager() && !paths.has(retryPath))) return;
        unavailable.delete(retryPath);
        setCache(current => {
          if (current.scope !== scope || current.urls[retryPath] !== '') return current;
          const urls = { ...current.urls }, failures = { ...current.failures };
          delete urls[retryPath];
          delete failures[retryPath];
          return { scope, urls, failures };
        });
        void enqueue([image]);
        return;
      }
      const all = eager();
      if (!all) for (const path of attempted) if (!paths.has(path)) attempted.delete(path);
      const urls = cacheRef.current.scope === scope ? cacheRef.current.urls : {};
      const batch: ImageAttachment[] = [];
      for (const path of all ? latest.current.keys() : paths.keys()) {
        // A successful wake can reuse the channel. Keep active reads and cached
        // previews, but allow visible failures to rejoin the same bounded queue.
        const retry = retryFailures && urls[path] === '';
        if (urls[path] || (attempted.has(path) && !retry)) continue;
        if (urls[path] === '' && (unavailable.get(path) || 0) > Date.now()) continue;
        const image = latest.current.get(path);
        if (!image) continue;
        attempted.add(path);
        batch.push(image);
      }
      if (batch.length) void enqueue(batch);
    };
    schedule.current();
    return () => {
      controller.abort();
      schedule.current = () => {};
    };
  }, [scope, online, epoch, request, rememberImage, unavailable]);
  useEffect(() => { schedule.current(); }, [attachments]);
  return { attachmentUrls: cache.scope === scope ? cache.urls : {},
    imageFailures: cache.scope === scope ? cache.failures : {}, rememberImage, retryImage, retryVisibleImages, observeImage };
}
