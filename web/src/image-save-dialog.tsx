import { MediaIcon } from './media-icon';
import { useEffect, useRef, useState, type TouchEvent } from 'react';
import { createPortal } from 'react-dom';
import { canShareImage, shareImage } from './image-save';
import { formatBytes } from './image-utils';
import { friendlyError } from './app-utils';
import { t } from './i18n';
import type { FileDownloadState } from './app-types';

export type ImageViewerEntry = {
  key: string;
  name: string;
  preview?: string;
  readPreview?: (signal: AbortSignal) => Promise<string | Blob>;
  draft?: boolean;
  readOriginal?: (signal: AbortSignal, onProgress: (received: number, size: number) => void) => Promise<File | undefined>;
  downloadFile?: () => void;
};

export type MessageImage = { path: string; name: string; preview?: string };
export type OpenMessageImages = (images: MessageImage[], path: string) => void;

type Icon = 'close' | 'zoom' | 'share' | 'download' | 'previous' | 'next';
const paths: Record<Icon, string> = {
  close: 'm6 6 12 12M18 6 6 18',
  zoom: 'M21 21l-4.5-4.5m2-5.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0zM8 11h6m-3-3v6',
  share: 'M12 15V3m-4 4 4-4 4 4M8 11H5v10h14V11h-3',
  download: 'M12 3v12m-4-4 4 4 4-4M5 17v4h14v-4',
  previous: 'm15 5-7 7 7 7',
  next: 'm9 5 7 7-7 7',
};

function ViewerIcon({ icon }: { icon: Icon }) {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d={paths[icon]} /></svg>;
}

function previewFailure(error: unknown) {
  const code = error instanceof Error ? error.message : '';
  if (/^(?:local|generated)_image_path_not_allowed$/.test(code)) {
    return t('这台电脑无法访问此图片。', 'This computer cannot access the image.');
  }
  if (/^(?:local|generated)_image_not_found$/.test(code)) {
    return t('图片不存在或无法读取，可能已被移动或删除。', 'The image may have been moved or deleted.');
  }
  if (/^(?:connector_offline|secure_channel_not_ready|连接未建立|连接已断开|Connection is not established|Connection closed)$/i.test(code)) {
    return t('电脑暂未连接，恢复后可重试。', 'The computer is offline. Retry when it reconnects.');
  }
  return t('暂时无法预览图片。', 'The image preview is temporarily unavailable.');
}

type Position = { x: number; y: number; zoom: number };
const fitted: Position = { x: 0, y: 0, zoom: 1 };

function ImageCanvas({ src, name, previous, next, onError }: {
  src: string; name: string; previous?: () => void; next?: () => void; onError: () => void;
}) {
  const stage = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState(fitted);
  const positionRef = useRef(fitted);
  const pointer = useRef('');
  const tap = useRef<{time:number;x:number;y:number} | null>(null);
  const gesture = useRef<{ x: number; y: number; span: number; origin: Position; pinched: boolean } | null>(null);

  function place(x: number, y: number, zoom: number) {
    const width = stage.current?.clientWidth || 0;
    const height = stage.current?.clientHeight || 0;
    const boundX = width * (zoom - 1) / 2;
    const boundY = height * (zoom - 1) / 2;
    const nextPosition = { x: Math.max(-boundX, Math.min(boundX, x)), y: Math.max(-boundY, Math.min(boundY, y)), zoom };
    positionRef.current = nextPosition;
    setPosition(nextPosition);
  }

  function start(event: TouchEvent<HTMLDivElement>, pinched = false) {
    const [first, second] = Array.from(event.touches);
    if (!first) return;
    gesture.current = {
      x: first.clientX, y: first.clientY,
      span: second ? Math.hypot(first.clientX - second.clientX, first.clientY - second.clientY) : 0,
      origin: positionRef.current, pinched: Boolean(second) || pinched,
    };
  }

  function move(event: TouchEvent<HTMLDivElement>) {
    const tracking = gesture.current;
    const [first, second] = Array.from(event.touches);
    if (!tracking || !first) return;
    if (second && tracking.span > 0) {
      const span = Math.hypot(first.clientX - second.clientX, first.clientY - second.clientY);
      place(tracking.origin.x, tracking.origin.y, Math.min(4, Math.max(1, tracking.origin.zoom * span / tracking.span)));
    } else if (tracking.origin.zoom > 1) {
      place(tracking.origin.x + first.clientX - tracking.x, tracking.origin.y + first.clientY - tracking.y, tracking.origin.zoom);
    }
  }

  function end(event: TouchEvent<HTMLDivElement>) {
    const tracking = gesture.current;
    if (!tracking) return;
    if (event.touches.length) {
      start(event, tracking.pinched);
      return;
    }
    gesture.current = null;
    const touch = event.changedTouches[0];
    if (!touch || tracking.pinched) { tap.current=null; return; }
    const dx = touch.clientX - tracking.x;
    const dy = touch.clientY - tracking.y;
    if (Math.hypot(dx,dy)<10) {
      const last=tap.current;
      if(last && Date.now()-last.time<330 && Math.hypot(touch.clientX-last.x,touch.clientY-last.y)<32) {
        place(0,0,tracking.origin.zoom===1 ? 2 : 1); tap.current=null;
      } else tap.current={time:Date.now(),x:touch.clientX,y:touch.clientY};
    } else tap.current=null;
    if(tracking.origin.zoom!==1)return;
    if (Math.abs(dx) > 52 && Math.abs(dx) > Math.abs(dy) * 1.4) {
      if (dx < 0) next?.();
      else previous?.();
    }
  }

  return <>
    <div className="image-viewer-canvas" ref={stage}
      onPointerDown={event => { pointer.current = event.pointerType; }}
      onDoubleClick={event => {
        if (pointer.current === 'mouse') {
          event.preventDefault();
          place(0, 0, positionRef.current.zoom === 1 ? 2 : 1);
        }
      }}
      onTouchStart={event => start(event)} onTouchMove={move} onTouchEnd={end}
      onTouchCancel={() => { gesture.current = null; }}>
      <img src={src} alt={name} draggable={false} onError={onError}
        style={{ transform: `translate(${position.x}px, ${position.y}px) scale(${position.zoom})` }} />
    </div>
    <button type="button" className="image-viewer-zoom" onClick={() => place(0, 0, position.zoom > 1 ? 1 : 2)}
      aria-label={position.zoom > 1 ? t('还原大小', 'Reset zoom') : t('放大图片', 'Zoom in')}
      aria-pressed={position.zoom > 1}>
      <ViewerIcon icon="zoom" />
    </button>
  </>;
}

