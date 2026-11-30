// Run only in a disposable CI user account with isolation established before engine imports.
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
if (process.env.GITHUB_ACTIONS !== "true")
  throw Error("This smoke test needs an isolated runner");
const root = mkdtempSync(join(tmpdir(), "fribench-engines-"));
const project = join(root, "项目 demo");
mkdirSync(project);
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
const { OpenCodeEngine } = await import("../src/connector/opencode-engine.ts");
const { CodexEngine } = await import("../src/connector/codex-engine.ts");
const { CodexAppServer } = await import("../src/connector/codex-app-server.ts");
const { Service } = await import("@opencode/client/service");
const engine = new OpenCodeEngine(() => {});
try {
  assert.equal((await engine.info()).writable, true);
  const id = await engine.create(project);
  const page = await engine.sessions(project, undefined, 20);
  assert(page.items.some((s) => s.id === id));
  assert.equal((await engine.read(id, undefined, 10)).session.cwd, project);
  console.log("OpenCode native shared-service create/list/read passed");
} finally {
  engine.revoke();
  if (await Service.discover()) await Service.stop();
}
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
  console.log("Codex native App Server create/read passed");
} finally {
  codex.revoke();
  proc.child?.kill();
}
