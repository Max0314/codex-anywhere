import {
  existsSync,
  statSync,
  accessSync,
  constants,
  readFileSync,
} from "node:fs";
import { homedir } from "node:os";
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
export function findEngineBinary(name: Engine) {
  let configured = "";
  try {
    configured =
      JSON.parse(
        readFileSync(join(engineConfigDirectory(), "tools.json"), "utf8"),
      )[name] || "";
  } catch {
    /* defaults */
  }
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
export type Page<T> = { items: T[]; nextCursor?: string };
export type Change = (
  sessionId: string,
  kind: "message" | "state" | "approval" | "error",
  detail?: string,
) => void;
export interface EngineAdapter {
  media: import("./engine-media.js").EngineMedia;
  readonly name: Engine;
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