function ImageViewerContent({ image, progress, previous, next }: {
  image: ImageViewerEntry; progress?: FileDownloadState | null; previous?: () => void; next?: () => void;
}) {
  const [preview, setPreview] = useState(image.preview || '');
  const [attempt, retryPreview] = useState(0);
  const [previewError, setPreviewError] = useState('');
  const [original, setOriginal] = useState<File>();
  const [originalUrl, setOriginalUrl] = useState('');
  const [showOriginal, setShowOriginal] = useState(false);
  const [originalProgress, setOriginalProgress] = useState<{ received: number; size: number }>();
  const [preparing, setPreparing] = useState(false);
  const [notice, setNotice] = useState('');
  const [originalError, setOriginalError] = useState('');
  const [sharing, setSharing] = useState(false);
  const [saveOpen, setSaveOpen] = useState(false);
  const transfer = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!image.readPreview || (image.preview && !attempt)) return;
    const controller = new AbortController();
    let objectUrl: string | undefined;
    void image.readPreview(controller.signal).then(value => {
      if (!controller.signal.aborted) setPreview(typeof value === 'string' ? value : (objectUrl = URL.createObjectURL(value)));
    })
      .catch(error => { if (!controller.signal.aborted) setPreviewError(previewFailure(error)); });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [attempt, image]);

  useEffect(() => {
    if (!original) return;
    const url = URL.createObjectURL(original);
    setOriginalUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [original]);

  useEffect(() => () => transfer.current?.abort(), []);

  async function prepare(action: 'view' | 'save') {
    if (original) {
      if (action === 'view') setShowOriginal(value => !value);
      return;
    }
    if (!image.readOriginal || transfer.current) return;
    const controller = new AbortController();
    transfer.current = controller;
    setOriginalError('');
    setNotice('');
    setOriginalProgress(undefined);
    setPreparing(true);
    try {
      const file = await image.readOriginal(controller.signal, (received, size) => {
        if (transfer.current === controller) setOriginalProgress({ received, size });
      });
      if (controller.signal.aborted) return;
      if (!file) throw Error(t('原图读取已中断，请重试。', 'Reading the original was interrupted. Retry.'));
      setOriginal(file);
      const canView = file.type.startsWith('image/');
      setShowOriginal(canView);
      if (!canView) {
        setNotice(t('当前格式可下载原文件。', 'Download the original file to open this format.'));
      } else if (action === 'save' && !canShareImage(file)) {
        setNotice(t('可长按大图存入照片，或下载原文件。', 'Touch and hold the image to save it, or download the original.'));
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setOriginalError(error instanceof Error && error.message === 'image_transfer_changed'
          ? t('图片在读取时发生变化，请重试。', 'The image changed while reading it. Retry.')
          : friendlyError(error));
      }
    } finally {
      if (transfer.current === controller) {
        transfer.current = null;
        if (!controller.signal.aborted) setPreparing(false);
      }
    }
  }

  function cancel() {
    transfer.current?.abort();
    transfer.current = null;
    setPreparing(false);
    setNotice(t('已取消读取原图。', 'Reading the original was cancelled.'));
  }

  function share() {
    if (!original) return;
    setSharing(true);
    setNotice('');
    void shareImage(original).then(result => {
      if (result === 'unavailable') setNotice(t('系统分享不可用，可以下载或长按原图。', 'System sharing is unavailable. Download or touch and hold the original.'));
    }).catch(() => setNotice(t('无法打开系统分享，可以下载或长按原图。', 'Sharing could not open. Download or touch and hold the original.')))
      .finally(() => setSharing(false));
  }

  const supportsShare = Boolean(original?.type.startsWith('image/') && canShareImage(original));
  const iOS = typeof navigator !== 'undefined' && (/iPhone|iPad|iPod/i.test(navigator.userAgent)
    || (/Mac/i.test(navigator.platform) && navigator.maxTouchPoints > 1));
  const source = showOriginal && originalUrl ? originalUrl : preview;
  const reading = progress || originalProgress;
  const percent = reading?.size ? Math.min(100, Math.floor(reading.received / reading.size * 100)) : null;

  return <>
    <div className="image-viewer-body">
      {source ? <ImageCanvas key={source} src={source} name={image.name} previous={previous} next={next}
        onError={() => {
          if (showOriginal && originalUrl) {
            setShowOriginal(false);
            setOriginalError(t('浏览器无法显示原图，可以下载原文件。', 'This browser cannot display the original. You can download the file.'));
          } else {
            setPreview('');
            if (image.draft && image.preview && image.readPreview && !attempt) retryPreview(1);
            else setPreviewError(previewFailure(undefined));
          }
        }} />
        : <div className="image-viewer-empty" role="status">
          <p>{previewError || (image.readPreview
            ? t('正在读取图片…', 'Loading image…') : t('图片预览暂不可用。', 'Image preview is unavailable.'))}</p>
          {previewError && image.readPreview && <button type="button" onClick={() => {
            setPreviewError('');
            retryPreview(attempt + 1);
          }}>{t('重试预览', 'Retry preview')}</button>}
        </div>}
      {previous && <button className="image-viewer-arrow previous" type="button" aria-label={t('上一张', 'Previous image')} onClick={previous}><ViewerIcon icon="previous" /></button>}
      {next && <button className="image-viewer-arrow next" type="button" aria-label={t('下一张', 'Next image')} onClick={next}><ViewerIcon icon="next" /></button>}
    </div>
    <footer className="image-viewer-footer">
      {preparing && <div className="image-viewer-progress" role="status">
        <span>{progress?.paused
          ? t('连接或页面已暂停，恢复后继续', 'Paused. Resumes when the connection and page are active.')
          : percent === null ? t('正在读取原图…', 'Reading original…') : t(`正在读取原图 ${percent}%`, `Reading original ${percent}%`)}</span>
        <button type="button" onClick={cancel}>{t('取消', 'Cancel')}</button>
        <progress value={percent ?? undefined} max={100} aria-label={t('原图读取进度', 'Original image progress')} />
      </div>}
      {!!originalError && <div className="image-viewer-notice" role="status">
        <span>{originalError}</span>
        {!original && <button type="button" onClick={() => void prepare(saveOpen ? 'save' : 'view')}>{t('重试读取', 'Retry original')}</button>}
      </div>}
      {notice && <p className="image-viewer-note" role="status">{notice}</p>}
      {!image.draft && !preparing && !notice && !originalError && <p className="image-viewer-note">{showOriginal && originalUrl
        ? [t('原图', 'Original'), formatBytes(original!.size), !supportsShare ? t('可长按保存', 'Touch and hold to save') : ''].filter(Boolean).join(' · ')
        : source ? t('压缩预览', 'Compressed preview') : ''}</p>}
      <div className="image-viewer-actions">
        {image.readOriginal && (!original || (preview && original.type.startsWith('image/'))) && <button type="button" disabled={preparing}
          onClick={() => void prepare('view')}><ViewerIcon icon="zoom" />
          {showOriginal ? t('查看预览', 'View preview') : t('查看原图', 'View original')}</button>}
        {(image.readOriginal || image.downloadFile) && <button type="button" aria-expanded={saveOpen}
          onClick={() => {
            setSaveOpen(!saveOpen);
            if (!saveOpen && !original && image.readOriginal) void prepare('save');
          }}><ViewerIcon icon="download" />{t('保存图片', 'Save image')}</button>}
      </div>
      {saveOpen && <div className="image-save-destinations">
        {supportsShare && <button type="button" disabled={sharing} onClick={share}>
          <ViewerIcon icon="share" /><span>{iOS ? t('存入照片', 'Save to Photos') : t('系统分享', 'System share')}
            <small>{iOS ? t('在系统菜单里选择「存储图像」', 'Choose Save Image in the system menu') : t('由系统选择保存位置或应用', 'Choose a destination or app')}</small></span>
        </button>}
        {originalUrl && original ? <a href={originalUrl} download={original.name} onClick={() => setNotice('')}>
          <ViewerIcon icon="download" /><span>{t('下载原文件', 'Download original')}
            <small>{iOS ? t('可在「文件」App 中找到', 'Find it in the Files app') : t('保存到浏览器下载目录', 'Save to browser downloads')}</small></span></a>
          : image.downloadFile && <button type="button" onClick={image.downloadFile}><ViewerIcon icon="download" />{t('下载原文件', 'Download original')}</button>}
        {!preparing && !original && !image.downloadFile && !originalError && <button type="button" onClick={() => void prepare('save')}>
          {t('准备原图', 'Prepare original')}</button>}
      </div>}
    </footer>
  </>;
}

