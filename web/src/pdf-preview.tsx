import { useEffect, useRef, useState } from 'react';
import { AnnotationMode, getDocument, GlobalWorkerOptions, type PDFDocumentProxy, type RenderTask } from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import { t } from './i18n';

GlobalWorkerOptions.workerSrc = workerUrl;

export function PdfPreview({ file }: { file: File }) {
  const [document, setDocument] = useState<PDFDocumentProxy>();
  const [page, setPage] = useState(1);
  const [zoom,setZoom] = useState(1);
  const [width,setWidth] = useState(0);
  const [shownPage, setShownPage] = useState(0);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const canvas = useRef<HTMLCanvasElement>(null);
  const view = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const observer = new ResizeObserver(([entry])=>setWidth(entry.contentRect.width));
    observer.observe(view.current!);
    return ()=>observer.disconnect();
  }, []);

  useEffect(() => {
    let closed = false;
    let task: ReturnType<typeof getDocument> | undefined;
    setError('');
    setDocument(undefined);
    void file.arrayBuffer().then(buffer => {
      if (closed) return;
      task = getDocument({
        data: new Uint8Array(buffer),
        cMapUrl: __PDF_ASSET_ROOT__ + 'cmaps/',
        cMapPacked: true,
        standardFontDataUrl: __PDF_ASSET_ROOT__ + 'standard_fonts/',
        iccUrl: __PDF_ASSET_ROOT__ + 'iccs/',
        wasmUrl: __PDF_ASSET_ROOT__ + 'wasm/',
        useWasm: false,
        enableXfa: false,
      });
      return task.promise;
    }).then(pdf => {
      if (!closed && pdf) setDocument(pdf);
    }).catch(error => {
      if (!closed) setError(error instanceof Error && error.name === 'PasswordException'
        ? t('这个 PDF 受密码保护，请下载后打开。', 'This PDF is password protected. Download it to open it.')
        : t('暂时无法预览这个 PDF，可以下载原文件。', 'This PDF could not be previewed. Download the original to open it.'));
    });
    return () => {
      closed = true;
      void task?.destroy().catch(() => {});
    };
  }, [file, retry]);

  useEffect(() => {
    const target = canvas.current;
    if (!document || !target) return;
    let closed = false;
    let rendering: RenderTask | undefined;
    setShownPage(0);
    setError('');
    void document.getPage(page).then(pdfPage => {
      if (closed) return;
      const natural = pdfPage.getViewport({ scale: 1 });
      const displayWidth = Math.min(width || 360, 860) * zoom;
      target.style.width = displayWidth + 'px';
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const scale = Math.min(displayWidth * dpr / natural.width, Math.sqrt(4_000_000 / (natural.width * natural.height)));
      const viewport = pdfPage.getViewport({ scale });
      target.width = Math.max(1, Math.floor(viewport.width));
      target.height = Math.max(1, Math.floor(viewport.height));
      if (view.current) view.current.scrollTop = 0;
      rendering = pdfPage.render({ canvas: target, viewport, annotationMode: AnnotationMode.DISABLE });
      return rendering.promise;
    }).then(() => {
      if (!closed) setShownPage(page);
    }).catch(() => {
      if (!closed) setError(t('此页暂时无法显示，可以重试或下载原文件。', 'This page could not be rendered. Retry or download the original.'));
    });
    return () => {
      closed = true;
      rendering?.cancel();
    };
  }, [document, page, width, zoom]);

  return <section className="pdf-attachment-preview">
    {document && <nav aria-label={t('PDF 翻页', 'PDF pages')}>
      <button type="button" disabled={page <= 1} onClick={() => setPage(page - 1)}>{t('上一页', 'Previous page')}</button>
      <span aria-live="polite">{page} / {document.numPages}</span>
      <button type="button" disabled={page >= document.numPages} onClick={() => setPage(page + 1)}>{t('下一页', 'Next page')}</button>
      <button type="button" disabled={zoom<=1} aria-label={t('缩小','Zoom out')} onClick={()=>setZoom(zoom-.5)}>−</button>
      <button type="button" onClick={()=>setZoom(1)} title={t('适宽','Fit width')}>{zoom*100}%</button>
      <button type="button" disabled={zoom>=3} aria-label={t('放大','Zoom in')} onClick={()=>setZoom(zoom+.5)}>＋</button>
    </nav>}
    <div className="pdf-page" ref={view} aria-busy={!error && shownPage !== page}>
      {error ? <div className="markdown-preview-state failed" role="status">
        <span>{error}</span><button type="button" onClick={() => setRetry(value => value + 1)}>{t('重试', 'Retry')}</button>
      </div> : shownPage !== page && <div className="markdown-preview-state" role="status">{t('正在读取 PDF 页面…', 'Reading PDF page…')}</div>}
      <canvas ref={canvas} hidden={shownPage !== page || Boolean(error)} aria-label={t(`PDF 第 ${page} 页`, `PDF page ${page}`)} />
    </div>
  </section>;
}
