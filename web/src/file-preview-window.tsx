import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { FileDownloadState } from './app-types';
import { friendlyError } from './app-utils';
import { formatBytes } from './image-utils';
import { t } from './i18n';

const PdfPreview = lazy(() => import('./pdf-preview').then(module => ({ default: module.PdfPreview })));
const PDF_PREVIEW_BYTES = 24 * 1024 * 1024;
type FileInfo = { name: string; size: number };
type Intent = 'preview' | 'details' | 'download';

export const AttachmentAccess = createContext<{
  scope: string;
  progress: FileDownloadState | null;
  readFile: (path: string, signal: AbortSignal, limit?: number) => Promise<File | undefined>;
  readDetails: (path: string, signal: AbortSignal) => Promise<FileInfo | undefined>;
  cancel: () => void;
} | null>(null);

export function DownloadFileIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12m-4-4 4 4 4-4M5 17v4h14v-4" /></svg>;
}

export function FilePreviewWindow({
  path, name, kind, fileType, onClose, onBack, onDownload, html, loading, children,
}: {
  path: string; name: string; kind: 'pdf' | 'file' | 'content'; fileType?: string;
  onClose: () => void; onBack?: () => void; onDownload: () => void; html?: boolean; loading?: boolean; children?: ReactNode;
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
  const active = scope.current === access?.scope;

  const read = useCallback(async (intent: Intent) => {
    const source = accessRef.current;
    if (!source || transfer.current || source.scope !== scope.current) return;
    const controller = new AbortController();
    transfer.current = controller;
    setBusy(intent);
    setFailure(undefined);
    setNotice('');
    try {
      if (intent === 'details') {
        const details = await source.readDetails(path, controller.signal);
        if (!details) return;
        if (!controller.signal.aborted) setInfo(details);
      } else {
        const original = await source.readFile(path, controller.signal, intent === 'preview' ? PDF_PREVIEW_BYTES : undefined);
        if (controller.signal.aborted) return;
        if (!original) throw Error(t('读取已中断，请重试。', 'The read was interrupted. Retry.'));
        setFile(original);
        setInfo({ name: original.name, size: original.size });
        if (intent === 'preview') setShowPdf(true);
        if (intent === 'download') setNotice(t('原文件已就绪，点击「保存文件」。', 'The file is ready. Tap Save file.'));
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      const exceedsPreviewLimit = error instanceof Error && error.message === 'file_preview_too_large';
      setFailure({
        intent, canRetry: !exceedsPreviewLimit,
        message: exceedsPreviewLimit
          ? t('此 PDF 超过 24 MiB，请下载后打开。', 'This PDF exceeds 24 MiB. Download it to open it.')
          : friendlyError(error),
      });
    } finally {
      if (transfer.current === controller) {
        transfer.current = null;
        setBusy(undefined);
      }
    }
  }, [path]);
  useEffect(() => {
    if (!active) return;
    if (dialog.current?.showModal) dialog.current.showModal();
    else dialog.current?.setAttribute('open', '');
    if (kind === 'pdf') void read('preview');
    if (kind === 'file') void read('details');
    return () => {
      transfer.current?.abort();
      transfer.current = null;
    };
  }, [active, kind, read]);
  useEffect(() => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    setFileUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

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
  const progress = access?.progress?.path === path && access.progress.destination === 'viewer' ? access.progress : null;
  const percent = progress?.size ? Math.min(100, Math.floor(progress.received / progress.size * 100)) : null;
  const title = info?.name || name;
  const size = info ? (info.size < 1024 ? info.size + ' B' : formatBytes(info.size)) : '';
  return createPortal(
    <dialog className="markdown-lightbox attachment-viewer" ref={dialog} role="dialog"
      aria-label={t('文件预览', 'File preview')} onCancel={event => { event.preventDefault(); onClose(); }}
      onKeyDown={event => { if (event.key === 'Escape') event.stopPropagation(); }}>
      <header>
        <div className="attachment-viewer-title"><strong title={title}>{title}</strong>
          {(fileType || size) && <small>{[fileType, size].filter(Boolean).join(' · ')}</small>}</div>
        <div className="markdown-lightbox-actions">
          {onBack && <button type="button" onClick={onBack}>{t('返回', 'Back')}</button>}
          {file && fileUrl
            ? <a href={fileUrl} download={file.name} onClick={() => setNotice('')}><DownloadFileIcon />{t('保存文件', 'Save file')}</a>
            : <button type="button" disabled={Boolean(busy || progress)} onClick={() => access ? void read('download') : onDownload()}>
              <DownloadFileIcon />{t('下载原文件', 'Download original')}</button>}
          <button type="button" onClick={onClose} aria-label={t('关闭预览', 'Close preview')}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
          </button>
        </div>
      </header>
      <main className={html ? 'html-preview-container' : undefined} aria-busy={Boolean(loading || busy)}>
        {kind === 'content' && children}
        {kind === 'pdf' && showPdf && file && <Suspense fallback={<div className="markdown-preview-state">{t('正在打开 PDF…', 'Opening PDF…')}</div>}>
          <PdfPreview key={file.name} file={file} />
        </Suspense>}
        {kind === 'pdf' && !showPdf && !busy && !failure && <div className="attachment-file-card">
          <button type="button" onClick={() => file ? setShowPdf(true) : void read('preview')}>{t('预览 PDF', 'Preview PDF')}</button>
        </div>}
        {kind === 'file' && <div className="attachment-file-card">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h8l4 4v14H6zm8 0v5h5M9 13h6m-6 4h6" /></svg>
          <h2>{title}</h2>
          <p>{t('下载后可在手机或电脑上选择应用打开。', 'Download this file to open it with an app on your device.')}</p>
        </div>}
      </main>
      {(busy || progress || failure || notice) && <footer className="attachment-viewer-status">
        {(busy || progress) && <div className="attachment-transfer-status" role="status">
          <span>{progress?.paused ? t('已暂停，恢复连接后继续。', 'Paused. Resumes after reconnecting.')
            : busy === 'details' ? t('正在读取文件信息…', 'Reading file information…')
              : (busy === 'download' ? t('正在准备原文件', 'Preparing the original') : t('正在读取文件', 'Reading file')) + (percent === null ? '…' : ' ' + percent + '%')}</span>
          <button type="button" onClick={cancel}>{t('取消', 'Cancel')}</button>
          {busy !== 'details' && <progress max={100} value={percent ?? undefined} />}
        </div>}
        {failure && <div className="attachment-transfer-status" role="status">
          <span>{failure.message}</span>
          {failure.canRetry && <button type="button" onClick={() => void read(failure.intent)}>{t('重试', 'Retry')}</button>}
        </div>}
        {notice && <p role="status">{notice}</p>}
      </footer>}
    </dialog>, document.body,
  );
}
