import { randomUUID } from "node:crypto";
import type {
  Query,
  SDKSessionInfo,
  SDKUserMessage,
  PermissionResult,
} from "@anthropic-ai/claude-agent-sdk";
import type { EngineItem } from "../shared/engines.js";
import {
  findEngineBinary,
  type Change,
  type EngineAdapter,
} from "./engine-adapter.js";
import { readClaudeKey } from "./engine-secrets.js";

const summary = (s: SDKSessionInfo) => ({
  id: s.sessionId,
  title: s.customTitle || s.summary || s.sessionId,
  cwd: s.cwd || "",
  updatedAt: s.lastModified,
});
type Input = { text: string; opId: string;image?:NativeImage };
class Messages {
  private queued: Input[] = [];
  private wake?: () => void;
  private closed = false;
  put(message: Input) {
    this.queued.push(message);
    this.wake?.();
  }
  close() {
    this.closed = true;
    this.wake?.();
  }
  async *stream(sessionId: string): AsyncGenerator<SDKUserMessage> {
    while (!this.closed) {
      if (!this.queued.length) {
        await new Promise<void>((resolve) => {
          this.wake = resolve;
        });
        this.wake = undefined;
        continue;
      }
      const next = this.queued.shift()!;
      yield {
        type: "user",
        uuid: next.opId as SDKUserMessage["uuid"],
        session_id: sessionId,
        parent_tool_use_id: null,
        message: {role:'user',content:next.image ? [{type:'image',source:{type:'base64',media_type:next.image.mime,data:next.image.data}},{type:'text',text:next.text || '请查看图片。'}] : next.text},
      };
    }
  }
}
type Live = {
  query: Query;
  messages: Messages;
  run: string;
  ready: Promise<void>;
  cwd: string;
  pending: Map<string, { label: string; finish: (allow: boolean) => void }>;
};
export class ClaudeEngine implements EngineAdapter {
  readonly name = "claude" as const;
  private live = new Map<string, Live>();
  private forks = new Set<string>();
  constructor(private changed: Change) {}
  async info() {
    const installed = !!findEngineBinary("claude");
    const writable = installed && !!(await readClaudeKey());
    return {
      installed,
      writable,
      reason: !installed
        ? "请在电脑安装 Claude Code"
        : !writable
          ? "请在电脑配置 Claude API 凭据"
          : undefined,
    };
  }
  async sessions(
    cwd: string | undefined,
    cursor: string | undefined,
    limit: number,
  ) {
    const sdk = await import("@anthropic-ai/claude-agent-sdk");
    const offset = Number(cursor || 0);
    if (!Number.isSafeInteger(offset) || offset < 0)
      throw Error("cursor_expired");
    const rows = await sdk.listSessions({ dir: cwd, limit: limit + 1, offset });
    return {
      items: rows.slice(0, limit).map(summary),
      nextCursor: rows.length > limit ? String(offset + limit) : undefined,
    };
  }
  async read(id: string, cursor: string | undefined, limit: number) {
    const sdk = await import("@anthropic-ai/claude-agent-sdk");
    const meta = await sdk.getSessionInfo(id),
      live = this.live.get(id);
    if (!meta && !live) throw Error("session_not_found");
    const rows = await sdk.getSessionMessages(id);
    const end = cursor ? rows.findIndex((r) => r.uuid === cursor) : rows.length;
    if (end < 0) throw Error("cursor_expired");
    const start = Math.max(0, end - limit);
    const items: EngineItem[] = [];
    for (const r of rows.slice(start, end)) {
      if (r.type === "system") continue;
      const msg = r.message as {
        content?: string | { type?: string; text?: string; name?: string }[];
      };
      const blocks =
        typeof msg?.content === "string"
          ? [{ type: "text", text: msg.content }]
          : msg?.content || [];
      for (const [i, b] of blocks.entries()) {
        if (b.type === "text" && b.text)
          items.push({ id: r.uuid + "-" + i, role: r.type, text: b.text });
        if (b.type === "tool_use" && b.name)
          items.push({ id: r.uuid + "-" + i, role: "tool", text: b.name });
      }
    }
    return {
      session: meta
        ? summary(meta)
        : { id, title: id, cwd: live!.cwd, updatedAt: Date.now() },
      items,
      nextCursor: start ? rows[start].uuid : undefined,
      runId: live?.run || undefined,
      canSend: !!live || this.forks.has(id),
      canStop: !!live?.run,
      canFork: !!meta,
      approvals: [...(live?.pending || [])].map(([key, a]) => ({
        id: key,
        label: a.label,
      })),
    };
  }
  async fork(id: string, cwd: string) {
    const sdk = await import("@anthropic-ai/claude-agent-sdk");
    const fork = await sdk.forkSession(id, { dir: cwd });
    this.forks.add(fork.sessionId);
    return fork.sessionId;
  }
  async send(
    existing: string | undefined,
    cwd: string,
    text: string,
    opId: string,
    image?:NativeImage,
  ) {
    const id = existing || randomUUID();
    const held = this.live.get(id);
    if (held) {
      if (held.run) throw Error("engine_busy");
      held.run = opId;
      held.messages.put({ text, opId,image });
      this.changed(id, "state");
      return { sessionId: id, runId: opId };
    }
    if (existing && !this.forks.has(existing)) throw Error("session_readonly");
    const apiKey = await readClaudeKey(),
      binary = findEngineBinary("claude");
    if (!apiKey || !binary) throw Error("engine_setup_required");
    const sdk = await import("@anthropic-ai/claude-agent-sdk");
    const messages = new Messages();
    const pending: Live["pending"] = new Map();
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ANTHROPIC_API_KEY: apiKey,
    };
    delete env.CLAUDE_CODE_OAUTH_TOKEN;
    const query = sdk.query({
      prompt: messages.stream(id),
      options: {
        cwd,
        env,
        pathToClaudeCodeExecutable: binary,
        ...(existing ? { resume: id } : { sessionId: id }),
        permissionMode: "default",
        includePartialMessages: true,
        canUseTool: (tool, _input, ctx) =>
          new Promise<PermissionResult>((resolve) => {
            const finish = (allow: boolean) => {
              if (!pending.delete(ctx.toolUseID)) return;
              clearTimeout(timer);
              ctx.signal.removeEventListener("abort", deny);
              resolve(
                allow
                  ? { behavior: "allow" }
                  : { behavior: "deny", message: "操作未获批准" },
              );
              this.changed(id, "approval");
            };
            const deny = () => finish(false);
            const timer = setTimeout(deny, 600000);
            timer.unref();
            pending.set(ctx.toolUseID, { label: tool, finish });
            ctx.signal.addEventListener("abort", deny, { once: true });
            if (ctx.signal.aborted) deny();
            else this.changed(id, "approval");
          }),
      },
    });
    let ack!: () => void, reject!: (error: Error) => void;
    const ready = new Promise<void>((resolve, fail) => {
      ack = resolve;
      reject = fail;
    });
    const live: Live = { query, messages, run: opId, cwd, pending, ready };
    this.live.set(id, live);
    messages.put({ text, opId,image });
    void (async () => {
      try {
        for await (const event of query) {
          if (
            "session_id" in event &&
            event.session_id !== id &&
            !("parent_tool_use_id" in event && event.parent_tool_use_id)
          )
            throw Error("session_delivery_mismatch");
          if (event.type === "system" && event.subtype === "init") {
            ack();
            this.changed(id, "state");
          }
          if (
            event.type === "assistant" ||
            event.type === "user" ||
            event.type === "stream_event"
          )
            this.changed(id, "message");
          if (event.type === "result") {
            live.run = "";
            this.changed(
              id,
              event.is_error ? "error" : "state",
              event.is_error ? "Claude 执行失败" : undefined,
            );
          }
        }
      } catch {
        this.changed(id, "error", "Claude 连接已结束，请检查电脑上的工具状态");
      } finally {
        reject(Error("engine_delivery_unknown"));
        messages.close();
        for (const p of pending.values()) p.finish(false);
        this.live.delete(id);
        this.forks.delete(id);
        this.changed(id, "state");
      }
    })();
    await ready;
    return { sessionId: id, runId: opId };
  }
  async decide(id: string, approval: string, allow: boolean) {
    const p = this.live.get(id)?.pending.get(approval);
    if (!p) throw Error("permission_settled");
    p.finish(allow);
  }
  async stop(id: string, run: string) {
    const live = this.live.get(id);
    if (!live || live.run !== run) throw Error("turn_changed");
    await live.query.interrupt();
  }
  revoke() {
    for (const live of this.live.values()) {
      for (const p of live.pending.values()) p.finish(false);
      live.messages.close();
      live.query.close();
    }
    this.forks.clear();
  }
  busy() {
    return [...this.live.values()].some((s) => !!s.run || s.pending.size > 0);
  }
}
import type { NativeImage } from "./engine-images.js";
