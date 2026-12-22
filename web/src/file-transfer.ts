import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { localFileName, safeDownloadName } from './file-utils';
import { downloadCanContinue, runResumableDownloadRequest, waitForDownloadReady, transferWait, transferWindow } from './download-resume';
import { decodeDownloadChunk, validateDownloadCapability } from './download-validation';
import { DEFAULT_BRIDGE_REQUEST_TIMEOUT_MS, type BridgeRequest } from './bridge-request-manager';
import { environmentShortName } from './execution-environments';
import { t } from './i18n';
import type { FileDownloadState, OpenedDownload, DownloadFileChunk } from './app-types';
import { imageFileFromDownload } from './image-save';

type ScreenWakeLockSentinel = { released: boolean; release(): Promise<void> };
type WakeLockNavigator = Navigator & {
  wakeLock?: { request(type: 'screen'): Promise<ScreenWakeLockSentinel> };
};

type FileTransferOptions = {
  online: boolean;
  request: BridgeRequest;
  environmentIdRef: RefObject<string>;
  selectedRequestRef: RefObject<number>;
  connectorOnlineRef: RefObject<boolean>;
  secureChannelRef: RefObject<Pick<import('./secure-channel-client').BrowserSecureChannel,
    'isReady' | 'preferTransfer' | 'directReady'> | null>;
};

type ReadOptions = {
  signal?: AbortSignal;
  byteLimit?: number;
  onDetails?: (info: { name: string; size: number }) => void;
};

export function useFileTransfer({
  online, request, environmentIdRef, selectedRequestRef, connectorOnlineRef, secureChannelRef,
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
    signal, byteLimit, onDetails,
  }: ReadOptions = {}) => {
    if (signal?.aborted) return;
    if (fileDownloadRef.current) {
      if (destination !== 'download') throw new Error(t('另一文件正在下载，完成后可重试。', 'Another file is downloading. Retry when it finishes.'));
      return;
    }
    const sourceEnvironmentId = environmentIdRef.current;
    const selectionVersion = selectedRequestRef.current;
    const sourceName = environmentShortName(environmentIdRef.current);
    if (destination === 'download' && !window.confirm(t(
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
      path, destination,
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
      opened = await resilientRequest<OpenedDownload>(
        'file.download.open',
        { path, confirmed: true },
      );
      validateDownloadCapability(opened);
      if (onDetails) {
        onDetails({ name: opened.name, size: opened.size });
        return;
      }
      if (byteLimit !== undefined && opened.size > byteLimit) throw Error('file_preview_too_large');
      setFileDownload((current) => ({
        path, destination,
        name: opened!.name,
        size: opened!.size,
        received: 0,
        paused: false,
        protection: current?.protection || 'checking',
      }));
      const parts: BlobPart[] = [];
      let offset = 0;
      const windowed=opened.window===4 && opened.chunkBytes===384*1024;
      const budget=transferWait(opened.size, destination==='download');
      const remaining = budget - (performance.now() - openedAt);
      if(windowed && remaining > 0 && isReady())
        await secureChannelRef.current?.preferTransfer(remaining,abortController.signal);
      let width=windowed ? 4:1;
      let previous=performance.now();
      const pending=new Map<number,Promise<DownloadFileChunk>>();
      while (true) {
        if (fileDownloadCancelRef.current) throw new Error('download_cancelled');
        for(let i=0;i<width;i++){
          const at=offset+i*384*1024;
          if(pending.has(at)||(i && at>=opened.size))continue;
          const part=resilientRequest<DownloadFileChunk>('file.download.chunk', {
            downloadId: opened.downloadId,downloadToken:opened.downloadToken,offset:at,waitForSlot:true,
          },windowed?crypto.randomUUID():undefined);
          void part.catch(()=>{});
          pending.set(at,part);
        }
        const chunk=await pending.get(offset)!;
        pending.delete(offset);
        if (fileDownloadCancelRef.current) throw new Error('download_cancelled');
        const bytes = decodeDownloadChunk(chunk, offset, opened.size);
        const at = performance.now();
        if (windowed && opened.maxWindow === 6) {
          width = transferWindow(width, at - previous, !!secureChannelRef.current?.directReady());
        }
        previous = at;
        // Keep completed chunks outside the JS heap during large mobile transfers.
        parts.push(new Blob([bytes]));
        offset = chunk.nextOffset;
        const transferPaused = !isReady();
        setFileDownload((current) => (current ? {
          ...current,
          name: opened!.name,
          size: opened!.size,
          received: offset,
          paused: transferPaused,
          pauseReason: transferPaused
            ? (document.visibilityState === 'visible' ? 'connection' : 'background')
            : undefined,
        } : current));
        if (chunk.done) break;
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
      if (!(error instanceof Error && error.message === 'download_cancelled')) {
        if (!abortController.signal.aborted && environmentIdRef.current === sourceEnvironmentId
          && selectedRequestRef.current === selectionVersion) throw error;
      }
    } finally {
      abortController.abort();
      signal?.removeEventListener('abort', abortTransfer);
      const ownsDownload = fileDownloadAbortRef.current === abortController;
      if (opened && environmentIdRef.current === sourceEnvironmentId) {
        void request('file.download.close', {
          downloadId: opened.downloadId,
          downloadToken: opened.downloadToken,
        }).catch(() => {});
      }
      if (ownsDownload) {
        fileDownloadRef.current = false;
        fileDownloadCancelRef.current = false;
        fileDownloadAbortRef.current = null;
        setFileDownload(null);
        await releaseDownloadWakeLock();
      }
    }
  }, [acquireDownloadWakeLock, online, releaseDownloadWakeLock, request]);

  const downloadLocalFile = useCallback(async (path: string) => {
    await transferLocalFile(path, 'download');
  }, [transferLocalFile]);
  const readImageOriginal = useCallback((path: string, signal: AbortSignal) =>
    transferLocalFile(path, 'image', { signal }), [transferLocalFile]);
  const readViewerFile = useCallback((path: string, signal: AbortSignal, byteLimit?: number) =>
    transferLocalFile(path, 'viewer', { signal, byteLimit }), [transferLocalFile]);
  const readFileDetails = useCallback(async (path: string, signal: AbortSignal) => {
    let details: { name: string; size: number } | undefined;
    await transferLocalFile(path, 'viewer', { signal, onDetails: value => { details = value; } });
    return details;
  }, [transferLocalFile]);

  const cancelFileDownload = useCallback(() => {
    fileDownloadCancelRef.current = true;
    fileDownloadAbortRef.current?.abort();
  }, []);

  useEffect(() => () => {
    fileDownloadCancelRef.current = true;
    fileDownloadAbortRef.current?.abort();
    void releaseDownloadWakeLock();
  }, [releaseDownloadWakeLock]);
  return { fileDownload, downloadLocalFile, cancelFileDownload, readImageOriginal, readViewerFile, readFileDetails };
}
