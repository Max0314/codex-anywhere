import type { DraftAttachment } from './attachment-draft';
import type { ImageViewerEntry } from './image-save-dialog';
import { convertHeic, isHeicFile, isUploadImage } from './image-utils';
import { isRasterImageFilePath } from './file-utils';

export type DraftImageAccess = {
  readPreviewImage: (path: string, signal: AbortSignal) => Promise<string>;
  readViewerFile: (path: string, signal: AbortSignal, limit: number) => Promise<File | undefined>;
  readImageOriginal: (path: string, signal: AbortSignal) => Promise<File | undefined>;
};

// A GIF remains a file upload. Never flatten it to a JPEG for display.
const originalTypes: Record<string, string> = {
  gif: 'image/gif', avif: 'image/avif', bmp: 'image/bmp', heic: 'image/heic', heif: 'image/heif',
};
function originalType(name: string) {
  const ext = /\.(gif|avif|bmp|heic|heif)$/i.exec(name)?.[1];
  return ext && originalTypes[ext.toLowerCase()];
}

export function isDraftImage(item: DraftAttachment) {
  if (item.reference) return isRasterImageFilePath(item.file.path) || !!originalType(item.file.path);
  const file = item.file;
  if (isUploadImage(file) || /^image\/(gif|avif|bmp)$/i.test(file.type)) return true;
  return (!file.type || file.type === 'application/octet-stream') &&
    (isRasterImageFilePath(file.name) || !!originalType(file.name));
}

export function draftGallery(
  items: DraftAttachment[],
  local: Map<string, string>,
  urls: Record<string, string> | undefined,
  access: DraftImageAccess,
): ImageViewerEntry[] {
  return items.filter(isDraftImage).map((item): ImageViewerEntry => {
    const entry = { key: item.id, name: item.file.name, draft: true };
    if (!item.reference) {
      const file = item.file;
      return { ...entry, preview: local.get(item.id),
        readPreview: async () => isHeicFile(file) ? convertHeic(file) : file };
    }
    const path = item.file.path;
    const mime = originalType(path);
    if (mime) return {
      ...entry,
      readPreview: async signal => {
        const file = await access.readViewerFile(path, signal, 24 * 1024 * 1024);
        if (!file || signal.aborted) throw Error('image_preview_unavailable');
        const typed = new File([file], entry.name, { type: mime });
        return isHeicFile(typed) ? convertHeic(typed) : typed;
      },
    };
    return {
      ...entry, preview: urls?.[path],
      readPreview: signal => access.readPreviewImage(path, signal),
      readOriginal: signal => access.readImageOriginal(path, signal),
    };
  });
}
