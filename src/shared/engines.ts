export const engineNames = ["codex", "opencode", "claude"] as const;
export type Engine = (typeof engineNames)[number];
export type EngineMode = "off" | "enabled" | "draining";
export type EnginePolicy = {
  binding: string;
  modes: Record<Engine, EngineMode>;
};
export type EngineInfo = {
  engine: Engine;
  instanceId: string;
  installed: boolean;
  version?: string;
  writable: boolean;
  chooseExecutable?: boolean;
  reason?: string;
};
export type EngineSession = {
  id: string;
  title: string;
  cwd: string;
  updatedAt: number;
  state?: "running" | "completed" | "approval" | "failed" | "stopped";
};
export type EngineItem = {
  partial?: true;
  image?: string;
  notice?: import("./timeline-notice.js").TimelineNotice;
  id: string;
  role: "user" | "assistant" | "tool";
  text: string;
};
export type EngineApproval = { id: string; label: string };
export type EngineSnapshot = {
  session: EngineSession;
  items: EngineItem[];
  nextCursor?: string;
  runId?: string;
  approvals: EngineApproval[];
  subagents?: string[];
  subagentTitles?: Record<string,string>;
  canSend: boolean;
  canFork: boolean;
  canStop: boolean;
};
export const engineWriteActions = new Set([
  "engine.create",
  "engine.fork",
  "engine.send",
  "engine.stop",
  "engine.decide",
  "engine.operation.resolve",
]);
export function isEngine(value: unknown): value is Engine {
  return (
    typeof value === "string" && engineNames.some((name) => name === value)
  );
}
export function newOperationId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let timestamp = Date.now();
  for (let index = 5; index >= 0; index--) {
    bytes[index] = timestamp % 256;
    timestamp = Math.floor(timestamp / 256);
  }
  bytes[6] = 0x70 | (bytes[6] & 15);
  bytes[8] = 0x80 | (bytes[8] & 63);
  const hex = Array.from(bytes, (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
}
