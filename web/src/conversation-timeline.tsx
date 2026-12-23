import {
  lazy, memo, useEffect, useMemo, useRef, useState, type RefObject, type UIEventHandler,
} from 'react';
import {
  resolveTimelineAttachment,
  type KnownAttachment,
  type TimelineItem,
} from './history-utils';
import { ChunkBoundary } from './chunk-boundary';
import { t } from './i18n';
import type { TextPreviewDocument, TurnDiffDocument } from './app-types';
import type { QuestionReply } from '../../src/shared/async-questions';
import { AsyncQuestionCard } from './async-question-card';
import { questionClosures } from './question-state';
import { hiddenInternalContext } from './internal-context';
import type { OpenMessageImages } from './image-save-dialog';

const MessageBubble = lazy(() => import('./message-bubble').then((module) => ({
  default: module.MessageBubble,
})));

export function preloadMessageBubble() {
  // A failed speculative load must not block connecting or fetching history.
  void import('./message-bubble').catch(() => undefined);
}

type ConversationTimelineProps = {
  onEditMessage?: (item: TimelineItem) => void;
  editDisabled?: boolean;
  questionReplyDisabled?: boolean;
  onLatest?: () => void;
  forwardedQuestions?: boolean;
  resolvedQuestionAnswers?: Record<string, string>;
  onQuestionReply?: (replies: QuestionReply[]) => Promise<boolean>;
  messageListRef: RefObject<HTMLDivElement | null>;
  messageContentRef: RefObject<HTMLDivElement | null>;
  threadId: string | null;
  environmentId: string;
  creatingNewSession: boolean;
  initialHistoryLoaded: boolean;
  onRetryHistory?: () => void;
  nextCursor: string | null;
  historyLoading: boolean;
  olderHistoryError: boolean;
  olderHistoryAutoLoadEnabled: boolean;
  timeline: TimelineItem[];
  knownAttachments: Record<string, KnownAttachment>;
  attachmentUrls: Record<string, string>;
  imageOnline?: boolean;
  imageFailures?: Record<string, string>;
  onRetryImage?: (path: string) => void;
  executionActive: boolean;
  executionEnded?: boolean;
  progressAnimationReady: boolean;
  liveProgressItemId: string | null;
  onScroll: UIEventHandler<HTMLDivElement>;
  onLoadOlder: () => void;
  onDownloadFile: (path: string) => void;
  onOpenImages?: OpenMessageImages;
  onObserveImage?: (path: string, element: Element) => (() => void) | undefined;
  onReadTextFile: (path: string) => Promise<TextPreviewDocument>;
  onReadTurnDiff: (turnId: string) => Promise<TurnDiffDocument>;
  onReadVisualization: (path: string) => Promise<string>;
  onReadPreviewImage: (path: string) => Promise<string>;
  onReadWorkbook?: import('./message-bubble').MessageBubbleProps['onReadWorkbook'];
};

