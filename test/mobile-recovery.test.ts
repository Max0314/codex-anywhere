import assert from 'node:assert/strict';
import test from 'node:test';
import { AccessCheck, readAccess } from '../web/src/access-check.js';
import { prepareAccountIdentity } from '../web/src/device-identity.js';
import { ConnectionProbe, computerState, watchBrowserLogin } from '../web/src/connection-probe.js';
import { cachePreview, timelineImageQueue } from '../web/src/timeline-images.js';
import { HistoryReads, loadHistoryPage, loadOlderHistory } from '../web/src/history-page-loader.js';
import { historyFingerprint, mergeHistorySnapshot, type TimelineItem } from '../web/src/history-utils.js';
import { BridgeRequestManager, type BridgeRequest } from '../web/src/bridge-request-manager.js';
import type { HistoryPage } from '../web/src/app-types.js';

test('foreground verification supersedes a poll and coalesces later wakes and polls', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const checks = new AccessCheck();
  const fail = () => assert.fail('unexpected expiration');
  const poll = checks.begin(false, false, fail)!;
  const restore = checks.begin(true, false, fail)!;
  assert.ok(poll.signal.aborted);
  poll.finish();
  for (const wake of [false, true, false, true, false]) assert.equal(checks.begin(wake, false, fail), undefined);
  assert.equal(restore.signal.aborted, false);
  restore.finish();
  t.mock.timers.tick(12000);
  assert.ok(checks.begin(false, false, fail));
  checks.cancel();
});

test('foreground access retries a stalled body once within the same deadline and honors denial', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const checks = new AccessCheck();
  const attempt = checks.begin(true, false, () => assert.fail('unexpected expiration'))!;
  const signals: AbortSignal[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const signal = init.signal!;
    signals.push(signal);
    if (signals.length === 1) return { ok: true, json: () => new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(new Error('stalled body')));
    }) };
    return Response.json({ error: 'device_revoked' }, { status: 403 });
  });
  const result = readAccess(attempt.signal, true, true);
  await Promise.resolve();
  t.mock.timers.tick(2999);
  assert.equal(signals.length, 1);
  t.mock.timers.tick(1);
  assert.equal((await result).revoked, true);
  assert.ok(signals[0].aborted);
  assert.equal(signals[1], attempt.signal);
  attempt.finish();
  assert.equal((await readAccess(attempt.signal, true, true)).response.status, 403);
  assert.equal(signals.length, 3);
});

test('foreground access cancels without retry on hide and never retries a normal poll', async t => {
  const calls = t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) =>
    new Promise((_, reject) => init.signal!.addEventListener('abort', () => reject(new TypeError('cancelled')))));
  for (const restoring of [true, false]) {
    const controller = new AbortController();
    const request = readAccess(controller.signal, true, restoring);
    controller.abort();
    await assert.rejects(request, /cancelled/);
  }
  assert.equal(calls.mock.callCount(), 2);
});

test('a suspended identity database can be retried without caching the abandoned open', async t => {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  const opens: Partial<IDBOpenDBRequest>[] = [];
  Object.defineProperty(globalThis,'indexedDB',{configurable:true,value:{open(){
    const request = {};
    opens.push(request);
    return request;
  }}});
  t.after(() => {
    if (saved) Object.defineProperty(globalThis,'indexedDB',saved);
    else Reflect.deleteProperty(globalThis,'indexedDB');
  });
  const controller = new AbortController();
  const slow = prepareAccountIdentity('phone',false,controller.signal);
  controller.abort();
  const fresh = prepareAccountIdentity('phone',false);
  await assert.rejects(slow,/abort/i);
  assert.equal(opens.length,2);
  assert.equal(prepareAccountIdentity('phone',false),fresh);
  let closed = false;
  Object.assign(opens[0],{result:{close:()=>{closed=true;}}});
  (opens[0] as IDBOpenDBRequest).onsuccess!(new Event('success'));
  assert.ok(closed);
  Object.assign(opens[1],{error:Error('unavailable')});
  (opens[1] as IDBOpenDBRequest).onerror!(new Event('error'));
  await assert.rejects(fresh,/unavailable/);
});

test('identity changes invalidate stale responses without extending the restore deadline', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const checks = new AccessCheck();
  let expired = 0;
  const begin = () => checks.begin(true, true, () => expired++)!;
  const first = begin();
  t.mock.timers.tick(8000);
  const second = begin();
  assert.equal(first.signal.aborted, true);
  first.finish();
  t.mock.timers.tick(1000);
  assert.equal(second.signal.aborted, true);
  assert.equal(expired, 1);
  const retry = begin();
  second.finish();
  checks.cancel();
  assert.ok(retry.signal.aborted);
  t.mock.timers.tick(10000);
  assert.equal(expired, 1);
});

