import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile, unlink, rename } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { engineConfigDirectory } from "./engine-adapter.js";

const vaultScript = fileURLToPath(
  new URL("../../scripts/connector-vault.ps1", import.meta.url),
);
export async function vault(
  action: "get" | "put" | "clear",
  name: "claude" | "device",
  input = "",
): Promise<string> {
  const dir = engineConfigDirectory(),
    file = join(dir, name + ".credential");
  if (process.platform === "linux") {
    if (action === "get")
      return existsSync(file) ? (await readFile(file, "utf8")).trim() : "";
    if (action === "clear") {
      await unlink(file).catch((e) => {
        if (e.code !== "ENOENT") throw e;
      });
      return "";
    }
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const temp = file + "." + randomUUID();
    await writeFile(temp, input, { mode: 0o600, flag: "wx" });
    await rename(temp, file);
    return "";
  }
  const windows = process.platform === "win32";
  const args = windows
    ? [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        vaultScript,
        action,
        name,
      ]
    : [action, name];
  const binary = windows
    ? "powershell.exe"
    : fileURLToPath(
        new URL("../../runtime/fribench-keychain", import.meta.url),
      );
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, {
      windowsHide: true,
      stdio: ["pipe", "pipe", "ignore"],
      timeout: 10000,
    });
    let result = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (s) => {
      result += s;
    });
    child.on("error", reject);
    child.stdin.on("error", () => {});
    child.on("close", (code) =>
      code === 0
        ? resolve(result.trim())
        : reject(Error("local_credential_store_unavailable")),
    );
    child.stdin.end(input);
  });
}
export async function readClaudeKey() {
  return process.env.ANTHROPIC_API_KEY || (await vault("get", "claude"));
}
