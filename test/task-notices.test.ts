import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { TaskNotices, subscription } from '../src/server/task-notices.js';
import { taskEvents } from '../src/connector/task-monitor.js';
import { noticeToken } from '../web/src/notice-target.js';
import type { AccountDevice } from '../src/server/account-state.js';

test('only exact notice tickets survive owner app startup', () => {
  const token = 'a_b-'.repeat(8);
  assert.equal(noticeToken('#notice=' + token), token);
  for (const hash of ['#notice=short', '#pair=123', '#notice=' + token + '&pair=token', '#notice=' + token + '/'])
    assert.equal(noticeToken(hash), undefined);
});
const thread = randomUUID(),
  turn = randomUUID();
const client = 'client',
  sub = randomUUID(),
  route = 'pc';
const push = {
  endpoint: 'https://web.push.apple.com/some-device',
  keys: { p256dh: 'a'.repeat(87), auth: 'z'.repeat(22) },
};
const pc: AccountDevice = {
  role: 'connector',
  routeId: route,
  id: 'desktop',
  sub,
  label: 'myPC',
  revoked: false,
  publicKey: '',
  revision: 1,
};
const devices: AccountDevice[] = [pc, { ...pc, role: 'client', id: client }];
test('desktop event parsing supports ordinal, skips quotes, and reads only the correct turn', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'task-monitor-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'in.jsonl');
  const row = (type: string) =>
    JSON.stringify({
      timestamp: new Date().toISOString(),
      ordinal: 123,
      type: 'event_msg',
      payload: { type, turn_id: turn, last_agent_message: 'x'.repeat(70000) },
    });
  writeFileSync(path, [row('task_started'), JSON.stringify({ content: row('task_complete') })].join('\n'));
  assert.equal((await taskEvents(path, thread, 0))[0].status, 'active');
  const failed = JSON.parse(row('task_complete'));
  failed.payload.error = { message: 'not exported' };
  writeFileSync(path, JSON.stringify(failed));
  const [failure] = await taskEvents(path, thread, 0);
  assert.equal(failure.status, 'failed');
  assert.ok(!JSON.stringify(failure).includes('not exported'));
  writeFileSync(path, JSON.stringify(failed).slice(0, 200));
  assert.deepEqual(await taskEvents(path, thread, 0), []);
  writeFileSync(path, row('turn_aborted'));
  assert.equal((await taskEvents(path, thread, 0))[0].status, 'cancelled');
  writeFileSync(path, [row('task_started'), row('task_complete')].join('\n'));
  assert.deepEqual(
    (await taskEvents(path, thread, Date.now() - 60000)).map((e) => e.status),
    ['completed', 'active'],
  );
});
test('one shot, account isolation, expiry, privacy defaults and duplicate suppression', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'notices-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const delivered: any[] = [];
  const hub = new TaskNotices(dir, 'https://example.org', () => devices, {
    generateVAPIDKeys: () => ({ publicKey: 'mock', privateKey: 'mock' }),
    async sendNotification(_, body) {
      delivered.push(JSON.parse(body));
    },
  });
  hub.available = () => true;
  const get = () => hub.settings(sub, client, { action: 'get', route, thread });
  assert.equal(((await get()) as any).global, false);
  assert.equal(hub.config(pc).since, 0);
  const save = { action: 'save', once: true, route, thread, turn, push };
  await assert.rejects(hub.settings(randomUUID(), client, save));
  await assert.rejects(hub.settings(sub, client, { ...save, route: 'other' }));
  await hub.settings(sub, client, save);
  const event = { thread, turn, title: 'private', status: 'completed', at: Date.now() };
  await hub.event(pc, { ...event, turn: randomUUID() });
  await hub.event({ ...pc, sub: randomUUID() }, event);
  assert.equal(delivered.length, 0);
  await hub.event(pc, event);
  await hub.event(pc, event);
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].title, '');
  assert.equal(((await get()) as any).once, false);
  assert.equal(hub.config(pc).since, 0);
  const open = { action: 'open', token: delivered[0].token };
  assert.deepEqual(await hub.settings(sub, client, open), { thread, route });
  await assert.rejects(hub.settings(randomUUID(), client, open));
  await hub.settings(sub, client, { action: 'save', global: true, titles: true, push });
  await hub.event(pc, { ...event, turn: randomUUID(), at: Date.now() });
  assert.equal(delivered[1].title, 'private');
  assert.match(delivered[0].group,/^[\w-]{32}$/);
  assert.equal(delivered[0].group,delivered[1].group);
  assert.notEqual(delivered[0].token,delivered[1].token);
  await hub.event(pc,{...event,turn:randomUUID(),at:Date.now(),status:'failed',title:'# Files mentioned by the user'});
  assert.equal(delivered[2].group,undefined);
  assert.equal(delivered[2].title,'');
  await hub.settings(sub, client, { action: 'save', global: false });
  assert.equal(hub.config(pc).since, 0);
});
test('push URLs accept only HTTPS vendor endpoints with valid subscription keys', () => {
  assert.deepEqual(subscription(push), push);
  for (const endpoint of [
    'http://web.push.apple.com/',
    'https://web.push.apple.com.example.net/',
    'https://localhost/',
    'https://fcm.googleapis.com:7000/x',
  ])
    assert.throws(() => subscription({ ...push, endpoint }));
});
