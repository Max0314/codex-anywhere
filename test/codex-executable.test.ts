import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { resolveCodexExecutable, startCodexExecutable, windowsCodexSource } from '../src/connector/codex-executable.js';

test('Windows Codex Desktop paths are rediscovered after a version directory is replaced', async (t) => {
  const localAppData = await mkdtemp(join(tmpdir(), 'codex-anywhere-bin-'));
  t.after(() => rm(localAppData, { recursive: true, force: true }));
  const root = join(localAppData, 'OpenAI', 'Codex', 'bin');
  const previous = join(root, '0123456789abcdef', 'codex.exe');
  const current = join(root, '0123456789ABCDE0', 'codex.exe');
  await mkdir(join(root, '0123456789abcdef'), { recursive: true });
  await mkdir(join(root, '0123456789ABCDE0'), { recursive: true });
  await writeFile(previous, 'previous');
  await writeFile(current, 'current');
  await utimes(previous, new Date(1_000), new Date(1_000));
  await utimes(current, new Date(2_000), new Date(2_000));

  assert.equal(await resolveCodexExecutable(previous, { platform: 'win32', localAppData }), current);
  await rm(join(root, '0123456789abcdef'), { recursive: true, force: true });
  assert.equal(await resolveCodexExecutable(previous, { platform: 'win32', localAppData }), current);
});

test('custom executable commands remain under operator control', async () => {
  assert.equal(await resolveCodexExecutable('codex-custom', {
    platform: 'win32', localAppData: 'C:\\unused',
  }), 'codex-custom');
  assert.equal(await resolveCodexExecutable('/opt/codex/bin/codex', {
    platform: 'linux', localAppData: '',
  }), '/opt/codex/bin/codex');
});

test('a removed Desktop package resolves to the newly registered version', async () => {
  const old = 'C:\\WindowsApps\\OpenAI.Codex_1.0.0.0_x64__2p2nqsd0c76g0\\app\\resources\\codex.exe';
  const current = old.replace('1.0.0.0', '2.0.0.0');
  assert.equal(await resolveCodexExecutable(old, { platform:'win32', rediscover:async () => current }), current);
});

test('Windows automatic startup retries a blocked Store binary with the current managed CLI only', async t => {
  const localAppData = await mkdtemp(join(tmpdir(), 'codex-store-'));
  t.after(() => rm(localAppData, { recursive: true, force: true }));
  const root = join(localAppData, 'OpenAI', 'Codex', 'bin');
  const store = 'C:\\WindowsApps\\OpenAI.Codex_1.0.0.0_x64__2p2nqsd0c76g0\\app\\resources\\codex.exe';
  const managed = join(root, '0123456789ABCDE0', 'codex.exe');
  const options = { platform: 'win32' as const, localAppData, rediscover: async () => store };
  await mkdir(join(root, '1111222233334444'), { recursive: true });
  await mkdir(join(root, '0123456789ABCDE0'));
  await writeFile(managed, '');
  for (const code of ['EPERM', 'EACCES', 'ENOENT']) {
    const calls: string[] = [], logs: string[] = [];
    const start = async (bin: string) => {
      calls.push(bin);
      if (bin === store) throw Object.assign(Error('private failure'), {code, syscall: 'spawn ' + store});
    };
    const result = await startCodexExecutable(store, start, 'automatic', options, message => logs.push(message));
    assert.equal(result, managed);
    assert.deepEqual(calls, [store, managed]);
    assert.match(logs.join(' '), new RegExp('source=store code=' + code + ' fallback=managed'));
    assert.doesNotMatch(logs.join(' '), /private|WindowsApps|codex\.exe/);
    await startCodexExecutable(result, start, 'automatic', options);
    assert.deepEqual(calls, [store, managed, managed]);
  }
  for (const source of ['explicit', 'automatic'] as const) {
    let attempts = 0;
    await assert.rejects(startCodexExecutable(store, async () => {
      attempts++;
      throw Object.assign(Error('denied'), {code:'EPERM', syscall:source === 'explicit' ? 'spawn' : 'read'});
    }, source, options), /denied/);
    assert.equal(attempts, 1);
  }
  const attempts: string[] = [];
  const blocked = async (bin: string) => {
    attempts.push(bin);
    throw Object.assign(Error('blocked'), {code:'EACCES', syscall:'spawn'});
  };
  await assert.rejects(startCodexExecutable(managed, blocked, 'automatic', options), /blocked/);
  assert.deepEqual(attempts, [managed, store]);
  await rm(managed);
  attempts.length = 0;
  await assert.rejects(startCodexExecutable(store, blocked, 'automatic', options), /blocked/);
  assert.deepEqual(attempts, [store]);
});

test('only Desktop managed tool pins follow moved releases, and only after launch fails', async t => {
  const local = await mkdtemp(join(tmpdir(), 'codex-managed-'));
  t.after(() => rm(local, { recursive: true, force: true }));
  const root = join(local, 'OpenAI', 'Codex', 'bin');
  const pin = join(root, '6345be12207e4cb0', 'codex.exe');
  const next = join(root, 'aabbccdd11223344', 'codex.exe');
  const partial = join(root, '.staging-xyz', 'codex.exe');
  const backup = join(root, 'backup', 'codex.exe');
  for (const bin of [next, partial, backup]) {
    await mkdir(join(bin, '..'), { recursive: true });
    await writeFile(bin, '');
  }
  await utimes(next, new Date(1000), new Date(1000));
  const options = { platform:'win32' as const, localAppData:local, rediscover:async () => '' };
  assert.equal(await resolveCodexExecutable('codex', options), next);
  const custom = join(root, 'mine', 'codex.exe');
  assert.equal(await resolveCodexExecutable(custom, options), custom);
  assert.equal(windowsCodexSource(pin, '', local), 'explicit');
  for (const path of [join(root, 'mine', 'codex.exe'), join(root + '-other', 'codex.exe'), join(root, 'codex.cmd')])
    assert.equal(windowsCodexSource(undefined, path, local), 'explicit');
  const source = windowsCodexSource(undefined, pin, local);
  assert.equal(source, 'managed');
  const seen: string[] = [];
  assert.equal(await startCodexExecutable(pin, async path => { seen.push(path); }, source, options), pin);
  assert.equal(await startCodexExecutable(pin, async path => {
    seen.push(path);
    if (path === pin) throw Object.assign(Error('removed'), { code:'ENOENT', syscall:'spawn' });
  }, source, options), next);
  assert.deepEqual(seen, [pin, pin, next]);
});
