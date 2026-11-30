import { createHash, createPrivateKey, randomUUID, sign } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Run inside the Fribench ops release lock with an already accepted immutable artifact.
const [keys, releases, platform, channel, version, sequence, sourceSha, file] = process.argv.slice(2);
const extensions = {
  "win32-x64": ".exe", "linux-x64": ".tar.gz", "linux-arm64": ".tar.gz",
  "darwin-x64": ".dmg", "darwin-arm64": ".dmg",
};
const releaseSeq = Number(sequence);
if (!keys || !releases || !Object.hasOwn(extensions, platform) ||
    !["pilot", "stable"].includes(channel) || !/^\d[\w.-]*$/.test(version || "") ||
    !Number.isSafeInteger(releaseSeq) || releaseSeq < 1 || !/^[a-f0-9]{40}$/.test(sourceSha || "") ||
    !/^[a-z0-9][\w.-]*$/i.test(file || "") || !file.endsWith(extensions[platform])) {
  throw Error("Expected: key-directory release-directory platform channel version sequence source-commit filename");
}
const content = readFileSync(join(releases, platform, version, file));
if (!content.length) throw Error("Empty package");
const sha256 = createHash("sha256").update(content).digest("hex");
const path = "/downloads/" + [platform, version, file].join("/");
const index = join(releases, "catalog.json");
const catalog = existsSync(index) ? JSON.parse(readFileSync(index, "utf8")) : [];
const previous = catalog.find(r => r.platform === platform && r.channel === channel);
if (previous?.version === version && previous.releaseSeq === releaseSeq &&
    previous.sha256 === sha256 && previous.sourceSha === sourceSha && previous.path === path) {
  console.log("Already published:", platform, channel, version);
  process.exit(0);
}
if (previous && (previous.releaseSeq >= releaseSeq || previous.version === version))
  throw Error("Use a new version and a higher release sequence");
if (catalog.some(r => r.path === path && (r.sha256 !== sha256 || r.sourceSha !== sourceSha)))
  throw Error("A published artifact cannot be replaced");
const key = createPrivateKey(readFileSync(join(keys, "release-signing.pem")));
const keyId = readFileSync(join(keys, "release-key-id"));
if (key.asymmetricKeyType !== "ed25519" || keyId.length !== 8) throw Error("Invalid release key");
const metadata = { platform, channel, version, releaseSeq, sourceSha, path, bytes: content.length,
  sha256, protocolMin: 5, protocolMax: 5, publishedAt: new Date().toISOString() };
const raw = Buffer.from(JSON.stringify(metadata));
const signature = sign(null, createHash("blake2b512").update(raw).digest(), key);
const comment = "release " + releaseSeq + " " + sourceSha;
const detached = [
  "untrusted comment: Fribench Connector release",
  Buffer.concat([Buffer.from("ED"), keyId, signature]).toString("base64"),
  "trusted comment: " + comment,
  sign(null, Buffer.concat([signature, Buffer.from(comment)]), key).toString("base64"), "",
].join("\n");
const next = catalog.filter(r => r.platform !== platform || r.channel !== channel);
next.push({ ...metadata, manifest: raw.toString("base64"), signature: detached });
const temporary = index + "." + randomUUID() + ".tmp";
try {
  writeFileSync(temporary, JSON.stringify(next) + "\n", { flag: "wx", flush: true });
  renameSync(temporary, index);
} finally {
  rmSync(temporary, { force: true });
}
console.log("Published:", platform, channel, version);
