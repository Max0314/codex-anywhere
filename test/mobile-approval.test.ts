import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CodexDesktopClient } from '../src/connector/codex-desktop.js';
import { desktopSummary } from '../src/connector/desktop-controls.js';
import { desktopNotice } from '../web/src/approval-poller.js';
import { ApprovalNotice } from '../web/src/session-notices.js';
import type { Approval } from '../web/src/app-types.js';

const threadId = 'selected';
const request = { id: 12, method: 'mcpServer/elicitation/request',
  params: { threadId, message: 'Allow upload to https://upload.example.org/workbench/secret?auth=private?' } };
const render = (approval: Approval, submitting = false) => renderToStaticMarkup(createElement(ApprovalNotice, {
  approval, submitting, online: true, refreshing: false, error: '', onOpen() {}, onRefresh() {}, onAnswer() {},
}));

test('metadata-only and owner snapshots project the same non-actionable destination without leaking the original URL', async () => {
  const desktop = new CodexDesktopClient();
  desktop.legacyInputAvailable = async () => false;
  let waiting = true;
  desktop.callTool = async args => {
    assert.equal(args.metadataOnly, true);
    assert.equal(args.arguments.threadId, threadId);
    assert.equal(args.callerThreadId, threadId);
    return { success: true, contentItems: [{ text: JSON.stringify({ thread: { id: threadId, requests: [request],
      status: {type: 'active', activeFlags: waiting ? ['waitingOnApproval'] : []} } }) }] };
  };
  try {
    const state = await desktop.controls.read(threadId);
    const owner = desktopSummary({ id: threadId, requests: [request], threadRuntimeStatus: { type: 'active' } }, 'owner');
    assert.deepEqual(desktopNotice(state), desktopNotice(owner));
    assert.equal(state.approvals.length, 0);
    const markup = render(desktopNotice(state)!);
    assert.match(markup, /上传文件/);
    assert.match(markup, /https:\/\/upload.example.org/);
    assert.match(markup, /在电脑上打开会话/);
    assert.doesNotMatch(markup + JSON.stringify(state), /secret|private|仅批准一次|拒绝/);
    await assert.rejects(desktop.controls.respond(threadId, 'desktop:fake', true), /desktop_controls_unsupported/);
    waiting = false;
    assert.equal(desktopNotice(await desktop.controls.read(threadId)), undefined);
  } finally { desktop.close(); }
});

test('ambiguous, cross-thread and unsafe prompts stay generic and cannot offer approval', () => {
  for (const requests of [[request, request], [{ ...request, params: { ...request.params, threadId: 'other' } }],
    [{ ...request, method: 'unknown' }], [{ ...request, params: { threadId, message: 'Allow upload to https://user:pass@example.org/?' } }]]) {
    const state = desktopSummary({ id: threadId, requests }, 'owner');
    const card = render(desktopNotice(state)!);
    assert.match(card, /需在电脑端确认/);
    assert.doesNotMatch(card, /example.org|仅批准一次|拒绝/);
  }
});

test('actionable upload offers one-shot choices and locks both buttons during submission', () => {
  const approval = { threadId, kind: 'upload', summary: 'Allow upload to https://upload.example.org?', approvalId: 'pending' };
  const card = render(approval);
  assert.match(card, /仅批准一次/);
  assert.match(card, /拒绝/);
  assert.doesNotMatch(card, /在电脑上打开会话/);
  assert.equal(render(approval, true).match(/disabled=""/g)?.length, 2);
  assert.doesNotMatch(render({ ...approval, approvalId: '' }), /仅批准一次|拒绝/);
});
