import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { BridgeRequest } from './bridge-request-manager';
import type { DownloadedImage } from './app-types';
import type { ImageAttachment } from './history-utils';
import { isValidImagePayload } from './image-utils';
import { previewFailure } from './image-preview-error';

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
  request: BridgeRequest, signal: AbortSignal, publish: (path: string, url: string, failure?: string) => void,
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
        else publish(path, '', previewFailure(error));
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

export function useTimelineImages(
  scope: string, attachments: ImageAttachment[], online: boolean, epoch: number, request: BridgeRequest,
) {
  type Cache = { scope: string; urls: Record<string, string>; failures: Record<string, string> };
  const [cache, setCache] = useState<Cache>({ scope, urls: {}, failures: {} });
  const cacheRef = useRef(cache);
  cacheRef.current = cache;
  const demand = useRef({ scope, paths: new Map<string, number>() });
  if (demand.current.scope !== scope) demand.current = { scope, paths: new Map() };
  const schedule = useRef<(retryPath?: string) => void>(() => {});
  const retryImage = useCallback((path: string) => schedule.current(path), []);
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
  const latest = useRef(stableAttachments);
  latest.current = stableAttachments;
  const rememberImage = useCallback((path: string, url: string, failure?: string) => {
    if (demand.current.scope !== scope) return;
    const visible = new Set(demand.current.paths.keys());
    setCache(current => {
      const urls = cachePreview(current.scope === scope ? current.urls : {}, path, url, visible);
      const failures = current.scope === scope ? { ...current.failures } : {};
      for (const key of Object.keys(failures)) if (urls[key] !== '') delete failures[key];
      if (failure) failures[path] = failure;
      return { scope, urls, failures };
    });
  }, [scope]);
  useEffect(() => {
    if (!online) return;
    const controller = new AbortController();
    const attempted = new Set<string>();
    const paths = demand.current.paths;
    const eager = typeof IntersectionObserver === 'undefined';
    const enqueue = timelineImageQueue(request, controller.signal, rememberImage, path => eager || paths.has(path));
    schedule.current = retryPath => {
      // Keep the queue and any other in-flight previews alive on manual retry.
      if (retryPath) {
        const image = latest.current.find(item => item.path === retryPath);
        if (!image || (!eager && !paths.has(retryPath))) return;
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
      if (!eager) for (const path of attempted) if (!paths.has(path)) attempted.delete(path);
      const urls = cacheRef.current.scope === scope ? cacheRef.current.urls : {};
      const batch = latest.current.filter(({path}) => {
        if ((!eager && !paths.has(path)) || urls[path] || attempted.has(path)) return false;
        attempted.add(path);
        return true;
      });
      if (batch.length) void enqueue(batch);
    };
    schedule.current();
    return () => {
      controller.abort();
      schedule.current = () => {};
    };
  }, [scope, online, epoch, request, rememberImage]);
  useEffect(() => { schedule.current(); }, [stableAttachments]);
  return { attachmentUrls: cache.scope === scope ? cache.urls : {},
    imageFailures: cache.scope === scope ? cache.failures : {}, rememberImage, retryImage, observeImage };
}
