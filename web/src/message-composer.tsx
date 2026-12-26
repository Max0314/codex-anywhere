import { useSyncExternalStore, type ReactNode, type RefObject } from 'react';
import { useComposerLayout } from './composer-layout';
import { MAX_ATTACHMENTS } from './attachment-draft';
import { clipboardFiles } from './image-utils';
import { t } from './i18n';
import type { followUpDraft } from './follow-up-draft';
import type { createTextDraft } from './text-draft';

type Props = {
  draft: ReturnType<typeof createTextDraft>;
  composerInput: RefObject<HTMLTextAreaElement | null>;
  expanded: boolean;
  setExpanded: (expanded: boolean) => void;
  online: boolean;
  existing: boolean;
  hasDestination: boolean;
  running: boolean;
  uploading: boolean;
  steeringAvailable: boolean;
  directDesktopDeliveryAvailable: boolean;
  attachmentCount: number;
  suggestedDraft: ReturnType<typeof followUpDraft>;
  pick: () => void;
  addAttachments: (files: File[]) => void;
  send: () => void;
  children: ReactNode;
};

export function MessageComposer({
  draft, composerInput, expanded, setExpanded, online, existing, hasDestination, running, uploading,
  steeringAvailable, directDesktopDeliveryAvailable, attachmentCount, suggestedDraft, pick, addAttachments, send, children,
}: Props) {
  const prompt = useSyncExternalStore(draft.subscribe, draft.get, draft.get);
  const multiline = useComposerLayout(composerInput, prompt, expanded);
  return <footer className={`composer-wrap${expanded?' composer-expanded':''}`}>
    {expanded && <div className="editor-heading"><button type="button" onClick={()=>setExpanded(false)}>{t('收起','Collapse')}</button>
      <span>{prompt.length.toLocaleString()} {t('字','characters')}</span>
      <button type="button" onClick={()=>setExpanded(false)}>{t('完成','Done')}</button></div>}
    {children}
    {online && !prompt && !attachmentCount && suggestedDraft &&
      <div className="follow-up-draft">
        {suggestedDraft.implement && <button type="button" onClick={() => {
          draft.set(suggestedDraft.implement!);
          composerInput.current?.focus();
        }}>{t('按建议实施', 'Implement suggestion')}</button>}
        <button type="button" onClick={() => {
          draft.set(suggestedDraft.analyze);
          composerInput.current?.focus();
        }}>{suggestedDraft.options ? t('比较方案', 'Compare options') : t('进一步分析', 'Analyze further')}</button>
      </div>}
    <div className="composer">
      <button
        className="attach-button"
        type="button"
        onClick={pick}
        disabled={!online || running || uploading || attachmentCount >= MAX_ATTACHMENTS}
        aria-label={t('添加附件', 'Add attachment')}
        title={t(`最多 ${MAX_ATTACHMENTS} 个附件，单个文件最大 100 MiB`, `Up to ${MAX_ATTACHMENTS} attachments, 100 MiB per file`)}
      >＋</button>
      <textarea
        rows={1}
        ref={composerInput}
        aria-label={t('消息','Message')}
        value={prompt}
        onPaste={(event) => {
          if (!online || running || uploading) return;
          const files = clipboardFiles(event.clipboardData);
          if (!files.length) return;
          event.preventDefault();
          addAttachments(files);
        }}
        onChange={(event) => draft.set(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === 'Escape' && expanded) { event.preventDefault(); setExpanded(false); return; }
          if (event.key !== 'Enter') return;
          if (event.ctrlKey || event.metaKey) { event.preventDefault(); send(); }
        }}
        placeholder={uploading
          ? t('正在上传附件…', 'Uploading attachment…')
          : steeringAvailable
            ? t('向当前任务追加指令…', 'Steer the current run…')
            : directDesktopDeliveryAvailable
              ? t('直接发送到当前任务…', 'Send to the current run…')
            : online ? t('发送给当前 Codex…', 'Send to the current Codex…') : t('离线，可继续编辑草稿…', 'Offline. Continue drafting…')}
        disabled={uploading || (!online && !existing)}
      />
      <div className="composer-actions">
        {!expanded && multiline && <button type="button" className="expand-composer" aria-label={t('全屏编辑','Expand editor')}
          onMouseDown={e=>e.preventDefault()} onClick={()=>{setExpanded(true); composerInput.current?.focus({preventScroll:true});}}>⤢</button>}
        <button
            className={`send-button${uploading ? ' uploading' : ''}`}
            disabled={
              !online
              || uploading
              || (running && (!steeringAvailable || attachmentCount > 0))
              || (!draft.hasText() && !attachmentCount)
              || !hasDestination
            }
            onClick={send}
            aria-label={uploading
              ? t('正在发送附件', 'Sending attachment')
              : steeringAvailable
                ? t('追加指令', 'Steer')
                : t('发送', 'Send')}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m4 5 16 7-16 7 3-7-3-7Zm3 7h13" /></svg>
        </button>
      </div>
    </div>
    <small>{steeringAvailable
      ? t('运行中可继续追加文字指令', 'You can steer this run with another text instruction')
      : t('Ctrl/⌘+V 粘贴图片 · Ctrl/⌘+Enter 发送', 'Ctrl/⌘+V to paste an image · Ctrl/⌘+Enter to send')}</small>
  </footer>;
}

export function CreateSessionButton({ draft, disabled, hasAttachments, onClick }: {
  draft: Props['draft']; disabled: boolean; hasAttachments: boolean; onClick: () => void;
}) {
  const hasText = useSyncExternalStore(draft.subscribe, draft.hasText, draft.hasText);
  return <button className="primary-action" type="button"
    disabled={disabled || (!hasText && !hasAttachments)} onClick={onClick}>
    {t('创建并发送', 'Create and send')}
  </button>;
}
