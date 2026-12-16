import { useContext, useEffect, useRef, useState } from 'react';
import { AttachmentAccess } from './file-preview-window';
import { CodePreview } from './code-preview';
import { t } from './i18n';
import { localFilePathFromHref, localFilePathFromRelativeHref } from './file-utils';

export function isHtmlFilePath(path: string) {
  return /\.html?$/i.test(path);
}

export function prepareHtmlPreview(source: string, path: string) {
  const document = new DOMParser().parseFromString(source, 'text/html');
  const links: string[] = [],
    images: string[] = [];
  document.querySelectorAll('[data-anywhere-link], [data-anywhere-image]').forEach((element) => {
    element.removeAttribute('data-anywhere-link');
    element.removeAttribute('data-anywhere-image');
  });
  document.querySelectorAll('base').forEach((element) => element.remove());
  const resolve = (href: string | null) =>
    localFilePathFromHref(href || '') || localFilePathFromRelativeHref(href || '', path);
  document.querySelectorAll('a[href]').forEach((link) => {
    const target = resolve(link.getAttribute('href'));
    if (!target || links.length >= 200) return;
    link.setAttribute('data-anywhere-link', String(links.length));
    link.setAttribute('href', '#');
    links.push(target);
  });
  document.querySelectorAll('img[src]').forEach((img) => {
    const target = resolve(img.getAttribute('src'));
    if (!target || !/\.(png|jpe?g|webp)$/i.test(target) || images.length >= 100) return;
    img.setAttribute('data-anywhere-image', String(images.length));
    img.removeAttribute('src');
    img.removeAttribute('srcset');
    images.push(target);
  });
  return { html: '<!doctype html>' + document.documentElement.outerHTML, links, images };
}

type HtmlPreviewProps = {
  source: string;
  name: string;
  path: string;
  onOpen: (path: string) => void;
  onReadImage?: (path: string) => Promise<string>;
};

function HtmlDocument({
  source,
  name,
  path,
  onOpen,
  onReadImage,
  frameStyle,
}: HtmlPreviewProps & { frameStyle: React.CSSProperties }) {
  const sent = useRef(false);
  const [failed, setFailed] = useState(false);
  const portRef = useRef<MessagePort | null>(null);
  useEffect(
    () => () => {
      portRef.current?.close();
      portRef.current = null;
    },
    [],
  );
  if (failed)
    return (
      <div className="markdown-preview-state failed">
        {t('网页预览失败，可查看源码或下载文件。', 'Page preview failed; view the source or download the file.')}
      </div>
    );
  return (
    <iframe
      src="/html-preview"
      style={frameStyle}
      title={name}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      onLoad={(event) => {
        // document.close() fires another load, and the document may navigate.
        // Never send private file contents to a subsequent document.
        if (sent.current) return;
        sent.current = true;
        let prepared: ReturnType<typeof prepareHtmlPreview>;
        try {
          prepared = prepareHtmlPreview(source, path);
          if (prepared.html.length > 4 * 1024 * 1024) throw new Error('html_preview_too_large');
        } catch {
          setFailed(true);
          return;
        }
        const channel = new MessageChannel();
        portRef.current = channel.port1;
        const requested = new Set<number>();
        const queue: number[] = [];
        let active = 0,
          bytes = 0;
        const drain = () => {
          while (active < 3 && queue.length && bytes < 32 * 1024 * 1024 && portRef.current === channel.port1) {
            const id = queue.shift()!;
            active++;
            void onReadImage!(prepared.images[id])
              .then((url) => {
                bytes += url.length;
                if (portRef.current === channel.port1 && bytes <= 32 * 1024 * 1024)
                  channel.port1.postMessage({ type: 'image', id, url });
              })
              .catch(() => undefined)
              .finally(() => {
                active--;
                drain();
              });
          }
        };
        channel.port1.onmessage = (event) => {
          const id = event.data?.id;
          if (!Number.isInteger(id) || id < 0) return;
          if (event.data.type === 'link' && prepared.links[id]) onOpen(prepared.links[id]);
          if (event.data.type === 'image' && onReadImage && prepared.images[id] && !requested.has(id)) {
            requested.add(id);
            queue.push(id);
            drain();
          }
        };
        event.currentTarget.contentWindow?.postMessage(
          { type: 'anywhere.html-preview', html: prepared.html },
          '*',
          [channel.port2],
        );
      }}
    />
  );
}

// Resolve only explicit relative dependencies from the original file. The frame
// has no API for requesting scripts or arbitrary paths from the computer.
export function localAssets(source: string, path: string) {
  const doc = new DOMParser().parseFromString(source, 'text/html');
  const assets = Array.from(doc.querySelectorAll('link[rel~="stylesheet"][href],script[src]')).flatMap((node) => {
    const css = node.tagName === 'LINK';
    const href = (node.getAttribute(css ? 'href' : 'src') || '').trim();
    const target = localFilePathFromRelativeHref(href, path);
    if (
      !target ||
      /^[\\/]/.test(href) ||
      target.split(/[\\/]/).includes('..') ||
      !(css ? /\.css$/i : /\.js$/i).test(target)
    )
      return [];
    return [{ node, css, target }];
  });
  return { doc, assets };
}

