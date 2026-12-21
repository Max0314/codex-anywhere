import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomBytes, createHash } from 'node:crypto';
import { noticeTitle } from '../shared/notice-title.js';
import { request } from 'node:http';
import { writePrivateState, type AccountDevice } from './account-state.js';

type Subscription = { endpoint: string; keys: { auth: string; p256dh: string } };
type Once = { pc: string; thread: string; turn: string; until: number };
type Pref = {
  sub: string;
  client: string;
  global: number;
  once: Once[];
  titles: boolean;
  push?: Subscription;
  email: boolean;
};
type Receipt = { id: string; sub: string; pc: string; thread: string; route: string; token: string; at: number };
type Store = { keys?: { publicKey: string; privateKey: string }; prefs: Pref[]; receipts: Receipt[] };
type Push = {
  generateVAPIDKeys(): Required<Store>['keys'];
  sendNotification(sub: Subscription, body: string, options: unknown): Promise<unknown>;
};
const id = /^[a-f0-9-]{32,48}$/i;
const clean = (s: unknown) =>
  typeof s === 'string'
    ? s
        .replace(/[\u0000-\u001f\u007f<>]/g, ' ')
        .trim()
        .slice(0, 64)
    : '';
function invalid(): never {
  throw Object.assign(Error('notice_invalid'), { status: 400 });
}

