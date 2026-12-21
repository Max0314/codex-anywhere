import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanupInstalled, readOffer, stageWindows } from './owner-update.js';
import {
  updateModes, installCauses, installStages,
  type UpdateCommand,
  type UpdateMode,
  type UpdatePolicy,
  type UpdateReport,
} from '../shared/update-policy.js';

type Offer = Awaited<ReturnType<typeof readOffer>>;
type Settings = { mode: UpdateMode; deferUntil?: number; attempted?: number; attemptedAt?:number };
export function installerDetail(result:Record<string,any>,target:number,at:number,now:number){
  const stamp=Date.parse(result.time);
  if(!Number.isFinite(at)||!Number.isFinite(stamp)||stamp<at||stamp>now||now-stamp>86400000
    || result.targetSeq!==target||!['locked','rollback','interrupted'].includes(result.result)||!installStages.includes(result.stage))return {};
  return {stage:result.stage,cause:installCauses.includes(result.cause)?result.cause:'unknown'};
}
type Operations = {
  detail?:(seq:number,at:number)=>Pick<UpdateReport,'stage'|'cause'>;
  busy: () => boolean;
  report: (report: UpdateReport) => void;
  save: (value: Settings) => void;
  offer: () => Promise<Offer>;
  stage: (value: Offer) => Promise<void>;
  launch: (attempt: string) => Promise<void>;
  now: () => number;
};
const hour = 3600000;
const idlePeriod = 180000;

// A check never installs by itself. Only a locally verified, staged package
// can enter the idle queue, and the installer needs a fresh grant.
export class AutomaticUpdate {
  private policy?: UpdatePolicy;
  private status: UpdateReport;
  private next = 0;
  private idleSince: number;
  private generation = 0;
  private running = false;
  private requested = false;
  private pending?: Offer;
  private failures = 0;
  private forced = false;
  private attempt?: string;
  private deferredForWork = false;
  get installing() { return !!this.attempt; }
  get preparing() { return this.prepared; }
  private interrupted = false;
  private authorized = false;
  private prepared = false;
  private launchFailures = 0;
  private launchSeq?: number;
  constructor(
    version: string,
    seq: number,
    private settings: Settings,
    private ops: Operations,
  ) {
    this.status = { version, seq, phase: 'idle', mode: settings.mode };
    this.idleSince = ops.now();
    if (settings.attempted && settings.attempted <= seq) delete settings.attempted;
  }
  get belowMinimum() {
    return (this.policy?.minimum || 0) > this.status.seq;
  }
  get report() {
    const {attempted,attemptedAt}=this.settings;
    return {...this.status,...(this.status.error==='rollback' && attempted && attemptedAt
      ?this.ops.detail?.(attempted,attemptedAt):{})};
  }
  private emit(phase: UpdateReport['phase'], error?: UpdateReport['error']) {
    this.status = { ...this.status, mode: this.settings.mode, phase, error };
    this.ops.report(this.report);
  }
  private save(changes: Partial<Settings>) {
    const next = { ...this.settings, ...changes };
    this.ops.save(next);
    this.settings = next;
  }
  activity() {
    this.idleSince = this.ops.now();
  }
  offline() {
    if (this.installing) this.interrupted = true;
    this.policy = undefined;
    this.generation++;
    this.requested = false;
    this.pending = undefined;
    this.forced = false;
  }
  changeMode(mode: UpdateMode) {
    if (this.installing) throw Error('正在安装');
    if (this.policy) this.command(this.policy, mode);
    else {
      this.save({ mode, deferUntil: 0 });
      this.emit('idle');
    }
  }
  command(policy: UpdatePolicy, action: UpdateCommand) {
    this.policy = policy;
    if (this.installing) {
      if (policy.paused) this.interrupted = true;
      if (this.authorized || action === 'refresh' || action === 'check' || action === 'install') return;
      this.interrupted = true;
    }
    if (updateModes.includes(action as UpdateMode) || action === 'later') {
      try {
        this.save(
          action === 'later'
            ? { deferUntil: this.ops.now() + 24 * hour }
            : { mode: action as UpdateMode, deferUntil: 0 },
        );
      } catch {
        this.emit('failed', 'storage');
        return;
      }
    }
    this.generation++;
    this.requested = false;
    this.pending = undefined;
    this.forced = action === 'install';
    this.next = 0;
    if (policy.paused) {
      this.emit('paused');
      return;
    }
    if (this.forced || action === 'check' || this.settings.mode !== 'manual') {
      if (!this.forced && action !== 'check' && (this.settings.deferUntil || 0) > this.ops.now()) {
        this.next = this.settings.deferUntil!;
        this.emit('deferred');
        return;
      }
      this.requested = true;
    } else this.emit('idle');
    void this.tick();
  }
  private fail(code: UpdateReport['error']) {
    this.pending = undefined;
    this.forced = false;
    this.next = this.ops.now() + Math.min(6 * hour, 60000 * 2 ** Math.min(9, this.failures++));
    this.emit('failed', code);
  }
  private canInstall() {
    return (
      (!this.installing || !this.interrupted) &&
      !!this.policy &&
      !this.policy.paused &&
      !this.ops.busy() &&
      (this.forced || (this.settings.mode === 'auto' && this.ops.now() - this.idleSince >= idlePeriod))
    );
  }
  private deferForWork() {
    this.deferredForWork = true;
    this.activity();
    return false;
  }
  private active(attempt: string) {
    return !!attempt && this.attempt === attempt && !this.interrupted && !this.deferredForWork &&
      !!this.policy && !this.policy.paused;
  }
  authorize(hash: string, attempt: string) {
    if (!this.active(attempt) || this.authorized || this.pending?.metadata.sha256 !== hash) return false;
    if (!this.canInstall()) return this.deferForWork();
    this.authorized = true;
    return true;
  }
  mayPrepare(attempt: string) {
    if (!this.active(attempt) || !this.authorized || this.prepared) return false;
    if (!this.canInstall()) return this.deferForWork();
    this.prepared = true;
    return true;
  }
  // A failed helper invalidates all its requests, even if the next launch
  // targets the same package. Record the sequence only at the actual handoff.
  confirmStop(attempt: string) {
    if (!this.active(attempt) || !this.prepared || !this.pending) throw Error('更新已推迟');
    if (!this.canInstall()) {
      this.deferForWork();
      throw Error('任务正在运行，请稍后更新。');
    }
    this.save({ attempted: this.pending.metadata.releaseSeq, attemptedAt:this.ops.now(), deferUntil: 0 });
  }
  async tick() {
    if (this.ops.busy()) this.activity();
    if (!this.policy || this.policy.paused || this.running || this.installing) return;
    if (this.pending && this.canInstall()) {
      this.attempt = randomUUID();
      this.deferredForWork = false;
      this.interrupted = false;
      this.authorized = false;
      this.prepared = false;
      try {
        this.emit('installing');
        await this.ops.launch(this.attempt);
        // A working replacement stops this process. An unchanged process must re-check.
        this.pending = undefined;
        this.next = 0;
        this.forced = false;
        this.emit('idle');
      } catch {
        if (this.interrupted) {
          this.pending = undefined;
          this.forced = false;
        } else if (this.deferredForWork) {
          this.emit('waiting');
        } else {
          this.launchFailures++;
          this.fail('install');
        }
      } finally {
        this.attempt = undefined;
        this.prepared = false;
        if (this.interrupted && this.policy) {
          this.command(this.policy, 'refresh');
        }
      }
      return;
    }
    if (!this.requested && (this.pending || this.settings.mode === 'manual' || this.next > this.ops.now())) return;
    this.requested = false;
    this.running = true;
    const generation = this.generation;
    let error: UpdateReport['error'] = 'query';
    try {
      this.emit('checking');
      const offer = await this.ops.offer();
      if (generation !== this.generation) return;
      this.next = this.ops.now() + 6 * hour;
      this.status.latest = offer.metadata.version;
      if (offer.current) {
        this.failures = 0;
        this.emit('current');
        return;
      }
      if (this.launchSeq !== offer.metadata.releaseSeq || this.forced) {
        this.launchSeq = offer.metadata.releaseSeq;
        this.launchFailures = 0;
      }
      if (!this.forced) {
        if (this.settings.attempted === offer.metadata.releaseSeq) {
          this.emit('failed', 'rollback');
          return;
        }
        if (this.launchFailures >= 3) {
          this.emit('failed', 'install');
          return;
        }
        if ((this.settings.deferUntil || 0) > this.ops.now()) {
          this.next = this.settings.deferUntil!;
          this.emit('deferred');
          return;
        }
        if (this.settings.mode !== 'auto') {
          this.emit('available');
          return;
        }
      }
      this.emit('downloading');
      error = 'download';
      await this.ops.stage(offer);
      if (generation !== this.generation) return;
      if (!this.launchFailures) this.failures = 0;
      this.pending = offer;
      this.emit('waiting');
    } catch (e) {
      if (generation === this.generation)
        this.fail(e instanceof Error && /签名|校验|兼容/.test(e.message) ? 'signature' : error);
    } finally {
      this.running = false;
      if (this.requested || this.pending) void this.tick();
    }
  }
}

