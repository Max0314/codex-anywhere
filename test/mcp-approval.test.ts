import assert from 'node:assert/strict';
import test from 'node:test';
import { CodexAppServer } from '../src/connector/codex-app-server.js';
import { approvalResult, isMcpToolApproval } from '../src/connector/app-server-permissions.js';

const method = 'mcpServer/elicitation/request';
const params = { threadId: 'test-task', turnId: 'test-turn', serverName: 'anywhere_browser', mode: 'form',
  _meta: { codex_approval_kind: 'mcp_tool_call', persist: ['session', 'always'] },
  message: 'Allow scroll?', requestedSchema: { type: 'object', properties: {} } };

test('upload requests expose only the origin, expire on native resolution, and cannot be replayed against reused RPC ids', async () => {
  const codex = new CodexAppServer();
  const writes: any[] = [], events: any[] = [];
  codex.writeRpc = value => writes.push(value);
  codex.on('turn-event', event => events.push(event));
  codex.activeTurns.set(params.threadId, { threadId: params.threadId, turnId: params.turnId, cwd: process.cwd(), state: 'running' });
  const request = { id: 31, method, params: { ...params, message: 'Allow upload to https://files.example.org:8443/form/secret?token=private?',
    _meta: { ...params._meta, tool_params: { token: 'secret' } } } };
  codex.handleServerRequest(request);
  codex.handleServerRequest(request);
  assert.equal(events.length, 1);
  const first = codex.listApprovals(params.threadId).approvals[0];
  assert.equal(first.kind, 'upload');
  assert.equal(first.summary, 'Allow upload to https://files.example.org:8443?');
  assert.doesNotMatch(JSON.stringify(events), /secret|private/);
  codex.handleNotification('serverRequest/resolved', { threadId: 'different', requestId: 31 });
  assert.equal(codex.approvals.size, 1);
  codex.handleNotification('serverRequest/resolved', { threadId: params.threadId, requestId: 31 });
  assert.equal(codex.approvals.size, 0);
  assert.equal(events.at(-1).payload.approved, undefined);
  assert.equal(events.at(-1).event, 'approval.cleared');
  codex.handleServerRequest(request);
  const second = codex.listApprovals(params.threadId).approvals[0];
  assert.notEqual(second.approvalId, first.approvalId);
  await assert.rejects(codex.respondApproval(first.approvalId, true, params.threadId), /approval_not_found/);
  await codex.respondApproval(second.approvalId, false, params.threadId);
  await assert.rejects(codex.respondApproval(second.approvalId, true, params.threadId), /approval_not_found/);
  assert.deepEqual(writes, [{ jsonrpc: '2.0', id: 31, result: { action: 'decline', content: null, _meta: null } }]);
});

test('tool choices accept only an unambiguous one-time decision and prefer explicit decline', () => {
  const method = 'item/tool/requestUserInput';
  const id = 'mcp_tool_call_approval:upload';
  const build = (...labels: string[]) => ({ questions: [{ id, options: labels.map(label => ({label})) }] });
  const choice = build('Accept', 'Decline', 'Cancel', 'Allow for this session');
  assert.deepEqual(approvalResult(method, true, choice), {answers: {[id]: {answers: ['Accept']}}});
  assert.deepEqual(approvalResult(method, false, choice), {answers: {[id]: {answers: ['Decline']}}});
  for (const value of [build('Allow', 'Accept', 'Cancel'), build('Allow', 'Allow', 'Cancel'),
    build('Allow always', 'Cancel'), { questions: [{ ...choice.questions[0], isSecret: true }] }]) {
    assert.equal(isMcpToolApproval(method, value), false);
  }
});

test('MCP approval is queued for the exact live task and approves only this call', async () => {
  const codex = new CodexAppServer();
  const writes: any[] = []; codex.writeRpc = (value) => { writes.push(value); };
  codex.activeTurns.set('test-task', { threadId: 'test-task', turnId: 'test-turn', cwd: process.cwd(), state: 'running' });
  codex.handleServerRequest({ id: 7, method, params });
  assert.equal(writes.length, 0);
  assert.equal(codex.listApprovals('test-task').approvals[0].kind, 'mcp-tool');
  assert.match(codex.listApprovals('test-task').approvals[0].summary, /Allow scroll/);
  const key = codex.listApprovals('test-task').approvals[0].approvalId;
  await assert.rejects(codex.respondApproval(key, true, 'other-task'), /approval_thread_mismatch/);
  await codex.respondApproval(key, true, 'test-task');
  assert.deepEqual(writes.at(-1).result, { action: 'accept', content: {}, _meta: null });
  assert.equal(codex.listApprovals('test-task').approvals.length, 0);
});

test('unknown elicitation forms, stale turns and missing task IDs cannot become generic approvals', () => {
  const codex = new CodexAppServer(); const writes: any[] = []; codex.writeRpc = (v) => { writes.push(v); };
  codex.activeTurns.set('test-task', { threadId: 'test-task', turnId: 'test-turn', cwd: process.cwd(), state: 'running' });
  for (const changed of [{ threadId: '' }, { threadId: 'other' }, { turnId: 'old' }, { mode: 'url' },
    { message: 'Allow upload to https://user:secret@example.org/' },
    { message: 'Allow upload to https://user:secret@example.org/?' },
    { _meta: {} }, { requestedSchema: { type: 'object', properties: { password: { type: 'string' } } } }]) {
    codex.handleServerRequest({ id: 1, method, params: { ...params, ...changed } });
    assert.deepEqual(writes.at(-1).result, { action: 'decline', content: null, _meta: null });
  }
  assert.equal(codex.listApprovals('test-task').approvals.length, 0);
});

test('legacy MCP approval questions only choose one-shot Allow or Cancel', () => {
  const request = { questions: [{ id: 'mcp_tool_call_approval:tool', question: 'Allow?', options: [{ label: 'Allow' }, { label: 'Allow for this session' }, { label: 'Cancel' }] }] };
  assert.equal(isMcpToolApproval('item/tool/requestUserInput', request), true);
  assert.deepEqual(approvalResult('item/tool/requestUserInput', true, request), { answers: { 'mcp_tool_call_approval:tool': { answers: ['Allow'] } } });
  assert.deepEqual(approvalResult('item/tool/requestUserInput', false, request), { answers: { 'mcp_tool_call_approval:tool': { answers: ['Cancel'] } } });
  assert.equal(isMcpToolApproval('item/tool/requestUserInput', { questions: [{ ...request.questions[0], id: 'business-choice' }] }), false);
});
