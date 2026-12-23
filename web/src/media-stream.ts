import type { BridgeRequest } from './bridge-request-manager';
import type { OpenedDownload, DownloadFileChunk } from './app-types';
import { decodeDownloadChunk, validateDownloadCapability } from './download-validation';
import { mediaType } from './file-utils';
import { runResumableDownloadRequest, transferSlot } from './download-resume';

export const mediaLimit = 96 * 1024 * 1024;
const block = 384 * 1024;

// One connector lease represents one file snapshot. The player and the
// user's save operation can release it independently.
export type MediaDownload = {
  readonly path: string;
  readonly opened: OpenedDownload;
  begin: () => {
    playing: () => boolean;
    available: () => number;
    chunk: (offset: number) => Promise<Blob>;
    finish: (original?: Blob) => void;
  };
};

export function mediaReader(opened: OpenedDownload, request: BridgeRequest, preview: AbortSignal,
  bufferedSeconds: () => number = () => 0, onData?: () => void,
  release: () => Promise<unknown> = async () => {}) {
  const { downloadId, downloadToken, size } = opened;
  const windowed = opened.window === 4 && opened.chunkBytes === block;
  const lifetime = new AbortController();
  const signal = lifetime.signal;
  const cache = new Map<number, Uint8Array<ArrayBuffer>>();
  const flights = new Map<number, Promise<Uint8Array<ArrayBuffer>>>();
  let legacyTail: Promise<void> | undefined;
  let saved: Blob | undefined;
  let saving: Map<number, Blob> | undefined;
  let available = 0;
  let previous = -1;
  let last: { offset: number; bytes: Uint8Array } | undefined;
  let drained: Promise<unknown> | undefined;
  function close() {
    if (!drained) {
      lifetime.abort();
      cache.clear();
      saved = undefined;
      drained = release();
    }
    return drained;
  }
  function detach() {
    if (!saving) return close();
  }
  if (preview.aborted) detach();
  else preview.addEventListener('abort', detach, {once: true});

  function read(offset: number): Promise<Uint8Array<ArrayBuffer>> {
    const pending = flights.get(offset);
    if (pending) return pending;
    const cached = cache.get(offset);
    if (cached) return Promise.resolve(cached);
    const local = saved?.slice(offset, offset + block) ?? saving?.get(offset);
    if (local) return local.arrayBuffer().then(bytes => new Uint8Array(bytes));
    const deadline = performance.now() + 24000;
    const requestId = globalThis.crypto?.randomUUID?.();
    const fetchChunk = () => runResumableDownloadRequest({
      signal, isReady: () => true,
      request: () => {
        const timeoutMs = Math.ceil(deadline - performance.now());
        if (timeoutMs <= 0) throw Error('media_timeout');
        return request<DownloadFileChunk>('file.download.chunk',
          { downloadId, downloadToken, offset, waitForSlot: true }, { signal, timeoutMs, requestId });
      },
    });
    const flight = (legacyTail ? legacyTail.then(fetchChunk) : fetchChunk()).then(chunk => {
      const bytes = decodeDownloadChunk(chunk, offset, size);
      if (signal.aborted) throw Error('media_cancelled');
      cache.set(offset, bytes);
      // Bound playback memory. An explicit save keeps already assembled
      // parts as Blobs, without a second in-memory copy of the whole video.
      if (cache.size > 16) cache.delete(cache.keys().next().value!);
      if (windowed && saving && !saving.has(offset)) {
        saving.set(offset, new Blob([bytes]));
        available += bytes.length;
      }
      return bytes;
    }).finally(() => flights.delete(offset));
    flights.set(offset, flight);
    if (windowed) void flight.catch(() => {}); // speculative reads
    else legacyTail = flight.then(() => {}, () => {});
    return flight;
  }
  const play = async (offset: number) => {
    if (preview.aborted || signal.aborted || !Number.isSafeInteger(offset) || offset < 0 || offset >= size)
      throw Error('media_range');
    if (!windowed && last && offset >= last.offset && offset < last.offset + last.bytes.length)
      return last.bytes.slice(offset - last.offset);
    const start = windowed ? Math.floor(offset / block) * block : offset;
    const pending = read(start);
    if (windowed && !saving && !saved && start === previous + block && previous >= 0) {
      const seconds = bufferedSeconds();
      const ahead = seconds >= 10 ? 0 : seconds >= 5 ? 1 : 3;
      for (let at = start + block; flights.size < 4 && at <= start + ahead * block && at < size; at += block)
        read(at);
    }
    previous = start;
    const part = await pending;
    if (preview.aborted || offset - start >= part.length) throw Error('media_range');
    onData?.();
    if (!windowed) last = { offset: start, bytes: part };
    // A service worker transfers (and detaches) its result.
    return part.slice(offset - start);
  };
  const begin: MediaDownload['begin'] = () => {
    if (preview.aborted || signal.aborted || saving) throw Error('media_unavailable');
    const parts = new Map<number, Blob>();
    available = 0;
    if (windowed) for (const [offset, bytes] of cache) {
      parts.set(offset, new Blob([bytes]));
      available += bytes.length;
    }
    saving = parts;
    return {
      playing: () => !preview.aborted,
      available: () => saved ? size : available,
      async chunk(offset) {
        if (saving !== parts || !Number.isSafeInteger(offset) || offset < 0 || offset >= size)
          throw Error('media_range');
        if (saved) return saved.slice(offset, offset + block);
        const cached = parts.get(offset);
        if (cached) return cached;
        const data = await read(offset);
        return parts.get(offset) ?? new Blob([data]);
      },
      finish(original) {
        if (saving !== parts) return;
        saving = undefined;
        parts.clear();
        if (original?.size === size) saved = original;
        if (preview.aborted) void close();
      },
    };
  };
  return Object.assign(play, {begin, close, drained: () => drained});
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
export function preferInlineVideo(agent: string) {
  return /\b(?:MiuiBrowser|MiBrowser)\b/i.test(agent);
}
export function playbackRoutes(type: string, agent: string, segments = !!segmentSource()): PlaybackRoute[] {
  if (type !== 'video/mp4' || !segments) return ['ranges'];
  return preferInlineVideo(agent) ? ['segments', 'ranges'] : ['ranges', 'segments'];
}

export async function openStream(
  path: string,
  type: string,
  request: BridgeRequest,
  signal: AbortSignal,
  player: () => HTMLMediaElement | null,
  route: PlaybackRoute,
  channel?: Pick<import('./secure-channel-client').BrowserSecureChannel, 'preferTransfer' | 'meter'> | null,
  reading?: import('./network-meter').VideoReading,
) {
  const began = performance.now();
  const Source = route === 'segments' ? segmentSource() : undefined;
  if (route === 'segments' && !Source) return;
  if (route === 'ranges' && !(await Promise.race([
      workerReady().catch(() => false),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 5000)),
    ]))) return;
  if (signal.aborted) return;
  const opened = await request<OpenedDownload & { seek?: boolean }>('file.download.open', {
    path,
    confirmed: true,
    media: true,
    transferSlot: transferSlot(),
  });
  validateDownloadCapability(opened);
  const { downloadId, downloadToken, size } = opened;
  reading?.bind(downloadId);
  const wait = (size >= 10 * 1024 * 1024 ? 300 : 150) - (performance.now() - began);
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
  }, () => { lastData = performance.now(); }, close);
  const download: MediaDownload = { path, opened, begin: read.begin };
  if (Source) {
    let source: MediaSource;
    let url: string;
    let attached = false;
    try {
      source = new Source();
      url = URL.createObjectURL(source);
    } catch {
      await read.close();
      return;
    }
    source.addEventListener(
      'sourceopen',
      async () => {
        const video = player();
        if (!video || signal.aborted) return;
        attached = true;
        try {
          const { playMp4 } = await import('./mp4-stream');
          if (!signal.aborted) await playMp4(source, video, read, size, signal, Source);
        } catch (error) {
          if (!signal.aborted && error instanceof Error && error.message === 'mp4_codec')
            channel?.meter.pathEvent('mse-codec');
          if (!signal.aborted && player() === video) {
            const reason = error instanceof Error ? error.message : '';
            const fault = reason === 'mp4_codec' ? 'codec' :
              /^mp4_(index|tracks|samples|header)$/.test(reason) ? 'index' :
              reason === 'mp4_append' ? 'decode' : 'transfer';
            video.dispatchEvent(new CustomEvent('error', { detail: fault }));
          }
        }
      },
      { once: true, signal },
    );
    signal.addEventListener(
      'abort',
      () => {
        URL.revokeObjectURL(url);
      },
      { once: true },
    );
    return { url, size, segmented: true, download, drained: read.drained, hasRequest:()=>attached, recentData };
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
  signal.addEventListener(
    'abort',
    () => {
      navigator.serviceWorker.removeEventListener('message', receive);
    },
    { once: true },
  );
  return { url, size, segmented: false, download, drained: read.drained, hasRequest:()=>requested, recentData };
}
