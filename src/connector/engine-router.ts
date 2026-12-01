import {
  createHash,
  createHmac,
  timingSafeEqual,
  randomUUID,
} from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  engineNames,
  engineWriteActions,
  isEngine,
  type Engine,
  type EngineInfo,
  type EnginePolicy,
} from "../shared/engines.js";
import { EngineStore, type OpReply } from "./engine-store.js";
import {
  engineConfigDirectory,
  validCwd,
  type Change,
  type EngineAdapter,
} from "./engine-adapter.js";
import { OpenCodeEngine } from "./opencode-engine.js";
import { ClaudeEngine } from "./claude-engine.js";
import { CodexEngine } from "./codex-engine.js";
import type { CodexAppServer } from "./codex-app-server.js";
import { engineFailure } from "../shared/engine-error.js";

type Frame = Record<string, any>;
type Subscription = { engine: Engine; id: string; epoch: number };
type Clock = { seq: number; revision: number; historySeq: number; epoch: string };
export class EngineRouter {
  private readonly store: EngineStore;
  private adapters = new Map<Engine, EngineAdapter>();
  private selections = new Map<string, Subscription>();
  private clocks = new Map<string, Clock>();
  private queues = new Map<string, Promise<unknown>>();
  private revoked = false;
  private inFlight = 0;
  private localScan?: { until: number; result: Promise<EngineInfo[]> };
  constructor(
    private policy: EnginePolicy,
    private device: string,
    private codex: CodexAppServer,
    private emit: (frame: Frame) => unknown,
    journal = join(engineConfigDirectory(), "sessions.sqlite"),
  ) {
    this.store = new EngineStore(
      journal,
      policy.binding,
    );
  }
  setPolicy(policy: EnginePolicy) {
    if (engineNames.some((engine) => this.policy.modes[engine] !== policy.modes[engine])) this.localScan = undefined;
    this.policy = policy;
    for (const [engine, adapter] of this.adapters) {
      if (policy.modes[engine] !== "off") continue;
      adapter.revoke();
      this.adapters.delete(engine);
      for (const [key, selection] of this.selections)
        if (selection.engine === engine) this.selections.delete(key);
    }
  }
  get binding() {
    return this.policy.binding;
  }
  get offered() {
    return engineNames.some(
      (e) =>
        this.policy.modes[e] !== "off" &&
        !(e === "codex" && process.platform === "win32"),
    );
  }
  private clock(key: string) {
    let c = this.clocks.get(key);
    if (!c) {
      c = { seq: 0, revision: 0, historySeq: 0, epoch: randomUUID() };
      this.clocks.set(key, c);
    }
    return c;
  }
  private change(engine: Engine, id: string, kind: string, detail?: string) {
    if (this.revoked) return;
    if (kind === "instance") {
      this.refreshTools();
      for (const [client, target] of this.selections)
        if (target.engine === engine) this.selections.delete(client);
      for (const key of this.clocks.keys())
        if (key.startsWith(engine + "/")) this.clocks.delete(key);
      this.emit({ type: "event", event: "engine.inventory.changed", payload: {} });
      return;
    }
    if (id === "*") {
      for (const [key, clock] of this.clocks) {
        if (key.startsWith(engine + "/")) {
          clock.epoch = randomUUID();
          clock.seq = 0;
          clock.revision++;
        }
      }
      for (const target of new Set(
        [...this.selections.values()]
          .filter((s) => s.engine === engine)
          .map((s) => s.id),
      ))
        this.change(engine, target, kind);
      return;
    }
    const c = this.clock(engine + "/" + id);
    c.seq++;
    if (kind !== "partial") {
      c.historySeq = c.seq;
      if (kind !== "message") c.revision++;
    }
    for (const [client, s] of this.selections)
      if (s.engine === engine && s.id === id)
        this.emit({
          type: "event",
          event: "engine.event",
          clientId: client,
          payload: {
            engine,
            instanceId: this.instance(engine),
            sessionId: id,
            selectionEpoch: s.epoch,
            streamEpoch: c.epoch,
            seq: c.seq,
            kind,
            detail,
          },
        });
  }
  private instance(e: Engine) {
    return createHash("sha256")
      .update(
        JSON.stringify([
          this.device,
          e,
          homedir(),
          process.env[
            e === "codex"
              ? "CODEX_HOME"
              : e === "claude"
                ? "CLAUDE_CONFIG_DIR"
                : "XDG_STATE_HOME"
          ] || "",
          ...(e === "opencode" ? [this.adapters.get(e)?.nativeInstance?.() || ""] : []),
        ]),
      )
      .digest("hex")
      .slice(0, 32);
  }
  private adapter(e: Engine) {
    if (
      this.policy.modes[e] === "off" ||
      (e === "codex" && process.platform === "win32")
    )
      throw Error("engine_unavailable");
    let adapter = this.adapters.get(e);
    if (!adapter) {
      const change: Change = (id, kind, detail) =>
        this.change(e, id, kind, detail);
      adapter =
        e === "opencode"
          ? new OpenCodeEngine(change)
          : e === "claude"
            ? new ClaudeEngine(change)
            : new CodexEngine(this.codex, change);
      this.adapters.set(e, adapter);
    }
    return adapter;
  }
  disconnect(client?: string) {
    if (client) this.selections.delete(client);
    else this.selections.clear();
  }
  busy() {
    return !!this.inFlight || [...this.adapters.values()].some((a) => a.busy() || a.media.hasTransfers());
  }
  close() {
    this.revoked = true;
    this.disconnect();
    for (const a of this.adapters.values()) a.revoke();
    if (!this.inFlight) this.store.close();
  }
  private async inventory(): Promise<EngineInfo[]> {
    const enabled = engineNames.filter((e) => this.policy.modes[e] !== "off" && !(e === "codex" && process.platform === "win32"));
    return Promise.all(enabled.map(async (engine) => {
      let info;
      try {
        info = await this.adapter(engine).info();
      } catch {
        info = { installed: false, writable: false, reason: "电脑上的工具暂不可用" };
      }
      return { engine, instanceId: this.instance(engine), ...info, writable: info.writable && this.policy.modes[engine] === "enabled" };
    }));
  }
  async localTools() {
    if (!this.localScan || this.localScan.until <= Date.now())
      this.localScan = { until: Date.now() + 30000, result: this.inventory() };
    return this.localScan.result;
  }
  refreshTools() {
    this.localScan = undefined;
  }
  async handle(client: string, action: string, p: Frame) {
    if (this.revoked) throw Error("authorization_changed");
    if (action === "engine.list") return { items: await this.inventory() };
    if (!isEngine(p.engine) || p.instanceId !== this.instance(p.engine))
      throw Error("engine_target_changed");
    const e: Engine = p.engine,
      a = this.adapter(e),
      instance = this.instance(e);
    if (action === "engine.quota") {
      if (e !== "codex") throw Error("engine_unavailable");
      return this.codex.readAccountLimits();
    }
    if (
      action === "engine.operation.read" ||
      action === "engine.operation.resolve"
    ) {
      const op = String(p.opId),
        target = this.store.target(op);
      if (!target || target.engine !== e || target.instance !== instance)
        return { status: "expired" };
      if (action === "engine.operation.read" && p.locate === true)
        return { session: target.session, action: target.action };
      const existing = this.store.operation(op);
      if (
        existing?.status === "unknown" &&
        target.action === "engine.send" &&
        a.confirmedMessage
      ) {
        const nativeId = target.session || (e === "claude" ? op : "");
        if (
          nativeId &&
          (await a.confirmedMessage(nativeId, op).catch(() => false))
        ) {
          if (this.revoked) throw Error("authorization_changed");
          return this.store.transaction(() => {
            if (target.draft)
              this.store.bind(instance, target.draft, nativeId, op);
            return this.store.settle(op, "accepted", { sessionId: nativeId });
          });
        }
      }
      if (action === "engine.operation.read")
        return existing || { status: "expired" };
      if (p.decision !== "acknowledge") throw Error("invalid_decision");
      return this.store.resolve(op);
    }
    const id = String(p.sessionId || p.draftId || ""),
      limit = Math.max(1, Math.min(100, Number(p.limit) || 30));
    const scope = JSON.stringify([instance, action, id, p.projectId || "", ...(action === "engine.subagent.read" ? [p.agentId] : [])]);
    const signCursor = (s: string) =>
      createHmac("sha256", this.binding)
        .update(scope)
        .update(s)
        .digest("base64url");
    const wrapCursor = (raw?: string) => {
      if (!raw) return undefined;
      const part = Buffer.from(raw).toString("base64url");
      return part + "." + signCursor(part);
    };
    let cursor: string | undefined;
    if (p.cursor) {
      const [part, mac, extra] = String(p.cursor).split(".");
      const expected = Buffer.from(signCursor(part));
      if (
        extra !== undefined ||
        !mac ||
        part.length > 4000 ||
        expected.length !== Buffer.byteLength(mac) ||
        !timingSafeEqual(expected, Buffer.from(mac))
      )
        throw Error("cursor_expired");
      cursor = Buffer.from(part, "base64url").toString();
    }
    if (action === "engine.image.close") {
      a.media.finish(id, String(p.itemId), String(p.token));
      return {};
    }
    if (action === "engine.image.read" && p.offset !== undefined) {
      const part = await a.media.chunk(id, String(p.itemId), p.offset, p.token);
      if (this.revoked || instance !== this.instance(e) || this.policy.modes[e] === "off") {
        if (part.token) a.media.finish(id, String(p.itemId), part.token);
        throw Error("engine_target_changed");
      }
      return part;
    }
    if (action === "engine.image.read")
      return a.media.read(id, String(p.itemId), p.thumbnail === true);
    if (action === "engine.subagent.read" && a.subagent) {
      const page = await a.subagent(id, String(p.agentId), cursor, limit);
      return { ...page, nextCursor:wrapCursor(page.nextCursor) };
    }
    if (action === "engine.image.upload") {
      if (this.policy.modes[e] !== "enabled" || !id)
        throw Error("engine_unavailable");
      if (p.draftId) {
        if (!this.store.getDraft(instance, id)) throw Error("draft_changed");
      } else if (!(await a.read(id, undefined, 1)).canSend)
        throw Error("session_readonly");
      return uploadEngineImage(this.binding, instance, id, p.image);
    }
    if (action === "engine.sessions" || action === "engine.projects") {
      const page = await a.sessions(
        p.projectId ? validCwd(p.projectId) : undefined,
        cursor,
        limit,
      );
      if (instance !== this.instance(e)) throw Error("engine_target_changed");
      if (action === "engine.projects")
        return {
          items: [...new Set(page.items.map((s) => s.cwd).filter(Boolean))],
          nextCursor: wrapCursor(page.nextCursor),
        };
      return { ...page, nextCursor: wrapCursor(page.nextCursor) };
    }
    if (action === "engine.subscribe") {
      const epoch = Number(p.selectionEpoch);
      if (!Number.isSafeInteger(epoch) || epoch < 0)
        throw Error("invalid_subscription");
      const old = this.selections.get(client);
      if (old && (old.epoch > epoch || old.epoch === epoch && (old.engine !== e || old.id !== id)))
        throw Error("selection_changed");
      this.selections.set(client, { engine: e, id, epoch });
      const c = this.clock(e + "/" + id);
      return { selectionEpoch: epoch, streamEpoch: c.epoch, watermark: c.seq };
    }
    const key = e + "/" + id;
    if (action === "engine.read") {
      const clock = this.clock(key),
        watermark = clock.seq,
        revision = clock.revision;
      const historyVersion = clock.epoch + "/" + clock.historySeq;
      if (!cursor && a.partial && p.knownHistory === historyVersion) {
        const items = a.partial(id);
        if (items) return { partialOnly: true, items, historyVersion, revision, streamEpoch: clock.epoch, watermark };
      }
      const snapshot = await a.read(id, cursor, limit);
      if (instance !== this.instance(e)) throw Error("engine_target_changed");
      return {
        ...snapshot,
        historyVersion: a.partial ? historyVersion : undefined,
        nextCursor: wrapCursor(snapshot.nextCursor),
        revision,
        streamEpoch: clock.epoch,
        watermark,
      };
    }
    if (!engineWriteActions.has(action)) throw Error("unknown_action");
    const op = String(p.opId || "");
    const queued = this.queues.get(key) || Promise.resolve();
    const run = queued
      .catch(() => {})
      .then(async () => {
        if (this.revoked) throw Error("authorization_changed");
        const replay = this.store.reserve(op, action, p);
        if (replay) return replay;
        let dispatched = false;
        const dispatch = () => {
          if (instance !== this.instance(e) || (a.nativeInstance && !a.nativeInstance()))
            throw Error("engine_target_changed");
          if (this.revoked || this.policy.modes[e] === "off")
            throw Error("authorization_changed");
          if (
            this.policy.modes[e] !== "enabled" &&
            action !== "engine.stop" &&
            action !== "engine.decide"
          )
            throw Error("engine_draining");
          if (
            action !== "engine.create" &&
            !p.draftId &&
            (p.expectedRevision !== this.clock(key).revision || p.streamEpoch !== this.clock(key).epoch)
          )
            throw Error("revision_conflict");
          dispatched = true;
        };
        try {
          if (
            this.policy.modes[e] !== "enabled" &&
            !["engine.decide", "engine.stop"].includes(action)
          )
            throw Error("engine_draining");
          const clock = this.clock(key);
          if (
            action !== "engine.create" &&
            !p.draftId &&
            (p.expectedRevision !== clock.revision ||
              p.streamEpoch !== clock.epoch)
          )
            throw Error("revision_conflict");
          let result: Omit<OpReply, "status">;
          if (["engine.create", "engine.send", "engine.fork"].includes(action) && !(await a.info()).writable)
            throw Error("engine_setup_required");
          if (action === "engine.create") {
            const cwd = validCwd(p.cwd);
            if (!a.create)
              return this.store.transaction(() =>
                this.store.settle(op, "accepted", {
                  draftId: this.store.draft(instance, cwd),
                }),
              );
            dispatch();
            const sid = await a.create(cwd);
            this.store.manage(instance, sid, cwd, null);
            result = { sessionId: sid };
          } else if (action === "engine.send") {
            const text = typeof p.text === "string" ? p.text.trim() : "";
            if ((!text && !p.imageHandle) || text.length > 100000)
              throw Error("invalid_message");
            const draft = p.draftId
              ? this.store.getDraft(instance, id)
              : undefined;
            if (p.draftId && (!draft || draft.session))
              throw Error("draft_changed");
            let cwd = draft?.cwd;
            if (draft) this.store.claim(instance, id, op);
            else {
              const snap = await a.read(id, undefined, 1);
              if (!snap.canSend) throw Error("session_readonly");
              cwd = snap.session.cwd;
            }
            if (!cwd) throw Error("project_directory_required");
            const image = p.imageHandle
              ? await resolveEngineImage(
                  this.binding,
                  instance,
                  id,
                  p.imageHandle,
                )
              : undefined;
            dispatch();
            result = await a.send(draft ? undefined : id, cwd, text, op, image);
            if (draft && result.sessionId) {
              this.store.transaction(() => {
                this.store.bind(instance, id, result.sessionId!, op);
                this.store.settle(op, "accepted", result);
              });
              this.change(e, id, "session.bound", result.sessionId);
            }
          } else if (action === "engine.fork") {
            const snap = await a.read(id, undefined, 1);
            if (!snap.canFork || !a.fork) throw Error("fork_unavailable");
            dispatch();
            const sid = await a.fork(id, snap.session.cwd);
            this.store.manage(instance, sid, snap.session.cwd, id);
            result = { sessionId: sid };
          } else if (action === "engine.decide") {
            if (typeof p.allow !== "boolean") throw Error("invalid_decision");
            const snap = await a.read(id, undefined, 1);
            if (!snap.approvals.some((v) => v.id === p.approvalId))
              throw Error("permission_settled");
            dispatch();
            await a.decide(id, String(p.approvalId), p.allow);
            result = { sessionId: id };
          } else {
            const snap = await a.read(id, undefined, 1);
            if (!a.stop || !snap.canStop || !p.runId || p.runId !== snap.runId)
              throw Error("turn_changed");
            dispatch();
            await a.stop(id, p.runId);
            result = { sessionId: id };
          }
          this.change(e, id, "state");
          return this.store.settle(op, "accepted", result);
        } catch (error) {
          const failure = engineFailure(error, op);
          const uncertain = dispatched && !["session_readonly", "engine_setup_required", "engine_not_installed",
            "engine_busy", "turn_changed", "permission_settled", "engine_version_unsupported", "engine_target_changed"].includes(failure.code);
          if (!uncertain) this.store.release(op);
          return this.store.settle(op, uncertain ? "unknown" : "failed", {
            code: failure.code, failure,
          });
        }
      });
    this.queues.set(key, run);
    this.inFlight++;
    try {
      return await run;
    } finally {
      if (this.queues.get(key) === run) this.queues.delete(key);
      this.inFlight--;
      if (this.revoked && !this.inFlight) this.store.close();
    }
  }
}
import { uploadEngineImage, resolveEngineImage } from "./engine-images.js";
