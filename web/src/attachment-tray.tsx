import { useEffect, useRef, useState, type ContextType, type RefObject } from 'react';
import { AttachmentAccess, FilePreviewWindow } from './file-preview-window';
import { attachmentFileType, presentationFileType } from './file-utils';
import { MAX_ATTACHMENTS, type DraftAttachment } from './attachment-draft';
import type { AttachmentProgress } from './file-upload';
import { ImageUploadProgress } from './image-upload-progress';
import { formatBytes, isUploadImage } from './image-utils';
import { t } from './i18n';
import { MediaIcon } from './media-icon';
import { ImageViewer, type ImageViewerEntry } from './image-save-dialog';
import { draftGallery, isDraftImage, type DraftImageAccess } from './draft-image';

function AttachmentIcon({ item, local, cached }: {
  item: DraftAttachment; local: Map<string, string>; cached?: string;
}) {
  const file = !item.reference && isDraftImage(item) ? item.file : null;
  const [url, setUrl] = useState('');
  const [failed, setFailed] = useState<string>();
  useEffect(() => {
    if (!file) return;
    const preview = URL.createObjectURL(file);
    local.set(item.id, preview);
    setUrl(preview);
    return () => {
      local.delete(item.id);
      URL.revokeObjectURL(preview);
    };
  }, [file, item.id, local]);
  const src = item.reference ? cached : url;
  return src && src !== failed ? <img src={src} alt="" onError={() => {
    if (file) local.delete(item.id);
    setFailed(src);
  }} /> :
    <span className="attachment-file-icon" aria-hidden="true">
      <MediaIcon kind={isDraftImage(item) ? 'image' : item.reference ? 'cite' : 'file'} />
    </span>;
}

export function AttachmentTray({ items, error, remove, disabled, progress, onPause, urls, access, editor, preview }: {
  preview: NonNullable<ContextType<typeof AttachmentAccess>>;
  access: DraftImageAccess;
  editor: RefObject<HTMLTextAreaElement | null>;
  urls?: Record<string,string>;
  items: DraftAttachment[]; error: string; remove: (id: string) => void;
  disabled?: boolean; progress?: AttachmentProgress | null; onPause?: () => void;
}) {
  const local = useRef(new Map<string,string>());
  const [deckId, setDeckId] = useState<string>();
  const deck = items.find(item => item.id === deckId);
  const [gallery,setGallery] = useState<{
    images: ImageViewerEntry[]; index: number; start: number; end: number;
  }>();
  useEffect(() => setGallery(undefined), [items]);
  function open(id: string) {
    const input = editor.current;
    const images = draftGallery(items,local.current,urls,access);
    const index = images.findIndex(entry => entry.key === id);
    if (index < 0) return;
    setGallery({ images, index, start: input?.selectionStart ?? 0, end: input?.selectionEnd ?? 0 });
  }
  if (!items.length && !error) return null;
  const active = progress && items[progress.index];
  return <div className="attachment-tray">
    {items.length > 0 && <>
      <small>{t('附件', 'Attachments')} {items.length}/{MAX_ATTACHMENTS}</small>
      <ul>{items.map(item => {
        const { id, file, reference } = item;
        const content = <>
          <AttachmentIcon item={item} local={local.current} cached={reference ? urls?.[file.path] : undefined} />
          <span className="image-preview-details"><strong title={file.name}>{file.name}</strong>
            <small>{reference ? t('电脑原文件', 'Reference') : formatBytes(file.size)}</small>
          </span>
        </>;
        return <li key={id} className="image-preview">
          {isDraftImage(item) || presentationFileType(file.name) ? <button type="button" className="draft-image-open"
            aria-label={t(`预览 ${file.name}`,`Preview ${file.name}`)}
            onClick={() => presentationFileType(file.name) ? setDeckId(id) : open(id)}>{content}</button> : content}
          <button type="button" disabled={disabled} onClick={() => remove(id)}
            aria-label={t(`移除 ${file.name}`, `Remove ${file.name}`)}>×</button>
        </li>;
      })}</ul>
      {deck && <AttachmentAccess.Provider value={deck.reference ? preview : {
        ...preview, progress:null, readFile: async (_path, _signal, limit) => {
          if (limit !== undefined && deck.file.size > limit) throw Error('file_preview_too_large');
          return deck.file;
        },
      }}>
        <FilePreviewWindow key={deck.id} path={deck.reference ? deck.file.path : deck.file.name}
          name={deck.file.name} fileType={attachmentFileType(deck.file.name)?.label} kind="file"
          onClose={() => setDeckId(undefined)} />
      </AttachmentAccess.Provider>}
      {gallery && <ImageViewer images={gallery.images} initialIndex={gallery.index}
        onClose={() => {
          setGallery(undefined);
          editor.current?.setSelectionRange(gallery.start, gallery.end);
        }} />}
    </>}
    {active && !active.reference && progress && <div className="attachment-transfer">
      <small>{progress.index + 1}/{items.length} · {active.file.name}</small>
      <ImageUploadProgress state={progress} kind={isUploadImage(active.file) ? 'image' : 'file'} />
      {onPause && <button className="attachment-pause" type="button" onClick={onPause}>{t('暂停上传', 'Pause upload')}</button>}
    </div>}
    {error && <p className="new-session-error" role="alert">{error}</p>}
  </div>;
}
