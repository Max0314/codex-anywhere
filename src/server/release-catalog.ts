import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { loadEngineRules, releaseTargets } from "./engine-policy.js";

type Release = {
  platform: string;
  channel: "pilot" | "stable";
  path: string;
  manifest: string;
  signature: string;
  version: string;
  bytes: number;
  sha256: string;
  releaseSeq: number;
  publishedAt?: string;
};
export function availableReleases(
  dir: string,
  sub: string,
  device?: string,
): Release[] {
  if (!dir) return [];
  const path = resolve(dir, "catalog.json");
  if (!existsSync(path)) return [];
  const rules = loadEngineRules();
  const pilot =
    rules.pilotAccounts?.includes(sub) ||
    (!!device && rules.pilotDevices?.includes(device));
  const rows: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!Array.isArray(rows)) throw Error("release_catalog_invalid");
  return rows
    .flatMap((row) => {
      if (row?.channel !== "stable" && !(pilot && row?.channel === "pilot"))
        return [];
      if (
        !releaseTargets.includes(row?.platform) ||
        !/^\d[0-9a-z.-]*$/i.test(row.version)
      )
        return [];
      const prefix = "/downloads/" + row.platform + "/" + row.version + "/";
      const extension =
        row.platform === "win32-x64"
          ? ".exe"
          : row.platform.startsWith("darwin-")
            ? ".dmg"
            : ".tar.gz";
      if (
        typeof row.path !== "string" ||
        !row.path.startsWith(prefix) ||
        !/^[a-z0-9][\w.-]*$/i.test(row.path.slice(prefix.length)) ||
        !row.path.endsWith(extension) ||
        typeof row.signature !== "string" ||
        typeof row.manifest !== "string"
      )
        return [];
      if (
        !Number.isSafeInteger(row.releaseSeq) ||
        row.releaseSeq < 1 ||
        !Number.isSafeInteger(row.bytes) ||
        row.bytes < 1 ||
        !/^[a-f0-9]{64}$/.test(row.sha256) ||
        !Number.isInteger(row.protocolMin) ||
        !Number.isInteger(row.protocolMax) ||
        row.protocolMin > 5 ||
        row.protocolMax < 5
      )
        return [];
      let signed;
      try {
        signed = JSON.parse(
          Buffer.from(row.manifest, "base64").toString("utf8"),
        );
      } catch {
        return [];
      }
      if (
        ![
          "platform",
          "version",
          "path",
          "sha256",
          "bytes",
          "releaseSeq",
          "channel",
          "protocolMin",
          "protocolMax",
        ].every((k) => signed[k] === row[k])
      )
        return [];
      return [row as Release];
    })
    .sort((a, b) => b.releaseSeq - a.releaseSeq);
}
