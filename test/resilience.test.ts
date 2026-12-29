import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolve } from 'node:path';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { retainPreviousAssets } from '../web/retain-assets';
import { watchConnection } from '../web/src/connection-recovery';
import { historyItems, mergeHistorySnapshot, prependHistoryPage, resolveTimelineAttachment } from '../web/src/history-utils';
import { BridgeRequestManager } from '../web/src/bridge-request-manager';
import { checkAbort, makeId } from '../web/src/browser-compat';
import { OwnerAccess, ownerAuthorizationCloseCode } from '../src/server/owner-access.js';
import { BulkLink } from '../src/shared/bulk-link.js';
import { DownloadManager } from '../src/connector/file-downloads.js';
import { runResumableDownloadRequest } from '../web/src/download-resume';
import { loadHistoryPage, loadOlderHistory } from '../web/src/history-page-loader';
import type { BridgeRequest } from '../web/src/bridge-request-manager';

test('only the scheduled installer response receives pacing, never the browser download', async () => {
  const device = { id: 'fixture', role: 'connector', sub: 'test', revoked: false, revision: 1, securityVersion: 1 };
  const release = { path: '/downloads/test/fixture.exe', bytes: 30_890_646 };
  const owner = Object.assign(Object.create(OwnerAccess.prototype), {
    origin: 'https://example.org', admits: () => true, state: { devices: [device], sessions: {} },
    downloadGrants: new Map(), guard: async () => ({ sub: device.sub }),
    internal: async () => ({ active: true, security_version: 1 }),
    rollout: { stable: () => release, offer: () => release, policy: () => ({}), scheduledRate: () => 589824 },
  });
  const { token } = owner.releaseGrant({ device, revision: 1, expires: Date.now() + 30000 });
  for (const background of [true, false]) {
    const headers = background ? { authorization: 'Bearer ' + token } : {};
    let response: Record<string, string> = {};
    let status = 0;
    await owner.handle({ method: 'GET', url: release.path, headers }, {
      setHeader() {}, end() {},
      writeHead(code: number, fields: Record<string, string>) { status = code; response = fields; },
    });
    assert.equal(status, 200);
    assert.equal(response['X-Accel-Redirect'], '/_connector_files/test/fixture.exe');
    assert.equal(response['X-Accel-Limit-Rate'], background ? '589824' : undefined);
  }
});

test('renewal crossing expiry reconnects, but a real concurrent revocation wins', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000 });
  for (const revoked of [false, true]) {
    const device = { id: 'fixture', role: 'client', sub: 'test', revoked: false, revision: 1 };
    const owner = Object.assign(Object.create(OwnerAccess.prototype), {
      admits: () => true, state: { devices: [device], sessions: {} },
      guard: async () => {
        t.mock.timers.tick(2300);
        device.revoked = revoked;
        return { sub: device.sub };
      },
    });
    const lease = { device, sessionHash: 'fixture', revision: 1, expires: Date.now() + 2200 };
    await assert.rejects(owner.renew(lease), (error: unknown) => ownerAuthorizationCloseCode(error) === (revoked ? 4403 : 1013));
    assert.equal(owner.valid(lease), false);
  }
});

test('late image body after a successful retry does not disconnect other reads', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const packets: Uint8Array[] = [];
  const replies: any[] = [];
  let failures = 0;
  const b = new BulkLink(() => true, () => true, x => replies.push(x), () => failures++);
  const a = new BulkLink(x => { b.accept(x); return true; }, p => { packets.push(p); return true; }, () => {}, () => failures++);
  t.after(() => { a.close(); b.close(); });
  const send = (requestId: string) => a.send({ type: 'response', requestId, ok: true,
    data: { mimeType: 'image/png', data: Buffer.alloc(10000).toString('base64') } });
  send('old');
  t.mock.timers.tick(10001);
  send('retry');
  b.receive(packets[1]);
  t.mock.timers.tick(20000);
  b.receive(packets[0]);
  send('next');
  b.receive(packets[2]);
  assert.equal(failures, 0);
  assert.deepEqual(replies.map(r => [r.requestId, r.ok]), [['retry', true], ['old', false], ['next', true]]);
});

