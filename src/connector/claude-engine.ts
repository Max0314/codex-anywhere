import type {
  Query,
  SDKSessionInfo,
  SDKUserMessage,
  PermissionResult,
  SessionMessage,
} from "@anthropic-ai/claude-agent-sdk";
import type { EngineItem } from "../shared/engines.js";
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import {
  findEngineBinary,
  probeEngineVersion,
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
type Input = { text: string; opId: string; image?: NativeImage };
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
        message: {
          role: "user",
          content: next.image
            ? [
                {
                  type: "image",
                  source: {
                    type: "base64",
                    media_type: next.image.mime,
                    data: next.image.data,
                  },
                },
                { type: "text", text: next.text || "请查看图片。" },
              ]
            : next.text,
        },
      };
    }
  }
}
type Live = {
  query: Query;
  messages: Messages;
  run: string;
  lastState?: "completed" | "failed" | "stopped";
  partial: Map<number, string>;
  cwd: string;
  pending: Map<string, { label: string; finish: (allow: boolean) => void }>;
};
export class ClaudeEngine implements EngineAdapter {
  readonly media = new EngineMedia();
  readonly name = "claude" as const;
  private live = new Map<string, Live>();
  private revoked = false;
  private forks = new Set<string>();
  constructor(private changed: Change) {}
  async info() {
    const binary = findEngineBinary("claude");
    const version = binary ? await probeEngineVersion(binary) : "";
    let expected: string | undefined;
    if (process.env.BRIDGE_INSTALL_ROOT) {
      try {
        expected = JSON.parse(readFileSync(join(process.env.BRIDGE_INSTALL_ROOT, "engine-versions.json"), "utf8")).claude;
      } catch { /* A package without a compatibility record can still read history. */ }
    }
    const compatible = !!version && version === expected;
    const writable = compatible && !!(await readClaudeKey());
    return {
      installed: !!binary,
      version,
      writable,
      chooseExecutable: !compatible,
      reason: !binary
        ? "请在电脑安装 Claude Code"
        : !compatible ? (expected ? "此版本可查看历史。写入需要 Claude Code " + expected : "当前安装包仅支持查看 Claude 历史。")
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
      items: rows.slice(0, limit).map(s => {
        const state = this.live.get(s.sessionId);
        return { ...summary(s), state: state?.pending.size ? "approval" as const
          : state?.run ? "running" as const : state?.lastState };
      }),
      nextCursor: rows.length > limit ? String(offset + limit) : undefined,
    };
  }
  private renderMessages(id: string, rows: SessionMessage[], agentId?: string) {
    const items: EngineItem[] = [];
    for (const r of rows) {
      if (r.type === "system") continue;
      const msg = r.message as {
        content?:
          | string
          | {
              type?: string;
              text?: string;
              name?: string;
              source?: { type: string; data?: string };
            }[];
      };
      const blocks =
        typeof msg?.content === "string"
          ? [{ type: "text", text: msg.content }]
          : msg?.content || [];
      for (const [i, b] of blocks.entries()) {
        if (
          b.type === "image" &&
          b.source?.type === "base64" &&
          b.source.data
        ) {
          const uuid = r.uuid;
          const key = (agentId ? agentId + "/" : "") + uuid + "-" + i;
          items.push({
            id: key,
            role: r.type,
            text: "",
            image: this.media.remember(id, key, { data: b.source.data }, async () => {
              const sdk = await import("@anthropic-ai/claude-agent-sdk");
              const history = agentId ? await sdk.getSubagentMessages(id, agentId) : await sdk.getSessionMessages(id);
              const message = history.find(row => row.uuid === uuid)?.message as typeof msg | undefined;
              const block = Array.isArray(message?.content) ? message.content[i] : undefined;
              return block?.type === "image" ? block.source?.data : undefined;
            }),
          });
        }
        if (b.type === "text" && b.text)
          items.push({ id: r.uuid + "-" + i, role: r.type, text: b.text });
        if (b.type === "tool_use" && b.name)
          items.push({ id: r.uuid + "-" + i, role: "tool", text: b.name });
      }
    }
    return items;
  }
  async subagent(id: string, agentId: string, cursor: string | undefined, limit: number) {
    const sdk = await import("@anthropic-ai/claude-agent-sdk");
    const offset = Number(cursor || 0);
    if (!Number.isSafeInteger(offset) || offset < 0) throw Error("cursor_expired");
    if (!(await sdk.listSubagents(id)).includes(agentId)) throw Error("session_not_found");
    const rows = await sdk.getSubagentMessages(id, agentId, { offset, limit:limit + 1 });
    return { items:this.renderMessages(id, rows.slice(0,limit), agentId), nextCursor:rows.length > limit ? String(offset + limit) : undefined };
  }
  partial(id: string): EngineItem[] | undefined {
    const live = this.live.get(id);
    if (!live?.run) return undefined;
    return Array.from(live.partial, ([index, text]) => ({
      id: live.run + "-partial-" + index, role: "assistant", text, partial: true,
    }));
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
    const items = this.renderMessages(id, rows.slice(start, end));
    if (!cursor) items.push(...(this.partial(id) || []));
    return {
      session: meta
        ? summary(meta)
        : { id, title: id, cwd: live!.cwd, updatedAt: Date.now() },
      items,
      nextCursor: start ? rows[start].uuid : undefined,
      subagents:
        !cursor && meta
          ? await sdk.listSubagents(id, { dir: meta.cwd }).catch(() => [])
          : [],
      runId: live?.run || undefined,
      canSend: live ? !live.run : this.forks.has(id),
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
    image?: NativeImage,
  ) {
    const id = existing || opId;
    if (this.revoked) throw Error("authorization_changed");
    const held = this.live.get(id);
    if (held) {
      if (held.run) throw Error("engine_busy");
      held.run = opId;
      held.lastState = undefined;
      held.messages.put({ text, opId, image });
      this.changed(id, "state");
      return { sessionId: id, runId: opId };
    }
    if (existing && !this.forks.has(existing)) throw Error("session_readonly");
    const apiKey = await readClaudeKey(),
      binary = findEngineBinary("claude");
    if (!apiKey || !binary) throw Error("engine_setup_required");
    const sdk = await import("@anthropic-ai/claude-agent-sdk");
    const messages = new Messages();
    // The Windows CLI indexes the spelling of its cwd; use the same long path as the SDK reader.
    if (process.platform === "win32") cwd = realpathSync.native(cwd);
    if (this.revoked) throw Error("authorization_changed");
    const pending: Live["pending"] = new Map();
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ANTHROPIC_API_KEY: apiKey,
    };
    delete env.CLAUDE_CODE_OAUTH_TOKEN;
    delete env.ANTHROPIC_AUTH_TOKEN;
    delete env.CLAUDE_CODE_USE_BEDROCK;
    delete env.CLAUDE_CODE_USE_VERTEX;
    delete env.CLAUDE_CODE_USE_FOUNDRY;
    const query = sdk.query({
      prompt: messages.stream(id),
      options: {
        cwd,
        env,
        pathToClaudeCodeExecutable: binary,
        ...(existing ? { resume: id } : { sessionId: id }),
        permissionMode: "default",
        includePartialMessages: true,
        canUseTool: (tool, input, ctx) =>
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
            const detail = [
              input.command,
              input.file_path,
              input.path,
              input.description,
            ].find((v) => typeof v === "string");
            pending.set(ctx.toolUseID, {
              label: detail
                ? tool + " · " + String(detail).slice(0, 500)
                : tool,
              finish,
            });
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
    const live: Live = {
      query,
      messages,
      run: opId,
      cwd,
      pending,
      partial: new Map(),
    };
    this.live.set(id, live);
    messages.put({ text, opId, image });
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
          if (event.type === "stream_event" && !event.parent_tool_use_id) {
            const block = event.event;
            if (
              block.type === "content_block_delta" &&
              block.delta.type === "text_delta"
            ) {
              live.partial.set(
                block.index,
                (
                  (live.partial.get(block.index) || "") + block.delta.text
                ).slice(-100000),
              );
              this.changed(id, "partial");
            }
          }
          if (event.type === "assistant" || event.type === "result")
            live.partial.clear();
          if (
            event.type === "assistant" ||
            event.type === "user"
          )
            this.changed(id, "message");
          if (event.type === "result") {
            live.run = "";
            if (live.lastState !== "stopped") live.lastState = event.is_error ? "failed" : "completed";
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
  async confirmedMessage(session: string, op: string) {
    const sdk = await import("@anthropic-ai/claude-agent-sdk");
    return (await sdk.getSessionMessages(session)).some(
      (m) => m.type === "user" && m.uuid === op,
    );
  }
  async decide(id: string, approval: string, allow: boolean) {
    const p = this.live.get(id)?.pending.get(approval);
    if (!p) throw Error("permission_settled");
    p.finish(allow);
  }
  async stop(id: string, run: string) {
    const live = this.live.get(id);
    if (!live || live.run !== run) throw Error("turn_changed");
    live.lastState = "stopped";
    try { await live.query.interrupt(); } catch (error) {
      if (live.run === run) live.lastState = undefined;
      throw error;
    }
  }
  revoke() {
    this.revoked = true;
    this.media.clear();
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
import { EngineMedia } from "./engine-media.js";