function GalleryThumbnail({ image, index, active, select }: { image: ImageViewerEntry; index: number; active: boolean; select: () => void }) {
  const button = useRef<HTMLButtonElement>(null);
  const [preview, setPreview] = useState(image.preview);
  useEffect(() => {
    if (active) button.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [active]);
  useEffect(() => {
    if (image.draft || image.preview || !image.readPreview || typeof IntersectionObserver === 'undefined') return;
    const controller = new AbortController();
    const load = () => void image.readPreview?.(controller.signal).then(url => {
      if (!controller.signal.aborted && typeof url === 'string') setPreview(url);
    }).catch(() => {});
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        observer.disconnect();
        load();
      }
    });
    if (button.current) observer.observe(button.current);
    return () => { controller.abort(); observer.disconnect(); };
  }, [image]);
  return <button ref={button} type="button" aria-current={active ? 'true' : undefined}
    aria-label={t(`第 ${index + 1} 张 · ${image.name}`, `Image ${index + 1} · ${image.name}`)} onClick={select}>
    {preview ? <img src={preview} alt="" loading="lazy" /> : <span>{index + 1}</span>}
  </button>;
}

export function ImageViewer({ images, initialIndex = 0, progress, onClose, onCite }: {
  onCite?: (path:string)=>void;
  images: ImageViewerEntry[]; initialIndex?: number; progress?: FileDownloadState | null; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [index, setIndex] = useState(initialIndex);
  const image = images[index];
  const previous = index > 0 ? () => setIndex(index - 1) : undefined;
  const next = index < images.length - 1 ? () => setIndex(index + 1) : undefined;

  useEffect(() => {
    if (dialog.current?.showModal) {
      dialog.current.showModal();
      dialog.current.focus({preventScroll:true});
    }
    else dialog.current?.setAttribute('open', '');
  }, []);

  useEffect(() => {
    // Switching images can unmount the focused zoom or save button.
    if (dialog.current && !dialog.current.contains(document.activeElement)) {
      dialog.current.focus({ preventScroll: true });
    }
  }, [index]);

  return image && createPortal(
    <dialog ref={dialog} role="dialog" className="image-viewer" aria-label={t('图片预览', 'Image preview')}
      onCancel={event => { event.preventDefault(); onClose(); }}
      onKeyDown={event => {
        if (event.key === 'Escape') event.stopPropagation();
        if (event.key === 'ArrowLeft' && previous) { event.preventDefault(); previous(); }
        if (event.key === 'ArrowRight' && next) { event.preventDefault(); next(); }
      }}>
      <header className="image-viewer-header">
        <div><strong title={image.name}>{image.name}</strong>
          {images.length > 1 && <small aria-live="polite">{index + 1} / {images.length}</small>}</div>
        {onCite && <button type="button" className="cite-image" onClick={()=>{onCite(image.key);onClose();}}><MediaIcon kind="cite"/>{t('引用','Use')}</button>}
        <button type="button" aria-label={t('关闭图片预览', 'Close image preview')} onClick={onClose}><ViewerIcon icon="close" /></button>
      </header>
      <div className={images.length > 1 ? 'image-viewer-layout multi' : 'image-viewer-layout'}>
        <ImageViewerContent key={image.key} image={image} progress={progress?.path === image.key ? progress : null}
          previous={previous} next={next} />
        {images.length > 1 && <nav className="image-viewer-thumbs" aria-label={t('图片缩略图', 'Image thumbnails')}>
          {images.map((entry, i) => <GalleryThumbnail key={entry.key} image={entry} index={i} active={i === index} select={() => setIndex(i)} />)}
        </nav>}
      </div>
    </dialog>, document.body,
  );
}
