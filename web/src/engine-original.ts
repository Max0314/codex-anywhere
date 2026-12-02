import { imageFileFromDownload } from "./image-save";

type Chunk = { data: string; name: string; mime: string; token?: string; size?: number; offset?: number; nextOffset?: number };
type Request = <T>(action: string, payload: Record<string, unknown>) => Promise<T>;

export async function readEngineOriginal(
  request: Request, sessionId: string, itemId: string, active: () => boolean,
  onProgress?: (received: number, size: number) => void,
) {
  const parts: Uint8Array<ArrayBuffer>[] = [];
  const target = { sessionId, itemId };
  let token: string | undefined, size: number | undefined, offset = 0;
  try {
    while (active()) {
      const chunk = await request<Chunk>("image.read", { ...target, offset, token });
      const bytes = Uint8Array.from(atob(chunk.data), char => char.charCodeAt(0));
      if (chunk.size === undefined && !offset) {
        // Earlier Connectors return a complete small image in one response.
        return imageFileFromDownload(new Blob([bytes]), chunk.name);
      }
      size ??= chunk.size;
      if (chunk.offset !== offset || !Number.isSafeInteger(size) || !size || chunk.size !== size ||
        !bytes.length || chunk.nextOffset !== offset + bytes.length || chunk.nextOffset > size ||
        (token && token !== chunk.token)) throw Error("image_transfer_changed");
      token = chunk.token;
      parts.push(bytes);
      offset = chunk.nextOffset;
      onProgress?.(offset, size);
      if (offset === size) return imageFileFromDownload(new Blob(parts), chunk.name);
      if (!token) throw Error("image_transfer_changed");
    }
    throw Error("selection_changed");
  } finally {
    if (token) void request("image.close", { ...target, token }).catch(() => {});
  }
}
