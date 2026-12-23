import { WindowsRollout } from './windows-rollout.js';
import { TaskNotices } from './task-notices.js';
import { publisher, readRecovery, saveRecovery } from './recovery-report.js';
import { availableReleases } from './release-catalog.js';
import { createHash, createHmac, randomBytes } from "node:crypto";
import {
  existsSync,
  readFileSync,
} from "node:fs";
import { isIP } from "node:net";
import { dirname, resolve } from "node:path";
import {
  request as httpRequest,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import {
  verifyDeviceAuthProof,
  verifyDevicePayload,
  type DeviceAuthProof,
} from "../shared/device-auth.js";
import { DEVICE_KEY_AUTH_CONTEXT } from "../shared/pairing-auth.js";
import { DeviceRegistry } from "./device-registry.js";
import { accountSubjectPattern, writeAccountState, type AccountDevice as Device, type AccountState as State } from "./account-state.js";

export function ownerAuthorizationCloseCode(error: unknown) {
  const value = error as { status?: number; message?: string };
  if (value.status === 401) return 4401;
  if (value.message === 'refresh_browser') return 4406;
  if (value.message === 'device_proof_invalid' || value.message === 'browser_identity_changed') return 4407;
  return value.status === 403 || value.status === 409 ? 4403 : 1013;
}

type Intent = {
  id: string;
  nonce: string;
  routeId: string;
  publicKey: string;
  idKey: string;
  label: string;
  state: string;
  challenge: string;
  redirectUri: string;
  revision: number;
  expiry: number;
  approved: boolean;
  approving?: boolean;
  approvalResult?: { redirect: string };
  approvalSession?: string;
  approvalSub?: string;
  finishFingerprint?: string;
  pending?: Promise<unknown>;
};
export type OwnerLease = {
  device: Device;
  request: IncomingMessage;
  sessionHash?: string;
  expires: number;
  revision: number;
  legacy?: boolean;
};
const cookieName = "__Host-fribench_codex_anywhere";
const random = () => randomBytes(32).toString("base64url");
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
function fail(status: number, message: string): never {
  throw Object.assign(new Error(message), { status });
}

export class OwnerAccess {
  readonly multiAccount = process.env.ACCESS_MODE === "account";
  readonly admission = process.env.ACCOUNT_ADMISSION || "owner";
  readonly origin = process.env.PUBLIC_ORIGIN || "";
  readonly owner = process.env.OWNER_SUB || "";
  readonly base = process.env.IDENTITY_BASE_URL || "";
  readonly app = "codex-anywhere";
  readonly secret = process.env.FRIBENCH_CLIENT_SECRET || "";
  readonly bindingKey = process.env.SESSION_BINDING_KEY || "";
  readonly file: string;
  readonly rollout: WindowsRollout;
  readonly notices: TaskNotices;
  private state: State;
  private indexedDevices?: Device[];
  private deviceIndex?: Map<string, Device>;
  private intents = new Map<string, Intent>();
  private counts = new Map<string, { start: number; count: number }>();
  private checks = new Map<string, Promise<any>>();
  // Some mobile browsers omit first-party cookies during WebSocket upgrade.
  // Only a live cookie-less socket can opt in. Nothing is put in the URL.
  private pendingBrowsers = new Map<string, {
    request: IncomingMessage; expires: number; binding?: { cookie:string; proof:string };
  }>();
  expectBrowserSession(request: IncomingMessage, challenge: string) {
    if (!this.multiAccount || request.url !== '/ws/browser' || request.headers.origin !== this.origin ||
        this.session(request).cookie || this.pendingBrowsers.size >= 256) return false;
    this.pendingBrowsers.set(challenge,{request,expires:Date.now()+10000});
    return true;
  }
  forgetBrowserSession(challenge:string) {
    this.pendingBrowsers.delete(challenge);
  }
  private downloadGrants = new Map<
    string,
    { sub: string; keyId: string; revision: number; path: string; expires: number; rate?: number }
  >();
  onRevoke: (role: string, id: string, sub: string) => void = () => {};
  constructor(private registry: DeviceRegistry) {
    if (
      !/^https:\/\/[^/]+$/.test(this.origin) ||
      !accountSubjectPattern.test(this.owner) ||
      (this.multiAccount && !["owner", "all"].includes(this.admission)) ||
      !this.base ||
      this.secret.length < 32 ||
      this.bindingKey.length < 32
    )
      throw Error("owner_configuration_invalid");
    const directory = dirname(registry.filePath || "/data/devices.json");
    this.rollout = new WindowsRollout(directory,this.owner,()=>this.activeDevices());
    this.notices=new TaskNotices(directory,this.origin,()=>this.activeDevices(),undefined,sub=>this.accountKey(sub));
    this.file = resolve(directory, this.multiAccount ? "accounts.v2.json" : "owner-devices.v1.json");
    const stored = existsSync(this.file) ? JSON.parse(readFileSync(this.file, "utf8")) : null;
    if (this.multiAccount && !stored && existsSync(resolve(directory, "owner-devices.v1.json")))
      throw Error("account_migration_required");
    this.state = stored || { version: this.multiAccount ? 2 : 1, ownerSub: this.owner, devices: [], sessions: {} };
    if (this.state.ownerSub !== this.owner) throw Error("owner_registry_identity_changed");
    if (this.state.version !== (this.multiAccount ? 2 : 1) || !Array.isArray(this.state.devices) || !this.state.sessions)
      throw Error("owner_registry_invalid");
    if (!this.multiAccount) {
      this.state.devices = this.state.devices.map(device => ({ ...device, sub: this.owner }));
      this.state.sessions = Object.fromEntries(Object.entries(this.state.sessions).map(([key, session]) => [key, { ...session, sub: this.owner }]));
    }
    const keys = new Set<string>();
    const routes = new Set<string>();
    for (const device of this.state.devices) {
      const key = device.role + ":" + device.id;
      const route = device.sub + ":" + device.routeId;
      if (!accountSubjectPattern.test(device.sub) || keys.has(key)
        || device.role === "connector" && (!device.routeId || routes.has(route)))
        throw Error("account_device_conflict");
      keys.add(key);
      if (device.role === "connector") routes.add(route);
    }
    if (Object.values(this.state.sessions).some(session => !accountSubjectPattern.test(session.sub)))
      throw Error("account_session_invalid");
  }
  private persist(next: State) {
    writeAccountState(this.file, next);
    this.state = next;
  }
  private admits(sub: string) {
    return accountSubjectPattern.test(sub) && (sub === this.owner || this.multiAccount && this.admission === "all");
  }
  private accountKey(sub: string) {
    return createHmac("sha256", this.bindingKey).update("account:" + sub).digest("base64url");
  }
  activeDevices(sub?: string) {
    return this.state.devices.filter(device => !device.revoked && this.admits(device.sub) && (!sub || device.sub === sub));
  }
  renameConnector(sub: string, routeId: string, label: unknown) {
    const name = typeof label === "string" ? label.trim() : "";
    if (!name || name.length > 80 || /[\u0000-\u001f\u007f-\u009f]/.test(name)) fail(400, "device_label_invalid");
    const next = structuredClone(this.state);
    const device = next.devices.find(item => item.sub === sub && item.role === "connector" && item.routeId === routeId && !item.revoked);
    if (!device) fail(404, "connector_offline");
    device.label = name;
    this.persist(next);
    return { id: routeId, label: name };
  }
  private session(request: IncomingMessage) {
    const entries = String(request.headers.cookie || "")
      .split(";")
      .map((part) => part.trim());
    const cookie =
      entries.find((part) => part.startsWith(cookieName + "=")) || "";
    const value = cookie.slice(cookieName.length + 1);
    return {
      cookie,
      key: createHmac("sha256", this.bindingKey).update(value).digest("hex"),
    };
  }
  private csrf(key: string) {
    return createHmac("sha256", this.bindingKey)
      .update("csrf:" + key)
      .digest("hex");
  }
  async internal(path: string, body: unknown, cookie = ""): Promise<any> {
    return this.call(path, body, {
      authorization:
        "Basic " +
        Buffer.from("fribench-" + this.app + ":" + this.secret).toString(
          "base64",
        ),
      cookie,
    });
  }
  private call(
    path: string,
    body: unknown,
    extra: Record<string, string>,
  ): Promise<any> {
    const bytes = body === undefined ? "" : JSON.stringify(body);
    return new Promise((resolveCall, reject) => {
      const req = httpRequest(
        new URL(path, this.base),
        {
          method: body === undefined ? "GET" : "POST",
          headers: {
            host: new URL(this.origin).host,
            "x-fribench-app": this.app,
            "content-type": "application/json",
            "content-length": Buffer.byteLength(bytes),
            ...extra,
          },
          timeout: 5000,
        },
        (res) => {
          let data = "";
          res.on('error', reject);
          res.on('aborted', () => reject(Object.assign(Error('identity_unavailable'), { status: 503 })));
          res.on('close', () => { if (!res.complete) reject(Object.assign(Error('identity_unavailable'), { status: 503 })); });
          res.on("data", (chunk) => {
            data += chunk;
            if (data.length > 65536)
              req.destroy(Error("identity_response_limit"));
          });
          res.on("end", () => {
            try {
              if (res.statusCode !== 200)
                return reject(
                  Object.assign(Error("identity_unavailable"), { status: 503 }),
                );
              resolveCall(JSON.parse(data));
            } catch {
              reject(Error("identity_invalid"));
            }
          });
        },
      );
      req.on("timeout", () => req.destroy(Error("identity_timeout")));
      req.on("error", reject);
      req.end(bytes);
    });
  }
  async guard(request: IncomingMessage) {
    const session = this.session(request);
    if (this.state.sessions[session.key]?.revoked) fail(403, "device_revoked");
    let check = this.checks.get(session.key);
    if (!check) {
      check = this.internal("/internal/identity", {}, session.cookie);
      this.checks.set(session.key, check);
    }
    let value;
    try {
      value = await check;
    } finally {
      if (this.checks.get(session.key) === check)
        this.checks.delete(session.key);
    }
    if (!value.authenticated) fail(401, "login_required");
    if (!this.admits(value.sub)) fail(403, "owner_required");
    const binding = this.state.sessions[session.key];
    if (binding?.revoked) fail(403, "device_revoked");
    if (binding && binding.sub !== value.sub) fail(403, "browser_identity_changed");
    return { ...session, sub: String(value.sub), displayName: String(value.name || ""), loginName: String(value.preferred_username || "") };
  }
  async authorize(
    request: IncomingMessage,
    frame: any,
    challenge: string,
  ): Promise<OwnerLease> {
    if (request.url === "/ws") {
      const proof = frame.device;
      const until = Date.parse(process.env.LEGACY_PC_UNTIL || "");
      if (
        frame.type !== "auth.connector" ||
        frame.role !== "connector" ||
        proof?.id !== process.env.LEGACY_PC_KEY_ID ||
        frame.deviceId !== process.env.LEGACY_PC_ROUTE_ID ||
        !Number.isFinite(until) ||
        Date.now() >= until ||
        this.state.devices.some(
          (d) => d.role === "connector" && d.id === proof?.id,
        ) ||
        !this.registry.isApproved("connector", proof)
      )
        fail(403, "upgrade_connector");
      return {
        device: {
          sub: this.owner,
          role: "connector",
          id: proof.id,
          publicKey: proof.publicKey,
          routeId: frame.deviceId,
          label: "升级连接器",
          revision: 0,
          revoked: false,
        },
        request,
        expires: until,
        revision: 0,
        legacy: true,
      };
    }
    const browser = request.url === "/ws/browser";
    if (!browser && request.url !== "/ws/connector")
      fail(403, "upgrade_connector");
    if (
      frame.type !== "auth.device" ||
      frame.role !== (browser ? "client" : "connector") ||
      frame.protocol?.version !== 5
    )
      fail(403, "owner_auth_required");
    if (browser && this.multiAccount && frame.clientAccountVersion !== 1) fail(409, "refresh_browser");
    const proof = frame.device as DeviceAuthProof;
    if (
      !proof ||
      !verifyDeviceAuthProof(proof, {
        challenge,
        role: browser ? "client" : "connector",
        routeDeviceId: browser ? "" : frame.deviceId,
        authProof: DEVICE_KEY_AUTH_CONTEXT,
      })
    )
      fail(403, "device_proof_invalid");
    let record = this.state.devices.find(
      (d) => d.id === proof.id && d.role === frame.role,
    );
    if (record?.revoked) fail(403, "device_revoked");
    let sessionHash: string | undefined;
    if (browser) {
      if (request.headers.origin !== this.origin) fail(403, "origin_invalid");
      const pending = this.pendingBrowsers.get(challenge);
      this.forgetBrowserSession(challenge);
      if (pending?.binding) {
        if (pending.request !== request || pending.expires <= Date.now() || this.session(request).cookie ||
            pending.binding.proof !== proof.signature) fail(403,"device_proof_invalid");
        // Revalidate the same HttpOnly session now and at each lease renewal.
        request.headers.cookie = pending.binding.cookie;
      }
      const session = await this.guard(request);
      sessionHash = session.key;
      if (this.multiAccount && frame.accountKey !== this.accountKey(session.sub)) fail(401, "account_changed");
      record = this.state.devices.find(
        (d) => d.id === proof.id && d.role === "client",
      );
      if (record?.revoked || record && record.sub !== session.sub) fail(403, "device_revoked");
      const previous = this.state.sessions[sessionHash];
      if (previous?.keyId && previous.keyId !== proof.id)
        fail(403, "browser_identity_changed");
      const next = structuredClone(this.state);
      if (!record) {
        record = {
          sub: session.sub,
          role: "client",
          id: proof.id,
          publicKey: proof.publicKey,
          label: proof.label?.slice(0, 80) || "浏览器",
          revision: 1,
          revoked: false,
        };
        next.devices.push(record);
      }
      if (record.publicKey !== proof.publicKey) fail(403, "device_identity_conflict");
      if (!previous || !previous.keyId) {
        next.sessions[sessionHash] = { sub: session.sub, keyId: proof.id, revoked: false };
        this.persist(next);
      }
    } else {
      if (!record || !this.admits(record.sub) || record.routeId !== frame.deviceId)
        fail(403, "connector_binding_required");
      const current = await this.internal("/internal/desktop/account-state", {
        sub: record.sub,
      });
      if (
        !current.active ||
        current.security_version !== record.securityVersion
      )
        fail(403, "connector_authorization_expired");
    }
    const current = this.state.devices.find(
      (d) => d.id === proof.id && d.role === frame.role,
    );
    if (
      !current ||
      current.revoked ||
      current.sub !== record?.sub ||
      current.revision !== record?.revision ||
      current.routeId !== record?.routeId
    )
      fail(403, "authorization_changed");
    record = current;
    if (!record || record.publicKey !== proof.publicKey || record.revoked)
      fail(403, "device_identity_conflict");
    if (!this.multiAccount && !this.registry.isApproved(record.role, proof)) {
      const pending = this.registry.requestPairing({
        role: record.role,
        device: proof,
        routeDeviceId: record.routeId,
        address: "owner",
      });
      this.registry.approve(pending.requestId);
    }
    return {
      device: record,
      request,
      sessionHash,
      expires: Date.now() + (browser ? 5000 : 30000),
      revision: record.revision,
    };
  }
  valid(lease: OwnerLease) {
    return Date.now() < lease.expires && this.authorized(lease);
  }
  private authorized(lease: OwnerLease) {
    // persist replaces the snapshot. Only index device lookups, never cache a decision.
    if (this.indexedDevices !== this.state.devices) {
      this.indexedDevices = this.state.devices;
      this.deviceIndex = new Map(this.indexedDevices.map(d => [d.role + ":" + d.id, d]));
    }
    const current = this.deviceIndex!.get(lease.device.role + ":" + lease.device.id);
    if (lease.legacy)
      return !current;
    return (
      Boolean(
        current && !current.revoked && current.sub === lease.device.sub && this.admits(current.sub) && current.revision === lease.revision,
      ) &&
      !lease.device.revoked &&
      lease.device.revision === lease.revision &&
      (!lease.sessionHash ||
        !this.state.sessions[lease.sessionHash]?.revoked)
    );
  }
  async renew(lease: OwnerLease) {
    if (lease.legacy) {
      if (!this.valid(lease)) fail(403, "upgrade_connector");
      return;
    }
    if (lease.device.revoked || lease.device.revision !== lease.revision)
      fail(403, "device_revoked");
    if (lease.sessionHash) {
      const session = await this.guard(lease.request);
      if (session.sub !== lease.device.sub) fail(401, "account_changed");
    } else {
      const state = await this.internal("/internal/desktop/account-state", {
        sub: lease.device.sub,
      });
      if (
        !state.active ||
        state.security_version !== lease.device.securityVersion
      )
        fail(403, "connector_authorization_expired");
    }
    if (!this.authorized(lease)) fail(403, "authorization_changed");
    if (Date.now() >= lease.expires) fail(503, "lease_expired");
    lease.expires = Date.now() + (lease.sessionHash ? 5000 : 30000);
  }
  releaseGrant(lease: OwnerLease, target?: string, channel?: string) {
    if (!this.valid(lease) || lease.device.role !== "connector")
      fail(403, "device_revoked");
    const directory = process.env.RELEASE_DIRECTORY || "";
    const release = target ? availableReleases(directory,lease.device.sub,lease.device.id).find(row=>row.platform===target && row.channel===channel) : this.rollout.offer(lease.device.sub);
    if(!target && this.rollout.policy(lease.device).paused)fail(409,'release_paused');
    if(!release) fail(404,'release_missing');
    const token = random();
    for (const [key, value] of this.downloadGrants)
      if (value.expires < Date.now()) this.downloadGrants.delete(key);
    this.downloadGrants.set(token, {
      sub: lease.device.sub,
      keyId: lease.device.id,
      revision: lease.revision,
      path: release.path,
      rate: target ? undefined : this.rollout.scheduledRate(lease.device, release.bytes),
      expires: Date.now() + 120000,
    });
    return { release, token };
  }
  private async jsonBody(request: IncomingMessage): Promise<any> {
    let data = "";
    for await (const chunk of request) {
      data += chunk;
      if (data.length > 8192) fail(413, "request_too_large");
    }
    try {
      return JSON.parse(data);
    } catch {
      return fail(400, "invalid_json");
    }
  }
  private originGuard(request: IncomingMessage) {
    if (
      request.headers.origin !== this.origin ||
      !String(request.headers["content-type"]).startsWith("application/json")
    )
      fail(403, "origin_invalid");
  }
  async handle(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<boolean> {
    if (!request.url?.startsWith("/") || request.url.startsWith("//")) {
      response.writeHead(400);
      response.end();
      return true;
    }
    const url = new URL(request.url, this.origin);
    const path = url.pathname;
    if (path.startsWith("/_fribench/")) {
      this.proxy(request, response, path);
      return true;
    }
    if (
      !path.startsWith("/api/") &&
      path !== "/desktop-connect" &&
      path !== "/download" &&
      !path.startsWith("/downloads/")
    )
      return false;
    const json = (status: number, body: unknown) => {
      response.writeHead(status, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      });
      response.end(JSON.stringify(body));
    };
    try {
      response.setHeader("referrer-policy", "no-referrer");
      if(path === "/api/recovery/report" && request.method === "POST"){
        const directory=dirname(this.file);
        const auth=request.headers.authorization;
        const device=publisher(directory,auth,this.activeDevices());
        if(!device)fail(403,"publisher_invalid");
        const body=await this.jsonBody(request);
        const current=publisher(directory,auth,this.activeDevices());
        if(!current || current.id!==device.id || current.sub!==device.sub || current.revision!==device.revision)fail(403,"publisher_invalid");
        if(!saveRecovery(directory,current,body))fail(400,"invalid_recovery_report");
        json(200,{accepted:true});return true;
      }
      if (path === "/download") {
        this.downloadPage(response);
        return true;
      }
      if (path === "/api/releases/windows-info" && request.method === "GET") {
        const directory = process.env.RELEASE_DIRECTORY;
        const manifest = directory && resolve(directory, "stable.json");
        if (!manifest || !existsSync(manifest)) fail(503, "release_preparing");
        const { version, bytes, windowsPublisherSigned } = this.rollout.stable()!;
        json(200, { version, bytes, windowsPublisherSigned: windowsPublisherSigned === true });
        return true;
      }
      if (path === "/api/pc/intents" && request.method === "POST") {
        const forwarded = String(request.headers["x-real-ip"] || "");
        const address = process.env.BRIDGE_TRUST_PROXY === "1" && isIP(forwarded)
          ? forwarded : request.socket.remoteAddress || "";
        for (const [ip, limit] of this.counts) if (Date.now() - limit.start > 60000) this.counts.delete(ip);
        const bucket = this.counts.get(address) || {
          start: Date.now(),
          count: 0,
        };
        if (Date.now() - bucket.start > 60000) {
          bucket.start = Date.now();
          bucket.count = 0;
        }
        bucket.count++;
        this.counts.set(address, bucket);
        for (const [id, intent] of this.intents)
          if (intent.expiry < Date.now()) this.intents.delete(id);
        if (bucket.count > 10 || this.intents.size >= 128)
          fail(429, "try_later");
        const body = await this.jsonBody(request);
        if (
          !/^[\w.-]{1,128}$/.test(body.routeId) ||
          !/^[\w-]{43}$/.test(body.state) ||
          !/^[\w-]{43}$/.test(body.challenge) ||
          typeof body.label !== "string" ||
          !body.label.trim() ||
          body.label.length > 80
        )
          fail(400, "intent_invalid");
        const redirect = new URL(body.redirectUri);
        if (
          redirect.hostname !== "127.0.0.1" ||
          redirect.protocol !== "http:" ||
          +redirect.port < 1024 ||
          redirect.pathname !== "/fribench/callback" ||
          redirect.search ||
          redirect.hash ||
          redirect.username ||
          redirect.password
        )
          fail(400, "callback_invalid");
        const identity = { id: body.keyId, publicKey: body.publicKey };
        const payload = JSON.stringify([
          "pc-intent-v1",
          this.origin,
          body.routeId,
          body.publicKey,
          body.label,
          body.state,
          body.challenge,
          body.redirectUri,
        ]);
        if (!verifyDevicePayload(identity, body.signature, payload))
          fail(403, "device_proof_invalid");
        const old = this.state.devices.find(
          (d) => d.id === body.keyId && d.role === "connector",
        );
        const intent: Intent = {
          ...body,
          idKey: body.keyId,
          id: random(),
          nonce: random(),
          revision: old?.revision || 0,
          expiry: Date.now() + 300000,
          approved: false,
        };
        this.intents.set(intent.id, intent);
        json(200, {
          intentId: intent.id,
          nonce: intent.nonce,
          url: this.origin + "/desktop-connect?intent=" + intent.id,
        });
        return true;
      }
      if (request.method === "POST" && /^\/api\/pc\/intents\/[a-zA-Z0-9_-]+\/finish$/.test(path)) {
        const intent = this.intents.get(path.split("/")[4]);
        if (!intent || intent.expiry < Date.now() || !intent.approved)
          fail(400, "intent_expired");
        const body = await this.jsonBody(request);
        const payload = JSON.stringify([
          "pc-finish-v1",
          intent.id,
          intent.nonce,
          intent.routeId,
          hash(String(body.code)),
        ]);
        if (
          !verifyDevicePayload(
            { id: intent.idKey, publicKey: intent.publicKey },
            body.signature,
            payload,
          ) ||
          hashBase64(body.verifier) !== intent.challenge
        )
          fail(403, "device_proof_invalid");
        const fingerprint = hash(String(body.code));
        if (intent.finishFingerprint && intent.finishFingerprint !== fingerprint) fail(409, "authorization_changed");
        intent.finishFingerprint = fingerprint;
        if (!intent.pending) intent.pending = this.finish(intent, body);
        const value = await intent.pending;
        const record = this.state.devices.find(
          (d) => d.id === intent.idKey && d.role === "connector",
        );
        if (
          !record ||
          record.revoked ||
          record.sub !== intent.approvalSub ||
          record.revision !== intent.revision + 1
        )
          fail(409, "authorization_changed");
        json(200, value);
        return true;
      }
      let session: Awaited<ReturnType<OwnerAccess["guard"]>>;
      const token = String(request.headers.authorization || "").replace(
        /^Bearer /,
        "",
      );
      const grant = this.downloadGrants.get(token);
      if (path.startsWith("/downloads/") && grant) {
        const device = this.state.devices.find(
          (d) => d.role === "connector" && d.id === grant.keyId,
        );
        if (
          !device ||
          device.revoked ||
          device.sub !== grant.sub || !this.admits(grant.sub) ||
          device.revision !== grant.revision ||
          grant.path !== path ||
          grant.expires < Date.now()
        )
          fail(403, "download_authorization_expired");
        const state = await this.internal("/internal/desktop/account-state", {
          sub: grant.sub,
        });
        if (!state.active || state.security_version !== device.securityVersion)
          fail(403, "download_authorization_expired");
        const current = this.state.devices.find(
          (d) => d.role === "connector" && d.id === grant.keyId,
        );
        if (
          !current ||
          current.revoked ||
          current.sub !== grant.sub ||
          current.revision !== grant.revision ||
          grant.expires < Date.now()
        )
          fail(403, "download_authorization_expired");
        session = { cookie: "", key: "", sub: grant.sub, displayName: "", loginName: "" };
      } else session = await this.guard(request);
      if (request.method === "POST") {
        this.originGuard(request);
      }
      if (path === "/api/access" && request.method === "GET") {
        json(200, { owner: true, csrf: this.csrf(session.key), ...(this.multiAccount && {
          authenticated: true, accountKey: this.accountKey(session.sub), displayName: session.displayName,
          updateNotice:this.rollout.notice(session.sub), updateAdmin: session.sub===this.owner,
          loginName: session.loginName, migrateLegacyBrowser: session.sub === this.owner,
        }) });
        return true;
      }
      if (this.multiAccount && /^\/api\/devices(?:\/|$)/.test(path)
        && request.headers["x-codex-account"] !== this.accountKey(session.sub)) fail(409, "account_changed");
      if (this.multiAccount && path === "/api/devices/network" && request.method==="GET") {
        json(200,await this.rollout.network(session.sub));
        return true;
      }
      if (this.multiAccount && path === "/api/devices/updates" && request.method==="GET") {
        json(200,this.rollout.list(session.sub,url.searchParams.get('admin')==='1'));
        return true;
      }
      if (path === "/api/devices" && request.method === "GET") {
        json(
          200,
          this.state.devices.filter(device => device.sub === session.sub).map(d => ({
            role:d.role,id:d.id,label:d.label,routeId:d.routeId,revoked:d.revoked,
            ...(d.role==="connector"&&!d.revoked && {recovery:readRecovery(dirname(this.file),d)}),
          })),
        );
        return true;
      }
      if (path === "/desktop-connect") {
        const intent = this.intents.get(url.searchParams.get("intent") || "");
        if (!intent || intent.expiry < Date.now()) fail(400, "intent_expired");
        const returnTo = "/desktop-connect?intent=" + intent.id;
        const switchAccount = this.multiAccount ? '<p><a href="/_fribench/auth/switch?return_to=' + encodeURIComponent(returnTo) + '">切换账号</a></p>' : "";
        const account = this.multiAccount ? '<p>Fribench 账号 <strong>' + escapeHtml(session.displayName || session.loginName) + '</strong>' +
          (session.loginName && session.loginName !== session.displayName ? " · " + escapeHtml(session.loginName) : "") + "</p>" : "";
        response.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "content-security-policy":
            "default-src 'self'; frame-ancestors 'none'",
        });
        response.end(
          page(
            "连接电脑",
            `<h1>连接 ${escapeHtml(intent.label)}</h1><p>设备指纹 ${intent.idKey.slice(-12)}</p>${account}<p>确认后，你可以用这个 Fribench 账号从手机查看和操作这台电脑上已接入的编程会话。</p><button id="approve" data-intent="${intent.id}" data-account="${this.multiAccount ? this.accountKey(session.sub) : ""}">确认连接这台电脑</button>${switchAccount}<p id="status" role="status"></p><script src="/owner-connect.js"></script>`,
          ),
        );
        return true;
      }
      if (request.method === "POST") {
        const body = await this.jsonBody(request);
        if ((await this.guard(request)).sub !== session.sub) fail(401, "account_changed");
        if (body.csrf !== this.csrf(session.key)) fail(403, "csrf_invalid");
        if (this.state.sessions[session.key]?.revoked)
          fail(403, "device_revoked");
        if (this.multiAccount && path === '/api/devices/browser-session') {
          const pending = this.pendingBrowsers.get(body.challenge);
          const device = body.device as DeviceAuthProof;
          if (!pending || pending.binding || pending.expires <= Date.now() || !session.cookie)
            fail(409,'challenge_expired');
          if (!device || !verifyDeviceAuthProof(device, {
            challenge: body.challenge, role:'client',routeDeviceId:'',authProof:DEVICE_KEY_AUTH_CONTEXT
          })) fail(403,'device_proof_invalid');
          const keyId = this.state.sessions[session.key]?.keyId;
          if (keyId && keyId!==device.id) fail(403,'browser_identity_changed');
          pending.binding = {cookie:session.cookie,proof:device.signature};
          json(200,{ok:true});
          return true;
        }
        if(this.multiAccount && path==='/api/devices/notices'){
          const client=this.state.sessions[session.key]?.keyId;
          if(!client)fail(409,'binding_required');
          json(200,await this.notices.settings(session.sub,client,body));
          return true;
        }
        if(this.multiAccount && path==='/api/devices/updates'){
          await this.rollout.action(session.sub,body);
          json(200,{ok:true});
          return true;
        }
        if (/^\/api\/pc\/intents\/[a-zA-Z0-9_-]+\/approve$/.test(path)) {
          const intent = this.intents.get(path.split("/")[4]);
          if (!intent || intent.expiry < Date.now())
            fail(400, "intent_expired");
          if (this.multiAccount && body.accountKey !== this.accountKey(session.sub)) fail(409, "account_changed");
          const previousBinding = this.state.devices.find(device => device.role === "connector" && device.id === intent.idKey);
          if (previousBinding && previousBinding.sub !== session.sub) fail(409, "device_account_conflict");
          if (intent.approved && intent.approvalSession === session.key && intent.approvalResult) {
            json(200, intent.approvalResult);
            return true;
          }
          if (intent.approved || intent.pending || intent.approving) fail(409, "intent_already_approved");
          intent.approving = true;
          try {
            const publicSession = await this.call(
              "/_fribench/auth/session",
              undefined,
              { cookie: session.cookie, origin: this.origin },
            );
            const result = await this.call(
              "/_fribench/desktop/approve",
              {
                csrf: publicSession.csrf,
                code_challenge: intent.challenge,
                state: intent.state,
                redirect_uri: intent.redirectUri,
              },
              { cookie: session.cookie, origin: this.origin },
            );
            if (this.state.sessions[session.key]?.revoked) {
              this.intents.delete(intent.id);
              fail(403, "device_revoked");
            }
            intent.approvalSession = session.key;
            intent.approvalSub = session.sub;
            intent.approved = true;
            intent.approvalResult = { redirect: result.redirect };
            json(200, result);
          } finally {
            intent.approving = false;
          }
          return true;
        }
        if (/^\/api\/devices\/(client|connector)\/[^/]+\/revoke$/.test(path)) {
          const parts = path.split("/");
          const device = this.state.devices.find(
            (d) => d.sub === session.sub && d.role === parts[3] && d.id === parts[4],
          );
          if (!device) fail(404, "device_missing");
          if (this.multiAccount && device.revoked) { json(200, { revoked: true }); return true; }
          const next = structuredClone(this.state);
          const target = next.devices.find(
            (d) => d.role === device.role && d.id === device.id,
          )!;
          target.revoked = true;
          target.revision++;
          for (const binding of Object.values(next.sessions))
            if (binding.sub === device.sub && binding.keyId === device.id) binding.revoked = true;
          this.persist(next);
          if (!this.multiAccount) this.registry.remove(device.role, device.id);
          if(this.multiAccount)this.notices.revoke(device);
          this.onRevoke(device.role, device.id, device.sub);
          json(200, { revoked: true });
          return true;
        }
      }
      if (path === "/api/releases/catalog" && request.method==="GET") {
        json(200,{items:availableReleases(process.env.RELEASE_DIRECTORY || '',session.sub).map(({manifest,signature,...description})=>description)});
        return true;
      }
      if (path === "/api/releases/stable") {
        const directory = process.env.RELEASE_DIRECTORY;
        if (!directory || !existsSync(resolve(directory, "stable.json")))
          fail(503, "release_preparing");
        json(
          200,
          this.rollout.stable(),
        );
        return true;
      }
      if (path.startsWith("/downloads/")) {
        const directory = process.env.RELEASE_DIRECTORY || "";
        const release = this.rollout.stable();
        const offered = this.rollout.offer(session.sub);
        if (this.rollout.paused && (path===release?.path || path===offered?.path)) fail(409,"release_paused");
        if (path !== release?.path && path!==offered?.path && !availableReleases(directory,session.sub,grant?.keyId).some(row=>row.path===path)) fail(404, "release_missing");
        response.writeHead(200, {
          ...(grant?.rate && { "X-Accel-Limit-Rate": String(grant.rate) }),
          "X-Accel-Redirect":
            "/_connector_files/" + path.slice("/downloads/".length),
          "content-type": "application/octet-stream",
          "content-disposition": "attachment",
          "cache-control": "private, no-store",
        });
        response.end();
        return true;
      }
      fail(404, "not_found");
    } catch (error) {
      const status = (error as any).status || 503;
      if (path === "/desktop-connect" && status === 401) {
        response.writeHead(303, {
          location:
            "/_fribench/auth/login?return_to=" +
            encodeURIComponent(request.url || "/"),
          "cache-control": "no-store",
        });
        response.end();
      } else if (path === "/desktop-connect") {
        response.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        response.end(page("连接电脑", status === 403
          ? '<h1>请使用已获准访问的 Fribench 账号</h1><p>请切换至已授权的账号，再从电脑客户端登录。</p>'
          : '<h1>连接暂未完成</h1><p>请回到电脑客户端，重新点击「登录 Fribench」。</p>'));
      } else
        json(status, {
          error: (error as Error).message,
          retryable: status === 503,
        });
    }
    return true;
  }
  private async finish(intent: Intent, body: any) {
    const grant = await this.internal("/internal/desktop/exchange", {
      code: body.code,
      code_verifier: body.verifier,
      redirect_uri: intent.redirectUri,
    });
    if (grant.sub !== intent.approvalSub || !this.admits(grant.sub)) fail(403, "owner_required");
    const old = this.state.devices.find(
      (d) => d.role === "connector" && d.id === intent.idKey,
    );
    if (
      intent.approvalSession &&
      this.state.sessions[intent.approvalSession]?.revoked
    )
      fail(403, "device_revoked");
    if (old && old.sub !== grant.sub) fail(409, "device_account_conflict");
    if (old && old.routeId !== intent.routeId)
      fail(409, "device_route_conflict");
    if ((old?.revision || 0) !== intent.revision)
      fail(409, "authorization_changed");
    if (
      this.state.devices.some(
        (d) =>
          d.role === "connector" && d.sub === grant.sub &&
          d.routeId === intent.routeId &&
          d.id !== intent.idKey,
      )
    )
      fail(409, "device_route_conflict");
    if (
      !this.multiAccount && this.registry
        .listApproved()
        .some(
          (d) =>
            d.role === "connector" &&
            d.routeDeviceId === intent.routeId &&
            (d.id !== intent.idKey || d.publicKey !== intent.publicKey),
        )
    )
      fail(409, "device_route_conflict");
    if (
      !this.multiAccount && this.registry
        .listApproved()
        .some(
          (d) =>
            d.role === "connector" &&
            d.id === intent.idKey &&
            d.routeDeviceId &&
            d.routeDeviceId !== intent.routeId,
        )
    )
      fail(409, "device_route_conflict");
    const record: Device = {
      sub: grant.sub,
      role: "connector",
      id: intent.idKey,
      publicKey: intent.publicKey,
      label: intent.label,
      routeId: intent.routeId,
      revision: intent.revision + 1,
      revoked: false,
      securityVersion: grant.security_version,
    };
    const next = structuredClone(this.state);
    next.devices = next.devices.filter(
      (d) => d.role !== "connector" || d.id !== record.id,
    );
    next.devices.push(record);
    this.persist(next);
    return { bound: true, routeId: record.routeId };
  }
  private proxy(
    request: IncomingMessage,
    response: ServerResponse,
    path: string,
  ) {
    const allowed =
      /^\/_fribench\/auth\/(config|session|login|register|switch|callback|logout|manage|bootstrap|complete)$/.test(
        path,
      ) || /^\/_fribench\/(client|account-view|viewport)\.(js|css)$/.test(path);
    if (!allowed || path === "/_fribench/auth/switch" && !this.multiAccount) {
      response.writeHead(404);
      response.end();
      return;
    }
    const cookie = String(request.headers.cookie || "")
      .split(";")
      .map((c) => c.trim())
      .filter(
        (c) =>
          c.startsWith(cookieName + "=") || c.startsWith(cookieName + "_flow_"),
      )
      .join("; ");
    const headers: Record<string, string> = {
      host: new URL(this.origin).host,
      "x-fribench-app": this.app,
      cookie,
    };
    for (const key of ["origin", "content-type", "content-length", "accept"])
      if (request.headers[key]) headers[key] = String(request.headers[key]);
    const target = new URL(this.base);
    const source = new URL(request.url!, this.origin);
    target.pathname = source.pathname;
    target.search = source.search;
    const upstream = httpRequest(
      target,
      { method: request.method, headers, timeout: 5000 },
      (res) => {
        response.writeHead(res.statusCode || 503, res.headers);
        res.pipe(response);
      },
    );
    upstream.on("timeout", () => upstream.destroy());
    upstream.on("error", () => {
      if (!response.headersSent) response.writeHead(503);
      response.end();
    });
    request.pipe(upstream);
  }
  private downloadPage(response: ServerResponse) {
    response.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
    });
    response.end(
      page(
        "下载客户端",
        `<div class="connector-download">
          <a class="back-link" href="/">← 返回会话</a>
          <header class="download-hero">
            <div class="app-mark" aria-hidden="true">&gt;_</div>
            <p class="eyebrow">CODEX ANYWHERE</p>
            <h1>在手机上继续电脑里的会话</h1>
            <p class="intro">在想远程访问的电脑上安装 Fribench Connector。</p>
          </header>
          <aside id="phone-tip" class="phone-tip" hidden>
            <p>在电脑上打开链接并安装。</p>
            <button type="button" id="copy-url">复制链接</button>
            <a id="copy-fallback" href="/download" hidden></a>
            <span id="copy-status" role="status"></span>
          </aside>
          <fieldset class="system-picker">
            <legend>选择电脑系统</legend>
            <div class="system-options">
              <label class="system-option">
                <input type="radio" name="system" value="win32">
                <span class="system-card"><strong>Windows</strong><span>Windows 11 · x64</span></span>
              </label>
              <label class="system-option">
                <input type="radio" name="system" value="darwin">
                <span class="system-card"><strong>macOS</strong><span>Apple 芯片或 Intel</span></span>
              </label>
              <label class="system-option">
                <input type="radio" name="system" value="linux">
                <span class="system-card"><strong>Ubuntu</strong><span>22.04 或 24.04</span></span>
              </label>
            </div>
          </fieldset>
          <fieldset id="darwin-options" class="chip-picker" hidden>
            <legend>选择 Mac 芯片</legend>
            <div class="chip-options">
              <label class="system-option"><input type="radio" name="darwin-chip" value="darwin-arm64"><span>Apple 芯片</span></label>
              <label class="system-option"><input type="radio" name="darwin-chip" value="darwin-x64"><span>Intel</span></label>
            </div>
            <p>在苹果菜单的「关于本机」中查看芯片或处理器。</p>
          </fieldset>
          <fieldset id="linux-options" class="chip-picker" hidden>
            <legend>选择 Ubuntu 架构</legend>
            <div class="chip-options">
              <label class="system-option"><input type="radio" name="linux-chip" value="linux-x64"><span>x64</span></label>
              <label class="system-option"><input type="radio" name="linux-chip" value="linux-arm64"><span>ARM64</span></label>
            </div>
            <p>在终端运行 <code>uname -m</code>，<code>x86_64</code> 对应 x64，<code>aarch64</code> 对应 ARM64。</p>
          </fieldset>
          <div id="windows-stable" class="download-card" hidden>
            <div><h2>Fribench Connector</h2><p id="windows-version" hidden></p></div>
            <button type="button" id="download">下载安装包 ↓</button>
            <p id="status" role="status"></p>
          </div>
          <div id="platform-results" aria-live="polite"></div>
          <section id="setup-guide" class="setup-guide" aria-labelledby="setup-guide-title" hidden>
            <h2 id="setup-guide-title">开始使用</h2>
            <ol class="setup-steps" role="list">
              <li><strong>安装 Connector</strong><p id="setup-install"></p></li>
              <li><strong>登录 Fribench</strong><p id="setup-sign-in"></p></li>
              <li><strong>从手机连接</strong><p>在手机浏览器打开本站，登录同一账号，在会话侧栏选择这台电脑。</p></li>
            </ol>
            <p class="setup-note">远程使用时，请让电脑保持开机、联网并登录系统。</p>
            <details class="install-help">
              <summary>安装与卸载帮助</summary>
              <p id="windows-signature" hidden>如果浏览器或 Windows 提示无法验证发布者，请核对安装包来自此页面。</p>
              <p id="setup-uninstall"></p>
            </details>
          </section>
          <p id="download-account" class="account-link"><a id="download-login" href="/_fribench/auth/login?return_to=%2Fdownload">登录 Fribench</a></p>
        </div><script src="/owner-download.js?v=3"></script>`,
      ),
    );
  }
}
function hashBase64(value: string) {
  return createHash("sha256").update(String(value)).digest("base64url");
}
function escapeHtml(value: string) {
  return value.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );
}
function page(title: string, body: string) {
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"><meta name="theme-color" content="#ffffff"><link rel="icon" type="image/png" href="/icons/icon-32.png?v=3"><link rel="apple-touch-icon" href="/icons/icon-180.png?v=3"><script src="/theme-init.js"></script><link rel="stylesheet" href="/owner.css?v=3"><title>${title}</title><main>${body}</main></html>`;
}
