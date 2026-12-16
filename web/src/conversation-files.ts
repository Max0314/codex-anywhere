import { localFileName, localFilePathFromHref } from './file-utils';
import type { ConversationFile } from './attachment-draft';
import type { TimelineItem } from './history-utils';

export function asReference(path: string): ConversationFile | undefined {
  if (
    !/^(?:[a-z]:[\\/]|\/(?!\/))/i.test(path) ||
    /[\x00-\x1f\x7f]/.test(path) ||
    path.length > 4096 ||
    /[\\/]$/.test(path)
  )
    return;
  return { path, name: localFileName(path) };
}

export function conversationFiles(items: TimelineItem[]) {
  const files = new Map<string, ConversationFile>();
  const add = (path?: string | null) => {
    const ref = path && asReference(path);
    if (ref) files.set(ref.path, ref);
  };
  for (const item of items.slice().reverse()) {
    if (item.kind !== 'assistant' && item.kind !== 'user' && item.kind !== 'progress') continue;
    add(item.attachment?.path);
    add(item.visualization?.path);
    // Only collect explicit local links. Never open or fetch a candidate on discovery.
    for (const match of item.text.matchAll(
      /\]\(\s*(?:<([^>\r\n]+)>|((?:[A-Za-z]:[\\/]|\/|file:\/\/)[^)\r\n]+))\s*\)/gi,
    )) {
      add(localFilePathFromHref((match[1] || match[2]).replace(/\s+"[^"]*"$/, '')));
    }
  }
  return [...files.values()];
}
