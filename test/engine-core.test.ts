import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { verifyRelease } from "../src/connector/owner-update.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EngineStore } from "../src/connector/engine-store.js";
import { enginePolicy } from "../src/server/engine-policy.js";
import { newOperationId } from "../src/shared/engines.js";
import { probeEngineVersion } from "../src/connector/engine-adapter.js";
import { EngineRouter } from "../src/connector/engine-router.js";
import { CodexAppServer } from "../src/connector/codex-app-server.js";
import { OpenCodeEngine } from "../src/connector/opencode-engine.js";
import { ClaudeEngine } from "../src/connector/claude-engine.js";
import { engineFailure, engineFailureText } from "../src/shared/engine-error.js";
import { readEngineOriginal } from "../web/src/engine-original.js";
import { clearPending, engineDraftKey, readPending, settleEngineDraft } from "../web/src/engine-drafts.js";
import sharp from "sharp";
import type { EngineInfo, EnginePolicy } from "../src/shared/engines.js";

test("two phones serialize approvals, replay after reconnect and isolate same-name sessions across engines", async t => {
  const ready = async () => ({ installed: true, writable: true });
  let nativeId = "first-service";
  t.mock.method(OpenCodeEngine.prototype, "nativeInstance", () => nativeId);
  t.mock.method(OpenCodeEngine.prototype, "info", ready);
  t.mock.method(ClaudeEngine.prototype, "info", ready);
  let pending = true;
  const read = async (id: string) => ({
    session: { id, cwd: tmpdir(), title: "same", updatedAt: 1 }, items: [],
    canSend: true, canFork: false, canStop: false,
    approvals: pending ? [{ id: "approval", label: "Read" }] : [],
  });
  t.mock.method(OpenCodeEngine.prototype, "read", read);
  const decide = t.mock.method(OpenCodeEngine.prototype, "decide", async () => { pending = false; });
  const send = t.mock.method(OpenCodeEngine.prototype, "send", async (id: string) => ({ sessionId: id }));
  const codex = new CodexAppServer();
  const desktop = t.mock.method(codex, "startTurn", async () => { throw Error("Unexpected desktop invocation"); });
  const events: string[] = [];
  const policy: EnginePolicy = { binding: "alice", modes: { codex: "off", claude: "enabled", opencode: "enabled" } };
  const router = new EngineRouter(policy, "pc", codex, frame => events.push(frame.clientId), ":memory:");
  const call = (client: string, name: string, args: Record<string, unknown>) =>
    router.handle(client, "engine." + name, args) as Promise<Record<string, any>>;
  try {
    const { items } = await call("a", "list", {}) as { items: EngineInfo[] };
    const oc = items.find(x => x.engine === "opencode")!, cc = items.find(x => x.engine === "claude")!;
    const target = { engine: oc.engine, instanceId: oc.instanceId, sessionId: "shared" };
    const other = { engine: cc.engine, instanceId: cc.instanceId, sessionId: "shared" };
    await call("a", "subscribe", { ...target, selectionEpoch: 1 });
    await call("b", "subscribe", { ...target, selectionEpoch: 1 });
    const before = await call("a", "read", target);
    const first = { ...target, expectedRevision: before.revision, streamEpoch: before.streamEpoch,
      opId: newOperationId(), approvalId: "approval", allow: true };
    const [accepted, conflict] = await Promise.all([call("a", "decide", first), call("b", "decide", { ...first, opId: newOperationId() })]);
    assert.equal(accepted.status, "accepted");
    assert.equal(conflict.code, "revision_conflict");
    assert.equal(decide.mock.callCount(), 1);
    assert.deepEqual(events, ["a", "b"]);
    router.disconnect("a");
    assert.deepEqual(await call("reconnected", "decide", first), accepted);
    assert.deepEqual(await call("b", "operation.read", { ...other, opId: first.opId }), { status: "expired" });
    await call("b", "subscribe", { ...other, selectionEpoch: 2 });
    await assert.rejects(call("b", "subscribe", { ...target, selectionEpoch: 2 }), /selection_changed/);
    const now = await call("reconnected", "read", target);
    assert.equal((await call("reconnected", "send", { ...target, text: "test", opId: newOperationId(),
      expectedRevision: now.revision, streamEpoch: now.streamEpoch })).status, "accepted");
    assert.equal(send.mock.callCount(), 1);
    assert.equal(desktop.mock.callCount(), 0);
    assert.deepEqual(events, ["a", "b"]);
    nativeId = "replacement-service";
    await assert.rejects(call("a", "send", { ...target, text: "stale", opId: newOperationId() }), /engine_target_changed/);
    assert.equal(send.mock.callCount(), 1);
  } finally { router.close(); }
});