export function windowsUpdates(busy: Operations['busy'], report: Operations['report']) {
  const root = process.env.BRIDGE_INSTALL_ROOT;
  if (process.platform !== 'win32' || process.arch !== 'x64' || !root || process.env.BRIDGE_RELEASE_CHANNEL)
    return;
  const installed = JSON.parse(readFileSync(join(root, 'connector-release.json'), 'utf8'));
  const directory = join(process.env.USERPROFILE!, '.codex-anywhere', 'updates');
  const file = join(directory, 'preferences.json');
  let settings: Settings = { mode: 'auto' };
  if (existsSync(file)) {
    try {
      const saved = JSON.parse(readFileSync(file, 'utf8'));
      if (!updateModes.includes(saved.mode)) throw Error();
      settings = saved;
    } catch {
      settings = { mode: 'manual' };
    }
  }
  const updater = new AutomaticUpdate(installed.version, installed.releaseSeq, settings, {
    now: Date.now,
    detail(seq,at){
      try{
        const path=join(root,'..','..','last-install-result.json');
        return installerDetail(JSON.parse(readFileSync(path,'utf8')),seq,at,Date.now());
      }catch{return {};}
    },
    busy,
    report,
    offer: async () => {
      const offer = await readOffer();
      cleanupInstalled(offer);
      return offer;
    },
    stage: stageWindows,
    save(value) {
      mkdirSync(directory, { recursive: true });
      writeFileSync(file + '.tmp', JSON.stringify(value));
      renameSync(file + '.tmp', file);
    },
    launch: (attempt) =>
      new Promise<void>((ok, fail) => {
        const child = spawn(
          join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
          [
            '-NoProfile',
            '-NonInteractive',
            '-WindowStyle',
            'Hidden',
            '-ExecutionPolicy',
            'Bypass',
            '-File',
            join(root, 'scripts/connector-auto-update.ps1'),
            '-Attempt', attempt,
          ],
          {
            windowsHide: true,
            stdio: 'ignore',
            cwd: directory,
          },
        );
        child.once('error', fail);
        child.once('exit', (code) => (code === 0 ? ok() : fail(Error('install'))));
        child.unref();
      }),
  });
  setInterval(() => void updater.tick(), 5000).unref();
  return updater;
}
