import { spawnSync } from "node:child_process";
import { basename, dirname, join, resolve } from "node:path";
import { homedir, tmpdir, userInfo } from "node:os";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
const [asset, version, installed] = process.argv.slice(2);
function run(tool, args, optional = false) {
  const r = spawnSync(tool, args, { encoding: "utf8", timeout: 120000 });
  if (!optional && (r.error || r.status !== 0))
    throw Error((r.stderr || r.error?.message || tool + " failed").trim());
  return r;
}
function team(bundle) {
  const text = run("/usr/bin/codesign", ["-dv", "--verbose=4", bundle]).stderr;
  const id = /^TeamIdentifier=([A-Z0-9]{10})$/m.exec(text)?.[1];
  if (!id) throw Error("应用缺少可验证的开发者身份");
  return id;
}
async function apply() {
  const work = mkdtempSync(join(tmpdir(), "fribench-install-"));
  if (process.platform === "linux") {
    try {
      run("tar", ["-xzf", asset, "-C", work]);
      run("/bin/sh", [join(work, "fribench-connector", "install.sh")]);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
    return;
  }
  const app = resolve(installed, "../../..");
  if (
    process.platform !== "darwin" ||
    app !== join(homedir(), "Applications", "Fribench Connector.app")
  )
    throw Error("安装位置不受支持");
  const mount = join(work, "volume"),
    domain = "gui/" + userInfo().uid,
    label = "cn.fribench.connector";
  const plist = join(homedir(), "Library", "LaunchAgents", label + ".plist");
  mkdirSync(mount);
  const staging = mkdtempSync(join(dirname(app), ".fribench-update-"));
  const previous = join(staging, "previous.app"),
    incoming = join(staging, basename(app));
  const pending = join(homedir(), "Library/Application Support/Fribench/Connector/pending-update");
  const marker = pending + "." + process.pid;
  let mounted = false,
    switched = false,
    stopped = false,
    keepBackup = false;
  try {
    run("/usr/sbin/spctl", [
      "-a",
      "-t",
      "open",
      "--context",
      "context:primary-signature",
      asset,
    ]);
    run("/usr/bin/hdiutil", [
      "attach",
      "-readonly",
      "-nobrowse",
      "-mountpoint",
      mount,
      asset,
    ]);
    mounted = true;
    const bundle = join(mount, basename(app));
    run("/usr/bin/codesign", ["--verify", "--deep", "--strict", bundle]);
    if (team(app) !== team(bundle))
      throw Error("更新的开发者身份与当前安装不同");
    run("/usr/bin/ditto", [bundle, incoming]);
    const candidate = JSON.parse(
      readFileSync(
        join(incoming, "Contents/Resources/connector/connector-release.json"),
        "utf8",
      ),
    );
    if (
      candidate.version !== version ||
      candidate.platform !== "darwin-" + process.arch
    )
      throw Error("安装包版本不匹配");
    run(process.execPath, [
      join(installed, "build/connector/owner-maintenance.js"),
    ]);
    stopped = true;
    try {
      writeFileSync(marker, process.pid + "\n" + staging + "\n", { mode: 0o600, flag: "wx", flush: true });
      renameSync(marker, pending);
    } catch (error) { throw new Error("无法保存更新恢复记录", { cause: error }); }
    run("/bin/launchctl", ["bootout", domain + "/" + label], true);
    renameSync(app, previous);
    switched = true;
    renameSync(incoming, app);
    run("/bin/launchctl", ["bootstrap", domain, plist]);
    for (let n = 0; n < 30; n++) {
      const res = run(
        join(installed, "runtime/node"),
        [join(installed, "build/connector/owner-cli.js"), "status"],
        true,
      );
      try {
        if (res.status === 0 && JSON.parse(res.stdout).version === version) {
          rmSync(pending, { force: true });
          return;
        }
      } catch {}
      await delay(1000);
    }
    throw Error("新版本启动检查失败");
  } catch (err) {
    if (stopped) {
      run("/bin/launchctl", ["bootout", domain + "/" + label], true);
      if (switched) {
        keepBackup = true;
        rmSync(app, { recursive: true, force: true });
        renameSync(previous, app);
        keepBackup = false;
      }
      run("/bin/launchctl", ["bootstrap", domain, plist]);
      rmSync(pending, { force: true });
    }
    throw err;
  } finally {
    rmSync(marker, { force: true });
    if (mounted) run("/usr/bin/hdiutil", ["detach", mount]);
    rmSync(work, { recursive: true, force: true });
    if (!keepBackup) rmSync(staging, { recursive: true, force: true });
  }
}
try {
  await apply();
  console.log("更新已安装");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