function HtmlViewport({ desktop, zoom, ...props }: HtmlPreviewProps & { desktop: boolean; zoom: number }) {
  const view = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const observer = new ResizeObserver(
      ([
        {
          contentRect: { width, height },
        },
      ]) => setSize({ width, height }),
    );
    observer.observe(view.current!);
    return () => observer.disconnect();
  }, []);
  const width = desktop ? 1024 : size.width;
  const scale = width ? (size.width / width) * zoom : 1;
  return (
    <div className="html-viewport" ref={view}>
      {size.width > 0 && (
        <div style={{ width: width * scale, height: size.height }}>
          <HtmlDocument
            {...props}
            frameStyle={{ width, height: size.height / scale, transform: 'scale(' + scale + ')' }}
          />
        </div>
      )}
    </div>
  );
}

export function HtmlPreview(props: HtmlPreviewProps) {
  const [showSource, setShowSource] = useState(false);
  const [desktop, setDesktop] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [enhanced, setEnhanced] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const access = useContext(AttachmentAccess);
  const cancel = useRef<AbortController | null>(null);
  useEffect(() => () => cancel.current?.abort(), []);
  const [canLoad] = useState(() =>
    Boolean(access?.localAssets && localAssets(props.source, props.path).assets.length),
  );
  async function load() {
    if (!access?.request || busy) return;
    const token = (cancel.current = new AbortController());
    setBusy(true);
    setError('');
    try {
      const { doc, assets } = localAssets(props.source, props.path);
      let total = 0;
      if (assets.length > 16) throw Error();
      for (const { node, css, target } of assets) {
        const { content } = await access.request<{ content: string }>(
          'file.text.read',
          { path: target, htmlSource: props.path },
          { signal: token.signal },
        );
        total += content.length;
        if (total > 1024 * 1024 || /<\/(?:script|style)/i.test(content)) throw Error();
        const replacement = doc.createElement(css ? 'style' : 'script');
        replacement.textContent = content;
        if (!css && node.getAttribute('type') === 'module') replacement.setAttribute('type', 'module');
        node.replaceWith(replacement);
      }
      setEnhanced('<!doctype html>' + doc.documentElement.outerHTML);
    } catch {
      if (!token.signal.aborted)
        setError(
          t('部分资源缺失或超限，保留原预览。', 'Missing or oversized resources. Original preview retained.'),
        );
    } finally {
      if (!token.signal.aborted) setBusy(false);
    }
  }
  return (
    <section className="html-preview" aria-label={t('HTML 预览', 'HTML preview')}>
      <div className="html-preview-toolbar">
        <button type="button" aria-pressed={!showSource} onClick={() => setShowSource(false)}>
          {t('网页', 'Page')}
        </button>
        <button type="button" aria-pressed={showSource} onClick={() => setShowSource(true)}>
          {t('源码', 'Source')}
        </button>
        {!showSource && (
          <>
            <button
              type="button"
              aria-pressed={desktop}
              onClick={() => {
                setDesktop(!desktop);
                setZoom(1);
              }}
            >
              {desktop ? t('桌面', 'Desktop') : t('手机', 'Mobile')}
            </button>
            <button
              type="button"
              disabled={zoom <= 1}
              aria-label={t('缩小', 'Zoom out')}
              onClick={() => setZoom(zoom - 0.5)}
            >
              −
            </button>
            <button type="button" onClick={() => setZoom(1)}>
              {zoom === 1 ? t('适宽', 'Fit') : zoom * 100 + '%'}
            </button>
            <button
              type="button"
              disabled={zoom >= 4}
              aria-label={t('放大', 'Zoom in')}
              onClick={() => setZoom(zoom + 0.5)}
            >
              ＋
            </button>
            {canLoad && (
              <button
                type="button"
                disabled={busy}
                aria-pressed={!!enhanced}
                onClick={() => (enhanced ? setEnhanced('') : void load())}
              >
                {busy ? '…' : enhanced ? t('恢复原页', 'Reset') : t('加载本地 CSS / JS', 'Load local CSS / JS')}
              </button>
            )}
          </>
        )}
      </div>
      {error && <small role="status">{error}</small>}
      {showSource ? (
        <CodePreview content={props.source} language="xml" />
      ) : (
        <HtmlViewport
          key={enhanced ? 'linked' : 'raw'}
          {...props}
          source={enhanced || props.source}
          desktop={desktop}
          zoom={zoom}
        />
      )}
    </section>
  );
}
