import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash, generateKeyPairSync, sign, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as flush } from 'node:timers/promises';
import { AutomaticUpdate } from '../src/connector/automatic-update.js';
import { WindowsRollout } from '../src/server/windows-rollout.js';
import type { UpdateMode, UpdateReport } from '../src/shared/update-policy.js';
import { cachedInstaller, removeVerifiedInstaller } from '../src/connector/owner-update.js';

const policy = { paused: false, minimum: 0, channel: 'stable' } as const;
test('remove only the verified installer and check the result on Unicode user paths', () => {
  const dir = mkdtempSync(join(tmpdir(), '用户 目录-'));
  const previous = process.env.USERPROFILE;
  try {
    process.env.USERPROFILE = dir;
    mkdirSync(join(dir, '.codex-anywhere', 'updates'), { recursive:true });
    const metadata = {version:'1.2',bytes:3,sha256:createHash('sha256').update('abc').digest('hex')};
    const path = cachedInstaller('1.2');
    writeFileSync(path,'xyz');
    writeFileSync(cachedInstaller('1.1'),'abc');
    assert.equal(removeVerifiedInstaller(metadata),false);
    assert.ok(existsSync(path));
    writeFileSync(path,'abc');
    assert.equal(removeVerifiedInstaller(metadata),true);
    assert.equal(existsSync(path),false);
    assert.ok(existsSync(cachedInstaller('1.1')));
    assert.equal(removeVerifiedInstaller(metadata),true);
  } finally {
    if(previous===undefined)delete process.env.USERPROFILE;
    else process.env.USERPROFILE=previous;
    rmSync(dir,{recursive:true,force:true});
  }
});
function fixture(mode: UpdateMode = 'auto', attempted = 0) {
  let rejectLaunch: () => void = () => {};
  const state = {
    now: 1,
    busy: false,
    staged: 0,
    checks: 0,
    launches: 0,
    attempt: '',
    fail: false,
    current: false,
    attempted,
    mode,
  };
  const history: UpdateReport[] = [];
  const u = new AutomaticUpdate(
    '1.0',
    10,
    { mode, attempted },
    {
      now: () => state.now,
      busy: () => state.busy,
      save: (value) => {
        state.attempted = value.attempted || 0;
        state.mode = value.mode;
      },
      report: (r) => history.push(r),
      offer: async () => {
        state.checks++;
        if (state.fail) throw Error('签名');
        return {
          metadata: { version: '1.1', releaseSeq: 11, sha256: 'verified' },
          root: '',
          installed: {},
          token: '',
          current: state.current,
        };
      },
      stage: async () => {
        state.staged++;
      },
      launch: (attempt) => {
        state.attempt = attempt;
        state.launches++;
        return new Promise<void>((_, reject) => {
          rejectLaunch = () => reject(Error('cancelled'));
        });
      },
    },
  );
  return { u, state, history, cancel: () => rejectLaunch() };
}
test('notification snooze survives manual checks and later reconnects', async () => {
  const { u, state } = fixture('notify');
  u.command(policy, 'later');
  u.command(policy, 'check');
  await flush();
  assert.equal(u.report.phase, 'deferred');
  u.offline();
  u.command(policy, 'refresh');
  await flush();
  assert.equal(u.report.phase, 'deferred');
  state.now += 86400000;
  await u.tick();
  assert.equal(u.report.phase, 'available');
  assert.equal(state.staged, 0);
});
test('release pause revokes an in-flight installation without poisoning its retry', async () => {
  const { u, state, cancel } = fixture();
  u.command(policy, 'install');
  await flush();
  assert.equal(u.authorize('verified', state.attempt), true);
  u.command({ ...policy, paused: true }, 'refresh');
  assert.equal(u.mayPrepare(state.attempt), false);
  cancel();
  await flush();
  assert.equal(u.report.phase, 'paused');
  assert.equal(state.attempted, 0);
  u.command(policy, 'refresh');
  await flush();
  assert.equal(u.report.phase, 'waiting');
  assert.throws(() => cachedInstaller('1/../../unexpected'), /不兼容/);
});
test('a stable manifest replacement notifies a connected device exactly once', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rollout-push-'));
  const pc = {
    id: 'a',
    role: 'connector' as const,
    label: 'test',
    publicKey: 'key',
    revision: 1,
    sub: 'member',
    revoked: false,
  };
  try {
    const rollout = new WindowsRollout(dir, 'owner', () => [pc], dir);
    let count = 0;
    rollout.online = () => true;
    rollout.deliver = () => {
      count++;
      return true;
    };
    const file = join(dir, 'stable.json');
    writeFileSync(file, JSON.stringify({ version: '1.0', releaseSeq: 10 }));
    rollout.receive(pc, { version: '1.0', seq: 10, phase: 'idle', mode: 'auto' }, true);
    rollout.flush();
    assert.equal(count, 1);
    writeFileSync(file, JSON.stringify({ version: '1.1', releaseSeq: 11 }));
    rollout.flush();
    rollout.flush();
    assert.equal(count, 2);
    await rollout.action('owner', { action: 'pause' });
    await assert.rejects(rollout.action('member', { action: 'install', id: 'a' }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test('stable pushes, reconnects and refreshes share pacing, manual actions and pause stay immediate', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  const dir = mkdtempSync(join(tmpdir(), 'rollout-pacing-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const devices = ['a','b','c','d','e'].map(id => ({
    id, role: 'connector' as const, label: id, publicKey: 'key', revision: 1, sub: 'member', revoked: false,
  }));
  const rollout = new WindowsRollout(dir, 'owner', () => devices, dir);
  const sent: string[] = [];
  rollout.online = () => true;
  rollout.deliver = (d, action) => { sent.push(d.id + '/' + action); return true; };
  const publish = (releaseSeq: number) => {
    writeFileSync(join(dir, 'stable.json'), JSON.stringify({ version: '1.' + releaseSeq, releaseSeq }));
    rollout.flush();
  };
  publish(1);
  const report = {version:'1.1',seq:1,phase:'idle',mode:'auto'};
  for (const pc of devices) rollout.receive(pc, report, true);
  sent.length = 0;
  publish(2);
  assert.equal(rollout.scheduledRate(devices[0], 30_890_646), 576 * 1024);
  assert.equal(rollout.scheduledRate(devices[0], 100 * 1024 * 1024), 100 * 1024 * 1024 / 80);
  assert.equal(rollout.scheduledRate(devices[1], 30_890_646), undefined);
  rollout.receive(devices[0], {...report,phase:'downloading'}, false);
  t.mock.timers.tick(5000);
  rollout.flush();
  assert.deepEqual(sent, ['a/refresh']);
  rollout.receive(devices[0], {...report,phase:'waiting'}, false);
  rollout.flush();
  assert.deepEqual(sent, ['a/refresh','b/refresh']);
  await rollout.action('member', {action:'install',id:'c'});
  assert.equal(rollout.scheduledRate(devices[2], 30_890_646), undefined);
  rollout.receive(devices[3],report,true);
  assert.deepEqual(sent, ['a/refresh','b/refresh','c/install']);
  t.mock.timers.tick(60_000);
  rollout.flush();
  assert.deepEqual(sent, ['a/refresh','b/refresh','c/install','d/refresh']);
  rollout.receive(devices[3], {...report,phase:'downloading'}, false);
  t.mock.timers.tick(60_000);
  rollout.flush();
  rollout.receive(devices[4], {...report,phase:'downloading'}, false);
  await rollout.action('owner', {action:'refresh'});
  t.mock.timers.tick(60_000);
  rollout.flush();
  assert.deepEqual(sent, ['a/refresh','b/refresh','c/install','d/refresh','e/refresh']);
  for (const device of devices.slice(3)) rollout.receive(device, {...report,phase:'waiting'}, false);
  sent.length = 0;
  publish(3);
  assert.deepEqual(sent,['a/refresh']);
  await rollout.action('owner', {action:'pause'});
  assert.equal(sent.length, 6);
  t.mock.timers.tick(60_000);
  rollout.flush();
  assert.equal(sent.length, 6);
  for (const pc of devices) rollout.receive(pc, {...report, phase:'paused'}, false);
  sent.length = 0;
  await rollout.action('owner', {action:'resume'});
  assert.deepEqual(sent, ['a/refresh']);
  rollout.receive(devices[0], {...report, phase:'downloading'}, true);
  assert.deepEqual(sent, ['a/refresh', 'a/refresh']);
  rollout.receive(devices[1], {...report, phase:'downloading'}, true);
  assert.equal(sent.length, 2);
  rollout.receive(devices[0], {...report,phase:'waiting'}, false);
  rollout.flush();
  assert.equal(sent.at(-1), 'b/refresh');
});
test('idle window restarts during transfers and checks again before authorizing the installer', async () => {
  const { u, state } = fixture();
  u.command(policy, 'refresh');
  await flush();
  assert.equal(state.staged, 1);
  state.busy = true;
  state.now = 180001;
  await u.tick();
  state.busy = false;
  state.now += 179999;
  await u.tick();
  assert.equal(state.launches, 0);
  state.now++;
  void u.tick();
  assert.equal(state.launches, 1);
  assert.equal(state.attempted, 0);
  assert.equal(u.authorize('other', state.attempt), false);
  assert.equal(u.authorize('verified', state.attempt), true);
  assert.equal(u.authorize('verified', state.attempt), false);
  assert.throws(() => u.confirmStop(state.attempt));
  assert.equal(u.mayPrepare(state.attempt), true);
  assert.equal(state.attempted, 0);
  u.confirmStop(state.attempt);
  assert.equal(state.attempted, 11);
});
test('a stopped or interrupted helper does not falsely block an upgrade, and retries are bounded', async () => {
  const { u, state, cancel } = fixture();
  state.now += 180001;
  u.command(policy, 'refresh');
  for (let n = 1; n <= 3; n++) {
    await flush();
    assert.equal(state.launches, n);
    assert.equal(u.authorize('verified', state.attempt), true);
    assert.equal(u.mayPrepare(state.attempt), true);
    cancel();
    await flush();
    assert.equal(state.attempted, 0);
    state.now += 60000 * 2 ** (n-1);
    await u.tick();
  }
  await flush();
  assert.equal(state.launches, 3);
  assert.equal(u.report.error, 'install');
  u.command(policy, 'install');
  await flush();
  assert.equal(state.launches, 4);
  assert.equal(u.authorize('verified', state.attempt), true);
  assert.equal(u.mayPrepare(state.attempt), true);
  u.offline();
  assert.throws(() => u.confirmStop(state.attempt));
  assert.equal(state.attempted, 0);
});
test('manual and notify never auto-install, explicit install still drains tasks', async () => {
  const { u, state } = fixture('manual');
  u.command(policy, 'refresh');
  await flush();
  assert.equal(state.checks, 0);
  u.command(policy, 'check');
  await flush();
  assert.equal(u.report.phase, 'available');
  u.command(policy, 'notify');
  await flush();
  assert.equal(state.mode, 'notify');
  state.now += 21600000;
  await u.tick();
  assert.equal(state.checks, 3);
  assert.equal(state.staged, 0);
  state.busy = true;
  u.command(policy, 'install');
  await flush();
  assert.equal(state.launches, 0);
  state.busy = false;
  void u.tick();
  assert.equal(state.launches, 1);
});
test('pause, defer, reconnect, rollback and stale checks cannot silently launch a package', async () => {
  const { u, state } = fixture();
  u.command(policy, 'refresh');
  u.command({ ...policy, paused: true }, 'refresh');
  await flush();
  assert.equal(state.staged, 0);
  u.command(policy, 'refresh');
  await flush();
  u.command(policy, 'later');
  state.now += 21600000;
  await u.tick();
  assert.equal(state.launches, 0);
  u.offline();
  state.now += 86400000;
  await u.tick();
  assert.equal(state.launches, 0);
  u.command({ ...policy, minimum: 11 }, 'refresh');
  await flush();
  assert.equal(u.belowMinimum, true);
  assert.equal(state.launches, 1);
  const recovery = fixture('auto', 11);
  recovery.u.command(policy, 'refresh');
  await flush();
  assert.equal(recovery.u.report.error, 'rollback');
  assert.equal(recovery.state.staged, 0);
});
test('signature failures back off and successful checks resume at six hours', async () => {
  const { u, state } = fixture();
  state.fail = true;
  u.command(policy, 'refresh');
  await flush();
  assert.equal(u.report.error, 'signature');
  state.fail = false;
  state.current = true;
  state.now += 59999;
  await u.tick();
  assert.equal(state.checks, 1);
  state.now++;
  await u.tick();
  assert.equal(u.report.phase, 'current');
  state.now += 21599999;
  await u.tick();
  assert.equal(state.checks, 2);
  state.now++;
  await u.tick();
  assert.equal(state.checks, 3);
});
test('signed candidate goes to owner before stable promotion and changed bytes cannot be promoted', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'anywhere-rollout-'));
  try {
    const key = generateKeyPairSync('ed25519'),
      id = randomBytes(8);
    const pub = key.publicKey.export({ type: 'spki', format: 'der' }).subarray(-32);
    writeFileSync(
      join(dir, 'release.pub'),
      'fixture\n' + Buffer.concat([Buffer.from('Ed'), id, pub]).toString('base64'),
    );
    const binary = Buffer.from('installer');
    mkdirSync(join(dir, '1.1'));
    const file = join(dir, '1.1', 'Fribench-Codex-Connector-x64.exe');
    writeFileSync(file, binary);
    const meta = {
      version: '1.1',
      releaseSeq: 11,
      platform: 'win32-x64',
      bytes: binary.length,
      sha256: createHash('sha256').update(binary).digest('hex'),
      path: '/downloads/1.1/Fribench-Codex-Connector-x64.exe',
      protocolMin: 5,
      protocolMax: 5,
    };
    const raw = Buffer.from(JSON.stringify(meta));
    const sig = sign(null, createHash('blake2b512').update(raw).digest(), key.privateKey);
    const signature = [
      'fixture',
      Buffer.concat([Buffer.from('ED'), id, sig]).toString('base64'),
      'trusted comment: test',
      sign(null, Buffer.concat([sig, Buffer.from('test')]), key.privateKey).toString('base64'),
    ].join('\n');
    writeFileSync(
      join(dir, 'candidate.json'),
      JSON.stringify({ ...meta, manifest: raw.toString('base64'), signature }),
    );
    writeFileSync(join(dir, 'stable.json'), JSON.stringify({ version: '1.0', releaseSeq: 10 }));
    const load = () => new WindowsRollout(dir, 'owner', () => [], dir);
    const r = load();
    await assert.rejects(r.action('member', { action: 'pilot', seq: 11 }));
    await assert.rejects(r.action('owner', { action: 'pilot', seq: 12 }));
    await r.action('owner', { action: 'pilot', seq: 11 });
    assert.equal(load().offer('owner')?.version, '1.1');
    assert.equal(r.offer('member')?.version, '1.0');
    await assert.rejects(r.action('owner', { action: 'minimum', seq: 11 }));
    writeFileSync(file, 'bad files');
    await assert.rejects(r.action('owner', { action: 'promote', seq: 11 }));
    writeFileSync(file, binary);
    await r.action('owner', { action: 'promote', seq: 11 });
    assert.equal(load().offer('member')?.version, '1.1');
    await r.action('owner', { action: 'pause' });
    assert.ok(load().paused);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});


