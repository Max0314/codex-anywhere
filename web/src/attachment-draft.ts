import { useCallback, useState, type SetStateAction } from 'react';
import { MAX_UPLOAD_BYTES } from '../../src/shared/file-upload';
import { makeId } from './browser-compat';
import { isUploadImage } from './image-utils';
import { t } from './i18n';

export const MAX_ATTACHMENTS = 20;
export type ConversationFile = { name: string; path: string };
export type DraftAttachment = { id: string; file: File; reference?: false }
  | { id: string; file: ConversationFile; reference: true };
type Draft = { items: DraftAttachment[]; error: string };
const emptyDraft: Draft = { items: [], error: '' };

export function appendAttachments(items: DraftAttachment[], choices: DraftAttachment[]): Draft {
  const next = [...items];
  const errors: string[] = [];
  for (const choice of choices) {
    if (next.length >= MAX_ATTACHMENTS) {
      errors.push(t(`每条消息最多 ${MAX_ATTACHMENTS} 个附件，其余未添加。`, `Up to ${MAX_ATTACHMENTS} attachments per message. The remaining files were skipped.`));
      break;
    }
    if (choice.reference && next.some(item => item.reference && item.file.path === choice.file.path)) continue;
    if (!choice.reference && !isUploadImage(choice.file) && choice.file.size > MAX_UPLOAD_BYTES) {
      errors.push(t(`${choice.file.name} 超过 100 MiB。`, `${choice.file.name} exceeds 100 MiB.`));
      continue;
    }
    next.push(choice);
  }
  return { items: next, error: errors.join(' ') };
}

export function useAttachmentDraft(key = '') {
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const setDraftFor = useCallback((key: string, change: (current: Draft) => Draft) => {
    setDrafts(current => {
      const next = change(current[key] || emptyDraft);
      if (next.items.length || next.error) return { ...current, [key]: next };
      if (!current[key]) return current;
      const remaining = { ...current };
      delete remaining[key];
      return remaining;
    });
  }, []);
  const setDraft = useCallback((change: (current: Draft) => Draft) => setDraftFor(key, change), [key, setDraftFor]);
  const setItemsFor = useCallback((key: string, items: DraftAttachment[]) =>
    setDraftFor(key, () => ({ items, error: '' })), [setDraftFor]);
  const draft = drafts[key] || emptyDraft;
  const setItems = useCallback((value: SetStateAction<DraftAttachment[]>) => {
    setDraft(current => ({ items: typeof value === 'function' ? value(current.items) : value, error: '' }));
  }, [setDraft]);
  const add = useCallback((files: File[]) => {
    if (!files.length) return;
    const choices = files.map(file => ({ id: makeId(), file }));
    setDraft(current => appendAttachments(current.items, choices));
  }, [setDraft]);
  const cite = useCallback((files: ConversationFile[]) => {
    const choices = files.map(file => ({ id: makeId(), file, reference: true as const }));
    setDraft(current => appendAttachments(current.items, choices));
  }, [setDraft]);
  const remove = useCallback((id: string) => setItems(items => items.filter(item => item.id !== id)), [setItems]);
  const setError = useCallback((error: string) => setDraft(current => ({ ...current, error })), [setDraft]);
  return { ...draft, setItems, setItemsFor, add, cite, remove, setError,
    hasDraft: () => Object.values(drafts).some(draft => draft.items.length > 0) };
}
