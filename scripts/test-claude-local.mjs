// Exercise the actual native Claude CLI and Agent SDK using a local provider fixture.
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, existsSync, readdirSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
if (process.env.GITHUB_ACTIONS !== "true")
  throw Error("Use a disposable runner account");
const root = mkdtempSync(join(tmpdir(), "claude-provider-fixture-"));
process.env.CLAUDE_CONFIG_DIR = join(root, "config");
const project = join(root, "project");
mkdirSync(project);
const binary = join(
  process.cwd(),
  "node_modules", "@anthropic-ai", "claude-agent-sdk-" + process.platform + "-" + process.arch,
  process.platform === "win32" ? "claude.exe" : "claude",
);
if (!existsSync(binary)) throw Error("Native Claude CLI missing");
const answer = "Local provider fixture answered.";
const blocks = [{ type: "text", text: answer }];
const message = {
  id: "msg_fixture",
  type: "message",
  role: "assistant",
  model: "claude-sonnet-4-6",
  content: blocks,
  stop_reason: "end_turn",
  stop_sequence: null,
  usage: { input_tokens: 5, output_tokens: 5 },
};
let requests = 0;
const approvalPrompt = "Request the fixture file operation.";
const stopPrompt = "Wait for an interrupt.";
const approvalFile = join(root, "outside-project.txt");
let receivedStopPrompt = false;
const server = createServer(async (req, res) => {
  let body = "";
  for await (const b of req) body += b;
  if (!req.url.startsWith("/v1/messages")) {
    res.writeHead(404);
    res.end("{}");
    return;
  }
  if (req.url.includes("count_tokens")) {
    res.setHeader("Content-Type", "application/json");
    res.end('{"input_tokens":5}');
    return;
  }
  requests++;
  const input = JSON.parse(body);
  const finalInput = JSON.stringify(input.messages?.at(-1)?.content || []);
  if (finalInput.includes(stopPrompt)) { receivedStopPrompt = true; return; }
  const tool = finalInput.includes(approvalPrompt) && !finalInput.includes("tool_result");
  const responseMessage = tool ? { ...message, content: [{ type: "tool_use", id: "toolu_permission_ci",
    name: "Write", input: { file_path: approvalFile, content: "local fixture" } }], stop_reason: "tool_use" } : message;
  if (!input.stream) {
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(responseMessage));
    return;
  }
  res.setHeader("Content-Type", "text/event-stream");
  const events = [
    {
      type: "message_start",
      message: { ...message, content: [], stop_reason: null },
    },
    {
      type: "content_block_start",
      index: 0,
      content_block: tool ? { ...responseMessage.content[0], input: {} } : { type: "text", text: "" },
    },
    {
      type: "content_block_delta",
      index: 0,
      delta: tool ? { type: "input_json_delta", partial_json: JSON.stringify(responseMessage.content[0].input) }
        : { type: "text_delta", text: answer },
    },
    { type: "content_block_stop", index: 0 },
    {
      type: "message_delta",
      delta: { stop_reason: responseMessage.stop_reason, stop_sequence: null },
      usage: { output_tokens: 5 },
    },
    { type: "message_stop" },
  ];
  for (const e of events)
    res.write("event: " + e.type + "\ndata: " + JSON.stringify(e) + "\n\n");
  res.end();
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
Object.assign(process.env, {
  BRIDGE_INSTALL_ROOT: join(process.env.RUNNER_TEMP, "package-test",
    process.platform === "win32" ? "package" : process.platform === "darwin"
      ? "Fribench Connector.app/Contents/Resources/connector" : "fribench-connector"),
  CLAUDE_BIN: binary,
  ANTHROPIC_BASE_URL: "http://127.0.0.1:" + server.address().port,
  ANTHROPIC_API_KEY: "local-test-key",
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
});
const { ClaudeEngine } = await import("../src/connector/claude-engine.ts");
const streamed = [];
const engine = new ClaudeEngine((id, kind) => {
  if (kind === "partial") streamed.push(...(engine.partial(id) || []).map(item => item.text));
});
try {
  assert.equal((await engine.info()).writable, true);
  const op = crypto.randomUUID(),
    response = await engine.send(undefined, project, "Say hello", op);
  assert.equal(response.sessionId, op);
  for (let n = 0; n < 60 && engine.busy(); n++) await delay(500);
  const snapshot = await engine.read(op, undefined, 20);
  assert(requests > 0);
  assert(streamed.some(text => text.includes(answer)), "Native Claude did not expose the in-flight text");
  assert(
    snapshot.items.some((item) => item.text.includes(answer)),
    "Native history missing provider reply",
  );
  assert(await engine.confirmedMessage(op, op));
  const listed = await engine.sessions(project, undefined, 20);
  assert(listed.items.some((row) => row.id === op), "Native project listing missing session. " +
    JSON.stringify({ project, realPath: realpathSync.native(project), storedCwd: snapshot.session.cwd,
      fixtureDirectories: readdirSync(join(process.env.CLAUDE_CONFIG_DIR, "projects")),
      globalCount: (await engine.sessions(undefined, undefined, 20)).items.length }));
  const fork = await engine.fork(op, project);
  assert.notEqual(fork, op);
  await engine.send(op, project, approvalPrompt, crypto.randomUUID());
  let pending;
  for (let n = 0; n < 80 && !pending; n++) {
    pending = (await engine.read(op, undefined, 5)).approvals[0];
    if (!pending) await delay(200);
  }
  assert(pending, "Native Claude did not request confirmation for an outside-project write");
  await engine.decide(op, pending.id, false);
  for (let n = 0; n < 60 && engine.busy(); n++) await delay(250);
  assert(!existsSync(approvalFile), "Denied file write was executed");
  assert.equal(engine.busy(), false);
  const run = await engine.send(op, project, stopPrompt, crypto.randomUUID());
  for (let n = 0; n < 60 && !receivedStopPrompt; n++) await delay(200);
  assert(receivedStopPrompt, "The held fixture request did not start");
  await engine.stop(op, run.runId);
  for (let n = 0; n < 60 && engine.busy(); n++) await delay(250);
  assert.equal(engine.busy(), false, "Native interrupt did not finish the held turn");
  console.log(
    "Native Claude create/send/history/operation lookup/fork/approval/stop passed with the loopback provider",
  );
} finally {
  engine.revoke();
  server.closeAllConnections();
  server.close();
}
