import { useCallback, useState, type SetStateAction } from 'react';
import { MAX_UPLOAD_BYTES } from '../../src/shared/file-upload';
import { isUploadImage } from './image-utils';
import { t } from './i18n';

export const MAX_ATTACHMENTS = 5;
export type DraftAttachment = { id: string; file: File };
type Draft = { items: DraftAttachment[]; error: string };

export function appendAttachments(items: DraftAttachment[], choices: DraftAttachment[]): Draft {
  const next = [...items];
  const errors: string[] = [];
  for (const choice of choices) {
    if (next.length >= MAX_ATTACHMENTS) {
      errors.push(t('每条消息最多 5 个附件，其余未添加。', 'Up to 5 attachments per message. The remaining files were skipped.'));
      break;
    }
    if (!isUploadImage(choice.file) && choice.file.size > MAX_UPLOAD_BYTES) {
      errors.push(t(`${choice.file.name} 超过 100 MiB。`, `${choice.file.name} exceeds 100 MiB.`));
      continue;
    }
    next.push(choice);
  }
  return { items: next, error: errors.join(' ') };
}

export function useAttachmentDraft() {
  const [draft, setDraft] = useState<Draft>({ items: [], error: '' });
  const setItems = useCallback((value: SetStateAction<DraftAttachment[]>) => {
    setDraft(current => ({ items: typeof value === 'function' ? value(current.items) : value, error: '' }));
  }, []);
  const add = useCallback((files: File[]) => {
    if (!files.length) return;
    const choices = files.map(file => ({ id: crypto.randomUUID(), file }));
    setDraft(current => appendAttachments(current.items, choices));
  }, []);
  const remove = useCallback((id: string) => setItems(items => items.filter(item => item.id !== id)), [setItems]);
  const setError = useCallback((error: string) => setDraft(current => ({ ...current, error })), []);
  return { ...draft, setItems, add, remove, setError };
}
