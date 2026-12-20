import { createHash } from "node:crypto";
import {
  readFileSync, renameSync, lstatSync,
  writeFileSync,
  mkdirSync,
  openSync,
  closeSync,
  unlinkSync,
  existsSync,
} from "node:fs";
import { dirname, resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { ownerCommand } from "./owner-control.js";
import { engineConfigDirectory } from './engine-adapter.js';
import { tmpdir } from 'node:os';
import { mkdtempSync,copyFileSync,rmSync } from 'node:fs';

import {verifyRelease} from '../shared/release-signature.js';
import { releaseVersion } from '../shared/update-policy.js';
export {verifyRelease};

export async function readOffer() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
  const installed = JSON.parse(
    readFileSync(join(root, "connector-release.json"), "utf8"),
  );
  const { release, token } = await ownerCommand("release");
  const metadata = verifyRelease(
    Buffer.from(release.manifest, "base64"),
    release.signature,
    readFileSync(join(root, "release.pub"), "utf8"),
  );
  const target=process.platform+'-'+process.arch;
  const portable=process.platform!=='win32' || !!installed.channel;
  const filename=String(metadata.path || '').split('/').pop() || '';
  const validVersion=releaseVersion(metadata.version);
  const targetPath=validVersion && /^[a-z0-9][\w.-]*$/i.test(filename)
    && metadata.path==='/downloads/'+target+'/'+metadata.version+'/'+filename
    && filename.endsWith(process.platform==='darwin'?'.dmg':process.platform==='linux'?'.tar.gz':'.exe');
  if (
    metadata.platform !== target ||
    !validVersion || !Number.isSafeInteger(metadata.releaseSeq) || !Number.isSafeInteger(metadata.bytes) || metadata.bytes<=0 ||
    !Number.isInteger(metadata.protocolMin) || !Number.isInteger(metadata.protocolMax) || !/^[a-f0-9]{64}$/.test(metadata.sha256) ||
    metadata.protocolMin > 5 ||
    metadata.protocolMax < 5 ||
    !(portable ? targetPath && metadata.channel===installed.channel :
      metadata.path==='/downloads/'+metadata.version+'/'+filename && /^[\w.-]+\.exe$/i.test(filename))
  )
    throw Error("更新版本不兼容");
  if(metadata.releaseSeq<=installed.releaseSeq || metadata.version===installed.version){
    return {installed,metadata,token,root,current:true};
  }
  return {installed,metadata,token,root,current:false};
}

export function cachedInstaller(version:string) {
  if(!releaseVersion(version))throw Error('更新版本不兼容');
  return join(process.env.USERPROFILE!, ".codex-anywhere", "updates", "connector-" + version + ".exe");
}

