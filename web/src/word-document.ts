import { unzipSync } from 'fflate';

const part = 'word/document.xml';
const maxXml = 6 * 1024 * 1024;

export function wordXml(data: Uint8Array) {
  let entries = 0, size = 0;
  const files = unzipSync(data, { filter(entry) {
    if (++entries > 2048) throw Error('word_too_large');
    if (entry.name !== part) return false;
    if (size || !Number.isSafeInteger(entry.originalSize) || entry.originalSize < 1 ||
        entry.originalSize > maxXml || entry.size > maxXml) throw Error('word_invalid');
    size = entry.originalSize;
    return true;
  } });
  const bytes = files[part];
  if (!bytes || bytes.length !== size) throw Error('word_invalid');
  const xml = new TextDecoder('utf-8', {fatal:true}).decode(bytes);
  // No declarations of external content or unbounded XML trees.
  if (/<!DOCTYPE|<!ENTITY/i.test(xml) || xml.split('<', 160001).length > 160000) throw Error('word_invalid');
  return xml;
}

export type WordBlock = { text: string; heading: boolean } | { rows: string[][] };

export function readWord(data: Uint8Array) {
  const doc = new DOMParser().parseFromString(wordXml(data), 'application/xml');
  const ns = doc.documentElement.namespaceURI;
  if (!ns || !['http://schemas.openxmlformats.org/wordprocessingml/2006/main',
    'http://purl.oclc.org/ooxml/wordprocessingml/main'].includes(ns) ||
    doc.getElementsByTagName('parsererror').length) throw Error('word_invalid');
  const body = doc.getElementsByTagNameNS(ns, 'body')[0];
  if (!body) throw Error('word_invalid');
  const blocks: WordBlock[] = [];
  let remaining = 300000, cells = 4000;
  let truncated = false;
  // Read only the main story. Never follow relationships, embedded objects or field instructions.
  function text(element: Element) {
    let result = '';
    const walker = doc.createTreeWalker(element, 1, { acceptNode(node) {
      const el = node as Element;
      return el.namespaceURI === ns && ['del','moveFrom','object','drawing','pict'].includes(el.localName) ? 2 : 1;
    }});
    for (let node = walker.nextNode() as Element | null; node; node = walker.nextNode() as Element | null) {
      if (node.namespaceURI !== ns) continue;
      const value = node.localName === 't' ? node.firstChild?.nodeValue || ''
        : node.localName === 'tab' ? '\t' : ['br','cr'].includes(node.localName) ||
          (node.localName === 'p' && result) ? '\n' : '';
      result += value.slice(0, remaining);
      remaining -= Math.min(remaining, value.length);
      if (!remaining) { truncated = true; break; }
    }
    return result.trim();
  }
  for (const child of body.children) {
    if (truncated || blocks.length >= 3000) { truncated = true; break; }
    if (child.namespaceURI !== ns) continue;
    if (child.localName === 'tbl') {
      const rows: string[][] = [];
      for (const row of child.children) {
        if (row.localName !== 'tr') continue;
        const values: string[] = [];
        for (const cell of row.children) {
          if (cell.localName !== 'tc') continue;
          if (!cells--) { truncated = true; break; }
          values.push(text(cell));
          if (truncated) break;
        }
        if (values.length) rows.push(values);
        if (truncated) break;
      }
      if (rows.length) blocks.push({ rows });
    } else if (child.localName === 'p' || child.localName === 'sdt') {
      const style = child.getElementsByTagNameNS(ns, 'pStyle')[0]?.getAttributeNS(ns,'val') || '';
      const value = text(child);
      if (value) blocks.push({ text: value, heading: /^(heading|title|标题)/i.test(style) });
    }
  }
  if (!blocks.length) throw Error('word_empty');
  return { blocks, truncated };
}
