import { checkAbort } from './browser-compat';
import type { HistoryPage } from './app-types';
import type { BridgeRequest } from './bridge-request-manager';
import { attachLatestAssistantFileChanges, historyItems, mergeHistorySnapshot, prependHistoryPage, type TimelineItem } from './history-utils';

// The live tail can already cover several older cursor windows. Only follow
// overlaps on an explicit older read. Keep the head and polling paths single-shot.
export async function loadOlderHistory(
  request: BridgeRequest, threadId: string, cursor: string, limit: number,
  current: TimelineItem[], signal: AbortSignal,
) {
  const seen = new Set<string>();
  const until = performance.now() + 2000;
  const replies: NonNullable<HistoryPage['questionReplies']> = [];
  const skipped: string[] = [];
  const pages: TimelineItem[][] = [];
  let merged = current;
  type Result = Awaited<ReturnType<typeof loadHistoryPage>>;
  let last: Result | undefined;
  const finish = (result: Result, partialError?: Error) => {
    const page = replies.length || skipped.length
      ? { ...result.page, questionReplies: replies, skippedQuestionIds: skipped }
      : result.page;
    const mergeOlder = (view: TimelineItem[]) => view === current ? merged :
      pages.reduce((rows, earlier) => prependHistoryPage(earlier, rows), view);
    return { ...result, page, partialError, mergeOlder };
  };
  for (;;) {
    checkAbort(signal);
    seen.add(cursor);
    let result: Result;
    try {
      result = await loadHistoryPage(request, threadId, cursor, limit, undefined, undefined, signal);
    } catch (error) {
      checkAbort(signal);
      if (!last) throw error;
      return finish(last, error instanceof Error ? error : Error('history_unavailable'));
    }
    const { page, items } = result;
    const next = page.nextCursor;
    if (next && seen.has(next)) throw Error('history_cursor_stalled');
    // A page can extend a progress paragraph without adding a single row.
    // Keep the extra text, but keep going so the reader sees an earlier row.
    pages.push(items);
    merged = prependHistoryPage(items, merged);
    last = result;
    if (page.questionReplies) replies.unshift(...page.questionReplies);
    if (page.skippedQuestionIds) skipped.unshift(...page.skippedQuestionIds);
    if (!next || seen.size >= 8 || performance.now() >= until || merged.length > current.length) return finish(result);
    cursor = next;
  }
}

// Pagination may overlap the first live read, but a new head invalidates both
// old reads (notably after an edit). Abort removes obsolete frames from replay.
export class HistoryReads {
  private head?: AbortController;
  private older?: AbortController;
  start(cursor: string | null) {
    if (!cursor) this.cancel();
    else this.older?.abort();
    const read = new AbortController();
    if (cursor) this.older = read;
    else this.head = read;
    return read.signal;
  }
  cancel() {
    this.head?.abort();
    this.older?.abort();
    this.head = this.older = undefined;
  }
}

export async function loadHistoryPage(
  request: BridgeRequest, threadId: string, cursor: string | null, limit: number,
  onConversation?: (result: { page: HistoryPage; items: ReturnType<typeof historyItems> }) => void,
  firstPage?: HistoryPage,
  signal?: AbortSignal,
  onSlowHead?: (items:ReturnType<typeof historyItems>)=>void,
) {
  const project = (page: HistoryPage) => attachLatestAssistantFileChanges(historyItems(page.turns, page.source), page.turnProgress);
  let projected: ReturnType<typeof project> | undefined;
  const started=performance.now();
  let fallback:ReturnType<typeof setTimeout>|undefined;
  const results = await Promise.allSettled([
    (firstPage ? Promise.resolve(firstPage) : request<HistoryPage>('session.turns.list',
      { threadId, cursor, limit, mode: 'conversation' }, { signal, timeoutMs: 20_000 })).then(page => {
      checkAbort(signal);
      projected = project(page);
      if (!cursor) onConversation?.({ page, items: projected });
      return page;
    }),
    cursor ? Promise.resolve(null) : request<HistoryPage>(
      'session.turns.list', { threadId, limit: 2, mode: 'live' }, { timeoutMs: 5_000, ...(signal && { signal }) },
    ).then(page=>{
      if(!projected && onSlowHead && page?.turns?.length)fallback=setTimeout(()=>{
        if(!projected && !signal?.aborted)onSlowHead(project(page));
      },Math.max(0,800-(performance.now()-started)));
      return page;
    }).catch(() => null),
  ]);
  clearTimeout(fallback);
  checkAbort(signal);
  const historyFailed = results[0].status === 'rejected';
  const live = results[1].status === 'fulfilled' ? results[1].value : null;
  const page = results[0].status === 'fulfilled' ? results[0].value : live;
  if (!page) throw results[0].status === 'rejected' ? results[0].reason : new Error('history_unavailable');
  const current = historyFailed ? project(page) : projected!;
  const snapshot = live?.turns.length ? live : null;
  if (!snapshot || historyFailed) return { page, snapshot, items: current, historyFailed };
  const latest = project(snapshot);
  const turnIds = new Set(latest.map((item) => item.historyTurnId).filter((id): id is string => Boolean(id)));
  // A bounded live tail can omit the user's input or a final answer that the
  // summary already has. Retain those messages when adding process details.
  const missing = current.filter((item) => turnIds.has(item.historyTurnId || '')
    && (item.kind === 'user' || item.kind === 'assistant')
    && !latest.some((other) => other.historyTurnId === item.historyTurnId && other.kind === item.kind
      && other.text === item.text && other.attachment?.path === item.attachment?.path));
  const combined: typeof latest = [];
  for (let index = 0; index < latest.length; index++) {
    const item = latest[index];
    if (latest[index - 1]?.historyTurnId !== item.historyTurnId) {
      combined.push(...missing.filter((saved) => saved.historyTurnId === item.historyTurnId && saved.kind === 'user'));
    }
    combined.push(item);
    if (latest[index + 1]?.historyTurnId !== item.historyTurnId) {
      combined.push(...missing.filter((saved) => saved.historyTurnId === item.historyTurnId && saved.kind === 'assistant'));
    }
  }
  // Parallel reads can straddle completion. Do not turn an already completed
  // summary back into a running task just because the live read finished first.
  const newest = page.turns[0];
  const liveId = snapshot.activityId || snapshot.turns[0]?.id;
  const pageId = page.activityId || newest?.id;
  const laterRollout = page.source === 'rolloutPage' && snapshot.source === 'rolloutTail'
    && page.fileSize !== undefined && snapshot.fileSize !== undefined && page.fileSize > snapshot.fileSize;
  const completed = newest && pageId === liveId && /^(completed|failed)$/.test(newest.status || '')
    && snapshot.turns[0]?.status === 'inProgress';
  const summaryHasNewerTurn = pageId !== liveId && (page.turns.some(turn => turn.id === liveId)
    || (laterRollout && !!page.activityId));
  return {
    historyFailed,
    page, snapshot: summaryHasNewerTurn ? page
      : completed ? { ...snapshot, compactionStartedAt: null, turns: [{ ...snapshot.turns[0], status: newest.status }, ...snapshot.turns.slice(1)] } : snapshot,
    items: mergeHistorySnapshot(current, combined, turnIds, { partial: true }),
  };
}