test('late automatic requests cannot drain a runtime after helper exit or during its replacement', async () => {
  const { u, state, cancel } = fixture();
  u.command(policy, 'install');
  await flush();
  const stale = state.attempt;
  assert.ok(stale);
  assert.ok(u.authorize('verified', stale));
  assert.ok(u.mayPrepare(stale));
  cancel();
  await flush();
  assert.equal(u.preparing, false);
  assert.equal(u.mayPrepare(stale), false);
  assert.throws(() => u.confirmStop(stale));
  u.command(policy, 'install');
  await flush();
  assert.notEqual(state.attempt, stale);
  assert.equal(u.authorize('verified', stale), false);
  assert.ok(u.authorize('verified', state.attempt));
  assert.equal(u.mayPrepare(stale), false);
  assert.ok(u.mayPrepare(state.attempt));
  assert.throws(() => u.confirmStop(stale));
  assert.equal(state.attempted, 0);
  u.confirmStop(state.attempt);
  assert.equal(state.attempted, 11);
});

test('work at grant, drain or stop postpones installation without exhausting launch retries', async () => {
  const { u, state, cancel } = fixture();
  state.now += 180000;
  u.command(policy, 'refresh');
  await flush();
  for (const stage of ['grant', 'prepare', 'stop', 'activity']) {
    state.busy = stage === 'grant';
    assert.equal(u.authorize('verified', state.attempt), stage !== 'grant');
    if (stage !== 'grant') {
      state.busy = stage === 'prepare';
      assert.equal(u.mayPrepare(state.attempt), stage !== 'prepare');
      if (stage === 'stop') state.busy = true;
      if (stage === 'activity') u.activity();
      if (stage !== 'prepare') assert.throws(() => u.confirmStop(state.attempt));
    }
    state.busy = false;
    cancel();
    await flush();
    assert.equal(state.attempted, 0);
    assert.equal(u.report.phase, 'waiting');
    state.now += 179999;
    await u.tick();
    state.now++;
    void u.tick();
  }
  assert.equal(state.launches, 5);
  assert.equal(state.staged, 1);
  assert.ok(u.authorize('verified', state.attempt));
  assert.ok(u.mayPrepare(state.attempt));
  u.confirmStop(state.attempt);
  assert.equal(state.attempted, 11);
});
