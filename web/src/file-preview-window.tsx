import { ChunkBoundary } from './chunk-boundary';
import type { VideoReading } from './network-meter';
import {
  createContext,
  lazy,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import type { FileDownloadState } from './app-types';
import { friendlyError } from './app-utils';
import { formatBytes } from './image-utils';
import { t } from './i18n';
import { mediaLimit, openStream, playbackRoutes, preferInlineVideo, type PlaybackRoute, type MediaDownload } from './media-stream';
import { InlineVideoControls, toggleVideo } from './inline-video-controls';
import { DownloadIndicator, downloadRate } from './ui-components';
import { mediaType, wordFileType, presentationFileType, PRESENTATION_LIMIT } from './file-utils';
import { MediaIcon } from './media-icon';
import type { BridgeRequest } from './bridge-request-manager';

const WordPreview = lazy(() => import('./word-preview').then(module => ({ default: module.WordPreview })));
const WORD_LIMIT = 12 * 1024 * 1024;
const PresentationPreview = lazy(() => import('./presentation-preview'));
const PdfPreview = lazy(() => import('./pdf-preview').then((module) => ({ default: module.PdfPreview })));
const PDF_PREVIEW_BYTES = 24 * 1024 * 1024;
type FileInfo = { name: string; size: number };
type Intent = 'preview' | 'details' | 'download';

export const AttachmentAccess = createContext<{
  saveMedia?: (media: MediaDownload) => Promise<File | undefined>;
  channel?:import('./secure-channel-client').BrowserSecureChannel|null;
  localAssets?: boolean;
  cite?: (path: string) => void;
  request?: BridgeRequest;
  scope: string;
  progress: FileDownloadState | null;
  readFile: (path: string, signal: AbortSignal, limit?: number, video?: VideoReading) => Promise<File | undefined>;
  readDetails: (path: string, signal: AbortSignal) => Promise<FileInfo | undefined>;
  cancel: () => void;
} | null>(null);

export function DownloadFileIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 3v12m-4-4 4 4 4-4M5 17v4h14v-4" />
    </svg>
  );
}

