import { useCallback, useMemo } from 'react';
import type { BridgeRequest } from './bridge-request-manager';
import type { TextPreviewDocument, TurnDiffDocument, VisualizationDocument } from './app-types';
import type { DownloadedImage } from './app-types';
import { isValidImagePayload } from './image-utils';

export function validPreviewText(content: unknown, size: unknown, maximumBytes: number) {
  return typeof content === 'string' && !content.includes('\0')
    && Number.isSafeInteger(size) && Number(size) >= 0 && Number(size) <= maximumBytes
    && new Blob([content]).size === size;
}

export function validateTextPreview(result: TextPreviewDocument) {
  if (!result || typeof result.name !== 'string' || !validPreviewText(result.content, result.size, 2 * 1024 * 1024)
    || !['markdown', 'code', 'text'].includes(result.kind)
    || typeof result.language !== 'string' || !/^[a-z0-9-]{1,32}$/.test(result.language)) {
    throw new Error('text_preview_content_invalid');
  }
  return result;
}

export async function readLinkedImagePreview(request: BridgeRequest, path: string, signal?: AbortSignal) {
  let image: DownloadedImage;
  try {
    image = await request<DownloadedImage>('attachment.read', { path, source: 'local' }, { signal });
  } catch (error) {
    // Markdown links do not carry the attachment source. Generated images can
    // live outside project roots (including a custom CODEX_HOME). Ask the
    // generated-image reader, which independently checks its canonical root.
    // Never fall back on timeouts, missing files, or invalid image contents.
    if (signal?.aborted || !(error instanceof Error) || error.message !== 'local_image_path_not_allowed') throw error;
    image = await request<DownloadedImage>('attachment.read', { path, source: 'generated' }, { signal });
  }
  if (!isValidImagePayload(image.mimeType, image.data)) throw new Error('attachment_content_mismatch');
  return `data:${image.mimeType};base64,${image.data}`;
}

// The gallery and its thumbnail strip can request the same preview together.
// Share only within the current device and conversation, never across readers.
export function createLinkedImageReader(request: BridgeRequest) {
  const cache = new Map<string, { value: string; until: number }>();
  const pending = new Map<string, { controller: AbortController; read: Promise<string>; users: number }>();
  return async (path: string, signal?: AbortSignal) => {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const item = cache.get(path);
    if (item && item.until > Date.now()) return item.value;
    let job = pending.get(path);
    if (!job) {
      const controller = new AbortController();
      const read = readLinkedImagePreview(request, path, controller.signal).then(value => {
        if (!controller.signal.aborted && value.length <= 1024 * 1024) {
          cache.set(path, { value, until: Date.now() + 10_000 });
          if (cache.size > 4) cache.delete(cache.keys().next().value!);
        }
        return value;
      }).finally(() => {
        if (pending.get(path)?.controller === controller) pending.delete(path);
      });
      job = { controller, read, users: 0 };
      pending.set(path, job);
    }
    const active = job;
    active.users++;
    if (!signal) return active.read;
    return new Promise<string>((resolve, reject) => {
      const cancel = () => {
        if (--active.users === 0 && pending.get(path) === active) {
          pending.delete(path);
          active.controller.abort();
        }
        reject(new DOMException('Aborted', 'AbortError'));
      };
      signal.addEventListener('abort', cancel, { once: true });
      active.read.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel));
    });
  };
}

export function useFilePreviews(request: BridgeRequest, threadId: string | null,scope=threadId) {
  const readPreviewImage = useMemo(() => createLinkedImageReader(request), [scope, request]);
  const readVisualization = useCallback(async (path: string) => {
    const result = await request<VisualizationDocument>('visualization.read', { path });
    if (!result?.content || !validPreviewText(result.content, result.size, 2 * 1024 * 1024)) {
      throw new Error('visualization_content_invalid');
    }
    return URL.createObjectURL(new Blob([result.content], { type: 'text/html' }));
  }, [request]);

  const readTextFile = useCallback(async (path: string) => (
    validateTextPreview(await request<TextPreviewDocument>('file.text.read', { path }))
  ), [request]);

  const readTurnDiff = useCallback(async (turnId: string) => {
    const selectedThreadId = String(threadId || '').trim();
    const selectedTurnId = String(turnId || '').trim();
    if (!selectedThreadId || !selectedTurnId) throw new Error('turn_diff_unavailable');
    const result = await request<TurnDiffDocument>('session.turn.diff.read', {
      threadId: selectedThreadId, turnId: selectedTurnId,
    });
    if (!result || result.threadId !== selectedThreadId || result.turnId !== selectedTurnId
      || !result.size || !validPreviewText(result.content, result.size, 512 * 1024)
      || typeof result.truncated !== 'boolean') throw new Error('turn_diff_content_invalid');
    return result;
  }, [request, threadId]);
  return { readVisualization, readTextFile, readTurnDiff, readPreviewImage };
}