export async function fetchInstaller({metadata,token}: Awaited<ReturnType<typeof readOffer>>) {
  if(metadata.bytes>256*1024*1024) throw Error('安装包过大');
  const response = await fetch("https://codex.fribench.cn" + metadata.path, {
    redirect:'error',
    headers: { authorization: "Bearer " + token },
    signal: AbortSignal.timeout(120000),
  });
  if (!response.ok) throw Error("下载失败，请重试");
  if(!response.body) throw Error('下载失败');
  const chunks:Uint8Array[]=[];
  let length=0;
  for await(const chunk of response.body as unknown as AsyncIterable<Uint8Array>){
    length+=chunk.byteLength;
    if(length>metadata.bytes) throw Error('安装包大小错误');
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  if (
    bytes.length !== metadata.bytes ||
    createHash("sha256").update(bytes).digest("hex") !== metadata.sha256
  )
    throw Error("安装包校验失败");
  return bytes;
}

export async function stageWindows(offer:Awaited<ReturnType<typeof readOffer>>) {
  const exe=cachedInstaller(offer.metadata.version);
  mkdirSync(dirname(exe),{recursive:true});
  if(!validCache(offer.metadata)) {
    const bytes=await fetchInstaller(offer);
    const temp=exe+'.'+process.pid+'.tmp';
    try {
      writeFileSync(temp,bytes,{flag:'wx'});
      renameSync(temp,exe);
    } finally {rmSync(temp,{force:true});}
  }
}
function validCache(metadata:Awaited<ReturnType<typeof readOffer>>['metadata']){
  const exe=cachedInstaller(metadata.version);
  try {
    const stat=lstatSync(exe);
    return stat.isFile() && stat.size===metadata.bytes && stat.size<=256*1024*1024 &&
      createHash("sha256").update(readFileSync(exe)).digest("hex")===metadata.sha256;
  } catch {return false;}
}

// Windows may keep the installer mapped briefly. Only unlink this exact
// package after verification and check that the directory entry disappeared.
export function removeVerifiedInstaller(metadata:Awaited<ReturnType<typeof readOffer>>['metadata']){
  const file=cachedInstaller(metadata.version);
  if(!existsSync(file))return true;
  if(!validCache(metadata))return false;
  try { unlinkSync(file); } catch { /* check again below */ }
  return !existsSync(file);
}

async function update() {
  const offer=await readOffer();
  const {metadata,root,current}=offer;
  if(current){console.log("当前已是最新版本");return;}
  console.log("可更新至 " + metadata.version);
  if (!process.argv.includes("--install")) return;
  if(process.platform!=='win32'){
    const bytes=await fetchInstaller(offer);
    const filename=String(metadata.path).split('/').pop()!;
    const temporary=mkdtempSync(join(tmpdir(),'fribench-update-'));
    try {
    const asset=join(temporary,filename),helper=join(temporary,'apply.mjs');
    writeFileSync(asset,bytes,{mode:0o600});
    copyFileSync(join(root,'scripts','posix-update.mjs'),helper);
    const code=await new Promise<number|null>((ok,fail)=>{
      const child=spawn(process.execPath,[helper,asset,metadata.version,root],{stdio:'inherit'});
      child.once('error',fail);child.once('exit',ok);
    });
    if(code!==0)throw Error('更新未完成，请检查当前安装版本。');
    } finally {rmSync(temporary,{recursive:true,force:true});}
    return;
  }
  const destination = join(
    process.env.LOCALAPPDATA!,
    "Fribench",
    "CodexConnector",
    "versions",
    metadata.version,
  );
  const automated=process.argv.includes('--staged');
  if(!automated) await stageWindows(offer);
  const exe=cachedInstaller(metadata.version);
  if(!validCache(metadata)) throw Error('安装包校验失败');
  const env = { ...process.env };
  delete env.FRIBENCH_UPDATE_ATTEMPT;
  if (automated) {
    const attempt = process.argv[process.argv.indexOf('--staged') + 1];
    if (!attempt || !(await ownerCommand('authorize-install ' + metadata.sha256 + ' ' + attempt)).ready)
      throw Error('更新已推迟');
    env.FRIBENCH_UPDATE_ATTEMPT = attempt;
  }
  const child = spawn(exe, ["/S", "/D=" + destination], {
    env,
    windowsHide: true,
    stdio: "ignore",
  });
  const code = await new Promise<number | null>((resolveExit, reject) => {
    child.once("error", reject);
    child.once("exit", resolveExit);
  });
  if (code !== 0) throw Error("更新未完成。请在当前任务和文件传输结束后重试。");
  const status = await ownerCommand("status");
  if (status.version !== metadata.version) throw Error("新版尚未启动，请重新检查版本。");
  // A scanner may still be releasing the executable. Cleanup must not
  // turn a confirmed installation into a failed update.
  if(!removeVerifiedInstaller(metadata))console.warn('安装完成，缓存将在稍后清理。');
  console.log("更新已安装");
}

export function cleanupInstalled(offer:Awaited<ReturnType<typeof readOffer>>){
  const {installed,metadata}=offer;
  if(!offer.current || process.platform!=='win32'||installed.version!==metadata.version||
    installed.releaseSeq!==metadata.releaseSeq||installed.sourceSha!==metadata.sourceSha)return;
  const file=cachedInstaller(metadata.version);
  if(!existsSync(file))return;
  // The previous updater can still be waiting for the supervisor's health check.
  let retries=3;
  const attempt=()=>{
    if(!existsSync(file))return;
    if(!existsSync(join(dirname(file),'update.lock')) && removeVerifiedInstaller(metadata))return;
    if(retries-->0)setTimeout(attempt,30000).unref();
    else console.warn('安装包缓存未清理，文件已变更或被占用。');
  };
  setTimeout(attempt,15000).unref();
}
export async function exclusiveUpdate() {
  const directory = process.platform==='win32' ? join(process.env.USERPROFILE!,'.codex-anywhere','updates') : join(engineConfigDirectory(),'updates');
  mkdirSync(directory, { recursive: true });
  const lock = join(directory, "update.lock");
  if (existsSync(lock)) {
    const pid = Number(readFileSync(lock, "utf8"));
    let alive = false;
    try {
      process.kill(pid, 0);
      alive = true;
    } catch {
      /* An interrupted updater no longer owns its lock. */
    }
    if (alive) throw Error("另一更新任务正在进行");
    unlinkSync(lock);
  }
  const fd = openSync(lock, "wx", 0o600);
  writeFileSync(fd, String(process.pid));
  closeSync(fd);
  try {
    await update();
  } finally {
    unlinkSync(lock);
  }
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(dirname(fileURLToPath(import.meta.url)),'../connector/owner-update.js')
)
  void exclusiveUpdate().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