test('same device can view media in two tabs, repeated timeouts terminate', async () => {
  const dir = resolve('scripts/assets');
  const d = new DownloadManager({ allowedRoots: [dir], auditPath: null });
  const open = (transferSlot: string) => d.open({ path: resolve(dir, 'icon-master.png'), confirmed: true, transferSlot }, 'browser');
  const a = await open('tab-one'), b = await open('tab-two');
  try {
    await assert.rejects(d.read({ ...a, offset: 0 }, 'other'));
    await d.read({ ...a, offset: 0 }, 'browser');
    await d.read({ ...b, offset: 0 }, 'browser');
  } finally {
    await Promise.all([a, b].map(item => d.close(item, 'browser').catch(() => {})));
  }
  let attempts = 0;
  const c = new AbortController();
  await assert.rejects(runResumableDownloadRequest({ signal: c.signal, isReady: () => true,
    request: async () => { attempts++; throw Error('request_timeout'); },
    wait: async () => { if (attempts >= 10) c.abort(); },
  }), /request_timeout/);
  assert.ok(attempts > 1 && attempts < 10);
});

test('rollout head and tail have different synthetic ids but the same completed activity', async () => {
  for (const status of ['completed', 'failed']) {
    const request = (async (_: string, { mode }: any) => {
      const live = mode === 'live';
      return { activityId: 'task1', source: live ? 'rolloutTail' : 'rolloutPage', fileSize: live ? 40 : 80,
        turns: [{ id: live ? 'tail:demo' : 'rollout:demo:0:80', status: live ? 'inProgress' : status, items: [] }] };
    }) as BridgeRequest;
    const { snapshot } = await loadHistoryPage(request, 'demo', null, 10);
    assert.equal(snapshot?.turns[0].status, status);
  }
});

test('retain successful overlap and retry cursor on page failure with legacy AbortSignal', async () => {
  const request = (async (_: string, { cursor }: any) => {
    if (cursor === 'b') throw Error('request_timeout');
    return { turns: [], nextCursor: 'b', skippedQuestionIds: ['resolved'] };
  }) as BridgeRequest;
  const result = await loadOlderHistory(request, 'test', 'a', 3, [], { aborted: false } as AbortSignal);
  assert.equal(result.page.nextCursor, 'b');
  assert.deepEqual(result.page.skippedQuestionIds, ['resolved']);
  assert.equal(result.partialError?.message, 'request_timeout');
});

test('only one previous generation of public fingerprinted assets survives', t => {
  const [first, second, third] = [1, 2, 3].map(() => {
    const path = mkdtempSync(resolve(tmpdir(), 'browser-assets-'));
    t.after(() => rmSync(path, { recursive: true, force: true }));
    return path;
  });
  writeFileSync(resolve(first, 'old-abcdefgh.js.br'), 'previous');
  writeFileSync(resolve(first, 'index.html'), 'stale');
  writeFileSync(resolve(first, 'same-abcdefgh.js'), 'old');
  writeFileSync(resolve(second, 'same-abcdefgh.js'), 'new');
  writeFileSync(resolve(second, 'current-abcdefgh.css'), 'current');
  retainPreviousAssets(second, first);
  assert.equal(readFileSync(resolve(second, 'old-abcdefgh.js.br'), 'utf8'), 'previous');
  assert.equal(readFileSync(resolve(second, 'same-abcdefgh.js'), 'utf8'), 'new');
  assert.equal(existsSync(resolve(second, 'index.html')), false);
  retainPreviousAssets(third, second);
  assert.equal(existsSync(resolve(third, 'old-abcdefgh.js.br')), false);
  assert.equal(existsSync(resolve(third, 'current-abcdefgh.css')), true);
});