export function subscription(s: any): Subscription {
  const endpoint = s?.endpoint;
  if (typeof endpoint !== 'string' || endpoint.length > 2048) invalid();
  const url = URL.parse(endpoint);
  if (
    !url ||
    url.protocol !== 'https:' ||
    url.port ||
    url.username ||
    url.password ||
    url.hash ||
    !/^(?:fcm\.googleapis\.com|(?:[\w-]+\.)*push\.apple\.com|(?:[\w-]+\.)*push\.services\.mozilla\.com|(?:[\w-]+\.)+notify\.windows\.com)$/.test(
      url.hostname,
    )
  )
    invalid();
  const { auth, p256dh } = s.keys || {};
  if (!/^[\w-]{22}$/.test(auth) || !/^[\w-]{87}$/.test(p256dh)) invalid();
  return { endpoint, keys: { auth, p256dh } };
}
function loadPush(): Push | undefined {
  try {
    return createRequire(import.meta.url)('./push.cjs');
  } catch {
    return;
  }
}
export class TaskNotices {
  private store: Store;
  private file: string;
  private mailSocket: string;
  private active = 0;
  private refresh?: NodeJS.Timeout;
  update: (device: AccountDevice, config: object) => void = () => {};
  available: (device: AccountDevice) => boolean = () => false;
  constructor(
    directory: string,
    private origin: string,
    private devices: () => AccountDevice[],
    private push = loadPush(),
    private accountKey: (sub: string) => string = () => '',
  ) {
    this.file = resolve(directory, 'task-notices.json');
    this.mailSocket = resolve(directory, 'codex-mail.sock');
    this.store = existsSync(this.file) ? JSON.parse(readFileSync(this.file, 'utf8')) : { prefs: [], receipts: [] };
    this.expiry();
  }
  private save() {
    this.store.receipts = this.store.receipts.filter((x) => Date.now() - x.at < 86400000).slice(-512);
    writePrivateState(this.file, this.store);
    this.expiry();
  }
  private expiry() {
    clearTimeout(this.refresh);
    const next = Math.min(...this.store.prefs.flatMap((p) => p.once.map((o) => o.until)));
    if (!Number.isFinite(next)) return;
    this.refresh = setTimeout(
      () => {
        const changed = new Set<string>();
        for (const p of this.store.prefs) {
          const count = p.once.length;
          p.once = p.once.filter((o) => o.until > Date.now());
          if (count !== p.once.length) changed.add(p.sub);
        }
        this.save();
        for (const sub of changed) this.sync(sub);
      },
      Math.max(50, next - Date.now()),
    );
    this.refresh.unref();
  }
  private pref(sub: string, client: string) {
    return this.store.prefs.find((p) => p.sub === sub && p.client === client);
  }
  private pc(sub: string, route: string) {
    return this.devices().find((d) => d.role === 'connector' && d.sub === sub && d.routeId === route);
  }
  private enabled(p: Pref) {
    return (
      this.devices().some((d) => d.role === 'client' && d.sub === p.sub && d.id === p.client) &&
      ((p.push && this.push) || (p.email && existsSync(this.mailSocket)))
    );
  }
  config(d: AccountDevice) {
    const prefs = this.store.prefs.filter((p) => p.sub === d.sub && this.enabled(p));
    const once = prefs.flatMap((p) => p.once.filter((o) => o.pc === d.id && o.until > Date.now()));
    const globals = prefs.map((p) => p.global).filter(Boolean);
    const since = Math.min(...globals, ...once.map((o) => o.until - 86400000));
    return {
      global: !!globals.length,
      since: Number.isFinite(since) ? since : 0,
      once: once.map(({ thread, turn }) => ({ thread, turn })),
      titles: prefs.some((p) => p.titles && (p.global || p.once.some((o) => o.pc === d.id))),
    };
  }
  revoke(d: AccountDevice) {
    if (d.role === 'client')
      this.store.prefs = this.store.prefs.filter((p) => p.sub !== d.sub || p.client !== d.id);
    else {
      for (const p of this.store.prefs) if (p.sub === d.sub) p.once = p.once.filter((o) => o.pc !== d.id);
      this.store.receipts = this.store.receipts.filter((r) => r.sub !== d.sub || r.pc !== d.id);
    }
    if (existsSync(this.file)) this.save();
    this.sync(d.sub);
  }
  sync(sub: string) {
    for (const d of this.devices()) if (d.role === 'connector' && d.sub === sub) this.update(d, this.config(d));
  }
  async settings(sub: string, client: string, body: Record<string, any>) {
    if (!client || !this.devices().some((d) => d.role === 'client' && d.sub === sub && d.id === client)) invalid();
    if (body.action === 'open') {
      const r = this.store.receipts.find(
        (x) => x.sub === sub && x.token === body.token && Date.now() - x.at < 86400000,
      );
      if (!r || this.pc(sub, r.route)?.id !== r.pc) invalid();
      return { route: r.route, thread: r.thread };
    }
    const pc = this.pc(sub, body.route);
    const before = this.pref(sub, client);
    let pref: Pref = before || { sub, client, once: [], global: 0, titles: false, email: false };
    if (body.action === 'save') {
      pref = structuredClone(pref);
      const now = Date.now();
      const target = (o: Once) => o.pc === pc?.id && o.thread === body.thread;
      if (body.once === false) pref.once = pref.once.filter((o) => !target(o));
      if (body.once === true) {
        if (!pc || !this.available(pc) || !id.test(body.thread) || !id.test(body.turn)) invalid();
        pref.once = pref.once.filter((o) => !target(o));
        if (pref.once.length >= 16) invalid();
        pref.once.push({ pc: pc.id, thread: body.thread, turn: body.turn, until: now + 86400000 });
      }
      pref.global = body.global === true ? pref.global || now : 0;
      pref.titles = body.titles === true;
      pref.push = body.push && this.push ? subscription(body.push) : undefined;
      pref.email = body.email === true;
      if (pref.email && !(await this.mail({ sub, check: true }))) invalid();
      if ((pref.global || pref.once.length) && !pref.email && !pref.push) invalid();
      if (
        !this.devices().some((d) => d.role === 'client' && d.sub === sub && d.id === client) ||
        this.pref(sub, client) !== before
      )
        invalid();
      const changed = new Set([sub]);
      for (const other of this.store.prefs) {
        if (pref.push && other !== before && other.push?.endpoint === pref.push.endpoint) {
          other.push = undefined;
          changed.add(other.sub);
          if (!other.email) {
            other.global = 0;
            other.once = [];
          }
        }
      }
      this.store.prefs = this.store.prefs.filter((p) => p !== before);
      if (pref.global || pref.once.length) this.store.prefs.push(pref);
      else pref = { ...pref, push: undefined, email: false, titles: false };
      this.save();
      for (const account of changed) this.sync(account);
    } else if (body.action !== 'get') invalid();
    if (this.push && !this.store.keys) {
      this.store.keys = this.push.generateVAPIDKeys();
      this.save();
    }
    return {
      global: !!pref.global,
      titles: pref.titles,
      push: !!pref.push,
      email: pref.email,
      once: pref.once.some((o) => o.pc === pc?.id && o.thread === body.thread && o.until > Date.now()),
      count: pref.once.length,
      ready: !!pc && this.available(pc),
      key: this.store.keys?.publicKey,
      canMail: existsSync(this.mailSocket) && (await this.mail({ sub, check: true })),
    };
  }
  async event(d: AccountDevice, data: any) {
    const now = Date.now();
    if (
      d.role !== 'connector' ||
      !d.routeId ||
      this.pc(d.sub, d.routeId)?.id !== d.id ||
      !id.test(data?.turn) ||
      !id.test(data?.thread) ||
      !Number.isSafeInteger(data.at) ||
      data.at > now + 60000 ||
      data.at < now - 900000 ||
      !['completed', 'failed', 'cancelled'].includes(data.status)
    )
      return;
    const hash = createHash('sha256')
      .update(JSON.stringify([d.sub, d.id, data.thread, data.turn]))
      .digest('hex');
    if (this.store.receipts.some((r) => r.id === hash)) return;
    const targets = this.store.prefs.filter(
      (p) =>
        p.sub === d.sub &&
        this.enabled(p) &&
        ((p.global && data.at >= p.global) ||
          p.once.some((o) => o.pc === d.id && o.thread === data.thread && o.turn === data.turn && o.until > now)),
    );
    if (!targets.length) return;
    const token = randomBytes(24).toString('base64url');
    const limited =
      this.store.receipts.filter((r) => r.sub === d.sub && now - r.at < 60000).length >= 12 || this.active >= 12;
    this.store.receipts.push({
      id: hash,
      pc: d.id,
      thread: data.thread,
      sub: d.sub,
      route: d.routeId,
      at: now,
      token,
    });
    let changed = false;
    for (const p of targets) {
      const count = p.once.length;
      p.once = p.once.filter((o) => !(o.pc === d.id && o.thread === data.thread && o.turn === data.turn));
      changed ||= count !== p.once.length;
    }
    this.save();
    if (changed) this.sync(d.sub);
    if (limited) return;
    this.active++;
    const status = data.status === 'completed' ? '已完成' : data.status === 'failed' ? '执行失败' : '已停止';
    let mailed = false;
    try {
      await Promise.allSettled(
        targets.map(async (p) => {
          const title = p.titles ? noticeTitle(data.title) : '';
          const computer = clean(d.label);
          const jobs: Promise<unknown>[] = [];
          if (p.email && !mailed) {
            mailed = true;
            jobs.push(this.mail({ sub: d.sub, title, computer, status }));
          }
          if (p.push && this.push && this.store.keys) {
            const account=this.accountKey(d.sub);
            // Notification replacement and click routing have different lifetimes.
            const group=data.status==='completed'?createHash('sha256')
              .update(JSON.stringify([account,d.id,data.thread])).digest('base64url').slice(0,32):undefined;
            const body = JSON.stringify({ computer, status, title, token, account, group });
            jobs.push(this.send(p, body, 0));
          }
          await Promise.allSettled(jobs);
        }),
      );
    } finally {
      this.active--;
    }
  }
  private async send(p: Pref, body: string, retry: number): Promise<void> {
    if (!p.push || !this.store.prefs.includes(p) || !this.enabled(p)) return;
    try {
      await this.push!.sendNotification(p.push, body, {
        TTL: 600,
        timeout: 8000,
        vapidDetails: { subject: this.origin, ...this.store.keys },
      });
    } catch (e: any) {
      if ([404, 410].includes(e.statusCode)) {
        p.push = undefined;
        if (!p.email) {
          p.once = [];
          p.global = 0;
        }
        this.save();
        this.sync(p.sub);
      } else if (!retry && (!e.statusCode || e.statusCode >= 500)) {
        await new Promise((r) => setTimeout(r, 1800));
        await this.send(p, body, 1);
      } else console.warn('task_push_unavailable', Number(e.statusCode) || 0);
    }
  }
  private async mail(payload: object) {
    if (!existsSync(this.mailSocket)) return false;
    return new Promise<boolean>((done) => {
      const req = request(
        { socketPath: this.mailSocket, path: '/codex/task', method: 'POST', timeout: 6000 },
        (res) => {
          res.resume();
          done(res.statusCode === 204);
        },
      );
      req.on('timeout', () => req.destroy());
      req.on('error', () => done(false));
      req.end(JSON.stringify(payload));
    });
  }
}
