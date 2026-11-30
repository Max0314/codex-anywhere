// Run only in a disposable CI user account with isolation established before engine imports.
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
const localBinary = process.env.FRIBENCH_TEST_OPENCODE_BIN;
if (process.env.GITHUB_ACTIONS !== "true" && !(process.platform === "win32" && localBinary))
  throw Error("Use a disposable runner or supply an isolated Windows test executable");
const root = mkdtempSync(join(tmpdir(), "fribench-engines-"));
const project = join(root, "项目 demo");
mkdirSync(project);
const modules = join(process.env.RUNNER_TEMP || root, "native-tools", "node_modules");
process.env.OPENCODE_BIN = localBinary || (process.platform === "win32"
  ? join(modules, "@opencode/cli/bin/opencode.exe") : join(modules, ".bin/opencode"));
process.env.CODEX_BIN = join(modules, ".bin/codex");
for (const name of [
  "XDG_STATE_HOME",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_CACHE_HOME",
  "CODEX_HOME",
  "CLAUDE_CONFIG_DIR",
]) {
  process.env[name] = join(root, name);
  mkdirSync(process.env[name]);
}
if (localBinary) {
  process.env.LOCALAPPDATA = join(root, "local");
  process.env.OPENCODE_CONFIG_DIR = join(root, "config");
}
const { OpenCodeEngine } = await import("../src/connector/opencode-engine.ts");
const { CodexEngine } = await import("../src/connector/codex-engine.ts");
const { CodexAppServer } = await import("../src/connector/codex-app-server.ts");
const { Service } = await import("@opencode/client/service");
const answer = "Fribench local provider response.";
const nativeRequests = [];
const approvalPrompt = "Read the local fixture document for approval.";
const documentPath = join(project, "fixture.txt");
writeFileSync(documentPath, "disposable fixture");
let offeredTools = [], asked = false;
const server = createServer(async (req, res) => {
  if (req.url !== "/v1/responses") { res.writeHead(404).end(); return; }
  let body = "";
  for await (const data of req) body += data;
  nativeRequests.push(body.includes("Local fixture question"));
  const input = JSON.parse(body);
  const needsTool = !asked && body.includes(approvalPrompt);
  offeredTools = (input.tools || []).map(tool => tool.name).filter(Boolean);
  const read = (input.tools || []).find(tool => tool.name === "read");
  const useTool = needsTool && read;
  if (useTool) asked = true;
  const fileParam = read?.parameters?.properties?.filePath ? "filePath" : "path";
  const item = useTool ? { type:"function_call", id:"fc_fixture", call_id:"call_fixture", name:read.name,
    arguments:JSON.stringify({[fileParam]:documentPath}),status:"completed" } : { type: "message", id: "msg_test", role: "assistant", status: "completed",
    content: [{ type: "output_text", text: answer }] };
  const response = { id: "resp_test", object: "response", status: "completed", model: "gpt-5.1-codex",
    output: [item], usage: { input_tokens: 6, output_tokens: 5, total_tokens: 11 } };
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  for (const event of [
    { type: "response.created", response: { ...response, status: "in_progress", output: [] } },
    { type: "response.output_item.added", output_index: 0, item: useTool ? {...item,arguments:"",status:"in_progress"} : { ...item, content: [], status: "in_progress" } },
    ...(useTool ? [{ type:"response.function_call_arguments.delta",item_id:item.id,output_index:0,delta:item.arguments },
      { type:"response.function_call_arguments.done",item_id:item.id,output_index:0,arguments:item.arguments }]
      : [{ type: "response.output_text.delta", item_id: item.id, output_index: 0, content_index: 0, delta: answer }]),
    { type: "response.output_item.done", output_index: 0, item },
    { type: "response.completed", response },
  ]) res.write("event: " + event.type + "\ndata: " + JSON.stringify(event) + "\n\n");
  res.end();
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const baseURL = "http://127.0.0.1:" + server.address().port + "/v1";
process.env.OPENCODE_CONFIG_CONTENT = JSON.stringify({
  providers: { localfixture: { package: "@opencode/ai/providers/openai/responses",
    env: ["FRIBENCH_TEST_PROVIDER_KEY"],
    settings: { baseURL, apiKey: "local-fixture" }, models: { "gpt-5.1-codex": {} } } },
});
process.env.FRIBENCH_TEST_PROVIDER_KEY = "local-fixture";
const configDir = join(process.env.XDG_CONFIG_HOME, "opencode");
mkdirSync(configDir, { recursive: true });
writeFileSync(join(configDir, "opencode.json"), process.env.OPENCODE_CONFIG_CONTENT);
const { OpenCode } = await import("@opencode/client");
if (localBinary) {
  const reservation = createServer();
  await new Promise(resolve => reservation.listen(0, "127.0.0.1", resolve));
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  execFileSync(localBinary, ["service", "set", "port", String(port)], { windowsHide: true });
}
let engine = new OpenCodeEngine(() => {});
try {
  assert.equal((await engine.info()).writable, true);
  const endpoint = await Service.ensure({ version: "2.4.3", command: [process.env.OPENCODE_BIN, "serve", "--service"] });
  const desktop = OpenCode.make({ baseUrl: endpoint.url, headers: Service.headers(endpoint) });
  const id = (await desktop.session.create({ location: { directory: project }, permissions:[{action:"*",resource:"*",effect:"ask"}] })).id;
  const page = await engine.sessions(project, undefined, 20);
  assert(page.items.some(s => s.id === id), "Connector cannot see the desktop's shared session");
  const model = { providerID: "localfixture", id: "gpt-5.1-codex" };
  const listModels = () => desktop.model.list({ location: { directory: project } });
  let models = await listModels();
  for (let i = 0; i < 20 && !models.data.some(m => m.providerID === model.providerID); i++) {
    await delay(250);
    models = await listModels();
  }
  if (!models.data.some(m => m.id === model.id && m.providerID === model.providerID)) {
    const config = await desktop.config.get({ location: { directory: project } });
    throw Error("Local fixture model not registered; config entries: " + config.map(x => x.type).join(",") +
      "; configured provider: " + JSON.stringify(config).includes("localfixture") +
      "; matching models: " + models.data.filter(m => m.providerID === model.providerID).map(m => m.id).join(","));
  }
  await desktop.session.switchModel({ sessionID: id, model });
  const op = crypto.randomUUID();
  await engine.send(id, project, "Local fixture question (OpenCode)", op);
  for (let n = 0; n < 80 && engine.busy(); n++) await delay(500);
  assert(nativeRequests.some(Boolean), "OpenCode did not use the local provider");
  assert(await engine.confirmedMessage(id, op), "OpenCode receipt missing from native history");
  engine.revoke();
  engine = new OpenCodeEngine(() => {});
  const snapshot = await engine.read(id, undefined, 20);
  assert.equal(snapshot.session.cwd, project);
  assert(snapshot.items.some(m => m.role === "assistant" && m.text.includes(answer)), "OpenCode reply missing after reconnect");
  await desktop.session.prompt({ sessionID:id, text:approvalPrompt });
  let permission;
  for (let n = 0; n < 50 && !permission; n++) {
    permission = (await engine.read(id, undefined, 5)).approvals[0];
    if (!permission) await delay(200);
  }
  assert(permission, "Native read approval missing; offered tools: " + offeredTools.join(","));
  await engine.decide(id, permission.id, false);
  assert(!(await desktop.permission.list({ sessionID:id })).some(p => p.id === permission.id));
  const originalService = engine.nativeInstance();
  assert(originalService, "The registered service supplied no native identity");
  await Service.stop();
  await Service.ensure({ version: "2.4.3", command: [process.env.OPENCODE_BIN, "serve", "--service"] });
  await assert.rejects(engine.send(id, project, "stale target", crypto.randomUUID()), /engine_target_changed/);
  assert.equal((await engine.info()).writable, true);
  assert.notEqual(engine.nativeInstance(), originalService);
  const reopened = await engine.read(id, undefined, 20);
  assert(reopened.items.some(m => m.text.includes(answer)));
  assert(!reopened.items.some(m => m.text.includes("stale target")));
  console.log("OpenCode native desktop/mobile turns, permission, history and service replacement passed");
} finally {
  engine.revoke();
  if (await Service.discover()) await Service.stop();
  server.unref();
}
if (process.platform === "win32") { server.close(); process.exit(0); } // Windows Codex uses Desktop.
nativeRequests.length = 0;
writeFileSync(join(process.env.CODEX_HOME, "config.toml"), [
  'model = "gpt-5.1-codex"', 'model_provider = "localfixture"',
  '[model_providers.localfixture]', 'name = "Fribench CI"', 'wire_api = "responses"',
  'supports_websockets = false', 'base_url = "http://127.0.0.1:' + server.address().port + '/v1"',
].join("\n"));
const proc = new CodexAppServer({
  bin: process.env.CODEX_BIN,
  allowedRoots: [project],
  runtimeCwd: project,
});
const codex = new CodexEngine(proc, () => {});
try {
  assert.equal((await codex.info()).writable, true);
  const session = await codex.create(project);
  const snapshot = await codex.read(session, undefined, 5);
  assert.equal(snapshot.session.id, session);
  assert.equal(snapshot.canSend, true);
  await codex.send(session, project, "Local fixture question", crypto.randomUUID());
  for (let n = 0; n < 70 && codex.busy(); n++) await delay(500);
  assert(nativeRequests.some(Boolean), "Codex did not send the test prompt to the local provider");
  const result = await codex.read(session, undefined, 20);
  assert(result.items.some(m => m.role === "assistant" && m.text.includes(answer)), "Codex response missing from history");
  console.log("Codex native create/send/response/history passed with local provider");
} finally {
  codex.revoke();
  proc.child?.kill();
  server.closeAllConnections();
  server.close();
}