export const ConversationTimeline = memo(function ConversationTimeline({
  onEditMessage, editDisabled,
  questionReplyDisabled = true,
  onLatest,
  forwardedQuestions = false,
  resolvedQuestionAnswers,
  onQuestionReply,
  messageListRef,
  messageContentRef,
  threadId,
  environmentId,
  creatingNewSession,
  initialHistoryLoaded,
  onRetryHistory,
  nextCursor,
  historyLoading,
  olderHistoryError,
  olderHistoryAutoLoadEnabled,
  timeline,
  knownAttachments,
  attachmentUrls,
  imageOnline,
  imageFailures,
  onRetryImage,
  executionActive,
  executionEnded,
  progressAnimationReady,
  liveProgressItemId,
  onScroll,
  onLoadOlder,
  onDownloadFile,
  onOpenImages,
  onObserveImage,
  onReadTextFile,
  onReadTurnDiff,
  onReadVisualization,
  onReadPreviewImage,
  onReadWorkbook,
}: ConversationTimelineProps) {
  const olderHistorySentinelRef = useRef<HTMLButtonElement | null>(null);
  const questionAnswers = useMemo(() => new Map([...timeline.flatMap((item) => (
    item.kind === 'user' && (!item.transient || item.completedAt)
      ? (item.questionReplies || []).map((reply) => [reply.questionItemId, reply.answer] as const) : []
  )), ...Object.entries(resolvedQuestionAnswers || {})]), [timeline, resolvedQuestionAnswers]);
  const resolvedItems = useMemo(() => timeline.filter(item => !hiddenInternalContext(item)).map((item) => {
    const attachment = resolveTimelineAttachment(item, threadId, knownAttachments, environmentId);
    return {
      attachment,
      item: attachment && !item.attachment ? { ...item, attachment } : item,
    };
  }), [environmentId, knownAttachments, threadId, timeline]);
  const awaitingVisibleHistory = Boolean(
    threadId && !timeline.length && historyLoading,
  );
  useEffect(() => {
    const root = messageListRef.current;
    const sentinel = olderHistorySentinelRef.current;
    if (!root || !sentinel || !threadId || !initialHistoryLoaded || !nextCursor
      || !olderHistoryAutoLoadEnabled
      || historyLoading || olderHistoryError || typeof IntersectionObserver === 'undefined') return undefined;
    let requested = false;
    const observer = new IntersectionObserver((entries) => {
      if (!requested && root.clientHeight > 0 && root.scrollHeight - root.clientHeight - root.scrollTop > 2
        && entries.some((entry) => entry.isIntersecting)) {
        requested = true;
        onLoadOlder();
      }
    }, { root, rootMargin: '160px 0px 0px', threshold: 0 });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [
    historyLoading, initialHistoryLoaded, messageListRef, nextCursor, olderHistoryAutoLoadEnabled,
    olderHistoryError, onLoadOlder, threadId,
  ]);

  const [dismissed, setDismissed]=useState<string[]>([]);
  useEffect(()=>setDismissed([]),[environmentId,threadId]);
  const closed=useMemo(()=>questionClosures(resolvedItems,executionEnded),[resolvedItems,executionEnded]);
  const closure=(item:TimelineItem)=>closed.get(item.id) || (dismissed.includes(item.questions![0].id)?'dismissed':undefined);
  const pending = resolvedItems.reduce((n,{item})=>n+(item.questions?.length && !closure(item)?item.questions.filter(q=>!questionAnswers.has(q.id)).length:0),0);
  return (
    <div className="conversation-history">
      {!!pending && onQuestionReply && <button className="question-jump" type="button" onClick={() => {
        messageListRef.current?.querySelector('form.async-question-card[data-waiting]')?.scrollIntoView({block:'start'});
      }}>{t(`待回答 · ${pending} 个问题`,`Questions to answer · ${pending}`)} <span aria-hidden="true">›</span></button>}
      <div className="message-list" ref={messageListRef} onScroll={onScroll}>
      <div className="message-list-content" ref={messageContentRef}>
        {onRetryHistory && <button type="button" className="load-older failed" onClick={onRetryHistory}>
          {t('最近记录未加载完整，点击重试', 'Recent messages incomplete. Tap to retry')}
        </button>}
        {threadId && initialHistoryLoaded && nextCursor && (
          <button
            ref={olderHistorySentinelRef}
            className={`load-older${historyLoading ? ' loading' : ''}${olderHistoryError ? ' failed' : ''}`}
            disabled={historyLoading}
            aria-busy={historyLoading}
            aria-live="polite"
            onClick={onLoadOlder}
          >
            {historyLoading && <span className="load-older-spinner" aria-hidden="true" />}
            <span>{historyLoading
              ? t('正在加载更早记录…', 'Loading older messages…')
              : olderHistoryError
                ? t('加载失败，点击重试', 'Loading failed. Tap to retry')
                : t('加载更早记录', 'Load older messages')}</span>
          </button>
        )}
        {awaitingVisibleHistory && (
          <div className="history-skeleton">{t('正在加载最近记录…', 'Loading recent messages…')}</div>
        )}
        {!timeline.length && !awaitingVisibleHistory && !onRetryHistory && (
          <div className="empty-conversation">
            <div className="brand-mark small">C</div>
            <h2>{threadId
              ? t('这个分页暂无消息', 'No messages on this page')
              : creatingNewSession
                ? t('创建一个新会话', 'Create a new session')
                : t('选择已有会话', 'Choose an existing session')}</h2>
            <p>{threadId
              ? nextCursor
                ? t('这段记录没有可展示的消息，可点击上方按钮继续加载更早记录。', 'This range has no displayable messages. Use the button above to load earlier records.')
                : t('当前会话尚无可展示的消息。', 'This session has no displayable messages yet.')
              : creatingNewSession
                ? t('选择本机项目目录后，第一条消息将在该目录中运行。', 'Choose a local project directory; the first message will run there.')
                : t('打开左上角菜单选择会话；新会话入口也已移入菜单。', 'Open the top-left menu to choose a session or start a new one.')}</p>
          </div>
        )}
        <ChunkBoundary fallback={<div className="conversation-render-placeholder" aria-hidden="true" />}>
          {resolvedItems.map(({ item, attachment }) => item.questions ? (
            <AsyncQuestionCard
              key={`${environmentId}:${threadId}:${item.questions.map((question) => question.id).join(':')}`}
              timelineId={item.id} questions={item.questions} answers={questionAnswers}
              closure={closure(item)} onDismiss={()=>setDismissed(ids=>[...ids.slice(-127),item.questions![0].id])}
              disabled={questionReplyDisabled} onReply={onQuestionReply}
              forwarded={forwardedQuestions}
            />
          ) : (
            <MessageBubble
              key={item.id}
              item={item}
              onEditMessage={onEditMessage} editDisabled={editDisabled}
              active={executionActive && (item.kind === 'progress'
                ? progressAnimationReady && item.id === liveProgressItemId
                : Boolean(item.transient))}
              imageSource={attachment ? attachmentUrls[attachment.path] : undefined}
              imageOnline={attachment ? imageOnline : undefined}
              attachmentPreview
              imageFailure={attachment ? imageFailures?.[attachment.path] : undefined}
              onRetryImage={onRetryImage}
              onDownloadFile={onDownloadFile}
              onOpenImages={onOpenImages}
              onObserveImage={onObserveImage}
              onReadTextFile={onReadTextFile}
              onReadTurnDiff={onReadTurnDiff}
              onReadVisualization={onReadVisualization}
              onReadPreviewImage={onReadPreviewImage}
              onReadWorkbook={onReadWorkbook}
            />
          ))}
        </ChunkBoundary>
      </div>
      </div>
      {olderHistoryAutoLoadEnabled && onLatest && <button className="jump-latest" type="button" onClick={onLatest}
        aria-label={t('回到最新消息', 'Jump to latest')} title={t('回到最新消息', 'Jump to latest')}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v16m-7-7 7 7 7-7"/></svg>
      </button>}
    </div>
  );
});
