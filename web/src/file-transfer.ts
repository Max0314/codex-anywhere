import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { localFileName, safeDownloadName } from './file-utils';
import { makeId } from './browser-compat';
import { downloadCanContinue, runResumableDownloadRequest, waitForDownloadReady, transferWait, transferWindow, transferSlot } from './download-resume';
import { decodeDownloadChunk, validateDownloadCapability } from './download-validation';
import { DEFAULT_BRIDGE_REQUEST_TIMEOUT_MS, type BridgeRequest } from './bridge-request-manager';
import { environmentShortName, type EnvironmentLabels } from './execution-environments';
import { t } from './i18n';
import type { FileDownloadState, OpenedDownload, DownloadFileChunk } from './app-types';
import { imageFileFromDownload } from './image-save';
import type { MediaDownload } from './media-stream';

type ScreenWakeLockSentinel = { released: boolean; release(): Promise<void> };
type WakeLockNavigator = Navigator & {
  wakeLock?: { request(type: 'screen'): Promise<ScreenWakeLockSentinel> };
};

type FileTransferOptions = {
  online: boolean;
  request: BridgeRequest;
  environmentIdRef: RefObject<string>;
  environmentLabelsRef: RefObject<EnvironmentLabels>;
  selectedRequestRef: RefObject<number>;
  connectorOnlineRef: RefObject<boolean>;
  secureChannelRef: RefObject<Pick<import('./secure-channel-client').BrowserSecureChannel,
    'isReady' | 'preferTransfer' | 'directReady' | 'warmTransfer' | 'meter'> | null>;
};

type ReadOptions = {
  video?: import('./network-meter').VideoReading;
  media?: MediaDownload;
  signal?: AbortSignal;
  byteLimit?: number;
  onDetails?: (info: { name: string; size: number }) => void;
};

