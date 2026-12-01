import type { OpenCodeClient, SessionInfo } from "@opencode/client";
import type { EngineItem } from "../shared/engines.js";
import { readFileSync } from "node:fs";
import { fallback, type Info as ServiceRegistration } from "@opencode/client/service";
import {
  findEngineBinary,
  probeEngineVersion,
  type Change,
  type EngineAdapter,
} from "./engine-adapter.js";

const fromSession = (s: SessionInfo) => ({
  id: s.id,
  title: s.title || s.id,
  cwd: s.location.directory,
  updatedAt: s.time.updated,
});
const supported = "2.4.3";
export class OpenCodeEngine implements EngineAdapter {
  readonly media = new EngineMedia();
  readonly name = "opencode" as const;
  private connecting?: Promise<OpenCodeClient>;
  private abort?: AbortController;
  private revoked = false;
  private serviceId = "";
  private owned = new Map<string, { sessionID: string; inboxID: string; serviceId: string; client: OpenCodeClient }>();
  private reconcileTimer?: NodeJS.Timeout;
  constructor(private changed: Change) {}
  nativeInstance() { return this.serviceId; }
  private registrationId(url?: string) {
    try {
      const record: ServiceRegistration = JSON.parse(readFileSync(fallback(), "utf8"));
      if ((!url || url === record.url) && typeof record.id === "string") return record.id;
    } catch { /* An unregistered service has no writable target. */ }
    return "";
  }
  private observe(id: string) {
    if (id === this.serviceId) return;
    const previous = this.serviceId;
    this.serviceId = id;
    if (previous) {
      this.abort?.abort();
      this.connecting = undefined;
      this.media.clear();
    }
    this.changed("*", "instance");
  }
  async info() {
    const binary = findEngineBinary("opencode");
    const { Service } = await import("@opencode/client/service");
    const endpoint = await Service.discover();
    if (endpoint) {
      const id = this.registrationId(endpoint.url);
      this.observe(id);
      const { OpenCode } = await import("@opencode/client");
      const { version } = await OpenCode.make({
        baseUrl: endpoint.url,
        headers: Service.headers(endpoint),
      }).server.info();
      return {
        installed: true,
        version,
        writable: !!id && version === supported,
        reason:
          !id ? "请在电脑上重新打开 OpenCode 共享服务。" : version === supported ? undefined : "需要 OpenCode " + supported,
      };
    }
    this.observe("");
    const version = binary ? await probeEngineVersion(binary) : "";
    return {
      installed: !!binary,
      version,
      writable: version === supported,
      chooseExecutable: version !== supported,
      reason: version === supported ? undefined : "请在电脑安装 OpenCode " + supported,
    };
  }
  private client() {
    if (this.revoked) throw Error("authorization_changed");
    if (this.serviceId && this.registrationId() !== this.serviceId) {
      this.observe("");
      throw Error("engine_target_changed");
    }
    if (!this.connecting) {
      const starting = this.connect().catch((error) => {
        if (this.connecting === starting) this.connecting = undefined;
        throw error;
      });
      this.connecting = starting;
    }
    return this.connecting;
  }
  private async connect() {
    const [{ OpenCode }, { Service }] = await Promise.all([
      import("@opencode/client"),
      import("@opencode/client/service"),
    ]);
    const binary = findEngineBinary("opencode");
    const discovered = await Service.discover();
    if (this.revoked) throw Error("authorization_changed");
    if (!discovered && !binary) throw Error("engine_not_installed");
    const endpoint =
      discovered ||
      (await Service.ensure({
        version: supported,
        command: [binary!, "serve", "--service"],
        onStart(reason) {
          if (reason === "version-mismatch")
            throw Error("engine_version_unsupported");
        },
      }));
    const client = OpenCode.make({
      baseUrl: endpoint.url,
      headers: Service.headers(endpoint),
    });
    if ((await client.server.info()).version !== supported)
      throw Error("engine_version_unsupported");
    if (this.revoked) throw Error("authorization_changed");
    const id = this.registrationId(endpoint.url);
    if (!id) throw Error("engine_target_changed");
    const previous = this.serviceId;
    this.observe(id);
    if (previous && previous !== id) throw Error("engine_target_changed");
    const controller = new AbortController();
    this.abort = controller;
    void (async () => {
      try {
        for await (const event of client.event.subscribe({
          signal: controller.signal,
        })) {
          if (controller.signal.aborted || this.abort !== controller) break;
          const data = "data" in event ? event.data : undefined;
          if (
            data &&
            typeof data === "object" &&
            "sessionID" in data &&
            typeof data.sessionID === "string"
          ) {
            const kind = event.type.startsWith("permission.")
              ? "approval"
              : event.type.includes("execution.")
                ? "state"
                : "message";
            if (event.type === "session.execution.failed") {
              const status = event.data.error.status;
              this.changed(data.sessionID, "error", status
                ? `电脑上的 OpenCode 请求模型服务失败（HTTP ${status}）。请检查该电脑的网络和模型配置。`
                : "电脑上的 OpenCode 执行失败，请查看该电脑的工具记录。");
            } else this.changed(data.sessionID, kind);
          }
        }
      } catch {
        /* A read reconnects and retrieves an authoritative snapshot. */
      } finally {
        if (this.abort === controller) {
          this.connecting = undefined;
          if (this.registrationId() !== this.serviceId) this.observe("");
          this.changed("*", "state");
        }
      }
    })();
    return client;
  }
  async sessions(
    cwd: string | undefined,
    cursor: string | undefined,
    limit: number,
  ) {
    const client = await this.client();
    const [page, active] = await Promise.all([
      client.session.list({ directory: cwd, limit, cursor, order: "desc" }), client.session.active(),
    ]);
    return {
      items: page.data.map(s => ({ ...fromSession(s), state: active[s.id] ? "running" as const
        : s.outcome === "succeeded" ? "completed" as const : s.outcome === "failed" ? "failed" as const
        : s.outcome === "interrupted" ? "stopped" as const : undefined })),
      nextCursor: page.cursor.next || undefined,
    };
  }
  async read(id: string, cursor: string | undefined, limit: number) {
    const client = await this.client();
    const [s, msgs, pending, active, children] = await Promise.all([
      client.session.get({ sessionID: id }),
      client.message.list({ sessionID: id, limit, cursor, order: "desc" }),
      client.permission.list({ sessionID: id }),
      client.session.active(),
      cursor ? undefined : client.session.list({ parentID:id, limit:100 }),
    ]);
    const items: EngineItem[] = [];
    for (const m of [...msgs.data].sort(
      (a, b) => a.time.created - b.time.created,
    )) {
      if (m.type === "user")
        items.push({ id: m.id, role: "user", text: m.text });
      if (m.type === "user")
        for (const [i, file] of (m.files || []).entries()) {
          if (!["image/png", "image/jpeg", "image/webp"].includes(file.mime))
            continue;
          const key = m.id + "-image-" + i;
          const messageID = m.id;
          items.push({
            id: key,
            role: "user",
            text: "",
            image: this.media.remember(id, key, { data: file.data }, async () => {
              const row = await client.session.message.get({ sessionID: id, messageID });
              return row.type === "user" ? row.files?.[i]?.data : undefined;
            }),
          });
        }
      if (m.type === "assistant")
        m.content.forEach((part, i) => {
          if (part.type === "text" || part.type === "tool")
            items.push({
              id: m.id + "-" + i,
              role: part.type === "tool" ? "tool" : "assistant",
              text: part.type === "tool" ? part.name : part.text,
            });
        });
    }
    return {
      session: fromSession(s),
      subagents: children?.data.map(child => child.id),
      subagentTitles: Object.fromEntries((children?.data || []).map(child => [child.id, child.title || child.agent || "子会话"])),
      items,
      nextCursor: msgs.cursor.next || undefined,
      runId: active[id] ? "active" : undefined,
      canSend: true,
      canFork: false,
      canStop: false,
      approvals: pending.map((p) => ({
        id: p.id,
        label: p.message || p.action,
      })),
    };
  }
  async create(cwd: string) {
    return (
      await (
        await this.writeClient()
      ).session.create({ location: { directory: cwd } })
    ).id;
  }
  private async writeClient() {
    const expected = this.serviceId;
    if (!expected) throw Error("engine_target_changed");
    const client = await this.client();
    if (this.revoked) throw Error("authorization_changed");
    if (expected !== this.serviceId || this.registrationId() !== expected) throw Error("engine_target_changed");
    return client;
  }
  async send(
    id: string | undefined,
    _cwd: string,
    text: string,
    opId: string,
    image?: NativeImage,
  ) {
    if (!id) throw Error("session_required");
    const client = await this.writeClient();
    if (this.revoked) throw Error("authorization_changed");
    const queued = await client.session.prompt({
        sessionID: id,
        text,
        metadata: { fribenchOpId: opId },
        files: image
          ? [
              {
                uri: "data:" + image.mime + ";base64," + image.data,
                name: image.name,
              },
            ]
          : undefined,
      });
    if (!this.revoked) {
      this.owned.set(opId, { sessionID: id, inboxID: queued.id, serviceId: this.serviceId, client });
      this.scheduleReconcile();
    }
    return { sessionId: id };
  }
  private scheduleReconcile() {
    if (this.revoked || this.reconcileTimer || !this.owned.size) return;
    this.reconcileTimer = setTimeout(async () => {
      try {
        for (const [opId, entry] of [...this.owned]) {
          if (this.serviceId && this.serviceId !== entry.serviceId) {
            this.owned.delete(opId);
            continue;
          }
          const queue = await entry.client.session.inbox.list({ sessionID: entry.sessionID });
          if (queue.some(item => item.id === entry.inboxID)) continue;
          if (!(await entry.client.session.active())[entry.sessionID]) this.owned.delete(opId);
        }
      } catch {
        // Keep the update deferred until the native service confirms the session is idle.
      } finally {
        this.reconcileTimer = undefined;
        this.scheduleReconcile();
      }
    }, 5000);
    this.reconcileTimer.unref();
  }
  async confirmedMessage(session: string, op: string) {
    const page = await (
      await this.client()
    ).message.list({ sessionID: session, order: "desc", limit: 100 });
    return page.data.some(
      (m) => m.type === "user" && m.metadata?.fribenchOpId === op,
    );
  }
  async decide(id: string, approval: string, allow: boolean) {
    await (
      await this.writeClient()
    ).permission.reply({
      sessionID: id,
      requestID: approval,
      decision: allow ? "once" : "reject",
    });
  }
  revoke() {
    this.revoked = true;
    clearTimeout(this.reconcileTimer);
    this.owned.clear();
    this.media.clear();
    this.abort?.abort();
    this.connecting = undefined;
  }
  busy() {
    return this.owned.size > 0;
  }
}
import type { NativeImage } from "./engine-images.js";
import { EngineMedia } from "./engine-media.js";