test('only a stalled current login reconnects and unknown presence is distinct from offline', t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const retries: string[] = [];
  watchBrowserLogin(() => false, () => retries.push('old'));
  watchBrowserLogin(() => true, () => retries.push('complete'))();
  watchBrowserLogin(() => true, () => retries.push('pending'));
  t.mock.timers.tick(12000);
  assert.deepEqual(retries,['pending']);
  assert.equal(computerState(false,false,false), '确认中');
  assert.equal(computerState(true,false,false), '离线');
  assert.equal(computerState(true,true,false), '连接中');
  assert.equal(computerState(true,true,true), '在线');
});

test('older reads skip overlapping live items, retain answers and stop at the first new page', async () => {
  const page = (id: string, nextCursor: string | null): HistoryPage => ({
    threadId: 'one', nextCursor, skippedQuestionIds: ['skip-' + nextCursor],
    turns: [{id, status:'completed', items:[{id, type:'agentMessage', text:id}]}],
  });
  const calls: string[] = [];
  const request = (async (_action, p) => {
    calls.push(String(p.cursor));
    const i = Number(p.cursor);
    return page(i < 4 ? 'known' : 'older', String(i+1));
  }) as BridgeRequest;
  const current = (await loadHistoryPage(request,'one','0',6)).items;
  const result = await loadOlderHistory(request,'one','1',6,current,new AbortController().signal);
  assert.deepEqual(calls,['0','1','2','3','4']);
  assert.equal(result.items[0].text,'older');
  assert.deepEqual(result.page.skippedQuestionIds,['skip-5','skip-4','skip-3','skip-2']);
});

test('older pagination is bounded, rejects cycles and honours cancellation', async () => {
  const controller = new AbortController();
  let reads = 0;
  const request = (async () => ({threadId:'one', turns:[], nextCursor:String(++reads)})) as BridgeRequest;
  const load = () => loadOlderHistory(request,'one','0',6,[],controller.signal);
  assert.equal((await load()).page.nextCursor,'8');
  reads = -1;
  await assert.rejects(load(), /cursor_stalled/);
  controller.abort();
  await assert.rejects(load(), /abort/i);
  assert.equal(reads,0);
});

test('a stalled image leaves slots for newly visible rows, retrying only timeouts once', async () => {
  const calls:string[] = [];
  let finish!: () => void;
  const wait = new Promise<void>(resolve => {finish = resolve;});
  const request = (async (_action, p, options) => {
    calls.push(p.path + '/' + options?.timeoutMs);
    if (p.path === 'slow') await wait;
    if (p.path === 'timeout') throw Error('request_timeout');
    if (p.path === 'missing') throw Error('file_missing');
    return {mimeType:'image/png', data:'aA=='};
  }) as BridgeRequest;
  const enqueue = timelineImageQueue(request, new AbortController().signal, () => {});
  const images = (...paths:string[]) => paths.map(path => ({path,name:path}));
  const first = enqueue(images('slow'));
  await enqueue(images('slow','timeout','missing','new'));
  assert.deepEqual(calls,['slow/10000','timeout/10000','missing/10000','new/10000','timeout/20000']);
  finish();
  await first;
});

test('wake joins the heartbeat, refreshes only on receipt and coalesces rapid switches', () => {
  const probe = new ConnectionProbe();
  const socket = {} as WebSocket;
  const fail = () => assert.fail('unexpected timeout');
  assert.equal(probe.start(socket, false, fail), true);
  assert.equal(probe.start(socket, true, fail), false);
  assert.equal(probe.received({} as WebSocket), undefined);
  assert.equal(probe.received(socket, 10), 'resume');
  assert.equal(probe.received(socket, 11), undefined);
  probe.start(socket, true, fail);
  assert.equal(probe.received(socket, 1000), 'alive');
  probe.start(socket, true, fail);
  assert.equal(probe.received(socket, 5010), 'resume');
});

test('long wake verifies only the selected PC, ignores relay traffic and cancels a stale request before replay', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const probe = new ConnectionProbe(), socket = {} as WebSocket;
  const calls: string[] = [];
  const retry = () => calls.push('retry');
  const signals: AbortSignal[] = [];
  const replies: (() => void)[] = [];
  const verify = () => probe.verifyComputer(socket, signal => new Promise<void>(resolve => {
    signals.push(signal);
    replies.push(resolve);
  }), state => calls.push(state), retry);
  probe.start(socket, false, retry);
  verify();
  verify();
  assert.equal(signals.length, 1);
  assert.equal(probe.received(socket), undefined);
  t.mock.timers.tick(1999);
  assert.ok(probe.waking);
  t.mock.timers.tick(1);
  assert.ok(signals[0].aborted);
  assert.deepEqual(calls, ['retry']);
  verify();
  replies[0]();
  await Promise.resolve();
  assert.ok(probe.waking);
  replies[1]();
  await Promise.resolve();
  assert.equal(probe.waking, false);
  verify();
  probe.cancel();
  assert.ok(signals[2].aborted);
  replies[2]();
  await Promise.resolve();
  t.mock.timers.tick(5000);
  assert.deepEqual(calls, ['retry', 'resume']);
});

