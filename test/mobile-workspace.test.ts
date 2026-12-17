import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DownloadManager, DOWNLOAD_CHUNK_BYTES } from '../src/connector/file-downloads.js';
import { CodexAppServer } from '../src/connector/codex-app-server.js';
import { DesktopMessageModels } from '../src/connector/desktop-message-models.js';
import { appendAttachments, type DraftAttachment } from '../web/src/attachment-draft.js';
import { conversationFiles } from '../web/src/conversation-files.js';
import { buildAttachmentMessage, uploadAttachments } from '../web/src/file-upload.js';
import { attachmentFileType } from '../web/src/file-utils.js';

test('first turn uses selected project settings and native questions cannot approve actions', async () => {
  const codex = new CodexAppServer({ runtimeCwd: process.cwd() });
  codex.ensureStarted = async () => {};
  const replies: any[] = [];
  codex.writeRpc = (msg) => replies.push(msg);
  let started: any;
  codex.rpcRaw = async (method, params) => {
    if (method === 'config/read') return { config: { model: 'astra', model_reasoning_effort: 'xhigh' } } as any;
    if (method === 'collaborationMode/list') return { data: [{ mode: 'plan' }, { mode: 'default' }] } as any;
    if (method === 'model/list')
      return {
        data: [
          {
            model: 'astra',
            supportedReasoningEfforts: ['xhigh', 'persistent'].map((reasoningEffort) => ({ reasoningEffort })),
          },
        ],
      } as any;
    if (method === 'thread/start') return { thread: { id: 'new' } } as any;
    if (method === 'turn/start') {
      started = params;
      return { turn: { id: 'turn' } } as any;
    }
    throw Error(method);
  };
  await assert.rejects(
    codex.startTurn({ text: 'go', cwd: process.cwd(), firstMode: 'plan', firstModel: 'wrong' }),
    /settings_changed/,
  );
  await codex.startTurn({
    text: 'go',
    cwd: process.cwd(),
    firstMode: 'plan',
    firstModel: 'astra',
    permissionMode: 'ask',
    webQuestions: true,
  });
  assert.equal(started.collaborationMode.mode, 'plan');
  assert.equal(started.collaborationMode.settings.reasoning_effort, 'xhigh');
  assert.ok(started.approvalPolicy);
  const params = {
    threadId: 'new',
    turnId: 'turn',
    itemId: 'q',
    questions: [{ id: 'choice', question: 'Color?', options: [{ label: 'Blue' }] }],
  };
  codex.handleServerRequest({ id: 17, method: 'item/tool/requestUserInput', params });
  const [pending] = codex.listApprovals('new').approvals;
  assert.equal(pending.questions?.[0].title, 'Color?');
  const answer = [{ questionItemId: 'choice', question: 'Color?', answer: 'Blue' }];
  await assert.rejects(codex.respondApproval(pending.approvalId, true, 'new'), /question_reply_required/);
  await assert.rejects(codex.respondQuestions(pending.approvalId, 'other', answer), /not_found/);
  await assert.rejects(codex.respondQuestions(pending.approvalId, 'new', []), /invalid/);
  await codex.respondQuestions(pending.approvalId, 'new', answer);
  assert.deepEqual(replies.at(-1).result, { answers: { choice: { answers: ['Blue'] } } });
  await assert.rejects(codex.respondQuestions(pending.approvalId, 'new', answer), /not_found/);
  codex.handleServerRequest({
    id: 18,
    method: 'item/tool/requestUserInput',
    params: { ...params, questions: [{ ...params.questions[0], isSecret: true }] },
  });
  assert.equal(codex.listApprovals('new').approvals.length, 0);
  assert.ok(replies.at(-1).error);
});

test('mixed references keep local paths, skip transfer and ignore external URLs', async () => {
  const files = conversationFiles([
    { id: '1', kind: 'user', text: '[clip](<D:/project/my%20clip.mp4>) [external](https://example.org/a.gif)' },
    { id: '2', kind: 'assistant', text: '![gif](/art/loop.GIF) [gif](/art/loop.GIF)' },
  ]);
  assert.deepEqual(
    files.map((f) => f.name),
    ['loop.GIF', 'my clip.mp4'],
  );
  for (const file of files) assert.equal(attachmentFileType(file.path)?.kind, 'file');
  const refs: DraftAttachment[] = files.map((file) => ({ id: file.name, reference: true, file }));
  const draft = appendAttachments(refs, [refs[0]]);
  assert.equal(draft.items.length, 2);
  const sent = await uploadAttachments(
    draft.items,
    new WeakMap(),
    async () => assert.fail(),
    () => assert.fail(),
    () => true,
  );
  const message = buildAttachmentMessage('compare', sent, false);
  assert.match(message.turnText, /my%20clip\.mp4/);
  assert.deepEqual(conversationFiles([{ id: '3', kind: 'user', text: message.visibleText }]), files);
});

