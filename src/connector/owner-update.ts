import { createHash, createPublicKey, verify } from "node:crypto";
import {
  readFileSync,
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

export function verifyRelease(
  manifest: Buffer,
  detached: string,
  publicText: string,
) {
  const pub = Buffer.from(publicText.trim().split(/\r?\n/)[1], "base64");
  const lines = detached.trim().split(/\r?\n/);
  const signature = Buffer.from(lines[1] || "", "base64");
  if (
    pub.length !== 42 ||
    signature.length !== 74 ||
    signature.subarray(0, 2).toString() !== "ED" ||
    !pub.subarray(2, 10).equals(signature.subarray(2, 10)) ||
    !lines[2]?.startsWith("trusted comment: ")
  )
    throw Error("更新签名不匹配");
  const key = createPublicKey({
    key: Buffer.concat([
      Buffer.from("302a300506032b6570032100", "hex"),
      pub.subarray(10),
    ]),
    format: "der",
    type: "spki",
  });
  if (
    !verify(
      null,
      createHash("blake2b512").update(manifest).digest(),
      key,
      signature.subarray(10),
    ) ||
    !verify(
      null,
      Buffer.concat([signature.subarray(10), Buffer.from(lines[2].slice(17))]),
      key,
      Buffer.from(lines[3], "base64"),
    )
  )
    throw Error("更新签名无效");
  return JSON.parse(manifest.toString("utf8"));
}

async function update() {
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
  const validVersion=typeof metadata.version==='string' && /^\d[0-9a-z.-]*$/i.test(metadata.version);
  const targetPath=validVersion && /^[a-z0-9][\w.-]*$/i.test(filename)
    && metadata.path==='/downloads/'+target+'/'+metadata.version+'/'+filename
    && filename.endsWith(process.platform==='darwin'?'.dmg':process.platform==='linux'?'.tar.gz':'.exe');
  if (
    metadata.platform !== target ||
    !Number.isSafeInteger(metadata.releaseSeq) || !Number.isSafeInteger(metadata.bytes) || metadata.bytes<=0 ||
    !Number.isInteger(metadata.protocolMin) || !Number.isInteger(metadata.protocolMax) || !/^[a-f0-9]{64}$/.test(metadata.sha256) ||
    metadata.protocolMin > 5 ||
    metadata.protocolMax < 5 ||
    !(portable ? targetPath && metadata.channel===installed.channel : /^\/downloads\/[\w.-]+\/[\w.-]+\.exe$/.test(metadata.path))
  )
    throw Error("更新版本不兼容");
  if(metadata.releaseSeq<=installed.releaseSeq || metadata.version===installed.version){
    console.log("当前已是最新版本");return;
  }
  console.log("可更新至 " + metadata.version);
  if (!process.argv.includes("--install")) return;
  const response = await fetch("https://codex.fribench.cn" + metadata.path, {
    headers: { authorization: "Bearer " + token },
    signal: AbortSignal.timeout(120000),
  });
  if (!response.ok) throw Error("下载失败，请重试");
  const bytes = Buffer.from(await response.arrayBuffer());
  if (
    bytes.length !== metadata.bytes ||
    createHash("sha256").update(bytes).digest("hex") !== metadata.sha256
  )
    throw Error("安装包校验失败");
  if(process.platform!=='win32'){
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
  const download = join(process.env.USERPROFILE!, ".codex-anywhere", "updates");
  mkdirSync(download, { recursive: true });
  const exe = join(download, "connector-" + metadata.version + ".exe");
  writeFileSync(exe, bytes);
  const child = spawn(exe, ["/S", "/D=" + destination], {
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
  console.log("更新已安装");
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
