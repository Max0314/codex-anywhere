import assert from 'node:assert/strict';
import test from 'node:test';
import { ConnectionProbe } from '../web/src/connection-probe.js';
import { cachePreview } from '../web/src/timeline-images.js';
import { HistoryReads, loadHistoryPage } from '../web/src/history-page-loader.js';
import { historyFingerprint, mergeHistorySnapshot, type TimelineItem } from '../web/src/history-utils.js';
import type { BridgeRequest } from '../web/src/bridge-request-manager.js';
import type { HistoryPage } from '../web/src/app-types.js';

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