test('a negative response from an engine-only PC proves reachability, a failed send does not', async () => {
  const probe = new ConnectionProbe(), socket = {} as WebSocket;
  const manager = new BridgeRequestManager({ isConnected: () => true, send: () => true, createId: () => 'wake' });
  const events: string[] = [];
  const verify = (read: () => Promise<unknown>) => probe.verifyComputer(socket, read,
    state => events.push(state), () => events.push('retry'));
  verify(() => manager.request('session.subscribe', {}));
  manager.handle({ type: 'response', requestId: 'wake', ok: false, error: 'engine_selection_required' });
  await Promise.resolve();
  assert.deepEqual(events, ['resume']);
  verify(() => Promise.reject(new Error('connection closed')));
  await Promise.resolve();
  assert.deepEqual(events, ['resume', 'retry']);
});

test('replacement, suspension and late packets never reconnect a healthy socket', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const probe = new ConnectionProbe();
  const old = {} as WebSocket, fresh = {} as WebSocket;
  const calls: string[] = [];
  probe.start(old, true, () => calls.push('old'));
  probe.start(fresh, true, () => calls.push('fresh'));
  t.mock.timers.tick(4400);
  probe.cancel();
  t.mock.timers.tick(5000);
  assert.equal(calls.length, 0);
  probe.start(fresh, true, () => calls.push('fresh'));
  assert.equal(probe.received(old), undefined);
  t.mock.timers.tick(4501);
  assert.deepEqual(calls, ['fresh']);
});

test('a new head cancels both previous requests, pagination alone leaves live hydration intact', async () => {
  const reads = new HistoryReads();
  const head = reads.start(null);
  const signals: AbortSignal[] = [];
  let finish!: (page: HistoryPage) => void;
  const pending = new Promise<HistoryPage>(resolve => { finish = resolve; });
  const request = (async (_action, _payload, options) => {
    signals.push(options!.signal!);
    return pending;
  }) as BridgeRequest;
  let published = false;
  const first = loadHistoryPage(request, 'one', null, 6, () => { published = true; }, undefined, head);
  const older = reads.start('older');
  assert.equal(head.aborted, false);
  const second = loadHistoryPage(request, 'one', 'older', 6, undefined, undefined, older);
  assert.deepEqual(signals, [head, head, older]);
  const replacement = reads.start(null);
  assert.ok(signals.every(s => s.aborted));
  assert.equal(replacement.aborted, false);
  finish({ threadId: 'one', turns: [], nextCursor: null });
  await Promise.all([assert.rejects(first, /abort/i), assert.rejects(second, /abort/i)]);
  assert.equal(published, false);
  reads.cancel();
  assert.equal(replacement.aborted, true);
});

test('a changed tool name invalidates a live snapshot even without output', () => {
  const turn = (name: string) => [{ id: 'test', items: [{ type: 'tool', name }] }];
  assert.notEqual(historyFingerprint(turn('old')), historyFingerprint(turn('new')));
});

test('long turns retain all earlier messages in order on repeated small tail refreshes', () => {
  const rows: TimelineItem[] = Array.from({length: 2000}, (_, index) => ({
    id: 'row-' + index, historyTurnId: 'one', text: 'part ' + index, kind: 'assistant', completedAt: index + 1,
  }));
  let current = rows;
  for (let i = 0; i < 3; i++) {
    current = mergeHistorySnapshot(current, rows.slice(-2), new Set(['one']), {partial: true});
    assert.deepEqual(current.map(r => r.id), rows.map(r => r.id));
  }
});
test('thumbnail eviction respects visible rows, count, size and replacement', () => {
  const visible = new Set(['/a']);
  let urls: Record<string, string> = { '/a': 'keep', '/b': 'old' };
  for (let i = 0; i < 60; i++) urls = cachePreview(urls, '/' + i, 'data', visible);
  assert.equal(Object.keys(urls).length, 48);
  assert.equal(urls['/a'], 'keep');
  assert.equal(urls['/b'], undefined);
  const large = 'x'.repeat(5 * 1024 * 1024);
  for (let i = 0; i < 5; i++) urls = cachePreview(urls, '/heavy' + i, large, visible);
  assert.equal(urls['/heavy1'], undefined);
  assert.equal(urls['/heavy4']?.length, large.length);
  assert.equal(cachePreview(urls, '/a', 'new', visible)['/a'], 'new');
});