test("late acknowledgements only settle the submitted draft and operation", () => {
  const values = new Map<string, string>();
  const storage = { getItem:(k:string) => values.get(k) ?? null, setItem:(k:string,v:string) => { values.set(k,v); },
    removeItem:(k:string) => { values.delete(k); } };
  const a = engineDraftKey("account/pc","tool","A"), b = engineDraftKey("account/pc","tool","B");
  const draft = engineDraftKey("account/pc","tool","");
  storage.setItem(a, "next text"); storage.setItem(a + ".edit", "edited");
  storage.setItem(b, "B's draft");
  settleEngineDraft(storage, a, "submitted");
  assert.equal(storage.getItem(a), "next text");
  assert.equal(storage.getItem(b), "B's draft");
  storage.setItem(a + ".pending", JSON.stringify({opId:"new",action:"send"}));
  assert.equal(clearPending(storage, a + ".pending", "old"), false);
  assert.equal(readPending(storage, a + ".pending")?.opId, "new");
  assert.equal(readPending(storage, b + ".pending"), undefined);
  storage.setItem("legacy", "old");
  assert.equal(clearPending(storage, "legacy", "old"), true);
  settleEngineDraft(storage, a, "edited");
  assert.equal(storage.getItem(a), null);
  storage.setItem(draft, "follow-up after create"); storage.setItem(draft + ".edit", "second");
  settleEngineDraft(storage, draft, "first", a);
  assert.equal(storage.getItem(a), "follow-up after create");
  assert.equal(storage.getItem(draft), null);
});

test("Claude streaming reuses the known transcript until saved history changes", async t => {
  t.mock.method(ClaudeEngine.prototype, "info", async () => ({ installed: true, writable: true }));
  const history = t.mock.method(ClaudeEngine.prototype, "read", async (id: string) => ({
    session: { id, title: "long conversation", cwd: tmpdir(), updatedAt: 1 },
    items: Array.from({ length: 1200 }, (_, i) => ({ id: String(i), role: "assistant" as const, text: "saved message" })),
    canSend: false, canStop: true, canFork: false, approvals: [{id:"pending",label:"Run"}], runId: "current",
  }));
  let text = "";
  t.mock.method(ClaudeEngine.prototype, "decide", async () => {});
  t.mock.method(ClaudeEngine.prototype, "partial", () => [{ id:"current-partial-0", role:"assistant" as const, text, partial:true as const }]);
  const router = new EngineRouter({ binding:"account", modes:{ claude:"enabled", codex:"off", opencode:"off" } },
    "pc", new CodexAppServer(), () => {}, ":memory:");
  try {
    const { items } = await router.handle("phone", "engine.list", {}) as { items: EngineInfo[] };
    const target = { engine:"claude", instanceId:items[0].instanceId, sessionId:"long" };
    const read = (extras = {}) => router.handle("phone","engine.read",{ ...target, ...extras }) as Promise<Record<string, any>>;
    const snapshot = await read();
    for (let i = 0; i < 50; i++) {
      text += "x";
      const partial = await read({ knownHistory: snapshot.historyVersion });
      assert.equal(partial.partialOnly, true);
      assert.equal(partial.items.length, 1);
      assert.equal(partial.items[0].text, text);
    }
    assert.equal(history.mock.callCount(), 1);
    const other = await read({ sessionId:"other", knownHistory:snapshot.historyVersion });
    assert.equal(other.partialOnly, undefined);
    assert.equal((await read()).items.length, 1200, "reconnect without a base gets authoritative history");
    assert.equal(history.mock.callCount(), 3);
    const result = await router.handle("phone", "engine.decide", { ...target, allow:false, approvalId:"pending",
      opId:newOperationId(), expectedRevision:snapshot.revision, streamEpoch:snapshot.streamEpoch }) as {status:string};
    assert.equal(result.status,"accepted");
    const afterDecision = await read({ knownHistory:snapshot.historyVersion });
    assert.equal(afterDecision.partialOnly, undefined);
    assert.notEqual(afterDecision.historyVersion, snapshot.historyVersion);
  } finally { router.close(); }
});