export function FilePreviewWindow({
  path,
  name,
  kind,
  fileType,
  onClose,
  onBack,
  onDownload,
  html,
  loading,
  children,
}: {
  path: string;
  name: string;
  kind: 'pdf' | 'file' | 'content';
  fileType?: string;
  onClose: () => void;
  onBack?: () => void;
  onDownload?: () => void;
  html?: boolean;
  loading?: boolean;
  children?: ReactNode;
}) {
  const access = useContext(AttachmentAccess);
  const accessRef = useRef(access);
  accessRef.current = access;
  const scope = useRef(access?.scope);
  const dialog = useRef<HTMLDialogElement>(null);
  const transfer = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState<Intent>();
  const [failure, setFailure] = useState<{ intent: Intent; message: string; canRetry: boolean }>();
  const [notice, setNotice] = useState('');
  const [file, setFile] = useState<File>();
  const [fileUrl, setFileUrl] = useState('');
  const [info, setInfo] = useState<FileInfo>();
  const [showPdf, setShowPdf] = useState(false);
  const mime = mediaType(path);
  const word = kind === 'file' ? wordFileType(path) : undefined;
  const wordPreview = word && word !== 'application/msword';
  const presentation = kind === 'file' ? presentationFileType(path) : undefined;
  const showSlides = presentation && file && file.size <= PRESENTATION_LIMIT && presentationFileType(file.name) === presentation;
  const gif = mime === 'image/gif';
  const [stream, setStream] = useState('');
  const routes = useRef<PlaybackRoute[]>([]);
  const recentData = useRef<() => boolean>(() => false);
  const [buffering, setBuffering] = useState(false);
  const [segmented, setSegmented] = useState(false);
  const streaming = useRef<AbortController | null>(null);
  const shared = useRef<MediaDownload | undefined>(undefined);
  const download = access?.progress?.media && access.progress.path === path ? access.progress : null;
  const hasRequest = useRef<()=>boolean>(()=>false);
  const started = useRef(0);
  const reading = useRef<VideoReading | undefined>(undefined);
  const lastWait = useRef(0);
  const releaseStream = useRef<(() => Promise<unknown> | undefined) | undefined>(undefined);
  const resume = useRef<{ time: number; playing: boolean } | null>(null);
  const [decodeFailed, setDecodeFailed] = useState(false);
  const [immersive, setImmersive] = useState(false);
  const [rate, setRate] = useState(1);
  const player = useRef<HTMLMediaElement | null>(null);
  const active = scope.current === access?.scope;
  useEffect(() => {
    if (active && reading.current) access?.channel?.meter.resumeVideo(reading.current);
  }, [active, access?.channel]);

  const read = useCallback(
    async (intent: Intent, advance = false) => {
      const source = accessRef.current;
      if (!source || transfer.current || source.scope !== scope.current) return;
      const saving = source.progress;
      if (saving?.destination === 'download' && !saving.failed) {
        if (saving.path === path && saving.ready) {
          setFile(saving.ready);
          setInfo({ name: saving.name, size: saving.size });
        } else if (!saving.ready && saving.path !== path) {
          setFailure({ intent, canRetry: true, message: t('另一文件正在下载，请稍后重试。', 'Another download is active. Try again later.') });
        }
        if (!saving.ready || saving.path === path) return;
      }
      const controller = new AbortController();
      transfer.current = controller;
      setBusy(intent);
      setBuffering(false);
      if (!advance) routes.current = mime && !gif ? playbackRoutes(mime, navigator.userAgent) : [];
      setFailure(undefined);
      setNotice('');
      const current = player.current;
      if (current && current.readyState && !current.ended && Number.isFinite(current.currentTime)) {
        resume.current = { time: current.currentTime, playing: !current.paused };
        current.pause();
      }
      streaming.current?.abort();
      streaming.current = null;
      shared.current = undefined;
      setStream('');
      setDecodeFailed(false);
      if (!advance && intent === 'preview' && mime?.startsWith('video/')) {
        reading.current?.end();
        reading.current = source.channel?.meter.beginVideo();
        started.current = performance.now();
        lastWait.current = 0;
      }
      try {
        // One download per device. Drain the current range reader before
        // asking the Connector for a new capability.
        if (releaseStream.current) {
          await releaseStream.current();
          if (controller.signal.aborted) return;
          releaseStream.current = undefined;
        }
        if (intent === 'details') {
          const details = await source.readDetails(path, controller.signal);
          if (!details) return;
          if (!controller.signal.aborted) setInfo(details);
        } else {
          if (intent === 'preview' && mime && !gif && source.request) {
            source.channel?.warmTransfer();
            if (!advance || !started.current) started.current = performance.now();
            while (routes.current.length) {
              const route = routes.current.shift()!;
              reading.current?.route(route);
              const opened = await openStream(path, mime, source.request, controller.signal, () => player.current,
                route, source.channel, reading.current);
              if (controller.signal.aborted) return;
              if (!opened) continue;
              recentData.current = opened.recentData;
              streaming.current = controller;
              shared.current = opened.download;
              releaseStream.current = opened.drained;
              hasRequest.current = opened.hasRequest;
              setInfo({ name, size: opened.size });
              setSegmented(opened.segmented);
              setStream(opened.url);
              return;
            }
          }
          if (intent === 'preview' && mime && !gif) {
            if (mime.startsWith('video/')) source.channel?.meter.pathEvent('video-buffer');
            reading.current?.route('buffer');
            setBuffering(true);
          }
          const original = await source.readFile(
            path,
            controller.signal,
            intent === 'preview' ? (presentation ? PRESENTATION_LIMIT : word ? WORD_LIMIT :
              mime ? (gif ? 24 * 1024 * 1024 : mediaLimit) : PDF_PREVIEW_BYTES) : undefined,
            intent === 'preview' ? reading.current : undefined,
          );
          if (controller.signal.aborted) return;
          if (!original) throw Error(t('读取已中断，请重试。', 'The read was interrupted. Retry.'));
          // Give the system share sheet the matching document type without changing the bytes.
          const office = word || presentation;
          setFile(office && (wordFileType(original.name) || presentationFileType(original.name)) === office
            ? new File([original], original.name, {type: office}) : original);
          setInfo({ name: original.name, size: original.size });
          if (intent === 'preview' && kind === 'pdf') setShowPdf(true);
          if (intent === 'download')
            setNotice(
              t('原文件已就绪，点右上角的下载按钮保存。', 'Ready. Use the download button above to save.'),
            );
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        const exceedsPreviewLimit = error instanceof Error && error.message === 'file_preview_too_large';
        if (intent === 'preview') reading.current?.issue(exceedsPreviewLimit ? 'limit' : 'transfer', true);
        setFailure({
          intent,
          canRetry: !exceedsPreviewLimit,
          message: exceedsPreviewLimit
            ? presentation ? t('演示文稿超过 48 MiB，请下载原文件。','Presentation exceeds 48 MiB. Download the original.')
              : word ? t('文档超过 12 MiB，请下载原文件。','Document exceeds 12 MiB. Download the original.')
              : mime
              ? t(
                  '此浏览器无法分段播放，请换浏览器或下载原文件。',
                  'Streaming unavailable. Try a different browser or download the original.',
                )
              : t('此 PDF 超过 24 MiB，请下载后打开。', 'This PDF exceeds 24 MiB. Download it to open it.')
            : friendlyError(error),
        });
      } finally {
        if (transfer.current === controller) {
          transfer.current = null;
          setBusy(undefined);
        }
      }
    },
    [path, mime, gif, name, word, presentation, kind],
  );
  useEffect(() => {
    if (!active) return;
    if (dialog.current?.showModal) {
      dialog.current.showModal();
      dialog.current.focus({ preventScroll: true });
    } else dialog.current?.setAttribute('open', '');
    let closed = false;
    queueMicrotask(() => {
      if (closed) return;
      if (kind === 'pdf' || mime || word || presentation) void read('preview');
      else if (kind === 'file') void read('details');
    });
    return () => {
      closed = true;
      reading.current?.end();
      reading.current = undefined;
      streaming.current?.abort();
      transfer.current?.abort();
      transfer.current = null;
    };
  }, [active, kind, read, mime, word, presentation]);
  useEffect(() => {
    if (!file) return;
    const url = URL.createObjectURL(mime ? file.slice(0, file.size, mime) : file);
    setFileUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file, mime]);

  const canAdvance = !!stream && (routes.current.length > 0 || (!!info && info.size <= mediaLimit));
  const isVideo = !!mime?.startsWith('video/');
  const inline = isVideo && !!stream && preferInlineVideo(navigator.userAgent);
  const focusVideo = isVideo && immersive && !decodeFailed && !busy && !!(stream || (file && fileUrl));
  useEffect(() => {
    if (!active || !download?.ready || file === download.ready || (stream && !decodeFailed)) return;
    setFile(download.ready);
    setInfo({name: download.name, size: download.size});
    setStream('');
    setDecodeFailed(false);
  }, [active, stream, decodeFailed, download?.ready, file]);

  // Some system players take over the element without raising an error.
  // Do not discard a real stream while bytes are still arriving.
  useEffect(() => {
    if (!active || !stream || decodeFailed) return;
    let timer: ReturnType<typeof setTimeout>;
    const check = () => {
      clearTimeout(timer);
      const video = player.current;
      if (document.visibilityState === 'hidden' || !video || video.readyState >= 2) return;
      const probe = !hasRequest.current() && routes.current.length > 0;
      timer = setTimeout(() => {
        if (document.visibilityState === 'hidden' || player.current !== video || video.readyState >= 2 ||
            streaming.current?.signal.aborted || transfer.current) return;
        if (recentData.current() || (probe && hasRequest.current())) return check();
        // A native player may defer loading until the first tap.
        if (video.paused && video.networkState === 1 && !(inline && probe)) return;
        video.dispatchEvent(new CustomEvent('error', { detail: hasRequest.current() ? 'timeout' : 'unread' }));
      }, probe ? 4000 : 12000);
    };
    const node = player.current;
    check();
    node?.addEventListener('play', check);
    node?.addEventListener('waiting', check);
    document.addEventListener('visibilitychange', check);
    return () => {
      clearTimeout(timer);
      node?.removeEventListener('play', check);
      node?.removeEventListener('waiting', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, [active, stream, inline, decodeFailed]);

  function cancel() {
    if (transfer.current) {
      transfer.current.abort();
      transfer.current = null;
      setBusy(undefined);
      setNotice(t('已取消读取，可以重新开始。', 'Reading was cancelled. You can try again.'));
    } else {
      access?.cancel();
    }
  }

  if (!active) return null;
  const progress =
    access?.progress?.path === path && access.progress.destination === 'viewer' ? access.progress : null;
  const percent = progress?.size ? Math.min(100, Math.floor((progress.received / progress.size) * 100)) : null;
  let shareable = false;
  try { shareable = Boolean((word || presentation) && file && typeof navigator.share === 'function' && navigator.canShare?.({files:[file]})); }
  catch { /* Direct download remains available. */ }
  const title = info?.name || name;
  // A user-requested download is already local. Play that exact file even
  // when its size is above the automatic buffering threshold.
  const src = stream || (file ? fileUrl : '');
  const mediaProps = {
    controls: !inline,
    disableRemotePlayback: inline || (!!stream && segmented),
    preload: stream && (inline || segmented) ? 'auto' : 'metadata',
    src,
    onLoadedData: () => {
      if (started.current && mime?.startsWith('video/')) {
        reading.current?.frame(performance.now()-started.current);
        access?.channel?.meter.video('frame',performance.now()-started.current);
        started.current=0;
      }
    },
    onWaiting: () => {
      const node=player.current;
      if(mime?.startsWith('video/') && node && !node.paused && !node.seeking && node.currentTime>0 &&
         performance.now()-lastWait.current>1000){
        lastWait.current=performance.now();
        reading.current?.stall();
        access?.channel?.meter.video('stall',0);
      }
    },
    onError: (event: { currentTarget: HTMLMediaElement; nativeEvent: Event }) => {
      if (player.current !== event.currentTarget || transfer.current) return;
      const reason = event.nativeEvent instanceof CustomEvent ? event.nativeEvent.detail :
        stream && !hasRequest.current() ? 'unread' : event.currentTarget.error?.code === 2 ? 'transfer' : 'decode';
      reading.current?.issue(reason, !(stream && (canAdvance || (download && !download.failed))));
      if (stream && isVideo) access?.channel?.meter.pathEvent(segmented ? 'mse-failed' : hasRequest.current() ? 'range-failed' : 'range-unread');
      if (download && !download.failed && stream) {
        const node = event.currentTarget;
        if (Number.isFinite(node.currentTime) && node.currentTime > 0)
          resume.current = { time: node.currentTime, playing: !node.paused };
        reading.current?.route('buffer');
        started.current ||= performance.now();
        streaming.current?.abort();
        shared.current = undefined;
        setStream('');
        setImmersive(false);
      } else if (canAdvance && streaming.current && !streaming.current.signal.aborted) {
        void read('preview', true);
      } else {
        if (isVideo) {
          access?.channel?.meter.pathEvent('video-error');
          access?.channel?.meter.video('error',0);
        }
        streaming.current?.abort();
        setImmersive(false);
        setDecodeFailed(true);
      }
    },
    onLoadedMetadata: () => {
      const node = player.current;
      if (!node) return;
      node.playbackRate = rate;
      const saved = resume.current;
      if (saved) {
        resume.current = null;
        if (Number.isFinite(node.duration)) node.currentTime = Math.max(0, Math.min(saved.time, node.duration));
        if (saved.playing)
          void node.play().catch(() => {
            /* user gesture required */
          });
      }
    },
  };
  const size = info ? (info.size < 1024 ? info.size + ' B' : formatBytes(info.size)) : '';
  return createPortal(
    <dialog
      className={`markdown-lightbox attachment-viewer${mime ? ' media-viewer' : ''}${isVideo ? ' video-viewer' : ''}${((html || showSlides) && immersive) || focusVideo ? ' immersive' : ''}`}
      data-presentation={presentation ? true : undefined}
      ref={dialog}
      role="dialog"
      aria-label={t('文件预览', 'File preview')}
      onCancel={(event) => {
        event.preventDefault();
        if (focusVideo || (showSlides && immersive)) setImmersive(false);
        else onClose();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') event.stopPropagation();
      }}
    >
      <header>
        <div className="attachment-viewer-title">
          {presentation && <svg className="deck-file-icon" viewBox="0 0 32 32" aria-hidden="true">
            <rect width="32" height="32" rx="8" fill="#d6502a" />
            <path d="M6 7.5h20M8 8v12h16V8m-8 12v3m-4 2 4-2 4 2m-9-9 3-3 3 2 4-4"
              fill="none" stroke="white" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" />
          </svg>}
          <strong title={title}>{title}</strong>
          {(fileType || size) && <small>{[presentation ? fileType?.split(' · ').at(-1) : fileType, size].filter(Boolean).join(' · ')}</small>}
        </div>
        <div className="markdown-lightbox-actions">
          {access?.cite && (
            <button
              className="cite-media"
              aria-label={t('引用', 'Use')}
              type="button"
              onClick={() => {
                access.cite?.(path);
                onClose();
              }}
            >
              <MediaIcon kind="cite" />
              {presentation ? <span>{t('引用', 'Use')}</span> : t('引用', 'Use')}
            </button>
          )}
          {onBack && (
            <button type="button" onClick={onBack}>
              {t('返回', 'Back')}
            </button>
          )}
          {shareable && file && <button type="button" aria-label={t('分享','Share')} onClick={() => {
            void navigator.share({files:[file]}).catch(error => {
              if (error?.name !== 'AbortError') setNotice(t('系统分享不可用，请点保存文件。','Sharing unavailable. Use Save file.'));
            });
          }}>{presentation ? <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 15V3M7 8l5-5 5 5M6 11H4v10h16V11h-2" />
          </svg> : t('分享','Share')}</button>}
          {file && fileUrl ? (
            <a
              href={fileUrl}
              download={file.name}
              onClick={() => setNotice('')}
              aria-label={t('保存文件', 'Save file')}
              className="save-media ready"
            >
              <DownloadFileIcon />
              <span>{t('保存文件', 'Save file')}</span>
            </a>
          ) : (
            <button
              type="button"
              aria-label={t('下载原文件', 'Download original')}
              className="save-media"
              disabled={Boolean(busy || progress || (download && !download.failed) || (!access && !onDownload))}
              onClick={() => {
                if (shared.current && stream && !decodeFailed && access?.saveMedia) {
                  void access.saveMedia(shared.current);
                } else if (access) void read('download');
                else onDownload?.();
              }}
            >
              <DownloadFileIcon />
              <span>{t('下载原文件', 'Download original')}</span>
            </button>
          )}
          <button
            type="button"
            className="close-media"
            onClick={onClose}
            aria-label={t('关闭预览', 'Close preview')}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="m6 6 12 12M18 6 6 18" />
            </svg>
          </button>
        </div>
      </header>
      <main className={html ? 'html-preview-container' : showSlides ? 'deck-preview-container' : undefined} aria-busy={Boolean(loading || busy)}>
        {kind === 'content' && children}
        {kind === 'pdf' && showPdf && file && (
          <ChunkBoundary fallback={<div className="markdown-preview-state">{t('正在打开 PDF…', 'Opening PDF…')}</div>}>
            <PdfPreview key={file.name} file={file} />
          </ChunkBoundary>
        )}
        {kind === 'pdf' && !showPdf && !busy && !failure && (
          <div className="attachment-file-card">
            <button type="button" onClick={() => (file ? setShowPdf(true) : void read('preview'))}>
              {t('预览 PDF', 'Preview PDF')}
            </button>
          </div>
        )}
        {mime && (
          <section className={`media-stage${src && !decodeFailed ? isVideo ? ' has-video' : gif ? ' has-image' : ' has-audio' : ''}`}>
            {busy && !src && (
              <div className="media-loading" role="status">
                <MediaIcon kind={gif ? 'image' : mime.startsWith('video') ? 'video' : 'audio'} />
                {busy === 'download'
                  ? t('正在下载原文件…', 'Downloading the original…')
                  : buffering ? t('正在缓冲原文件，完成后即可播放。','Buffering the original for playback.')
                  : t('正在载入…', 'Loading…')}
              </div>
            )}
            {mime.startsWith('audio') && src && !decodeFailed && (
              <div className="media-audio-title">
                <MediaIcon kind="audio" />
                <strong>{title}</strong>
              </div>
            )}
            {src &&
              !decodeFailed &&
              (gif ? (
                <img src={src} alt={title} onError={() => setDecodeFailed(true)} />
              ) : mime.startsWith('video') ? (
                <video
                  key={src}
                  playsInline
                  onClick={inline ? event => toggleVideo(event.currentTarget) : undefined}
                  ref={(node) => {
                    player.current = node;
                  }}
                  {...mediaProps}
                />
              ) : (
                <audio
                  key={src}
                  ref={(node) => {
                    player.current = node;
                  }}
                  {...mediaProps}
                />
              ))}
            {decodeFailed && (
              <p>
                {t(
                  '当前设备无法播放或连接已中断，可重试或保存原文件。',
                  'Playback unsupported or interrupted. Retry or save the original.',
                )}
              </p>
            )}
            {!src && download && !download.ready && !download.failed &&
              <p>{t('下载完成后可直接播放。','Playback will be available after download.')}</p>}
            {!busy && (!download || download.failed) && (!failure || failure.intent === 'download') && (!src || decodeFailed) && (
              <button
                type="button"
                onClick={() => {
                  setFile(undefined);
                  setFileUrl('');
                  void read('preview');
                }}
              >
                {isVideo ? t('重试播放', 'Retry playback') : t('重新预览', 'Retry preview')}
              </button>
            )}
          </section>
        )}
        {inline && !decodeFailed && <InlineVideoControls key={src} player={player} />}
        {src && mime && !decodeFailed && !gif && (
          <div className="media-controls">
            {!focusVideo && <label className="media-rate">
              <span>{t('倍速', 'Speed')}</span>
              <strong>{rate}×</strong>
              <MediaIcon kind="chevron" />
              <select aria-label={t('播放速度','Playback speed')} value={rate} onChange={event => {
                const next = Number(event.target.value);
                setRate(next);
                if (player.current) player.current.playbackRate = next;
              }}>
                {[0.5, 0.75, 1, 1.25, 1.5, 2].map(r => <option key={r} value={r}>{r}×</option>)}
              </select>
            </label>}
            {isVideo && <button type="button" className="media-focus"
              aria-pressed={focusVideo} onClick={() => setImmersive(value => !value)}>
              <MediaIcon kind={focusVideo ? 'shrink' : 'expand'} />
              {focusVideo ? t('退出沉浸', 'Exit focus') : t('沉浸','Focus')}
            </button>}
          </div>
        )}
        {wordPreview && file && file.size <= WORD_LIMIT && (
          <ChunkBoundary fallback={<div className="markdown-preview-state">{t('正在打开文档…','Opening document…')}</div>}>
            <WordPreview file={file} />
          </ChunkBoundary>
        )}
        {showSlides && file && (
          <ChunkBoundary fallback={<div className="markdown-preview-state">{t('正在打开演示文稿…','Opening presentation…')}</div>}>
            <PresentationPreview file={file} focus={immersive} setFocus={setImmersive} />
          </ChunkBoundary>
        )}
        {kind === 'file' && !mime && !showSlides && !(wordPreview && file && file.size <= WORD_LIMIT) && !busy && (
          <div className="attachment-file-card">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M6 3h8l4 4v14H6zm8 0v5h5M9 13h6m-6 4h6" />
            </svg>
            <h2>{title}</h2>
            {presentation && !file && !failure && <button type="button" onClick={() => void read('preview')}>
              {t('预览演示文稿','Preview presentation')}
            </button>}
            <p>
              {word && shareable ? t('点「分享」选择 Word 或存储到“文件”。','Share to Word or Save to Files.') : t(
                '下载后可在手机或电脑上选择应用打开。',
                'Download this file to open it with an app on your device.',
              )}
            </p>
          </div>
        )}
      </main>
      {html && (
        <button type="button" className="focus-toggle" onClick={() => setImmersive(!immersive)}>
          {immersive ? t('退出沉浸', 'Exit') : t('沉浸', 'Focus')}
        </button>
      )}
      {(busy || progress || failure || notice || (download && !focusVideo)) && (
        <footer className="attachment-viewer-status">
          {download && <DownloadIndicator download={download} onCancel={() => access?.cancel()} />}
          {(busy || progress) && (
            <div className="attachment-transfer-status" role="status">
              <span>
                {progress?.paused
                  ? t('已暂停，恢复连接后继续。', 'Paused. Resumes after reconnecting.')
                  : busy === 'details'
                    ? t('正在读取文件信息…', 'Reading file information…')
                    : (busy === 'download'
                        ? t('正在下载原文件', 'Downloading the original')
                        : t('正在读取文件', 'Reading file')) + (percent === null ? '…' : ' ' + percent + '%')}
                {progress && downloadRate(progress) && ' · ' + downloadRate(progress)}
              </span>
              <button type="button" onClick={cancel}>
                {t('取消', 'Cancel')}
              </button>
              {busy !== 'details' && <progress max={100} value={percent ?? undefined} />}
            </div>
          )}
          {failure && (
            <div className="attachment-transfer-status" role="status">
              <span>{failure.message}</span>
              {failure.canRetry && (
                <button type="button" onClick={() => void read(failure.intent)}>
                  {t('重试', 'Retry')}
                </button>
              )}
            </div>
          )}
          {notice && <p role="status">{notice}</p>}
        </footer>
      )}
    </dialog>,
    document.body,
  );
}
