import type { CodexAppServer } from "./codex-app-server.js";
import { mapTurns } from "./app-server-history.js";
import { normalizeTimelineNotice } from "../shared/timeline-notice.js";
import { readThreadFamily } from "./thread-family.js";
import { engineFailure, engineFailureText } from "../shared/engine-error.js";
import {
  findEngineBinary,
  probeEngineVersion,
  type Change,
  type EngineAdapter,
} from "./engine-adapter.js";
import type { EngineItem } from "../shared/engines.js";

export class CodexEngine implements EngineAdapter {
  readonly media = new EngineMedia();
  readonly name = "codex" as const;
  private held = new Set<string>();
  private empty = new Map<
    string,
    { id: string; title: string; cwd: string; updatedAt: number }
  >();
  constructor(
    private codex: CodexAppServer,
    private changed: Change,
  ) {
    codex.on("turn-event", this.onEvent);
  }
  private onEvent = (frame: {
    event: string;
    payload: Record<string, unknown>;
  }) => {
    if (frame.event === "turn.error" && typeof frame.payload.threadId === "string") {
      const failure = engineFailure(frame.payload.error || "engine_request_failed");
      this.changed(frame.payload.threadId, "error", engineFailureText(failure));
      return;
    }
    if (typeof frame.payload.threadId === "string")
      this.changed(
        frame.payload.threadId,
        frame.event.startsWith("approval.")
          ? "approval"
          : frame.event.includes("delta")
            ? "message"
            : "state",
      );
  };
  async info() {
    const binary = findEngineBinary("codex");
    if (!this.codex.child && binary) this.codex.bin = binary;
    const version = binary ? await probeEngineVersion(binary) : "";
    return {
      installed: !!binary,
      version,
      writable: version === "0.130.0",
      chooseExecutable: version !== "0.130.0",
      reason: !binary ? "请在电脑安装 Codex CLI" : version === "0.130.0" ? undefined : "此版本可查看历史。写入已验证的 Codex CLI 版本为 0.130.0。",
    };
  }
  async sessions(
    cwd: string | undefined,
    cursor: string | undefined,
    limit: number,
  ) {
    await this.codex.ensureStarted();
    const result = await this.codex.rpcRaw("thread/list", {
      cwd,
      limit,
      cursor,
      archived: false,
    });
    return {
      items: result.data.map(
        (s: {
          id: string;
          cwd: string;
          name?: string;
          preview?: string;
          updatedAt: number;
          status?: { type?: string; activeFlags?: string[] };
        }) => ({
          id: s.id,
          title: s.name || s.preview || s.id,
          cwd: s.cwd,
          updatedAt: s.updatedAt,
          state: s.status?.activeFlags?.includes("waitingOnApproval") ? "approval" as const
            : s.status?.type === "active" ? "running" as const : s.status?.type === "systemError" ? "failed" as const : undefined,
        }),
      ),
      nextCursor: result.nextCursor || undefined,
    };
  }
  private async newThread(
    method: "thread/start" | "thread/fork",
    cwd: string,
    threadId?: string,
  ) {
    await this.codex.ensureStarted();
    const { thread } = await this.codex.rpcRaw(method, {
      cwd,
      threadId,
      approvalPolicy: "on-request",
      sandbox: "workspace-write",
    });
    if (!thread?.id || thread.id === threadId)
      throw Error("session_delivery_mismatch");
    this.held.add(thread.id);
    if (method === "thread/start")
      this.empty.set(thread.id, {
        id: thread.id,
        title: thread.name || "新会话",
        cwd: thread.cwd || cwd,
        updatedAt: Date.now(),
      });
    return String(thread.id);
  }
  create(cwd: string) {
    return this.newThread("thread/start", cwd);
  }
  fork(id: string, cwd: string) {
    return this.newThread("thread/fork", cwd, id);
  }
  async read(id: string, cursor: string | undefined, limit: number) {
    await this.codex.ensureStarted();
    const initial = this.empty.get(id);
    if (initial)
      return {
        session: initial,
        items: [],
        runId: undefined,
        nextCursor: undefined,
        canSend: true,
        canStop: false,
        canFork: false,
        approvals: [],
      };
    const meta = await this.codex.rpcRaw("thread/read", {
      threadId: id,
      includeTurns: false,
    });
    const history = await this.codex.rpcRaw("thread/turns/list", {
      threadId: id,
      sortDirection: "desc",
      itemsView: "full",
      limit,
      cursor,
    });
    const items: EngineItem[] = [];
    for (const turn of mapTurns([...history.data].reverse())) {
      for (const [i, item] of turn.items.entries()) {
        if (item.attachment?.path) {
          const key = turn.id + "-" + i + "-image";
          items.push({
            id: key,
            role: item.type === "userMessage" ? "user" : "assistant",
            text: "",
            image: this.media.remember(id, key, { path: item.attachment.path }),
          });
        }
        if (item.text || item.notice) {
          const notice = normalizeTimelineNotice(item.notice);
          if (notice?.kind === "turnStatus" && notice.detail && /<(?:!doctype|html)\b/i.test(notice.detail))
            notice.detail = engineFailureText(engineFailure(notice.detail));
          items.push({
            id: turn.id + "-" + i,
            role:
              item.type === "userMessage"
                ? "user"
                : item.notice
                  ? "tool"
                  : "assistant",
            text: item.text || "",
            ...(notice && { notice }),
          });
        }
      }
    }
    const status = this.codex.listApprovals(id);
    const family = !cursor ? await readThreadFamily(id).catch(() => null) : null;
    return {
      session: {
        id,
        title: meta.thread.name || meta.thread.preview || id,
        cwd: meta.thread.cwd,
        updatedAt: meta.thread.updatedAt,
      },
      items,
      subagents: family?.children.map(child => child.id),
      subagentTitles: Object.fromEntries((family?.children || []).map(child => [child.id, child.title])),
      nextCursor: history.nextCursor || undefined,
      runId: status.activeTurn?.turnId || undefined,
      approvals: status.approvals.map((a) => ({
        id: a.approvalId,
        label: a.summary,
      })),
      canSend: this.held.has(id),
      canStop: this.held.has(id) && !!status.activeTurn?.turnId,
      canFork: true,
    };
  }
  async send(
    id: string | undefined,
    cwd: string,
    text: string,
    opId: string,
    image?: NativeImage,
  ) {
    if (!id || !this.held.has(id)) throw Error("session_readonly");
    await this.codex.startTurn(
      {
        threadId: id,
        cwd,
        text,
        requestId: opId,
        permissionMode: "ask",
      },
      { nativeImagePath: image?.path, ownedNewThread: this.empty.has(id) },
    );
    this.empty.delete(id);
    return {
      sessionId: id,
      runId: this.codex.getActiveTurn(id)?.turnId || undefined,
    };
  }
  async stop(id: string, run: string) {
    await this.codex.stopTurn(id, run);
  }
  async decide(id: string, approval: string, allow: boolean) {
    await this.codex.respondApproval(approval, allow, id);
  }
  busy() {
    return this.codex.activeTurns.size > 0;
  }
  revoke() {
    this.media.clear();
    this.held.clear();
    this.empty.clear();
    this.codex.off("turn-event", this.onEvent);
    for (const [key, p] of this.codex.approvals)
      void this.codex.respondApproval(key, false, p.threadId).catch(() => {});
  }
}
import type { NativeImage } from "./engine-images.js";
import { EngineMedia } from "./engine-media.js";
