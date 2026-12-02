import { readFileSync } from "node:fs";
import { createHmac } from "node:crypto";
import { join } from "node:path";
import {
  engineNames,
  type Engine,
  type EnginePolicy,
  type EngineMode,
} from "../shared/engines.js";

type Rule = "off" | "pilot" | "all" | "draining";
type Rules = {
  targets?: Record<string, Partial<Record<Engine, Rule>>>;
  pilotAccounts?: string[];
  pilotDevices?: string[];
};
export function loadEngineRules(file = process.env.ENGINE_POLICY_FILE ||
  (process.env.RELEASE_DIRECTORY && join(process.env.RELEASE_DIRECTORY, "engine-policy.json"))): Rules {
  if (!file) return {};
  try {
    const rules = JSON.parse(readFileSync(file, "utf8"));
    return rules && typeof rules === "object" ? rules : {};
  } catch {
    return {};
  }
}
export const releaseTargets = [
  "win32-x64",
  "darwin-arm64",
  "darwin-x64",
  "linux-x64",
  "linux-arm64",
];
export function enginePolicy(
  target: string,
  sub: string,
  device: string,
  revision: number,
  secret: string,
  rules = loadEngineRules(),
): EnginePolicy {
  const settings = releaseTargets.includes(target)
    ? rules.targets?.[target]
    : undefined;
  const pilot =
    (Array.isArray(rules.pilotAccounts) && rules.pilotAccounts.includes(sub)) ||
    (Array.isArray(rules.pilotDevices) && rules.pilotDevices.includes(device));
  const modes: Record<Engine, EngineMode> = {
    codex: "off",
    opencode: "off",
    claude: "off",
  };
  for (const engine of engineNames) {
    const rule = settings?.[engine];
    if (rule === "all" || (pilot && rule === "pilot"))
      modes[engine] = "enabled";
    if (rule === "draining") modes[engine] = "draining";
  }
  return {
    binding: createHmac("sha256", secret)
      .update(JSON.stringify(["engine.binding.1", sub, device, revision]))
      .digest("hex"),
    modes,
  };
}
