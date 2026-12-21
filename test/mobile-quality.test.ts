import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, appendFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { noticeTitle } from '../src/shared/notice-title.js';
import { dataPath } from '../src/shared/rtc-path.js';
import { transferSample } from '../src/shared/transfer-sample.js';
import { cleanReport } from '../src/shared/update-policy.js';
import { installerDetail } from '../src/connector/automatic-update.js';
import { readRolloutQuestionReplies } from '../src/connector/question-reply-index.js';
import { readRolloutTail } from '../src/connector/rollout-tail.js';
import { NetworkMeter } from '../web/src/network-meter.js';
import { questionClosures } from '../web/src/question-state.js';
import { decodeDownloadChunk } from '../web/src/download-validation.js';

test('notification metadata, local paths and raw scaffolding never become a fallback title', () => {
  assert.equal(noticeTitle('# Files mentioned by the user: ## codex-clipboard-123'), '');
  assert.equal(noticeTitle('D:\\工作\\票据\\报账 帮我计算账单'), '计算账单');
  assert.equal(noticeTitle('# Files mentioned by the user: ## secret.pdf\n## My request:\n请帮我审核'), '审核');
  assert.equal(noticeTitle('token=secret'), '');
  assert.equal(noticeTitle('😀'.repeat(20)), '😀'.repeat(15) + '…');
});

test('timings count binary bytes once and preserve attachment Base64 and legacy downloads', () => {
  const m = new NetworkMeter();
  const payload = { offset: 0, nextOffset: 3, done: true, data: 'AQID' };
  m.request({ action: 'file.download.open', requestId: 'open' });
  const frame = { requestId: '1', type: 'response', ok: true, data: payload };
  m.binaryEnabled = true;
  m.selected('ipv6');
  m.request({ action: 'file.download.chunk', requestId: '1' });
  assert.equal(m.decoded(frame, 3, true, 2), true);
  m.response(frame);
  m.request({ action: 'attachment.read', requestId: '2' });
  const im = { ...frame, requestId: '2' };
  assert.equal(m.decoded(im, 3, false, 2), false);
  m.response(im);
  const s = m.snapshot(1);
  assert.equal(s.downloadBytes, 3);
  assert.equal(s.path, 'relay');
  assert.equal(s.direct, 3);
  assert.equal(s.relay, 3);
  assert.equal(s.legacy, 0);
  assert.equal(m.snapshot(1).retries, 3);
  const expected = new Uint8Array([1, 2, 3]);
  assert.deepEqual(Array.from(decodeDownloadChunk(payload, 0, 3)), [1, 2, 3]);
  assert.equal(decodeDownloadChunk({ ...payload, data: expected }, 0, 3), expected);
  assert.throws(() => decodeDownloadChunk({ ...payload, data: expected.slice(1) }, 0, 3));
  const old = new NetworkMeter();
  old.request({ action: 'file.download.chunk', requestId: '1' });
  old.response(frame);
  assert.equal(old.snapshot().legacy, 3);
  assert.equal(old.snapshot().path, 'legacy');
});

test('candidate and aggregate samples exclude addresses and unrecognized data', () => {
  assert.equal(dataPath({ address: 'fe80::42' }), 'lan6');
  assert.equal(dataPath({ address: '2001:db8::1' }), 'ipv6');
  assert.equal(dataPath({ address: '192.168.1.1' }), 'lan4');
  assert.equal(dataPath({ address: '203.0.113.1' }), 'ipv4');
  assert.equal(dataPath({ address: 'camera.local' }), 'p2p');
  assert.equal(transferSample({ path: 'ipv6', direct: -1 }), undefined);
  assert.equal(transferSample({ path: 'test' }), undefined);
  assert.equal('ip' in transferSample({ path: 'relay', ip: 'test' })!, false);
});

test('manual continuation or end only collapses previous questions, never accepts a pending action', () => {
  const q = { id: 'q', kind: 'assistant' as const, text: '?', questions: [{ id: 'a', title: '?', options: [] }] };
  const u = { id: 'reply', kind: 'user' as const, text: 'continue' };
  const second = { ...q, id: 'new' };
  const closed = questionClosures([{ item: q }, { item: u }, { item: second }]);
  assert.equal(closed.get('q'), 'continued');
  assert.equal(closed.has('new'), false);
  assert.equal(questionClosures([{ item: q }, { item: { ...u, transient: true } }]).size, 0);
  assert.equal(
    questionClosures([
      { item: q },
      { item: { ...u, questionReplies: [{ questionItemId: 'other', question: '?', answer: 'x' }] } },
    ]).size,
    0,
  );
  assert.equal(questionClosures([{ item: q }], true).get('q'), 'ended');
});

test('installer failure details require the same release and a matching recent attempt', () => {
  const now = Date.now();
  const event = {
    stage: 'files',
    result: 'rollback',
    cause: 'locked',
    targetSeq: 23,
    time: new Date(now).toISOString(),
  };
  const detail = installerDetail(event, 23, now - 100, now);
  assert.deepEqual(detail, { stage: 'files', cause: 'locked' });
  assert.deepEqual(installerDetail(event, 24, now - 100, now), {});
  assert.deepEqual(installerDetail(event, 23, now + 1, now + 2), {});
  const raw = {
    seq: 22,
    mode: 'auto',
    phase: 'failed',
    version: '0.5.0-fribench.22',
    error: 'rollback',
    ...detail,
  } as const;
  assert.equal(cleanReport(raw)?.stage, 'files');
  assert.equal(cleanReport({ ...raw, phase: 'current' })?.stage, undefined);
  assert.equal(cleanReport({ ...raw, stage: 'sensitive' as any })?.stage, undefined);
});

test('head cache resists caller mutation and refreshes when Desktop appends a skipped question', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'mobile-quality-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'thread.jsonl');
  const row = (message: string) =>
    JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message } }) + '\n';
  await writeFile(path, row('hello'));
  const read = () => readRolloutTail({ filePath: path, threadId: 'thread', paged: true });
  const first = await read();
  assert.ok(first.turns.length);
  first.turns.length = 0;
  const cached = await read();
  assert.ok(cached.turns.length);
  await appendFile(
    path,
    row(
      '<send_user_message_question_reply>[{"questionItemId":"q","skipped":true}]</send_user_message_question_reply>',
    ),
  );
  assert.equal((await readRolloutQuestionReplies(path, new Set(['q'])))[0]?.answer, '');
  assert.notEqual((await read()).fileSize, cached.fileSize);
});
