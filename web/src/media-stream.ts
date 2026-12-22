import type { BridgeRequest } from './bridge-request-manager';
import type { OpenedDownload, DownloadFileChunk } from './app-types';
import { decodeDownloadChunk, validateDownloadCapability } from './download-validation';
import { mediaType } from './file-utils';
import { runResumableDownloadRequest } from './download-resume';

export const mediaLimit = 96 * 1024 * 1024;
const block = 384 * 1024;

// The first metadata probe and random seeks read only what was requested.
// After two consecutive blocks, read ahead on negotiated windowed leases.
export function mediaReader(opened: OpenedDownload, request: BridgeRequest, signal: AbortSignal,
  bufferedSeconds: () => number = () => 0, onData?: () => void) {
  const { downloadId, downloadToken, size } = opened;
  const windowed = opened.window === 4 && opened.chunkBytes === block;
  const cache = new Map<number, Promise<Uint8Array>>();
  let previous = -1;
  let flights = 0;
  let last: { offset: number; bytes: Uint8Array } | undefined;
  const read = (offset: number) => {
    const cached = cache.get(offset);
    if (cached) return cached;
    // Seekable reads are idempotent. Stay inside the worker's 30s range deadline.
    const deadline = performance.now() + 24000;
    const requestId = globalThis.crypto?.randomUUID?.();
    const flight = runResumableDownloadRequest({
      signal,
      isReady: () => true,
      request: () => {
        const timeoutMs = Math.ceil(deadline - performance.now());
        if (timeoutMs <= 0) throw Error('media_timeout');
        return request<DownloadFileChunk>('file.download.chunk',
          { downloadId, downloadToken, offset, waitForSlot: true }, { signal, timeoutMs, requestId });
      },
    })
      .then((chunk) => {
        const bytes = decodeDownloadChunk(chunk, offset, size);
        onData?.();
        return bytes;
      })
      .finally(() => {
        flights--;
      });
    flights++;
    cache.set(offset, flight);
    // A speculative read must never reject outside the active read loop.
    void flight.catch(() => {
      if (cache.get(offset) === flight) cache.delete(offset);
    });
    if (cache.size > 6) cache.delete(cache.keys().next().value!);
    return flight;
  };
  return async (offset: number) => {
    if (signal.aborted || !Number.isSafeInteger(offset) || offset < 0 || offset >= size) throw Error('media_range');
    if (!windowed && last && offset >= last.offset && offset < last.offset + last.bytes.length)
      return last.bytes.slice(offset - last.offset);
    const start = windowed ? Math.floor(offset / block) * block : offset;
    const pending = read(start);
    if (windowed && start === previous + block && previous >= 0) {
      const seconds = bufferedSeconds();
      const ahead = seconds >= 10 ? 0 : seconds >= 5 ? 1 : 3;
      for (let at = start + block; flights < 4 && at <= start + ahead * block && at < size; at += block) read(at);
    }
    previous = start;
    const part = await pending;
    if (signal.aborted || offset - start >= part.length) throw Error('media_range');
    if (!windowed) last = { offset, bytes: part };
    return part.slice(offset - start);
  };
}

async function workerReady() {
  if (!navigator.serviceWorker || !window.isSecureContext || !crypto.randomUUID) return false;
  // Re-registering for each preview can block on the mobile network.
  if(navigator.serviceWorker.controller?.scriptURL===new URL('/media-worker.js',location.href).href)return true;
  await navigator.serviceWorker.register('/media-worker.js', { scope: '/', updateViaCache: 'none' });
  await navigator.serviceWorker.ready;
  for (let i = 0; i < 50; i++) {
    if (navigator.serviceWorker.controller?.scriptURL.endsWith('/media-worker.js')) return true;
    await new Promise((r) => setTimeout(r, 60));
  }
  return false;
}

export type PlaybackRoute = 'ranges' | 'segments';

function segmentSource() {
  const managed = (globalThis as { ManagedMediaSource?: typeof MediaSource }).ManagedMediaSource;
  if (typeof globalThis.MediaSource?.isTypeSupported === 'function') return globalThis.MediaSource;
  if (typeof managed?.isTypeSupported === 'function') return managed;
}

