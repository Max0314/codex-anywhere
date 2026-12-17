import {
  existsSync,
  statSync,
  accessSync,
  constants,
  readFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { execFile } from "node:child_process";
import { promisify, stripVTControlCharacters } from "node:util";
import { join, delimiter, isAbsolute } from "node:path";
import type {
  Engine,
  EngineInfo,
  EngineSession,
  EngineSnapshot,
} from "../shared/engines.js";

export function engineConfigDirectory() {
  if (process.platform === "win32")
    return join(
      process.env.LOCALAPPDATA || homedir(),
      "Fribench",
      "CodexConnector",
      "engines",
    );
  if (process.platform === "darwin")
    return join(
      homedir(),
      "Library",
      "Application Support",
      "Fribench",
      "Connector",
    );
  return join(
    process.env.XDG_CONFIG_HOME || join(homedir(), ".config"),
    "fribench-connector",
  );
}
export function configuredEngineBinary(name: Engine): string {
  let configured = "";
  try {
    configured =
      JSON.parse(
        readFileSync(join(engineConfigDirectory(), "tools.json"), "utf8"),
      )[name] || "";
  } catch {
    /* defaults */
  }
  return configured;
}
export function findEngineBinary(name: Engine) {
  const configured = configuredEngineBinary(name);
  const candidates = [
    configured,
    process.env[name.toUpperCase() + "_BIN"] || "",
  ];
  for (const dir of [
    ...(process.env.PATH || "").split(delimiter),
    join(homedir(), ".local", "bin"),
    join(homedir(), ".opencode", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ]) {
    candidates.push(
      join(dir, name + (process.platform === "win32" ? ".exe" : "")),
    );
    if (process.platform === "win32" && name === "opencode")
      candidates.push(join(dir, "node_modules", "@opencode", "cli", "bin", "opencode.exe"));
  }
  return candidates.find((path) => {
    if (!isAbsolute(path) || !existsSync(path)) return false;
    try {
      accessSync(path, constants.X_OK);
      return statSync(path).isFile();
    } catch {
      return false;
    }
  });
}
const runBinary = promisify(execFile);
const probed = new Map<string, { stamp: number; version: Promise<string> }>();
export async function probeEngineVersion(binary: string) {
  const stat = statSync(binary, { throwIfNoEntry: false });
  if (!stat) return "";
  const previous = probed.get(binary);
  if (previous?.stamp === stat.mtimeMs) return previous.version;
  const version = runBinary(binary, ["--version"], { encoding: "utf8", timeout: 8000, windowsHide: true, maxBuffer: 32768 })
    .then(({ stdout, stderr }) => /\bv?(\d+\.\d+\.\d+(?:-[\w.-]+)?)\b/i.exec(stripVTControlCharacters(stdout || stderr))?.[1] || "")
    .catch(() => "");
  probed.set(binary, { stamp: stat.mtimeMs, version });
  if (!(await version)) probed.delete(binary);
  return version;
}
export type Page<T> = { items: T[]; nextCursor?: string };
export type Change = (
  sessionId: string,
  kind: "partial" | "message" | "state" | "approval" | "error" | "instance",
  detail?: string,
) => void;
export interface EngineAdapter {
  media: import("./engine-media.js").EngineMedia;
  readonly name: Engine;
  nativeInstance?(): string;
  partial?(id: string): import("../shared/engines.js").EngineItem[] | undefined;
  info(): Promise<Omit<EngineInfo, "instanceId" | "engine">>;
  sessions(
    cwd: string | undefined,
    cursor: string | undefined,
    limit: number,
  ): Promise<Page<EngineSession>>;
  read(
    id: string,
    cursor: string | undefined,
    limit: number,
  ): Promise<EngineSnapshot>;
  create?(cwd: string): Promise<string>;
  subagent?(id: string, agentId: string, cursor: string | undefined, limit: number): Promise<Page<import("../shared/engines.js").EngineItem>>;
  fork?(id: string, cwd: string): Promise<string>;
  send(
    id: string | undefined,
    cwd: string,
    text: string,
    opId: string,
    image?: NativeImage,
  ): Promise<{ sessionId: string; runId?: string }>;
  decide(id: string, approval: string, allow: boolean): Promise<void>;
  stop?(id: string, run: string): Promise<void>;
  confirmedMessage?(session: string, op: string): Promise<boolean>;
  revoke(): void;
  busy(): boolean;
}
export function validCwd(input: unknown): string {
  if (
    typeof input !== "string" ||
    !isAbsolute(input) ||
    !statSync(input, { throwIfNoEntry: false })?.isDirectory()
  )
    throw Error("project_directory_required");
  return input;
}
import type { NativeImage } from "./engine-images.js";
