import { useRef, useState } from 'react';
import type { AsyncQuestion, QuestionReply } from '../../src/shared/async-questions';
import { t } from './i18n';

export function AsyncQuestionCard({
  questions,
  answers,
  disabled,
  onReply,
  timelineId,
  forwarded = false,
  closure, onDismiss,
}: {
  timelineId?: string;
  forwarded?: boolean;
  closure?:import('./question-state').QuestionClosure;
  onDismiss?:()=>void;
  questions: AsyncQuestion[];
  answers: ReadonlyMap<string, string>;
  disabled: boolean;
  onReply?: (replies: QuestionReply[]) => Promise<boolean>;
}) {
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [picks, setPicks] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [failed, setFailed] = useState(false);
  const inFlight = useRef(false);
  const pending = questions.filter((question) => !answers.has(question.id));
  const answerFor = (id: string) =>
    [Object.hasOwn(picks, id) ? picks[id] : '', Object.hasOwn(drafts, id) ? drafts[id].trim() : '']
      .filter(Boolean)
      .join('\n');
  const count = pending.filter((q) => answerFor(q.id)).length;
  const tooLong = pending.some((q) => answerFor(q.id).length > 16_000);
  const ready = pending.length > 0 && count === pending.length && !tooLong;

  async function submit() {
    if (!onReply || disabled || !ready || inFlight.current) return;
    inFlight.current = true;
    setSubmitting(true);
    setFailed(false);
    try {
      const sent = await onReply(
        pending.map((question) => ({
          questionItemId: question.id,
          question: question.title,
          answer: answerFor(question.id),
        })),
      );
      setFailed(!sent);
    } catch {
      setFailed(true);
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  }

  if (pending.length === 0)
    return (
      <details data-timeline-id={timelineId} className="async-question-card answered">
        <summary>
          <span className="async-question-status">
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="m3 8 3 3 7-7" />
            </svg>
            {questions.some(q=>answers.get(q.id)==='') ? (questions.every(q=>answers.get(q.id)==='')?t('已跳过','Skipped'):t('已处理','Resolved')) : questions.length > 1
              ? t(`已回答 ${questions.length} 个问题`, `${questions.length} questions answered`)
              : t('已回答', 'Answered')}
          </span>
          <svg className="async-question-chevron" viewBox="0 0 16 16" aria-hidden="true">
            <path d="m5 6 3 3 3-3" />
          </svg>
        </summary>
        <div className="async-question-history">
          {questions.map((question) => (
            <section key={question.id}>
              <p className="async-question-title">{question.title}</p>
              <p className="async-question-answer">{answers.get(question.id)||t('已跳过','Skipped')}</p>
            </section>
          ))}
        </div>
      </details>
    );

  const form=(
    <form
      data-waiting={closure?undefined:true}
      data-timeline-id={closure?undefined:timelineId}
      className="async-question-card"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <strong>
        {t('需要你补充信息', 'Your input is requested')} · {count}/{pending.length}
      </strong>
      {questions.map((question) => {
        const answer = answers.get(question.id);
        return (
          <fieldset key={question.id} disabled={disabled || submitting || answer !== undefined}>
            <legend>{question.title}</legend>
            {answer !== undefined ? (
              <p className="async-question-answer">{answer||t('已跳过','Skipped')}</p>
            ) : (
              <>
                {question.options.length > 0 && (
                  <div className="async-question-options">
                    {question.options.map((option, index) => (
                      <label key={index}>
                        <input
                          type="radio"
                          name={question.id}
                          value={option}
                          checked={picks[question.id] === option}
                          onChange={() => setPicks((current) => ({ ...current, [question.id]: option }))}
                        />
                        <span>
                          {option}
                          {question.descriptions?.[index] && <small>{question.descriptions[index]}</small>}
                        </span>
                      </label>
                    ))}
                  </div>
                )}
                {Object.hasOwn(picks, question.id) && picks[question.id] && (
                  <button
                    type="button"
                    className="clear-choice"
                    onClick={() => setPicks((current) => ({ ...current, [question.id]: '' }))}
                  >
                    {t('取消选择', 'Clear selection')}
                  </button>
                )}
                <textarea
                  rows={2}
                  maxLength={16_000}
                  value={Object.hasOwn(drafts, question.id) ? drafts[question.id] : ''}
                  aria-label={t(`回答：${question.title}`, `Answer: ${question.title}`)}
                  placeholder={
                    picks[question.id]
                      ? t('补充说明（选填）', 'Add details (optional)')
                      : question.options.length
                        ? t('也可以输入自己的回答', 'Or enter your own answer')
                        : t('输入回答…', 'Enter your answer…')
                  }
                  onChange={(event) => setDrafts((current) => ({ ...current, [question.id]: event.target.value }))}
                />
              </>
            )}
          </fieldset>
        );
      })}
      {forwarded && <p className="question-delivery-note">
        {t('回答将作为消息发给 Codex。电脑端可能仍显示问题，无需重复回答。',
          'Your answer goes to Codex as a message. If the desktop question stays open, you don’t need to answer twice.')}
      </p>}
      {pending.length > 0 && (
        <div className="async-question-actions">
          {tooLong && (
            <span role="alert">
              {t(
                '每题回答含选项不能超过 16000 字。',
                'Limit each answer to 16,000 characters including the selected option.',
              )}
            </span>
          )}
          {failed && <span role="alert">{t('回答未发送，请重试。', 'Answer was not sent. Please retry.')}</span>}
          {!closure && onDismiss && <button type="button" disabled={submitting} onClick={onDismiss}>{t('收起','Dismiss')}</button>}
          <button type="submit" disabled={disabled || submitting || !ready || !onReply}>
            {submitting ? t('正在发送…', 'Sending…') : t('发送回答', 'Send answer')}
          </button>
        </div>
      )}
    </form>
  );
  if(!closure)return form;
  return <details data-timeline-id={timelineId} className="async-question-card answered">
    <summary><span>{closure==='continued'?t('已继续对话','Conversation continued'):closure==='ended'?t('本轮已结束','Turn ended'):t('问题已收起','Dismissed')}</span>
      <span>{t('展开问题','View questions')}</span></summary>
    {form}
  </details>;
}