// Mi Browser may pass a tab-local URL to an external player which cannot see
// the tab's service worker. A local MediaSource avoids that hand-off.
export function playbackRoutes(type: string, agent: string, segments = !!segmentSource()): PlaybackRoute[] {
  if (type !== 'video/mp4' || !segments) return ['ranges'];
  return /\b(?:MiuiBrowser|MiBrowser)\b/i.test(agent) ? ['segments', 'ranges'] : ['ranges', 'segments'];
}

export async function openStream(
  path: string,
  type: string,
  request: BridgeRequest,
  signal: AbortSignal,
  player: () => HTMLMediaElement | null,
  route: PlaybackRoute,
  channel?: Pick<import('./secure-channel-client').BrowserSecureChannel, 'preferTransfer'> | null,
) {
  const began = performance.now();
  const Source = route === 'segments' ? segmentSource() : undefined;
  if (route === 'segments' && !Source) return;
  if (!Source && !(await Promise.race([
      workerReady().catch(() => false),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 5000)),
    ]))) return;
  if (signal.aborted) return;
  const opened = await request<OpenedDownload & { seek?: boolean }>('file.download.open', {
    path,
    confirmed: true,
    media: true,
  });
  validateDownloadCapability(opened);
  const { downloadId, downloadToken, size } = opened;
  const wait = 150 - (performance.now() - began);
  if (opened.seek && wait > 0) await channel?.preferTransfer(wait,signal);
  const close = () =>
    request('file.download.close', { downloadId, downloadToken }, { timeoutMs: 4000 }).catch(() => {});
  if (!opened.seek || signal.aborted || !size || mediaType(opened.name) !== type) {
    await close();
    return;
  }
  let lastData = 0;
  const recentData = () => lastData > 0 && performance.now() - lastData < 8000;
  const read = mediaReader(opened, request, signal, () => {
    const video = player();
    if (!video) return 0;
    const { buffered, currentTime } = video;
    for (let i = 0; i < buffered.length; i++) {
      if (buffered.start(i) <= currentTime && buffered.end(i) > currentTime) return buffered.end(i) - currentTime;
    }
    return 0;
  }, () => { lastData = performance.now(); });
  if (Source) {
    let source: MediaSource;
    let url: string;
    try {
      source = new Source();
      url = URL.createObjectURL(source);
    } catch {
      await close();
      return;
    }
    let drained: Promise<unknown> | undefined;
    source.addEventListener(
      'sourceopen',
      async () => {
        const video = player();
        if (!video || signal.aborted) return;
        try {
          const { playMp4 } = await import('./mp4-stream');
          if (!signal.aborted) await playMp4(source, video, read, size, signal, Source);
        } catch {
          if (!signal.aborted && player() === video) video.dispatchEvent(new Event('error'));
        }
      },
      { once: true, signal },
    );
    signal.addEventListener(
      'abort',
      () => {
        URL.revokeObjectURL(url);
        drained = close();
      },
      { once: true },
    );
    return { url, size, segmented: true, drained: () => drained, hasRequest:()=>true, recentData };
  }
  const url = '/_local-media/' + crypto.randomUUID();
  let tail = Promise.resolve();
  // A single download lease has one reader. Serialize overlapping Safari range probes.
  let requested=false;
  const receive = (event: MessageEvent) => {
    if (
      event.source !== navigator.serviceWorker.controller ||
      event.data?.type !== 'anywhere.media' ||
      event.data.key !== url ||
      !event.ports[0]
    )
      return;
    requested=true;
    const port = event.ports[0];
    port.onmessage = ({ data: offset }) => {
      tail = tail
        .then(async () => {
          const bytes = await read(offset);
          port.postMessage(bytes, [bytes.buffer]);
        })
        .catch(() => {
          port.postMessage({ error: true });
          port.close();
        });
    };
    port.postMessage({ type, size });
  };
  navigator.serviceWorker.addEventListener('message', receive);
  let drained: Promise<unknown> | undefined;
  signal.addEventListener(
    'abort',
    () => {
      navigator.serviceWorker.removeEventListener('message', receive);
      drained = tail.then(close, close);
    },
    { once: true },
  );
  return { url, size, segmented: false, drained: () => drained, hasRequest:()=>requested, recentData };
}
