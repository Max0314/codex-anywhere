import { useEffect, useState } from 'react';
import { MAX_ATTACHMENTS, type DraftAttachment } from './attachment-draft';
import type { AttachmentProgress } from './file-upload';
import { ImageUploadProgress } from './image-upload-progress';
import { formatBytes, isUploadImage } from './image-utils';
import { t } from './i18n';

function AttachmentIcon({ file }: { file: File }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    if (!isUploadImage(file)) return;
    const preview = URL.createObjectURL(file);
    setUrl(preview);
    return () => URL.revokeObjectURL(preview);
  }, [file]);
  return url ? <img src={url} alt="" /> : <span className="attachment-file-icon" aria-hidden="true">▤</span>;
}

export function AttachmentTray({ items, error, remove, disabled, progress, onPause }: {
  items: DraftAttachment[]; error: string; remove: (id: string) => void;
  disabled?: boolean; progress?: AttachmentProgress | null; onPause?: () => void;
}) {
  if (!items.length && !error) return null;
  const active = progress && items[progress.index];
  return <div className="attachment-tray">
    {items.length > 0 && <>
      <small>{t('附件', 'Attachments')} {items.length}/{MAX_ATTACHMENTS}</small>
      <ul>{items.map(({ id, file }) => <li key={id} className="image-preview">
        <AttachmentIcon file={file} />
        <div className="image-preview-details"><strong title={file.name}>{file.name}</strong><small>{formatBytes(file.size)}</small></div>
        <button type="button" disabled={disabled} onClick={() => remove(id)}
          aria-label={t(`移除 ${file.name}`, `Remove ${file.name}`)}>×</button>
      </li>)}</ul>
    </>}
    {active && progress && <div className="attachment-transfer">
      <small>{progress.index + 1}/{items.length} · {active.file.name}</small>
      <ImageUploadProgress state={progress} kind={isUploadImage(active.file) ? 'image' : 'file'} />
      {onPause && <button className="attachment-pause" type="button" onClick={onPause}>{t('暂停上传', 'Pause upload')}</button>}
    </div>}
    {error && <p className="new-session-error" role="alert">{error}</p>}
  </div>;
}
