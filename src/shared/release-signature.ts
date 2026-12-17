import {createHash, createPublicKey, verify} from 'node:crypto';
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
