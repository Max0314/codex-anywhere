import assert from 'node:assert/strict';
import test from 'node:test';
import { hiddenInternalContext } from '../web/src/internal-context';
import { availableQuota, quotaCacheKey, quotaWindows, quotaRefreshDelay, readQuotaWindows } from '../web/src/account-quota';
import { ownerAuthorizationCloseCode } from '../src/server/owner-access';
import { OwnerAccess } from '../src/server/owner-access';
import { DeviceRegistry } from '../src/server/device-registry';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

test('transient identity failures keep a retryable socket code while logout and revocation remain distinct', () => {
  assert.equal(ownerAuthorizationCloseCode(new Error('identity_timeout')), 1013);
  assert.equal(ownerAuthorizationCloseCode({status:503,message:'identity_unavailable'}), 1013);
  assert.equal(ownerAuthorizationCloseCode({status:401,message:'login_required'}), 4401);
  assert.equal(ownerAuthorizationCloseCode({status:403,message:'device_revoked'}), 4403);
  assert.equal(ownerAuthorizationCloseCode({status:403,message:'device_proof_invalid'}), 4407);
});

test('only standalone internal goal payloads without attachments are hidden', () => {
  const text = '<codex_internal_context source="goal">private execution rules</codex_internal_context>';
  assert.equal(hiddenInternalContext({kind:'user',text}), true);
  assert.equal(hiddenInternalContext({kind:'assistant',text}), false);
  assert.equal(hiddenInternalContext({kind:'user',text:'Example:\n'+text}), false);
  assert.equal(hiddenInternalContext({kind:'user',text:'```xml\n'+text+'\n```'}), false);
  assert.equal(hiddenInternalContext({kind:'user',text,visualization:{path:'/example'} as any}), false);
});

test('quota keeps real windows, ignores absent numbers and prefers the multi-bucket response', () => {
  const value = quotaWindows({rateLimits:{primary:{usedPercent:99,windowDurationMins:300}}, rateLimitsByLimitId:{codex:{primary:{usedPercent:18,windowDurationMins:10080,resetsAt:1796201275},secondary:null}}});
  assert.deepEqual(value,[{limitId:'codex',label:'Codex · 本周',remaining:82,resetsAt:1796201275}]);
  assert.deepEqual(quotaWindows({rateLimits:{primary:{windowDurationMins:300}}}),[]);
  assert.deepEqual(quotaWindows(null),[]);
});

test('an interrupted identity response rejects and the next check can recover', async () => {
  const saved = { ...process.env };
  const directory = mkdtempSync(join(tmpdir(), 'owner-response-'));
  let interrupt = true;
  const ownerSub = '11111111-1111-4111-8111-111111111111';
  const provider = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    if(interrupt){ response.flushHeaders(); setTimeout(() => response.destroy(), 10); }
    else response.end(JSON.stringify({authenticated:true,sub:ownerSub}));
  });
  await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve));
  Object.assign(process.env, { PUBLIC_ORIGIN:'https://test.invalid', OWNER_SUB:ownerSub, IDENTITY_BASE_URL:'http://127.0.0.1:'+(provider.address() as any).port, FRIBENCH_CLIENT_SECRET:'a'.repeat(48), SESSION_BINDING_KEY:'b'.repeat(48) });
  try {
    const access = new OwnerAccess(new DeviceRegistry(join(directory,'devices.json')));
    const request = {headers:{cookie:'__Host-fribench_codex_anywhere=valid'}} as any;
    await assert.rejects(access.guard(request), /identity_/);
    interrupt = false;
    assert.ok((await access.guard(request)).key);
  } finally {
    process.env = saved;
    await new Promise<void>(resolve => provider.close(() => resolve()));
    rmSync(directory,{recursive:true,force:true});
  }
});
test('quota cache separates accounts and PCs and hides expired windows', () => {
  assert.notEqual(quotaCacheKey('owner', 'pc1'), quotaCacheKey('owner', 'pc2'));
  assert.notEqual(quotaCacheKey('owner', 'pc1'), quotaCacheKey('friend', 'pc1'));
  const updatedAt = 1_800_000_000_000;
  const snapshot = { updatedAt, windows: [
    { limitId: 'codex', label: '5 hours', remaining: 75, resetsAt: updatedAt / 1000 + 5 },
    { limitId: 'codex', label: 'weekly', remaining: 50, resetsAt: null },
  ] };
  assert.equal(availableQuota(snapshot, updatedAt + 1000).length, 2);
  assert.deepEqual(availableQuota(snapshot, updatedAt + 5000), snapshot.windows.slice(1));
  assert.deepEqual(availableQuota(snapshot, updatedAt + 86_400_000), []);
});

test('quota reset retries are bounded and only valid matching windows substitute for missing data', () => {
  const now = 1_800_000_000_000;
  const primary = { usedPercent: 20, windowDurationMins: 300, resetsAt: now / 1000 + 4 };
  const expired = { ...primary, usedPercent: 100, resetsAt: now / 1000 };
  const other = { primary: { ...primary, usedPercent: 40 } };
  for (const codex of [null, {}, {primary:expired}, {primary:{usedPercent:30}}]) {
    const windows = quotaWindows({ rateLimitsByLimitId:{codex,other}, rateLimits:{primary} }, now);
    assert.deepEqual(windows.map(w => [w.limitId, w.remaining]), [['codex',80],['other',60]]);
    assert.equal(quotaRefreshDelay(windows, 0, now), 4250);
    assert.equal(quotaRefreshDelay(windows, 1, now), 3000);
  }
  assert.deepEqual(quotaWindows({rateLimits:{primary:expired}}, now), []);
  const partial = readQuotaWindows({rateLimits:{primary:expired,secondary:primary}}, now);
  assert.equal(partial.windows.length, 1);
  assert.equal(partial.incomplete, true);
  assert.equal(quotaWindows({rateLimitsByLimitId:{codex:null},rateLimits:{limitId:'other',primary}}, now)[0].limitId,'other');
  assert.deepEqual([0,1,2,3,40].map(n => quotaRefreshDelay([], n, now)), [60000,3000,12000,60000,60000]);
});

test('quota matches durations across slots, never substitutes a week for an expired five-hour window', () => {
  const now = 10000;
  const short = {windowDurationMins:300, usedPercent:99, resetsAt:30};
  const weekly = {windowDurationMins:10080, usedPercent:5, resetsAt:600};
  const rateLimitsByLimitId = {codex:{primary:{...short, resetsAt:10},secondary:weekly}};
  const partial = readQuotaWindows({rateLimitsByLimitId,rateLimits:{primary:{...weekly,usedPercent:99}}}, now);
  assert.deepEqual(partial.windows.map(w => w.remaining), [95]);
  assert.equal(partial.incomplete, true);
  const restored = readQuotaWindows({rateLimitsByLimitId,rateLimits:{primary:weekly,secondary:short}}, now);
  assert.deepEqual(restored.windows.map(w => w.remaining), [1,95]);
  assert.equal(restored.incomplete, false);
  for (const primary of [null,undefined]) {
    const response = {rateLimits:{primary,secondary:weekly}};
    assert.equal(readQuotaWindows(response, now, restored.durations).incomplete, true);
    assert.equal(readQuotaWindows(response, now).incomplete, false);
  }
});
