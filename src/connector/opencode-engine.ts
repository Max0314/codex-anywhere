import type { OpenCodeClient, SessionInfo } from "@opencode/client";
import type { EngineItem } from "../shared/engines.js";
import {
  findEngineBinary,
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
  private active = false;
  constructor(private changed: Change) {}
  async info() {
    const binary = findEngineBinary("opencode");
    const { Service } = await import("@opencode/client/service");
    const endpoint = await Service.discover();
    if (endpoint) {
      const { OpenCode } = await import("@opencode/client");
      const { version } = await OpenCode.make({
        baseUrl: endpoint.url,
        headers: Service.headers(endpoint),
      }).server.info();
      return {
        installed: true,
        writable: version === supported,
        reason:
          version === supported ? undefined : "需要 OpenCode " + supported,
      };
    }
    return {
      installed: !!binary,
      writable: !!binary,
      reason: binary ? undefined : "请在电脑安装 OpenCode " + supported,
    };
  }
  private client() {
    if (!this.connecting)
      this.connecting = this.connect().catch((error) => {
        this.connecting = undefined;
        throw error;
      });
    return this.connecting;
  }
  private async connect() {
    const [{ OpenCode }, { Service }] = await Promise.all([
      import("@opencode/client"),
      import("@opencode/client/service"),
    ]);
    const binary = findEngineBinary("opencode");
    const discovered = await Service.discover();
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
    const controller = new AbortController();
    this.abort = controller;
    void (async () => {
      try {
        for await (const event of client.event.subscribe({
          signal: controller.signal,
        })) {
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
            this.changed(data.sessionID, kind);
          }
        }
      } catch {
        /* A read reconnects and retrieves an authoritative snapshot. */
      } finally {
        if (this.abort === controller) {
          this.connecting = undefined;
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
    const page = await (
      await this.client()
    ).session.list({ directory: cwd, limit, cursor, order: "desc" });
    return {
      items: page.data.map(fromSession),
      nextCursor: page.cursor.next || undefined,
    };
  }
  async read(id: string, cursor: string | undefined, limit: number) {
    const client = await this.client();
    const [s, msgs, pending, active] = await Promise.all([
      client.session.get({ sessionID: id }),
      client.message.list({ sessionID: id, limit, cursor, order: "desc" }),
      client.permission.list({ sessionID: id }),
      client.session.active(),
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
          items.push({
            id: key,
            role: "user",
            text: "",
            image: this.media.remember(id, key, { data: file.data }),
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
        await this.client()
      ).session.create({ location: { directory: cwd } })
    ).id;
  }
  async send(
    id: string | undefined,
    _cwd: string,
    text: string,
    opId: string,
    image?: NativeImage,
  ) {
    if (!id) throw Error("session_required");
    this.active = true;
    try {
      await (
        await this.client()
      ).session.prompt({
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
      return { sessionId: id };
    } finally {
      this.active = false;
    }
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
      await this.client()
    ).permission.reply({
      sessionID: id,
      requestID: approval,
      decision: allow ? "once" : "reject",
    });
  }
  revoke() {
    this.media.clear();
    this.abort?.abort();
    this.connecting = undefined;
  }
  busy() {
    return this.active;
  }
}
import type { NativeImage } from "./engine-images.js";
import { EngineMedia } from "./engine-media.js";