export function useFileTransfer({
  online, request, environmentIdRef, environmentLabelsRef, selectedRequestRef, connectorOnlineRef, secureChannelRef,
}: FileTransferOptions) {
  const [fileDownload, setFileDownload] = useState<FileDownloadState | null>(null);
  const fileDownloadRef = useRef(false);
  const fileDownloadCancelRef = useRef(false);
  const fileDownloadAbortRef = useRef<AbortController | null>(null);
  const downloadWakeLockRef = useRef<ScreenWakeLockSentinel | null>(null);
  const wakeLockRequestRef = useRef(false);
  const acquireDownloadWakeLock = useCallback(async () => {
    if (!fileDownloadRef.current || document.visibilityState !== 'visible'
      || wakeLockRequestRef.current || (downloadWakeLockRef.current && !downloadWakeLockRef.current.released)) return;
    const wakeLock = (navigator as WakeLockNavigator).wakeLock;
    if (!wakeLock?.request) {
      setFileDownload((current) => (current ? { ...current, protection: 'foreground-only' } : current));
      return;
    }
    const owner = fileDownloadAbortRef.current;
    wakeLockRequestRef.current = true;
    try {
      const sentinel = await wakeLock.request('screen');
      if (!fileDownloadRef.current || fileDownloadAbortRef.current !== owner) {
        await sentinel.release().catch(() => {});
        return;
      }
      downloadWakeLockRef.current = sentinel;
      setFileDownload((current) => (current ? { ...current, protection: 'screen-awake' } : current));
    } catch {
      if (fileDownloadAbortRef.current === owner) setFileDownload((current) => (current ? { ...current, protection: 'foreground-only' } : current));
    } finally { wakeLockRequestRef.current = false; }
  }, []);

  const releaseDownloadWakeLock = useCallback(async () => {
    const sentinel = downloadWakeLockRef.current;
    downloadWakeLockRef.current = null;
    if (sentinel && !sentinel.released) await sentinel.release().catch(() => {});
  }, []);

  useEffect(() => {
    if (!fileDownloadRef.current) return;
    const paused = !downloadCanContinue({
      visible: document.visibilityState === 'visible',
      online,
      channelReady: Boolean(secureChannelRef.current?.isReady()),
    });
    setFileDownload((current) => (current ? {
      ...current,
      paused,
      pauseReason: paused
        ? (document.visibilityState === 'visible' ? 'connection' : 'background')
        : undefined,
    } : current));
  }, [online]);

  useEffect(() => {
    const syncDownloadVisibility = () => {
      if (!fileDownloadRef.current) return;
      if (document.visibilityState === 'visible') {
        void acquireDownloadWakeLock();
        return;
      }
      setFileDownload((current) => (current ? {
        ...current, paused: true, pauseReason: 'background',
      } : current));
    };
    document.addEventListener('visibilitychange', syncDownloadVisibility);
    return () => document.removeEventListener('visibilitychange', syncDownloadVisibility);
  }, [acquireDownloadWakeLock]);

  const transferLocalFile = useCallback(async (path: string, destination: FileDownloadState['destination'], {
    signal, byteLimit, onDetails, media, video,
  }: ReadOptions = {}) => {
    if (signal?.aborted) return;
    if (fileDownloadRef.current) {
      if (destination !== 'download') throw new Error(t('另一文件正在下载，完成后可重试。', 'Another file is downloading. Retry when it finishes.'));
      return;
    }
    const sourceEnvironmentId = environmentIdRef.current;
    const selectionVersion = selectedRequestRef.current;
    const sourceName = environmentShortName(sourceEnvironmentId, environmentLabelsRef.current);
    if (destination === 'download' && !media && !window.confirm(t(
      `从${sourceName}下载 ${localFileName(path)}？`, `Download ${localFileName(path)} from ${sourceName}?`,
    ))) return;
    fileDownloadRef.current = true;
    fileDownloadCancelRef.current = false;
    const abortController = new AbortController();
    fileDownloadAbortRef.current = abortController;
    const abortTransfer = () => abortController.abort();
    signal?.addEventListener('abort', abortTransfer, { once: true });
    const initiallyPaused = !downloadCanContinue({
      visible: document.visibilityState === 'visible',
      online,
      channelReady: Boolean(secureChannelRef.current?.isReady()),
    });
    setFileDownload({
      path, destination, media: !!media,
      name: localFileName(path),
      size: 0,
      received: 0,
      paused: initiallyPaused,
      pauseReason: initiallyPaused
        ? (document.visibilityState === 'visible' ? 'connection' : 'background')
        : undefined,
      protection: 'checking',
    });
    if (!onDetails) void acquireDownloadWakeLock();
    let opened: OpenedDownload | null = null;
    let shared: ReturnType<MediaDownload['begin']> | undefined;
    let ready: File | undefined;
    let failed = false;
    try {
      const isReady = () => downloadCanContinue({
        visible: document.visibilityState === 'visible',
        online: connectorOnlineRef.current
          && environmentIdRef.current === sourceEnvironmentId
          && selectedRequestRef.current === selectionVersion,
        channelReady: Boolean(secureChannelRef.current?.isReady()),
      });
      const pauseDownload = () => setFileDownload((current) => (current ? {
        ...current,
        paused: true,
        pauseReason: document.visibilityState === 'visible' ? 'connection' : 'background',
      } : current));
      const resumeDownload = () => setFileDownload((current) => (current ? {
        ...current, paused: false, pauseReason: undefined,
      } : current));
      const resilientRequest = async <T,>(action: string, payload: Record<string, unknown>,requestId?:string) => (
        runResumableDownloadRequest<T>({
          signal: abortController.signal,
          isReady,
          onPause: pauseDownload,
          onResume: resumeDownload,
          request: () => request<T>(action, payload, {
            requestId,
            timeoutMs: DEFAULT_BRIDGE_REQUEST_TIMEOUT_MS,
            signal: abortController.signal,
          }),
        })
      );
      const openedAt = performance.now();
      const saving = destination === 'download' || (destination === 'viewer' && byteLimit === undefined);
      if (saving) secureChannelRef.current?.warmTransfer();
      if (media) shared = media.begin();
      opened = media?.opened ?? await resilientRequest<OpenedDownload>(
        'file.download.open',
        { path, confirmed: true, transferSlot: transferSlot() },
      );
      validateDownloadCapability(opened);
      video?.bind(opened.downloadId);
      if (onDetails) {
        onDetails({ name: opened.name, size: opened.size });
        return;
      }
      if (byteLimit !== undefined && opened.size > byteLimit) throw Error('file_preview_too_large');
      setFileDownload((current) => ({
        path, destination, media: !!media,
        name: opened!.name,
        size: opened!.size,
        received: 0,
        paused: false,
        protection: current?.protection || 'checking',
      }));
      const parts: BlobPart[] = [];
      let offset = 0;
      const windowed=opened.window===4 && opened.chunkBytes===384*1024;
      const reused = shared?.available() ?? 0;
      const budget=transferWait(opened.size - reused, saving);
      const remaining = budget - (performance.now() - openedAt);
      if(windowed && remaining > 0 && isReady())
        await secureChannelRef.current?.preferTransfer(remaining,abortController.signal);
      let width=windowed ? 4:1;
      let previous=performance.now();
      let sampleAt = previous, sampleBytes = reused, speed = 0, painted = 0;
      const size = opened.size;
      const pending=new Map<number,Promise<Blob>>();
      while (true) {
        if (fileDownloadCancelRef.current || abortController.signal.aborted) throw new Error('download_cancelled');
        if (shared && !isReady()) {
          await waitForDownloadReady({ signal: abortController.signal, isReady, onPause: pauseDownload });
          resumeDownload();
          sampleAt = performance.now();
          sampleBytes = Math.max(offset, shared.available());
          speed = 0;
        }
        // Reserve room for seeks while playback and saving share a reader.
        const limit = shared?.playing() ? Math.min(width, 3) : width;
        for(let i=0;i<limit;i++){
          const at=offset+i*384*1024;
          if(pending.has(at)||(i && at>=opened.size))continue;
          const part=shared ? shared.chunk(at) : resilientRequest<DownloadFileChunk>('file.download.chunk', {
            downloadId: opened.downloadId,downloadToken:opened.downloadToken,offset:at,waitForSlot:true,
          },windowed?makeId():undefined).then(chunk => new Blob([decodeDownloadChunk(chunk,at,size)]));
          void part.catch(()=>{});
          pending.set(at,part);
        }
        const next = pending.get(offset)!;
        const part = shared ? await waitForSharedChunk(next, abortController.signal) : await next;
        pending.delete(offset);
        if (fileDownloadCancelRef.current || abortController.signal.aborted) throw new Error('download_cancelled');
        const at = performance.now();
        if (windowed && opened.maxWindow === 6) {
          width = transferWindow(width, at - previous, !!secureChannelRef.current?.directReady());
        }
        previous = at;
        // Keep completed chunks outside the JS heap during large mobile transfers.
        parts.push(part);
        offset += part.size;
        const received = Math.max(offset, shared?.available() ?? 0);
        if (at - sampleAt >= 600) {
          const currentSpeed = (received - sampleBytes) * 1000 / (at - sampleAt);
          speed = Math.round(speed ? speed * 0.6 + currentSpeed * 0.4 : currentSpeed);
          sampleBytes = received;
          sampleAt = at;
        }
        if (offset !== size && at - painted < 200) continue;
        painted = at;
        const transferPaused = !isReady();
        setFileDownload((current) => (current ? {
          ...current,
          name: opened!.name,
          size: opened!.size,
          received,
          speed,
          paused: transferPaused,
          pauseReason: transferPaused
            ? (document.visibilityState === 'visible' ? 'connection' : 'background')
            : undefined,
        } : current));
        if (offset === size) break;
      }
      await waitForDownloadReady({
        signal: abortController.signal,
        isReady: () => document.visibilityState === 'visible'
          && environmentIdRef.current === sourceEnvironmentId
          && selectedRequestRef.current === selectionVersion,
        onPause: pauseDownload,
      });
      if (fileDownloadCancelRef.current
        || environmentIdRef.current !== sourceEnvironmentId
        || selectedRequestRef.current !== selectionVersion) {
        throw new Error('download_cancelled');
      }
      resumeDownload();
      const original = new Blob(parts, { type: 'application/octet-stream' });
      if (media) {
        ready = new File([original], safeDownloadName(opened.name), { type: original.type });
        if (opened.size > reused) secureChannelRef.current?.meter.saved(opened.size - reused, performance.now() - openedAt);
        return ready;
      }
      if (destination === 'image') {
        let image: File;
        try {
          image = await imageFileFromDownload(original, opened.name);
        } catch (error) {
          if (!(error instanceof Error) || error.message !== 'image_save_format_not_supported') throw error;
          image = new File([original], safeDownloadName(opened.name), { type: original.type });
        }
        if (abortController.signal.aborted || environmentIdRef.current !== sourceEnvironmentId
          || selectedRequestRef.current !== selectionVersion) throw new Error('download_cancelled');
        return image;
      }
      if (destination === 'viewer') return new File([original], safeDownloadName(opened.name), { type: original.type });
      const url = URL.createObjectURL(original);
      const link = document.createElement('a');
      link.href = url;
      link.download = safeDownloadName(opened.name);
      link.style.display = 'none';
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (error) {
      if (media && !abortController.signal.aborted) {
        failed = true;
        return;
      }
      if (!(error instanceof Error && error.message === 'download_cancelled')) {
        if (!abortController.signal.aborted && environmentIdRef.current === sourceEnvironmentId
          && selectedRequestRef.current === selectionVersion) throw error;
      }
    } finally {
      const cancelled = abortController.signal.aborted || fileDownloadCancelRef.current;
      abortController.abort();
      signal?.removeEventListener('abort', abortTransfer);
      const ownsDownload = fileDownloadAbortRef.current === abortController;
      shared?.finish(ready);
      if (!media && opened && environmentIdRef.current === sourceEnvironmentId) {
        void request('file.download.close', {
          downloadId: opened.downloadId,
          downloadToken: opened.downloadToken,
        }).catch(() => {});
      }
      if (ownsDownload) {
        fileDownloadRef.current = false;
        fileDownloadCancelRef.current = false;
        fileDownloadAbortRef.current = null;
        const keep = (ready || failed) && environmentIdRef.current === sourceEnvironmentId &&
          selectedRequestRef.current === selectionVersion && !cancelled;
        setFileDownload(current => keep && current ? { ...current, ready, paused: false,
          failed: failed ? t('下载中断，请重试。','Download interrupted. Try again.') : undefined } : null);
        await releaseDownloadWakeLock();
      }
    }
  }, [acquireDownloadWakeLock, online, releaseDownloadWakeLock, request]);

  const downloadLocalFile = useCallback(async (path: string) => {
    await transferLocalFile(path, 'download');
  }, [transferLocalFile]);
  const saveMedia = useCallback((media: MediaDownload) =>
    transferLocalFile(media.path, 'download', { media }), [transferLocalFile]);
  const readImageOriginal = useCallback((path: string, signal: AbortSignal) =>
    transferLocalFile(path, 'image', { signal }), [transferLocalFile]);
  const readViewerFile = useCallback((path: string, signal: AbortSignal, byteLimit?: number, video?: ReadOptions['video']) =>
    transferLocalFile(path, 'viewer', { signal, byteLimit, video }), [transferLocalFile]);
  const readFileDetails = useCallback(async (path: string, signal: AbortSignal) => {
    let details: { name: string; size: number } | undefined;
    await transferLocalFile(path, 'viewer', { signal, onDetails: value => { details = value; } });
    return details;
  }, [transferLocalFile]);

  const cancelFileDownload = useCallback(() => {
    fileDownloadCancelRef.current = true;
    fileDownloadAbortRef.current?.abort();
    setFileDownload(null);
  }, []);

  useEffect(() => () => {
    fileDownloadCancelRef.current = true;
    fileDownloadAbortRef.current?.abort();
    void releaseDownloadWakeLock();
  }, [releaseDownloadWakeLock]);
  return { fileDownload, downloadLocalFile, cancelFileDownload, readImageOriginal, readViewerFile, readFileDetails, saveMedia };
}

// Only stop the save consumer. The player may be waiting for the same bytes.
function waitForSharedChunk(chunk: Promise<Blob>, signal: AbortSignal) {
  return new Promise<Blob>((resolve, reject) => {
    const cancel = () => reject(Error('download_cancelled'));
    if (signal.aborted) return cancel();
    signal.addEventListener('abort', cancel, { once: true });
    void chunk.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel));
  });
}
