import { join, resolve, isAbsolute } from "node:path";
import { homedir, hostname } from "node:os";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  existsSync,
  accessSync,
  constants,
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  statSync,
} from "node:fs";
import { createDeviceIdentity } from "../shared/device-auth.js";
import { engineConfigDirectory, findEngineBinary } from "./engine-adapter.js";
import { isEngine } from "../shared/engines.js";
import { vault } from "./engine-secrets.js";
import { loadOrCreateConnectorDeviceIdentity } from "./device-identity.js";
import { ownerCommand } from "./owner-control.js";

const [action = "status", engine, flag, value] = process.argv.slice(2);
const dir = engineConfigDirectory(),
  root = resolve(fileURLToPath(new URL("../..", import.meta.url)));
function writeConfig(file: string, data: unknown) {
  const temp = file + "." + randomUUID();
  writeFileSync(temp, JSON.stringify(data), { mode: 0o600 });
  renameSync(temp, file);
}
async function secretPrompt() {
  if (!process.stdin.isTTY || !process.stdin.setRawMode)
    throw Error("请在电脑终端中输入凭据");
  process.stderr.write("Claude API Key（输入内容隐藏） ");
  return new Promise<string>((finish, fail) => {
    let input = "";
    const cleanup = () => {
      process.stdin.setRawMode!(false);
      process.stdin.pause();
      process.stdin.off("data", read);
      process.stderr.write("\n");
    };
    function read(chunk: Buffer) {
      for (const ch of chunk.toString("utf8")) {
        if (ch === "\x03") {
          cleanup();
          fail(Error("已取消"));
          return;
        }
        if (ch === "\r" || ch === "\n") {
          cleanup();
          finish(input.trim());
          return;
        }
        if (ch === "\x7f" || ch === "\b") input = input.slice(0, -1);
        else if (ch >= " ") input += ch;
      }
    }
    process.stdin.setRawMode!(true);
    process.stdin.on("data", read);
    process.stdin.resume();
  });
}
async function main() {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (action === "configure") {
    if (!isEngine(engine)) throw Error("请选择 codex、opencode 或 claude");
    if (
      flag === "--bin" &&
      value &&
      isAbsolute(value) &&
      statSync(value).isFile()
    ) {
      const file = join(dir, "tools.json");
      accessSync(value, constants.X_OK);
      const tools = existsSync(file)
        ? JSON.parse(readFileSync(file, "utf8"))
        : {};
      tools[engine] = value;
      writeConfig(file, tools);
      await ownerCommand("refresh-tools").catch(() => {});
      return;
    }
    if (engine === "claude" && flag === "--api-key") {
      const key = await secretPrompt();
      if (!key) throw Error("凭据为空");
      await vault("put", "claude", key);
      await ownerCommand("refresh-tools").catch(() => {});
      return;
    }
    if (engine === "claude" && flag === "--clear-key") {
      await vault("clear", "claude");
      await ownerCommand("refresh-tools").catch(() => {});
      return;
    }
    throw Error("使用 --bin <绝对路径>、--api-key 或 --clear-key");
  }
  if (action === "status") {
    console.log(JSON.stringify(await ownerCommand(engine === "--display" ? "display-status" : "status")));
    return;
  }
  if(action==='update' && engine==='--mode' && ['auto','notify','manual'].includes(flag)){
    const report=await ownerCommand('mode '+flag);
    if(report.mode!==flag)throw Error('无法保存更新偏好');
    console.log('已保存更新偏好');
    return;
  }
  if (action === "update") {
    await import("./owner-update.js").then((m) => m.exclusiveUpdate());
    return;
  }
  if (action !== "run" && action !== "login")
    throw Error("支持 login、status、update、configure");
  if (process.platform === "win32")
    throw Error("请使用 Windows 设置窗口登录或启动");
  const file = join(dir, "device.json");
  if (!existsSync(file)) {
    try {
      writeFileSync(
        file,
        JSON.stringify({ id: "node-" + randomUUID(), label: hostname() }),
        { flag: "wx", mode: 0o600 },
      );
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
  }
  const device = JSON.parse(readFileSync(file, "utf8"));
  const identityFile = join(dir, "identity.json");
  let key: string;
  if (process.platform === "darwin") {
    key = await vault("get", "device");
    if (!key) {
      if (action !== "run") throw Error("请先从应用窗口启动后台");
      key = createDeviceIdentity().privateKey;
      await vault("put", "device", key);
    }
  } else
    key = loadOrCreateConnectorDeviceIdentity({
      filePath: identityFile,
    }).privateKey;
  const installed = JSON.parse(
    readFileSync(join(root, "connector-release.json"), "utf8"),
  );
  Object.assign(process.env, {
    BRIDGE_OWNER_MODE: "1",
    BRIDGE_URL: process.env.BRIDGE_URL || "wss://codex.fribench.cn/ws/connector",
    BRIDGE_DEVICE_ID: device.id,
    BRIDGE_DEVICE_LABEL: device.label,
    BRIDGE_DEVICE_PRIVATE_KEY: key,
    BRIDGE_INSTALL_VERSION: installed.version,
    BRIDGE_INSTALL_ROOT: root,
    BRIDGE_RELEASE_CHANNEL: installed.channel || "pilot",
    CODEX_BIN: findEngineBinary("codex") || "codex",
    HOME: homedir(),
  });
  if (action === "login") await import("./owner-bind.js");
  else await import("./index.js");
}
void main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