test('5,000 rows, overlapping pages and same-time repeats in separate native turns', () => {
  const row = (id: string) => historyItems([{ id, items: [
    { type: 'userMessage', text: 'repeat', completedAt: 1700000000000 },
  ] }], 'appServer')[0];
  const view = Array.from({ length: 5000 }, (_, i) => row('t' + i));
  for (let n = 0; n < 8; n++) assert.equal(prependHistoryPage(view.slice(n, n + 14), view), view);
  const earlier = row('earlier');
  assert.equal(prependHistoryPage([earlier], view).length, 5001);
  const latest = mergeHistorySnapshot(view, [row('next')], new Set(['next']), { partial: true });
  assert.equal(new Set(latest.map(r => r.id)).size, 5001);
  const registry = { ['thread\0repeat']: { name: 'first', path: 'first', savedAt: 1 } };
  assert.equal(resolveTimelineAttachment(earlier, 'thread', registry)?.path, 'first');
  assert.equal(resolveTimelineAttachment(earlier, 'thread', registry, 'other'), undefined);
  assert.equal(resolveTimelineAttachment({ ...earlier, kind: 'assistant' }, 'thread', registry), undefined);
});

test('background wake and reconnect events coalesce, cleanup stops heartbeat', t => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'] });
  const win = new EventTarget(), doc = Object.assign(new EventTarget(), { visibilityState: 'hidden' });
  for (const [name, value] of Object.entries({ window: win, document: doc })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => { if (old) Object.defineProperty(globalThis, name, old); else Reflect.deleteProperty(globalThis, name); });
  }
  const calls: string[] = [];
  const cleanup = watchConnection({ wake: stale => calls.push(stale ? 'verify' : 'wake'), suspend: () => calls.push('suspend'),
    offline: () => calls.push('offline'), heartbeat: () => calls.push('ping') });
  doc.dispatchEvent(new Event('visibilitychange'));
  t.mock.timers.tick(20_000);
  doc.visibilityState = 'visible';
  doc.dispatchEvent(new Event('visibilitychange'));
  win.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
  doc.visibilityState = 'hidden';
  win.dispatchEvent(new Event('pagehide'));
  t.mock.timers.tick(120_000);
  doc.visibilityState = 'visible';
  win.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
  doc.dispatchEvent(new Event('visibilitychange'));
  win.dispatchEvent(new Event('offline'));
  win.dispatchEvent(new Event('online'));
  t.mock.timers.tick(20_000);
  cleanup();
  t.mock.timers.tick(20_000);
  win.dispatchEvent(new Event('offline'));
  assert.deepEqual(calls, ['suspend', 'wake', 'suspend', 'verify', 'offline', 'verify', 'ping']);
});

test('legacy browser abort and replay snapshot need no recent convenience APIs', async t => {
  assert.throws(() => checkAbort({ aborted: true } as AbortSignal), { name: 'AbortError' });
  for (const [object, name] of [[globalThis, 'structuredClone'], [globalThis.crypto, 'randomUUID']] as const) {
    const old = Object.getOwnPropertyDescriptor(object, name);
    Object.defineProperty(object, name, { value: undefined, configurable: true });
    t.after(() => { if (old) Object.defineProperty(object, name, old); else Reflect.deleteProperty(object, name); });
  }
  assert.match(makeId(), /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/);
  const frames: any[] = [];
  const manager = new BridgeRequestManager({ isConnected: () => true, send: frame => { frames.push(frame); return true; } });
  const input = { nested: { name: 'before' } };
  const pending = manager.request('sessions.list', input);
  input.nested.name = 'later';
  manager.replay();
  manager.handle({ type: 'response', requestId: frames[0].requestId, ok: true, data: {} });
  await pending;
  assert.equal(frames.at(-1).payload.nested.name, 'before');
});