test("upstream HTML becomes a scoped provider error without page content", () => {
  const failure = engineFailure(new Error("unexpected status 403 Forbidden: <html>internal page</html>"), "op");
  assert.deepEqual(failure, { code: "upstream_http_error", source: "provider", retryable: false, upstreamStatus: 403, opId: "op" });
  assert.match(engineFailureText(failure), /HTTP 403/);
  assert.doesNotMatch(engineFailureText(failure), /html|internal page/);
});
test("version probing accepts the leading v used by native CLIs", async () => {
  assert.equal(await probeEngineVersion(process.execPath), process.versions.node);
});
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
import { EngineMedia } from "../src/connector/engine-media.js";
import { resolveEngineImage } from "../src/connector/engine-images.js";
import { availableReleases } from "../src/server/release-catalog.js";
test("catalog publisher and installed verifier agree, retries retain the manifest and altered releases are rejected", () => {
  const dir = mkdtempSync(join(tmpdir(), "fribench-publish-"));
  try {
    const key = generateKeyPairSync("ed25519");
    const keyId = randomBytes(8);
    writeFileSync(join(dir, "release-key-id"), keyId);
    writeFileSync(join(dir, "release-signing.pem"), key.privateKey.export({ type: "pkcs8", format: "pem" }));
    const pub = key.publicKey.export({ type: "spki", format: "der" }).subarray(-32);
    const publicText = "fixture\n" + Buffer.concat([Buffer.from("Ed"), keyId, pub]).toString("base64");
    const versionDir = join(dir, "linux-x64", "0.6.0");
    mkdirSync(versionDir, { recursive: true });
    const file = join(versionDir, "client.tar.gz");
    writeFileSync(file, "verification fixture");
    const publish = () => execFileSync(process.execPath, ["scripts/publish-engine-release.mjs", dir, dir, "linux-x64",
      "stable", "0.6.0", "5", "a".repeat(40), "client.tar.gz"], { stdio: "pipe" });
    publish();
    const index = join(dir, "catalog.json"), first = readFileSync(index, "utf8");
    const [release] = availableReleases(dir, "registered-account");
    const verified = verifyRelease(Buffer.from(release.manifest, "base64"), release.signature, publicText);
    assert.equal(verified.releaseSeq, 5);
    assert.equal(verified.path, "/downloads/linux-x64/0.6.0/client.tar.gz");
    publish();
    assert.equal(readFileSync(index, "utf8"), first);
    writeFileSync(file, "different package");
    assert.throws(publish);
    assert.equal(readFileSync(index, "utf8"), first);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test("image previews reject another session and outgoing image handles reject another binding", async () => {
  const media = new EngineMedia();
  media.remember("session-a", "img", {
    data: "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEklEQVQImWNYdebuqjN3GSAUAEBWCU2cTjZSAAAAAElFTkSuQmCC",
  });
  assert.equal((await media.read("session-a", "img")).mime, "image/png");
  assert.equal((await media.read("session-a", "img", true)).mime, "image/webp");
  await assert.rejects(media.read("session-b", "img", true), /expired/);
  await assert.rejects(media.read("session-b", "img"), /expired/);
  await assert.rejects(
    resolveEngineImage(
      "other",
      "engine",
      "session",
      "00000000-0000-4000-a000-000000000000.png~invalid",
    ),
    /scope/,
  );
});
test("large inline and file images provide small previews and replayable original chunks", async () => {
  const dir = mkdtempSync(join(tmpdir(), "engine-original-"));
  const media = new EngineMedia();
  try {
    const png = await sharp(randomBytes(1800 * 1800 * 3), { raw:{ width:1800, height:1800, channels:3 } }).png().toBuffer();
    assert(png.length > 8 * 1024 * 1024);
    const path = join(dir, "原图.png");
    writeFileSync(path, png);
    const base64 = png.toString("base64");
    let reloads = 0;
    media.remember("s", "inline", { data:base64 }, async () => { reloads++; return base64; });
    for (let i = 0; i < 3; i++) media.remember("other", String(i), { data:base64 }, async () => base64);
    media.remember("s", "file", { path });
    for (const itemId of ["inline","file"]) {
      const preview = await media.read("s", itemId, true);
      assert.equal(preview.mime, "image/webp");
      assert.equal((await sharp(Buffer.from(preview.data, "base64")).metadata()).width, 320);
      let requests = 0;
      let receivedBytes = 0;
      const file = await readEngineOriginal(async <T>(action: string, p: Record<string, unknown>) => {
        assert.equal(p.sessionId, "s");
        assert.equal(p.itemId, itemId);
        if (action === "image.close") { media.finish("s", itemId, String(p.token)); return {} as T; }
        const chunk = await media.chunk("s", itemId, Number(p.offset), p.token as string | undefined);
        if (++requests === 2) {
          assert.equal(media.hasTransfers(), true);
          assert.deepEqual(await media.chunk("s", itemId, chunk.offset, chunk.token), chunk);
          await assert.rejects(media.chunk("other", itemId, chunk.offset, chunk.token), /expired/);
        }
        assert(chunk.data.length <= 512 * 1024);
        return chunk as T;
      }, "s", itemId, () => true, (received, size) => {
        assert.equal(size, png.length);
        assert(received > receivedBytes);
        receivedBytes = received;
      });
      assert(requests > 20);
      assert.equal(receivedBytes, png.length);
      assert.equal(file.type, "image/png");
      assert.deepEqual(Buffer.from(await file.arrayBuffer()), png);
      assert.equal(media.hasTransfers(), false);
    }
    assert(reloads > 0, "evicted inline data is read from the original session");
    const ticket = await media.chunk("s", "file", 0);
    writeFileSync(path, png.subarray(0, 1024));
    await assert.rejects(media.chunk("s", "file", ticket.nextOffset, ticket.token), /image_changed/);
  } finally { media.clear(); rmSync(dir, { recursive:true, force:true }); }
});

test("catalog separates pilot accounts, ignores altered metadata, and selects the newest authorized package", () => {
  const dir = mkdtempSync(join(tmpdir(), "engine-catalog-"));
  const prior = process.env.ENGINE_POLICY_FILE;
  try {
    const policy = join(dir, "policy.json");
    writeFileSync(policy, JSON.stringify({ pilotAccounts: ["alice"] }));
    process.env.ENGINE_POLICY_FILE = policy;
    const make = (channel: string, seq: number) => {
      const m = {
        version: "1." + seq,
        platform: "linux-x64",
        releaseSeq: seq,
        path: "/downloads/linux-x64/1." + seq + "/client.tar.gz",
        protocolMin: 5,
        protocolMax: 5,
        bytes: 100,
        sha256: "a".repeat(64),
        channel,
      };
      return {
        ...m,
        manifest: Buffer.from(JSON.stringify(m)).toString("base64"),
        signature: "fixture",
      };
    };
    writeFileSync(
      join(dir, "catalog.json"),
      JSON.stringify([
        make("stable", 1),
        make("pilot", 2),
        { ...make("stable", 3), bytes: 999 },
      ]),
    );
    assert.deepEqual(
      availableReleases(dir, "alice").map((r) => r.releaseSeq),
      [2, 1],
    );
    assert.deepEqual(
      availableReleases(dir, "bob").map((r) => r.releaseSeq),
      [1],
    );
  } finally {
    if (prior === undefined) delete process.env.ENGINE_POLICY_FILE;
    else process.env.ENGINE_POLICY_FILE = prior;
    rmSync(dir, { recursive: true, force: true });
  }
});
