import { createHmac, timingSafeEqual } from "node:crypto";
import { basename, join } from "node:path";
import { readFile } from "node:fs/promises";
import {
  resolveNativeImageAttachment,
  saveImageAttachment,
} from "./attachments.js";
import { engineConfigDirectory } from "./engine-adapter.js";

export type NativeImage = {
  path: string;
  name: string;
  mime: "image/jpeg" | "image/png" | "image/webp";
  data: string;
};
const directory = () => join(engineConfigDirectory(), "attachments");
function signature(
  binding: string,
  instance: string,
  session: string,
  token: string,
) {
  return createHmac("sha256", binding)
    .update(JSON.stringify([instance, session, token]))
    .digest("base64url");
}
export async function uploadEngineImage(
  binding: string,
  instance: string,
  session: string,
  input: Parameters<typeof saveImageAttachment>[0],
) {
  const file = await saveImageAttachment(input, { directory: directory() });
  const name = basename(file.path);
  return { handle: name + "~" + signature(binding, instance, session, name) };
}
export async function resolveEngineImage(
  binding: string,
  instance: string,
  session: string,
  handle: unknown,
): Promise<NativeImage> {
  const [name, mac, ...extra] = String(handle).split("~");
  if (extra.length || !/^[a-f0-9-]{36}\.(png|jpg|webp)$/.test(name) || !mac)
    throw Error("image_expired");
  const expected = Buffer.from(signature(binding, instance, session, name)),
    actual = Buffer.from(mac);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected))
    throw Error("image_scope_changed");
  const path = await resolveNativeImageAttachment(
    { path: join(directory(), name) },
    { directory: directory() },
  );
  const data = await readFile(path);
  return {
    path,
    name,
    mime: name.endsWith(".jpg")
      ? "image/jpeg"
      : name.endsWith(".png")
        ? "image/png"
        : "image/webp",
    data: data.toString("base64"),
  };
}
