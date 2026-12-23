import { localFileName, localFilePathFromHref, presentationFileType, wordFileType } from './file-utils';
import type { ConversationFile } from './attachment-draft';
import type { Nodes, Root } from 'mdast';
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

// Desktop sometimes prints an absolute output path as inline code, without a link.
// Do not guess a directory from a filename, or convert paths inside commands or links.
export function officeOutputPath(value: string) {
  if (value.length > 4096 || !(wordFileType(value) || presentationFileType(value)) || /[\r\n<>|"?*\uD800-\uDFFF]/u.test(value)) return;
  return asReference(value)?.path;
}

export function remarkOfficeOutputs() {
  return (tree: Root) => {
    function visit(node: Nodes) {
      if (!('children' in node) || node.type === 'link' || node.type === 'linkReference') return;
      node.children = node.children.map(child => {
        if (child.type === 'inlineCode' || child.type === 'text') {
          const path = officeOutputPath(child.value);
          if (path) return { type:'link', url:encodeURI(path.replace(/\\/g,'/')).replace(/#/g,'%23'),
            children:[{type:'text', value:localFileName(path)}] };
        }
        visit(child);
        return child;
      }) as typeof node.children;
    }
    visit(tree);
  };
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
    if (item.kind === 'assistant') {
      add(officeOutputPath(item.text));
      for (const match of item.text.matchAll(/\x60([^\x60\r\n]+)\x60/g)) add(officeOutputPath(match[1]));
    }
    // Only collect explicit local links. Never open or fetch a candidate on discovery.
    for (const match of item.text.matchAll(
      /\]\(\s*(?:<([^>\r\n]+)>|((?:[A-Za-z]:[\\/]|\/|file:\/\/)[^)\r\n]+))\s*\)/gi,
    )) {
      add(localFilePathFromHref((match[1] || match[2]).replace(/\s+"[^"]*"$/, '')));
    }
  }
  return [...files.values()];
}
