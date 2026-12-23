import { t } from './i18n';
import {
  describeTextPreviewFile,
  type TextPreviewDescriptor,
} from '../../src/shared/text-preview';

export function localFilePathFromHref(href?: string) {
  if (!href) return null;
  let value = href.trim();
  const httpLink = /^https?:\/\//i.test(value);
  if (/^file:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      if (url.hostname && url.hostname !== 'localhost') return null;
      value = decodeURIComponent(url.pathname);
    } catch { return null; }
  } else if (/^https?:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      if (url.origin !== location.origin) return null;
      value = decodeURIComponent(url.pathname);
    } catch { return null; }
  } else {
    // Strip URL anchors before decoding: %23 and %3F can be part of a filename.
    try { value = decodeURIComponent(value.replace(/[?#].*$/, '')); } catch { return null; }
  }
  if (/^\/[A-Za-z]:[\\/]/.test(value)) value = value.slice(1);
  if (!httpLink && /^\/[^/]/.test(value)) return value.replace(/:\d+$/, '');
  if (!/^[A-Za-z]:[\\/]/.test(value) && !/^\\\\[^\\]/.test(value)) return null;
  return value.replace(/:\d+$/, '').replace(/\//g, '\\');
}

export function localFileName(path: string) {
  return path.split(/[\\/]/).at(-1) || t('本机文件', 'Local file');
}

export function isMarkdownFilePath(path: string) {
  return /\.(?:md|markdown)$/i.test(String(path || '').trim());
}

export function isRasterImageFilePath(path: string) {
  return /\.(?:png|jpe?g|webp)$/i.test(path);
}

export function mediaType(path: string) {
  const formats: Record<string, string> = {
    mp4: 'video/mp4',
    m4v: 'video/mp4',
    mov: 'video/quicktime',
    webm: 'video/webm',
    mp3: 'audio/mpeg',
    m4a: 'audio/mp4',
    ogg: 'audio/ogg',
    opus: 'audio/ogg',
    wav: 'audio/wav',
    aac: 'audio/aac',
    flac: 'audio/flac',
    gif: 'image/gif',
  };
  const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1].toLowerCase();
  return ext && Object.hasOwn(formats, ext) ? formats[ext] : undefined;
}

export function wordFileType(path: string) {
  if (/\.docx$/i.test(path)) return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  if (/\.docm$/i.test(path)) return 'application/vnd.ms-word.document.macroEnabled.12';
  if (/\.doc$/i.test(path)) return 'application/msword';
}

const presentationTypes = {
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  pptm: 'application/vnd.ms-powerpoint.presentation.macroEnabled.12',
  ppsx: 'application/vnd.openxmlformats-officedocument.presentationml.slideshow',
  ppsm: 'application/vnd.ms-powerpoint.slideshow.macroEnabled.12',
  ppt: 'application/vnd.ms-powerpoint',
  pps: 'application/vnd.ms-powerpoint',
  odp: 'application/vnd.oasis.opendocument.presentation',
};
export function presentationFileType(path: string) {
  const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1].toLowerCase();
  return ext && Object.hasOwn(presentationTypes, ext) ? presentationTypes[ext as keyof typeof presentationTypes] : undefined;
}
export const PRESENTATION_LIMIT = 48 * 1024 * 1024;

export function attachmentFileType(path: string) {
  const extension = /\.([a-z0-9]+)$/i.exec(localFileName(path))?.[1].toLowerCase();
  if (extension && mediaType(path)) return {kind:'file',label:extension.toUpperCase()} as const;
  if (extension === 'pdf') return { kind: 'pdf', label: 'PDF' } as const;
  if (extension && /^(?:docx?|docm|odt|rtf)$/.test(extension)) return { kind: 'file', label: 'Word · ' + extension.toUpperCase() } as const;
  if (extension && presentationFileType(path)) return { kind: 'file', label: extension === 'odp' ? 'OpenDocument · ODP' : 'PowerPoint · ' + extension.toUpperCase() } as const;
  if (extension && /^(?:zip|rar|7z|tar|gz|bz2|xz)$/.test(extension)) return { kind: 'file', label: extension.toUpperCase() } as const;
  return null;
}

export type LocalTextPreviewInfo = TextPreviewDescriptor;

export function localTextPreviewInfo(path: string): LocalTextPreviewInfo | null {
  return describeTextPreviewFile(localFileName(String(path || '')));
}

export function isTextPreviewFilePath(path: string) {
  return Boolean(localTextPreviewInfo(path));
}

export function localFilePathFromRelativeHref(href: string | undefined, basePath?: string) {
  if (!href || !basePath || !/^(?:[A-Za-z]:[\\/]|\/[^/])/.test(basePath)) return null;
  const value = href.trim();
  if (!value || value.startsWith('#') || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(value) || value.startsWith('//')) {
    return null;
  }
  let decoded;
  try { decoded = decodeURIComponent(value.replace(/[?#].*$/, '')); } catch { return null; }
  if (!decoded) return null;
  if (basePath.startsWith('/')) {
    return decoded.startsWith('/') ? decoded : `${basePath.slice(0, basePath.lastIndexOf('/') + 1)}${decoded}`;
  }
  const separator = Math.max(basePath.lastIndexOf('\\'), basePath.lastIndexOf('/'));
  if (separator < 2) return null;
  return `${basePath.slice(0, separator + 1)}${decoded.replace(/\//g, '\\')}`;
}

export function safeDownloadName(value: string) {
  return String(value || 'download').replace(/[\\/\u0000-\u001f\u007f]/g, '_').slice(0, 180) || 'download';
}

export function decodeBase64Chunk(value: string) {
  if (!value || value.length > 600_000 || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    throw new Error('download_chunk_invalid');
  }
  const native = (Uint8Array as unknown as {fromBase64?:(encoded:string)=>Uint8Array<ArrayBuffer>}).fromBase64;
  if(native)return native(value);
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}
