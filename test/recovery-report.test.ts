import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash, randomBytes } from 'node:crypto';
import { publisher, saveRecovery, readRecovery } from '../src/server/recovery-report.js';
import type { AccountDevice } from '../src/server/account-state.js';
test('device-scoped recovery status survives reconnect; revoked, rebound or other accounts cannot reuse it',()=>{
  const dir=mkdtempSync(join(tmpdir(),'recovery-report-'));
  try{
    const d:AccountDevice={sub:'account1',id:'id',role:'connector',publicKey:'fixture',label:'PC',revision:2,revoked:false};
    const token=randomBytes(32).toString('hex');
    const file=join(dir,'recovery-publisher-'+createHash('sha256').update(token).digest('hex')+'.json');
    writeFileSync(file,JSON.stringify({id:d.id,sub:d.sub,revision:d.revision}));
    const auth='Bearer '+token;
    assert.equal(publisher(dir,auth,[d]),d);
    for(const change of [{revoked:true},{sub:'other'},{revision:3},{role:'client' as const}])assert.equal(publisher(dir,auth,[{...d,...change}]),undefined);
    assert.equal(publisher(dir,'Bearer wrong',[d]),undefined);
    const input={observed:1000,completed:990,healthy:950,phase:'completed',state:'routing',action:'observe',route:'proxied',connector:'ready',extra:'never stored'};
    assert.ok(saveRecovery(dir,d,input,1000));
    assert.equal(readRecovery(dir,d).extra,undefined);
    assert.equal(readRecovery(dir,{...d,sub:'other'}),null);
    assert.equal(readRecovery(dir,{...d,revoked:true}),null);
    assert.equal(saveRecovery(dir,d,{...input,state:'unexpected'},1000),false);
    assert.equal(saveRecovery(dir,d,{...input,observed:2000},1000),false);
    assert.ok(saveRecovery(dir,d,{...input,observed:980},1005));
    assert.equal(readRecovery(dir,d).receivedAt,1000);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
