import type { TimelineItem } from './history-utils';

export type QuestionClosure = 'continued' | 'ended' | 'dismissed';
// Display only. A later message isn't an answer and confers no approval.
export function questionClosures(items: ReadonlyArray<{ item: TimelineItem }>, ended = false) {
  const result = new Map<string, QuestionClosure>();
  let continued = false;
  for (let i = items.length - 1; i >= 0; i--) {
    const { item } = items[i];
    if (item.questions?.length) {
      if (continued) result.set(item.id, 'continued');
      else if (item.questionEnded || ended) result.set(item.id, 'ended');
    }
    if (
      item.kind === 'user' &&
      !item.questionReplies?.length &&
      (!item.transient || item.completedAt) &&
      item.text.trim() &&
      !/^\s*<(?:send_user_message_question_reply|codex_delegation|environment_context|permissions instructions)\b/.test(
        item.text,
      )
    )
      continued = true;
  }
  return result;
}
