import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { verifyRelease } from '../shared/release-signature.js';
import {
  cleanReport,
  releaseVersion,
  updateModes,
  type UpdateCommand,
  type UpdateReport,
} from '../shared/update-policy.js';
import { writePrivateState, type AccountDevice } from './account-state.js';

type Release = {
  version: string;
  releaseSeq: number;
  sha256: string;
  bytes: number;
  path: string;
  manifest: string;
  signature: string;
  windowsPublisherSigned?: boolean;
};
type RecordRow = UpdateReport & { seen: number };
type State = {
  paused: boolean;
  minimum: number;
  pilot?: Release;
  stable?: Release;
  devices: Record<string, RecordRow>;
};
const reject = (status: number): never => {
  throw Object.assign(Error('update_request_rejected'), { status });
};
const key = (d: AccountDevice) =>
  createHash('sha256')
    .update(d.sub + ':' + d.id)
    .digest('hex');
const describe = (r?: Release) => r && { version: r.version, seq: r.releaseSeq };
export class WindowsRollout {
  collectNetwork:()=>Promise<{device:AccountDevice;sample:import('../shared/transfer-sample.js').TransferSample}[]>=async()=>[];
  async network(sub:string){
    if(sub!==this.owner)reject(403);
    const samples=await this.collectNetwork();
    return samples.map(({device,sample})=>{
      const d=this.row(device,true);
      return {label:d.label,account:d.account,version:d.report?.version,sample};
    });
  }
  private state: State;
  private file: string;
  private ready = new Set<string>();
  private connectedAt = new Map<string, number>();
  private changed = false;
  private baseline?: number;
  private releaseQueue = new Set<string>();
  private downloading = new Map<string, { started: number; expires: number }>();
  online: (device: AccountDevice) => boolean = () => false;
  deliver: (device: AccountDevice, action: UpdateCommand) => boolean = () => false;
  constructor(
    directory: string,
    private owner: string,
    private devices: () => AccountDevice[],
    private downloads = process.env.RELEASE_DIRECTORY,
  ) {
    this.file = join(directory, 'windows-updates.json');
    this.state = existsSync(this.file)
      ? JSON.parse(readFileSync(this.file, 'utf8'))
      : { paused: false, minimum: 0, devices: {} };
  }
  private read(name: string): Release | undefined {
    if (!this.downloads) return;
    const file = join(this.downloads, name + '.json');
    if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));
  }
  stable() {
    const baseline = this.read('stable');
    return (this.state.stable?.releaseSeq || 0) > (baseline?.releaseSeq || 0) ? this.state.stable : baseline;
  }
  offer(sub: string) {
    const stable = this.stable();
    const pilot = this.state.pilot;
    return sub === this.owner && pilot && pilot.releaseSeq > (stable?.releaseSeq || 0) ? pilot : stable;
  }
  get paused() {
    return this.state.paused;
  }
  // Only a grant issued during a scheduled automatic update is paced.
  // Leave headroom on the shared uplink, and allow 40s of margin within
  // the existing 120s client timeout if a later installer grows.
  scheduledRate(device: AccountDevice, bytes: number) {
    const id = key(device);
    const slot = this.downloading.get(id);
    if (!slot || slot.expires <= Date.now() || this.state.devices[id]?.mode !== 'auto') return;
    return Math.max(576 * 1024, Math.ceil(bytes / 80));
  }
  notice(sub: string) {
    if (this.state.paused) return;
    let result: string | undefined;
    for (const d of this.devices()) {
      if (d.role !== 'connector' || d.sub !== sub) continue;
      const report = this.state.devices[key(d)];
      if (report?.phase === 'installing' && Date.now() - report.seen < 120000) return 'installing';
      if (!this.online(d)) continue;
      if (!this.ready.has(key(d))) {
        if (Date.now() - (this.connectedAt.get(key(d)) || 0) > 30000) result ??= 'legacy';
        continue;
      }
      if (report?.seq < this.state.minimum) return 'required';
      if (report?.phase === 'available' || report?.phase === 'failed') result = report.phase;
    }
    return result;
  }
  policy(device: AccountDevice) {
    return {
      paused: this.state.paused,
      minimum: this.state.minimum,
      channel: device.sub === this.owner ? 'pilot' : 'stable',
    };
  }
  connect(device: AccountDevice) {
    this.ready.delete(key(device));
    this.connectedAt.set(key(device), Date.now());
  }
  receive(device: AccountDevice, raw: unknown, hello: boolean) {
    const report = cleanReport(raw as UpdateReport);
    if (!report) return;
    const id = key(device);
    if (!hello && !this.ready.has(id)) return;
    this.ready.add(id);
    this.state.devices[id] = { ...report, seen: Date.now() };
    this.changed = true;
    // offline() discards the Connector policy. Even an old "downloading"
    // hello needs a new command, otherwise the updater stays suspended.
    if (hello) {
      this.downloading.delete(id);
      this.baseline ??= this.stable()?.releaseSeq ?? 0;
      this.schedule(device);
      this.advanceRelease();
    } else if (report.phase === 'downloading') {
      const now = Date.now();
      this.downloading.set(id, { started: this.downloading.get(id)?.started ?? now, expires: now + 600_000 });
    } else if (report.phase !== 'checking') {
      this.downloading.delete(id);
    }
  }
  private schedule(device: AccountDevice) {
    const id = key(device);
    const report = this.state.devices[id];
    this.releaseQueue.delete(id);
    if (this.paused || report?.mode !== 'auto' || report.seq < this.state.minimum) {
      this.deliver(device, 'refresh');
      return;
    }
    const offered = this.offer(device.sub);
    if (this.downloading.has(id) && (!offered || report.latest === offered.version)) return;
    if (report.seq < (offered?.releaseSeq ?? 0)) this.releaseQueue.add(id);
    else this.deliver(device, 'refresh');
  }
  private queueRelease() {
    this.releaseQueue.clear();
    if (this.state.paused) return;
    for (const d of this.devices()) {
      const id = key(d);
      if (d.role !== 'connector' || d.revoked || !this.ready.has(id) || !this.online(d)) continue;
      this.schedule(d);
    }
  }
  // Use the existing registry tick. Release the next download after staging,
  // without waiting for installation or letting one slow PC block the rest.
  private advanceRelease() {
    const now = Date.now();
    for (const [id, slot] of this.downloading) {
      if (now >= slot.expires) this.downloading.delete(id);
    }
    if (!this.releaseQueue.size || this.state.paused) return;
    // A single slow transfer may overlap one other. A lost command without
    // a download report stops holding up the queue after a minute.
    if (this.downloading.size >= 2 || [...this.downloading.values()].some(slot => now - slot.started < 60_000)) return;
    for (const d of this.devices()) {
      const id = key(d);
      if (this.downloading.has(id) || !this.releaseQueue.delete(id) || d.revoked || d.role !== 'connector' ||
          !this.ready.has(id) || !this.online(d)) continue;
      if (this.deliver(d, 'refresh')) {
        this.downloading.set(id, { started: now, expires: now + 60_000 });
        return;
      }
    }
  }
  flush() {
    // Ops may replace stable.json after the new Bridge has accepted connections.
    // Poll on the existing registry timer instead of creating a watcher per device.
    if (this.ready.size) {
      const seq = this.stable()?.releaseSeq;
      if (seq && seq !== this.baseline) {
        this.baseline = seq;
        this.queueRelease();
      }
      this.advanceRelease();
    }
    if (!this.changed) return;
    const active = new Set(this.devices().map(key));
    for (const id of Object.keys(this.state.devices)) if (!active.has(id)) delete this.state.devices[id];
    writePrivateState(this.file, this.state);
    this.changed = false;
  }
  private row(d: AccountDevice, admin: boolean) {
    const id = key(d),
      online = this.online(d);
    const report = this.state.devices[id];
    return {
      label: admin && d.sub !== this.owner ? '电脑 ' + id.slice(0, 6) : d.label,
      id: admin ? id.slice(0, 12) : d.id,
      online,
      capable: online && this.ready.has(id),
      ...(admin && {
        account:
          d.sub === this.owner ? '管理员' : '用户 ' + createHash('sha256').update(d.sub).digest('hex').slice(0, 6),
      }),
      ...this.policy(d),
      report: !admin && report?.stage ? {...report,stage:undefined,cause:undefined}:report,
      latest: this.offer(d.sub)?.version,
    };
  }
  list(sub: string, admin: boolean) {
    if (admin && sub !== this.owner) reject(403);
    let candidate: Release | undefined;
    if (admin)
      try {
        candidate = this.read('candidate');
      } catch {
        /* invalid staging must not affect running devices */
      }
    return {
      admin: sub === this.owner,
      devices: this.devices()
        .filter((d) => d.role === 'connector' && (admin || d.sub === sub))
        .map((d) => this.row(d, admin)),
      ...(admin && {
        stable: describe(this.stable()),
        pilot: describe(this.offer(this.owner)),
        candidate: describe(candidate),
        paused: this.state.paused,
        minimum: this.state.minimum,
      }),
    };
  }
  private async verify(candidate: Release) {
    const directory = this.downloads!;
    const m = verifyRelease(
      Buffer.from(candidate.manifest, 'base64'),
      candidate.signature,
      readFileSync(join(directory, 'release.pub'), 'utf8'),
    );
    if (
      !releaseVersion(m.version) ||
      m.platform !== 'win32-x64' ||
      m.path !== '/downloads/' + m.version + '/Fribench-Codex-Connector-x64.exe' ||
      !Number.isSafeInteger(m.releaseSeq) ||
      m.releaseSeq < 1 ||
      !Number.isSafeInteger(m.bytes) ||
      m.bytes <= 0 ||
      m.bytes > 256 * 1024 * 1024 ||
      !Number.isSafeInteger(m.protocolMin) ||
      !Number.isSafeInteger(m.protocolMax) ||
      !(m.protocolMin <= 5 && m.protocolMax >= 5) ||
      Object.keys(m).some((k) => m[k] !== candidate[k as keyof Release])
    )
      reject(409);
    const path = join(directory, m.path.slice('/downloads/'.length));
    if (statSync(path).size !== m.bytes) reject(409);
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(path)) hash.update(chunk);
    if (hash.digest('hex') !== m.sha256) reject(409);
  }
  private changing = false;
  async action(sub: string, body: { action: string; id?: string; seq?: number }) {
    const { action, id, seq } = body;
    const targets = this.devices().filter((d) => d.role === 'connector');
    if (['check', 'install', 'later', ...updateModes].includes(action)) {
      const d = targets.find((item) => item.id === id && item.sub === sub);
      if (!d) return reject(403);
      if (this.state.paused && (action === 'install' || action === 'check')) reject(409);
      if (!this.ready.has(key(d)) || !this.deliver(d, action as UpdateCommand)) reject(409);
      this.releaseQueue.delete(key(d));
      return;
    }
    if (sub !== this.owner) reject(403);
    if (this.changing) reject(409);
    this.changing = true;
    try {
      const next = { ...this.state };
      if (action === 'pause' || action === 'resume') next.paused = action === 'pause';
      else if (action === 'minimum') {
        if (!Number.isSafeInteger(seq) || seq! < 0 || seq! > (this.stable()?.releaseSeq || 0)) reject(400);
        next.minimum = seq!;
      } else if (action === 'pilot' || action === 'promote') {
        const r = action === 'pilot' ? this.read('candidate') : this.state.pilot;
        const current = action === 'pilot' ? this.offer(this.owner) : this.stable();
        if (!r || r.releaseSeq !== seq || r.releaseSeq <= (current?.releaseSeq || 0)) return reject(409);
        await this.verify(r);
        if (r.releaseSeq <= (this.stable()?.releaseSeq || 0)) return reject(409);
        if (action === 'pilot') next.pilot = r;
        else next.stable = r;
      } else if (action !== 'refresh') return reject(400);
      if (action !== 'refresh') {
        writePrivateState(this.file, next);
        this.state = next;
        if (action === 'promote') this.baseline = next.stable?.releaseSeq;
      }
      if (action === 'promote') {
        this.queueRelease();
        this.advanceRelease();
        return;
      }
      for (const d of targets) {
        if (!this.ready.has(key(d)) || (action === 'pilot' && d.sub !== this.owner)) continue;
        if (action === 'minimum') this.deliver(d, 'refresh');
        else this.schedule(d);
      }
      this.advanceRelease();
    } finally {
      this.changing = false;
    }
  }
}
