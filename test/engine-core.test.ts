import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EngineStore } from "../src/connector/engine-store.js";
import { enginePolicy } from "../src/server/engine-policy.js";
import { newOperationId } from "../src/shared/engines.js";
test("a binding change isolates operations and an ordinary reconnect retains their outcome", () => {
  const nonce = newOperationId(),
    dir = mkdtempSync(join(tmpdir(), "engine-test-")),
    file = join(dir, "state.db");
  let store = new EngineStore(file, "first");
  try {
    assert.equal(store.reserve(nonce, "send", { b: 2, a: 1 }), null);
    assert.deepEqual(store.reserve(nonce, "send", { a: 1, b: 2 }), {
      status: "pending",
    });
    assert.throws(
      () => store.reserve(nonce, "send", { a: 2 }),
      /operation_conflict/,
    );
    const draft = store.draft("instance", "/work");
    store.claim("instance", draft, nonce);
    store.close();
    store = new EngineStore(file, "first");
    assert.deepEqual(store.operation(nonce), { status: "unknown" });
    assert.throws(() => store.claim("instance", draft, "other"), /busy/);
    store.resolve(nonce);
    assert.equal(store.getDraft("instance", draft)?.op, null);
    store.close();
    store = new EngineStore(file, "second");
    assert.equal(store.operation(nonce), null);
    assert.equal(store.getDraft("instance", draft), undefined);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
test("pilot policies require matching account/device and distinguish account revision and target", () => {
  const rules = {
    targets: { "darwin-arm64": { claude: "pilot", opencode: "draining" } },
    pilotAccounts: ["A"],
  } as const;
  const evaluate = (acct: string, revision = 1, target = "darwin-arm64") =>
    enginePolicy(target, acct, "device", revision, "test", {
      ...rules,
      pilotAccounts: ["A"],
    });
  assert.equal(evaluate("A").modes.claude, "enabled");
  assert.equal(evaluate("B").modes.claude, "off");
  assert.equal(evaluate("A").modes.opencode, "draining");
  assert.equal(evaluate("A", 1, "win32-x64").modes.claude, "off");
  assert.notEqual(evaluate("A").binding, evaluate("A", 2).binding);
  assert.notEqual(evaluate("A").binding, evaluate("B").binding);
});
