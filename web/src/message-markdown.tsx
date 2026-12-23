import { Children, isValidElement, memo, useMemo, type ReactNode } from 'react';
import ReactMarkdown, { defaultUrlTransform, type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkCjkFriendly from 'remark-cjk-friendly/parseOnly';
import { remarkOfficeOutputs } from './conversation-files';
import { remarkLineBreaks } from './markdown-line-breaks';
import { remarkMarkdownFile } from './markdown-file';
import { remarkThreadReferences, ThreadReferences } from './thread-references';
import { t } from './i18n';
import { attachmentFileType, isRasterImageFilePath, localFileName, localFilePathFromHref, localFilePathFromRelativeHref, mediaType } from './file-utils';
import { MediaIcon } from './media-icon';
import { isSvgCodeClass, isSvgFilePath, LocalSvgImage, SvgPreview } from './svg-preview';
import { isMermaidCodeClass, MermaidDiagram } from './mermaid-diagram';
import type { TextPreviewDocument } from './app-types';

const markdownPlugins = [remarkGfm, remarkCjkFriendly, remarkLineBreaks];
const markdownFilePlugins = [...markdownPlugins, remarkMarkdownFile];

function messageUrlTransform(url: string) {
  return localFilePathFromHref(url) ? url : defaultUrlTransform(url);
}

function attachmentIcon(path: string) {
  const mime = mediaType(path);
  if (isRasterImageFilePath(path) || mime === 'image/gif') return 'image';
  if (mime?.startsWith('video/')) return 'video';
  if (mime?.startsWith('audio/')) return 'audio';
  if (attachmentFileType(path) || /\.(?:html?|xlsx)$/i.test(path)) return 'file';
}

export const MessageMarkdown = memo(function MessageMarkdown({
  text,
  attachmentPath,
  basePath,
  filePreview = false,
  threadReferences,
  streaming = false,
  onDownloadFile,
  onReadTextFile,
  onPreviewImage,
}: {
  text: string;
  attachmentPath?: string;
  basePath?: string;
  filePreview?: boolean;
  threadReferences?: boolean;
  streaming?: boolean;
  onDownloadFile?: (path: string) => void;
  onReadTextFile?: (path: string) => Promise<TextPreviewDocument>;
  onPreviewImage?: (path: string) => void;
}) {
  const plugins = useMemo(() => filePreview ? markdownFilePlugins : threadReferences ? [...markdownPlugins, remarkOfficeOutputs, remarkThreadReferences(streaming)] : markdownPlugins, [filePreview, threadReferences, streaming]);
  const components = useMemo<Components>(() => ({
    p: ({ node, children, ...props }) => {
      // Only collapse separators in a standalone row of local attachments.
      let count = 0;
      const group = node?.children.every((child, index, siblings) => {
        if (child.type === 'text') return index > 0 && index < siblings.length - 1 && /^\s*·?\s*$/.test(child.value);
        if (child.type !== 'element' || child.tagName !== 'a') return false;
        const href = child.properties.href;
        if (typeof href !== 'string') return false;
        const path = localFilePathFromHref(href) || localFilePathFromRelativeHref(href, basePath);
        if (!path || !attachmentIcon(path) || !(onDownloadFile || (onPreviewImage && isRasterImageFilePath(path)))) return false;
        count++;
        return true;
      });
      return group && count > 1
        ? <p {...props} className="message-attachment-group">{Children.map(children, child => typeof child === 'string' ? null : child)}</p>
        : <p {...props}>{children}</p>;
    },
    aside: ({ node, children }) => {
      const ids = node?.properties?.dataThreadReferences ?? node?.properties?.['data-thread-references'];
      return typeof ids === 'string' ? <ThreadReferences ids={ids} /> : <aside>{children}</aside>;
    },
    table: ({ node: _node, children, ...props }) => (
      <div className="markdown-table-scroll" tabIndex={0} role="region" aria-label={t('表格', 'Table')}>
        <table {...props}>{children}</table>
      </div>
    ),
    pre: ({ node: _node, children, ...props }) => {
      const code = isValidElement<{ className?: string; children?: ReactNode }>(children)
        && children.type === 'code' ? children : null;
      if (code && isMermaidCodeClass(code.props.className)) {
        const source = String(code.props.children ?? '').replace(/\n$/, '');
        return <MermaidDiagram source={source} />;
      }
      if (code && isSvgCodeClass(code.props.className)) {
        return <SvgPreview source={String(code.props.children ?? '').replace(/\n$/, '')} />;
      }
      return <pre {...props}>{children}</pre>;
    },
    a: ({ node: _node, href, children, ...props }) => {
      const localPath = localFilePathFromHref(href) || localFilePathFromRelativeHref(href, basePath);
      const icon = localPath && attachmentIcon(localPath);
      const preview = localPath && isRasterImageFilePath(localPath) ? onPreviewImage : undefined;
      const open = preview || onDownloadFile;
      if (localPath && icon && open) {
        const name = localFileName(localPath);
        return <a {...props} href={href} title={props.title || name}
          className="message-attachment" aria-haspopup={preview ? 'dialog' : undefined}
          data-preview-image-path={preview ? localPath : undefined}
          onClick={event => { event.preventDefault(); open(localPath); }}>
          <MediaIcon kind={icon} /><span>{children || name}</span>
        </a>;
      }
      if (localPath && !onDownloadFile) return <span title={localPath}>{children}</span>;
      return localPath && onDownloadFile
        ? <a {...props} href={href} onClick={(event) => {
            event.preventDefault();
            onDownloadFile(localPath);
          }}>{children}</a>
        : <a {...props} href={href} target="_blank" rel="noreferrer noopener">{children}</a>;
    },
    img: ({ node: _node, src, alt, ...props }) => {
      if (!src) return null;
      const localPath = localFilePathFromHref(src) || localFilePathFromRelativeHref(src, basePath);
      if (!localPath) return <img {...props} src={src} alt={alt || ''} loading="lazy" />;
      if (attachmentPath === localPath) return null;
      if (isRasterImageFilePath(localPath) && onPreviewImage) {
        return <button type="button" className="message-attachment" aria-haspopup="dialog" title={localFileName(localPath)}
          data-preview-image-path={localPath} onClick={() => onPreviewImage(localPath)}>
          <MediaIcon kind="image" /><span>{alt || localFileName(localPath)}</span>
        </button>;
      }
      if (!onDownloadFile) return <span>{alt || localFileName(localPath)}</span>;
      if (isSvgFilePath(localPath) && onReadTextFile) {
        return <LocalSvgImage path={localPath} name={alt || localFileName(localPath)}
          onRead={onReadTextFile} onOpen={onDownloadFile} />;
      }
      return (
        <a href={src} onClick={(event) => {
          event.preventDefault();
          onDownloadFile(localPath);
        }}>{alt || localFileName(localPath)}</a>
      );
    },
  }), [attachmentPath, basePath, onDownloadFile, onReadTextFile, onPreviewImage]);
  return (
    <ReactMarkdown
      remarkPlugins={plugins}
      components={components}
      urlTransform={messageUrlTransform}
    >
      {text}
    </ReactMarkdown>
  );
});
