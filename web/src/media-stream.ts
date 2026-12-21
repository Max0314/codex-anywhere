import type { BridgeRequest } from './bridge-request-manager';
import type { OpenedDownload, DownloadFileChunk } from './app-types';
import { decodeDownloadChunk, validateDownloadCapability } from './download-validation';
import { mediaType } from './file-utils';

export const mediaLimit = 64 * 1024 * 1024;

async function workerReady() {
  if (!navigator.serviceWorker || !window.isSecureContext) return false;
  await navigator.serviceWorker.register('/media-worker.js', { scope: '/', updateViaCache: 'none' });
  await navigator.serviceWorker.ready;
  for (let i = 0; i < 50; i++) {
    if (navigator.serviceWorker.controller?.scriptURL.endsWith('/media-worker.js')) return true;
    await new Promise((r) => setTimeout(r, 60));
  }
  return false;
}

export async function openStream(path: string, type: string, request: BridgeRequest, signal: AbortSignal) {
  if (
    !(await Promise.race([
      workerReady().catch(() => false),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 5000)),
    ])) ||
    signal.aborted
  )
    return;
  const opened = await request<OpenedDownload & { seek?: boolean }>('file.download.open', {
    path,
    confirmed: true,
    media: true,
  });
  validateDownloadCapability(opened);
  const { downloadId, downloadToken, size } = opened;
  const close = () =>
    request('file.download.close', { downloadId, downloadToken }, { timeoutMs: 4000 }).catch(() => {});
  if (!opened.seek || signal.aborted || !size || mediaType(opened.name) !== type) {
    await close();
    return;
  }
  const url = '/_local-media/' + crypto.randomUUID();
  let tail = Promise.resolve();
  // A single download lease has one reader. Serialize overlapping Safari range probes.
  const cache:{offset:number;bytes:Uint8Array}[]=[];
  const receive = (event: MessageEvent) => {
    if (
      event.source !== navigator.serviceWorker.controller ||
      event.data?.type !== 'anywhere.media' ||
      event.data.key !== url ||
      !event.ports[0]
    )
      return;
    const port = event.ports[0];
    port.onmessage = ({ data: offset }) => {
      tail = tail
        .then(async () => {
          if (signal.aborted || !Number.isSafeInteger(offset) || offset < 0 || offset >= size) throw Error();
          let last=cache.find(item=>offset>=item.offset && offset<item.offset+item.bytes.length);
          if (!last) {
            const chunk = await request<DownloadFileChunk>(
              'file.download.chunk',
              { downloadId, downloadToken, offset },
              { signal, timeoutMs: 24000 },
            );
            last = { offset, bytes: decodeDownloadChunk(chunk, offset, size) };
            cache.unshift(last);
            if(cache.length>3)cache.pop();
          }
          if (signal.aborted) throw Error();
          const bytes = last.bytes.slice(offset - last.offset);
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
  return { url, size, drained: () => drained };
}