test('media leases support seeks after EOF without relaxing sequential file downloads or device scope', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'anywhere-media-'));
  const downloads = new DownloadManager({ auditPath: null, allowedRoots: [root] });
  t.after(async () => {
    await downloads.closeAll();
    await rm(root, { recursive: true, force: true });
  });
  const bytes = Buffer.alloc(DOWNLOAD_CHUNK_BYTES + 17, 13);
  for (const ext of ['mp4', 'zip']) {
    const path = join(root, 'sample.' + ext);
    await writeFile(path, bytes);
    const opened = await downloads.open({ path, confirmed: true, media: true }, 'pc');
    const end = { ...opened, offset: DOWNLOAD_CHUNK_BYTES };
    await assert.rejects(downloads.read(end, 'other'));
    if (ext === 'zip') {
      assert.equal(opened.seek, undefined);
      await assert.rejects(downloads.read(end, 'pc'), /offset_invalid/);
    } else {
      assert.equal(opened.seek, true);
      assert.equal((await downloads.read(end, 'pc')).done, true);
      assert.equal((await downloads.read({ ...opened, offset: 0 }, 'pc')).done, false);
      await writeFile(path, 'changed');
      await assert.rejects(downloads.read(end, 'pc'), /file_changed/);
    }
  }
});

test('project picker and linked HTML assets stay within the selected directory', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'anywhere-browse-'));
  const downloads = new DownloadManager({ auditPath: null, allowAnyFileDownload: true });
  t.after(async () => {
    await downloads.closeAll();
    await rm(root, { recursive: true, force: true });
  });
  const cwd = join(root, 'site');
  await mkdir(cwd);
  const htmlSource = join(cwd, 'sample.html');
  const path = join(cwd, 'style.css');
  await writeFile(htmlSource, 'hello');
  await writeFile(path, 'body{}');
  await writeFile(join(root, 'sibling.js'), '');
  await writeFile(join(cwd, '.hidden'), '');
  assert.equal((await downloads.browse({ path: cwd }, cwd)).files.length, 2);
  await assert.rejects(downloads.browse({ path: root }, cwd), /path_not_allowed/);
  assert.equal((await downloads.readText({ path, htmlSource })).content, 'body{}');
  await assert.rejects(downloads.readText({ path: join(root, 'sibling.js'), htmlSource }), /path_not_allowed/);
  await assert.rejects(downloads.readText({ path: htmlSource, htmlSource }), /type_not_allowed/);
});

test('plan and persistent modes respect distinct app-server and Desktop capabilities', async () => {
  const codex = new CodexAppServer({ runtimeCwd: process.cwd() });
  codex.ensureStarted = async () => {};
  const model = {
    model: 'astra',
    serviceTiers: [],
    supportedReasoningEfforts: ['xhigh', 'persistent'].map((reasoningEffort) => ({ reasoningEffort })),
  };
  const settings = { model: 'astra', reasoningEffort: 'xhigh', fastMode: false, collaborationMode: 'plan' };
  let start: any;
  let update: any;
  codex.rpcRaw = async (method, params) => {
    if (method === 'thread/settings/update') update = params;
    if (method === 'collaborationMode/list') return { data: [{ mode: 'plan' }, { mode: 'default' }] } as any;
    if (method === 'model/list') return { data: [model] } as any;
    if (method === 'thread/read') return { thread: { id: params.threadId, cwd: process.cwd() } } as any;
    if (method === 'thread/resume') return { thread: { id: params.threadId } } as any;
    if (method === 'turn/start') {
      start = params;
      return { turn: { id: 'new' } } as any;
    }
    return {} as any;
  };
  await assert.rejects(codex.updateModelConfig('a', { ...settings, reasoningEffort: 'persistent' }));
  assert.equal((await codex.updateModelConfig('a', settings)).planSupported, true);
  assert.equal(update.collaborationMode.mode, 'plan');
  assert.equal(update.approvalPolicy, undefined);
  await codex.startTurn({ threadId: 'a', text: 'plan' });
  assert.equal(start.collaborationMode.mode, 'plan');
  assert.equal(start.collaborationMode.settings.reasoning_effort, 'xhigh');
  assert.equal(start.approvalPolicy, undefined);
  await assert.rejects(codex.updateModelConfig('a', settings), /turn_active/);
  await codex.updateModelConfig('b', { ...settings, collaborationMode: 'default', reasoningEffort: 'persistent' });
  assert.equal(update.collaborationMode.settings.reasoning_effort, 'persistent');
  await codex.startTurn({ threadId: 'b', text: 'continue' });
  assert.equal(start.collaborationMode.settings.reasoning_effort, 'persistent');
  const desktop = new DesktopMessageModels(async () => ({
    model: { type: 'string' },
    thinking: { type: 'string', enum: ['xhigh'] },
  }));
  await assert.rejects(desktop.update('c', settings, { models: [model] }), /unsupported/);
  await assert.rejects(
    desktop.update('c', { model: 'astra', reasoningEffort: 'persistent' }, { models: [model] }),
    /reasoning_effort/,
  );
  assert.equal(desktop.snapshot('c'), undefined);
});
