import { LRUCache } from "lru-cache";
import { fileTypeFromBuffer } from "file-type";
import { lstat } from "node:fs/promises";
import { readBoundedFile } from "./bounded-file.js";
import { open } from "node:fs/promises";
import { ownerAttachmentPath } from "./attachments.js";
import { makePreview } from "./image-previews.js";
const maxBytes = 4 * 1024 * 1024;
type Source = { data: string } | { path: string };
export class EngineMedia {
  private cache = new LRUCache<string, Source>({
    max: 512,
    maxSize: 24 * 1024 * 1024,
    sizeCalculation: (s) => ("data" in s ? Math.max(1, s.data.length) : 256),
  });
  remember(session: string, id: string, source: Source) {
    if (
      "data" in source &&
      (!source.data || source.data.length > Math.ceil(maxBytes / 3) * 4)
    )
      return undefined;
    this.cache.set(JSON.stringify([session, id]), source);
    return id;
  }
  async read(session: string, id: string, thumbnail = false) {
    const source = this.cache.get(JSON.stringify([session, id]));
    if (!source) throw Error("image_expired");
    let bytes: Buffer;
    if ("path" in source) {
      const path = await ownerAttachmentPath(source.path),
        stat = await lstat(path);
      if (!stat.isFile() || stat.size > maxBytes)
        throw Error("image_unavailable");
      const handle = await open(path, "r");
      try {
        bytes = await readBoundedFile(handle, maxBytes, "attachment", stat);
      } finally {
        await handle.close();
      }
    } else bytes = Buffer.from(source.data, "base64");
    const kind = await fileTypeFromBuffer(bytes);
    if (!kind || !["image/png", "image/jpeg", "image/webp"].includes(kind.mime))
      throw Error("image_unavailable");
    if (thumbnail) {
      const small = await makePreview(bytes, 320, 68);
      return { name: "preview.webp", mime: "image/webp", data: small.toString("base64") };
    }
    return {
      name: "image." + kind.ext,
      mime: kind.mime,
      data: bytes.toString("base64"),
    };
  }
  clear() {
    this.cache.clear();
  }
}
