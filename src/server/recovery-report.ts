import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import type { AccountDevice } from './account-state.js';

type Binding = Pick<AccountDevice,'id'|'sub'|'revision'>;
const same = (a: Binding, b: Binding) => a.id===b.id && a.sub===b.sub && a.revision===b.revision;
const hash = (value:string) => createHash('sha256').update(value).digest('hex');
const states = ['ok','network','routing','connector','login','model','budget','subscription','desktop','monitor','unknown','web'] as const;
const actions = ['observe','waiting','reconnect','route','switch','refresh','restart','attention','rollback'] as const;
function read(file:string) {try {return JSON.parse(readFileSync(file,'utf8'));}catch{return null;}}
export function publisher(directory:string, authorization:unknown, devices:AccountDevice[]) {
  if(typeof authorization!=='string'||!/^Bearer [a-f0-9]{64}$/.test(authorization))return;
  const binding=read(join(directory,'recovery-publisher-'+hash(authorization.slice(7))+'.json'));
  if(!binding)return;
  return devices.find(d=>d.role==='connector'&&!d.revoked&&same(d,binding));
}
const reportFile=(dir:string,d:Binding)=>join(dir,'recovery-'+hash(JSON.stringify([d.sub,d.id,d.revision]))+'.json');
export function readRecovery(dir:string,device:AccountDevice) {
  if(device.role==='connector'&&!device.revoked)return read(reportFile(dir,device));
  return null;
}
export function saveRecovery(dir:string,d:AccountDevice,input:unknown,now=Math.floor(Date.now()/1000)) {
  const b=input as Record<string,any>|null;
  if(!b || !Number.isSafeInteger(b.observed) || Math.abs(b.observed-now)>180 ||
     !states.includes(b.state) || !actions.includes(b.action) || !['direct','proxied','unverified'].includes(b.route) ||
     !['ready','disconnected','needs_login','waiting_for_desktop','unknown','ipc_unavailable','not_installed','maintenance'].includes(b.connector) ||
     !['completed','running','error','stale','unknown'].includes(b.phase) ||
     ![b.completed,b.healthy].every(v=>v===null || Number.isSafeInteger(v)&&v>0&&v<=now+120))return false;
  const file=reportFile(dir,d);
  const prior=read(file);
  if(prior && (b.observed<=prior.observed || now-prior.receivedAt<5))return true;
  const report={receivedAt:now,observed:b.observed,completed:b.completed,healthy:b.healthy,phase:b.phase,state:b.state,
    action:b.action,route:b.route,connector:b.connector};
  writeFileSync(file+'.tmp',JSON.stringify(report),{mode:0o600});
  renameSync(file+'.tmp',file);
  return true;
}
