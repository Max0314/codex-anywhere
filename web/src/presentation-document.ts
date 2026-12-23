import { unzipSync } from 'fflate';
import { binarySlides } from './presentation-binary';
import { PRESENTATION_LIMIT } from './file-utils';

const MiB = 1024 * 1024;
type Node = Element | undefined;
const tag = (e: Element) => e.localName.split(':').pop()!;
const children = (node: Node, name: string) => node ? Array.from(node.children).filter(e => tag(e) === name) : [];
const child = (node: Node, name: string): Node => children(node, name)[0];
const attr = (node: Node, name: string) => node?.getAttribute(name) || '';
const descendants = (node: Node, name: string) =>
  node ? Array.from(node.querySelectorAll('*')).filter(e => tag(e) === name) : [];
const first = (node: Node, name: string): Node => descendants(node, name)[0];
function num(node: Node, name: string, fallback = 0) {
  const raw = attr(node, name);
  const n = Number(raw);
  return raw && Number.isFinite(n) && Math.abs(n) <= 1e9 ? n : fallback;
}
const invalid = (): never => { throw Error('presentation_invalid'); };

export type Paragraph = {
  align: 'left' | 'center' | 'right';
  runs: { text: string; font: number; color?: string; bold: boolean; italic: boolean }[];
};
export type SlideItem = {
  x: number; y: number; w: number; h: number; angle?: number; kind?: string;
  fill?: string; line?: string; image?: string; rows?: string[][];
  paragraphs?: Paragraph[]; anchor?: string; padding?: string;
};
export type Slide = {
  background: string; items: SlideItem[]; text: string[]; images: Map<string, Blob>; partial: boolean;
};
export type Presentation = {
  count: number; width: number; height: number; textOnly: boolean; page: (index: number, thumbnail?: boolean) => Slide;
};

function textDeck(count: number, getText: (index: number) => string[]): Presentation {
  if (!count || count > 2000) invalid();
  return { count, width: 960, height: 540, textOnly: true, page: i =>
    ({ background: '#fff', items: [], images: new Map(), text: getText(i), partial: true }) };
}

// Select only the current page's parts. Never unpack the media folder or run
// embedded code. A media-heavy deck can be much larger than one visible page.
function parts(data: Uint8Array, wanted: Set<string>, images = false, thumbnail = false) {
  let entries = 0, left = (thumbnail ? 1 : images ? 24 : 8) * MiB;
  const sizes = new Map<string, number>();
  const files = unzipSync(data, { filter(entry) {
    if (++entries > 6000) invalid();
    if (!wanted.has(entry.name)) return false;
    const n = entry.originalSize;
    if (sizes.has(entry.name) || n < 1 || entry.size > data.length || (entry.compression === 0 && entry.size !== n)
        || n > left || n > (images ? 12 : 6) * MiB) {
      if (images) return false;
      invalid();
    }
    sizes.set(entry.name, n);
    left -= n;
    return true;
  } });
  for (const [key, length] of sizes) if (files[key]?.length !== length) invalid();
  return files;
}

function xml(bytes: Uint8Array, name: string) {
  const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  if (/<!DOCTYPE|<!ENTITY/i.test(source) || source.split('<', 100001).length > 100000) invalid();
  const doc = new DOMParser().parseFromString(source, 'application/xml');
  if (!doc.documentElement || tag(doc.documentElement) !== name || doc.querySelector('parsererror')) invalid();
  return doc.documentElement;
}

const relFile = (part: string) => part.replace(/([^/]+)$/, '_rels/$1.rels');
function relations(part: string, bytes?: Uint8Array) {
  const byId = new Map<string, string>();
  if (!bytes) return byId;
  for (const rel of children(xml(bytes, 'Relationships'), 'Relationship')) {
    const target = attr(rel, 'Target');
    if (!target || /^external$/i.test(attr(rel, 'TargetMode')) || /[:\\?#\x00-\x1f]|^\/\//.test(target)) continue;
    // Resolve package-relative paths as keys only, never as URLs.
    const path = target.startsWith('/') ? [] : part.split('/').slice(0, -1);
    for (const token of target.split('/')) {
      if (token === '..') {
        if (!path.length) invalid();
        path.pop();
      } else if (token && token !== '.') path.push(token);
    }
    byId.set(attr(rel, 'Id'), path.join('/'));
  }
  return byId;
}

function pagePart(data: Uint8Array, file: string, name: string) {
  const files = parts(data, new Set([file, relFile(file)]));
  if (!files[file]) invalid();
  return { root: xml(files[file], name), links: relations(file, files[relFile(file)]) };
}
type Part = ReturnType<typeof pagePart>;
function related(data: Uint8Array, part: Part | undefined, pattern: RegExp, name: string) {
  if (!part) return;
  const path = Array.from(part.links.values()).find(p => pattern.test(p));
  if (path) return pagePart(data, path, name);
}

function colors(theme?: Element) {
  const palette = new Map([['dk1','#000000'], ['lt1','#ffffff'], ['accent1','#3366aa']]);
  const scheme = first(theme, 'clrScheme');
  for (const entry of Array.from(scheme?.children || [])) {
    const value = attr(child(entry,'srgbClr'),'val') || attr(child(entry,'sysClr'),'lastClr');
    if (/^[a-f0-9]{6}$/i.test(value)) palette.set(tag(entry), '#' + value);
  }
  for (const [from, to] of [['tx1','dk1'],['tx2','dk2'],['bg1','lt1'],['bg2','lt2']])
    if (palette.has(to)) palette.set(from, palette.get(to)!);
  return (source: Node) => {
    const node = child(source, 'solidFill') || source;
    const rgb = attr(child(node, 'srgbClr'), 'val');
    return /^[a-f0-9]{6}$/i.test(rgb) ? '#' + rgb : palette.get(attr(child(node, 'schemeClr'), 'val'));
  };
}

function paragraphs(body: Element, title: boolean, centered: boolean, scale: number,
  color: ReturnType<typeof colors>, defaults: Node, fontRef: Node) {
  const result: Paragraph[] = [];
  for (const p of children(body, 'p')) {
    const props = child(p, 'pPr');
    const align = attr(props,'algn') || attr(defaults, 'algn') || attr(child(body,'bodyPr'),'anchorCtr');
    const runs: Paragraph['runs'] = [];
    const bullet = attr(child(props, 'buChar'), 'char');
    for (const r of Array.from(p.children)) {
      const name = tag(r);
      if (!['r','fld','br'].includes(name)) continue;
      const text = name === 'br' ? '\n' : child(r, 't')?.textContent;
      if (!text) continue;
      const pr = child(r, 'rPr');
      const def = child(props,'defRPr') || child(defaults,'defRPr');
      const size = num(pr,'sz',num(def,'sz', title ? 3600 : 2000));
      runs.push({ text: !runs.length && bullet ? bullet + ' ' + text : text,
        font: Math.max(4, Math.min(240, size * 127 * scale)),
        bold: (attr(pr,'b') || attr(def,'b')) === '1', italic: attr(pr,'i') === '1',
        color: color(pr) || color(fontRef) || color(def) });
    }
    if (runs.length) result.push({ runs, align: align === 'ctr' || (!align && centered) ? 'center' :
      align === 'r' ? 'right' : 'left' });
  }
  return result;
}

function bitmap(bytes: Uint8Array) {
  // Only raster formats with a recognizable signature. No SVG, HTML or linked content.
  const signature = bytes.length >= 12 ? new DataView(bytes.buffer, bytes.byteOffset, bytes.length) : undefined;
  if (!signature) return;
  const magic = signature.getUint32(0);
  const type = magic === 0x89504e47 && signature.getUint32(4) === 0x0d0a1a0a ? 'image/png'
    : magic >>> 8 === 0xffd8ff ? 'image/jpeg' : magic === 0x47494638 ? 'image/gif'
    : magic === 0x52494646 && signature.getUint32(8) === 0x57454250 ? 'image/webp' : '';
  if (type) return new Blob([bytes.slice()], {type});
}

function renderSlide(data: Uint8Array, slide: Part, layout: Part | undefined, master: Part | undefined,
  color: ReturnType<typeof colors>, scale: number, height: number, thumbnail: boolean): Slide {
  const page: Slide = { background: '#ffffff', items: [], text: [], images: new Map(), partial: false };
  const images = new Set<string>();
  const readImage = (part: Part, node: Node) => {
    const target = part.links.get(attr(first(node, 'blip'), 'r:embed'));
    if (!target || !/^ppt\/media\/[^/]+\.(png|jpe?g|gif|webp)$/i.test(target) || images.size >= 60) {
      page.partial = true;
      return;
    }
    images.add(target);
    return target;
  };
  const layers = [slide, layout, master].filter((p): p is Part => !!p);
  for (const part of layers) {
    const bg = child(child(part.root, 'cSld'), 'bg');
    if (!bg) continue;
    page.background = color(child(bg, 'bgPr')) || color(child(bg, 'bgRef')) || page.background;
    if (first(bg, 'blip')) page.items.push({x:0,y:0,w:960,h:height,image:readImage(part,bg)});
    break;
  }
  const tree = (part?: Part) => child(child(part?.root, 'cSld'), 'spTree');
  const placeholders = (part?: Part) => {
    const map = new Map<string, Element>();
    for (const sp of children(tree(part), 'sp')) {
      const ph = first(sp, 'ph');
      if (ph) map.set(attr(ph,'idx') || '0', sp);
    }
    return map;
  };
  const layoutSlots = placeholders(layout), masterSlots = placeholders(master);
  const textProps = child(master?.root, 'txStyles');
  let itemBudget = 800, textBudget = 120_000;
  function walk(part: Part, parent: Node, x: number, y: number, sx: number, sy: number, depth = 0) {
    if (depth > 12) { page.partial = true; return; }
    for (const node of Array.from(parent?.children || [])) {
      if (--itemBudget < 0 || textBudget < 0) { page.partial = true; break; }
      const shape = tag(node);
      if (!['sp', 'pic', 'graphicFrame', 'grpSp', 'cxnSp'].includes(shape)) continue;
      const group = shape === 'grpSp';
      const ph = !group && first(node, 'ph');
      if (ph && part !== slide) continue;
      const key = ph ? attr(ph, 'idx') || '0' : '';
      const slot = layoutSlots.get(key);
      const type = (ph && attr(ph, 'type')) || attr(first(slot, 'ph'),'type');
      const title = type === 'title' || type === 'ctrTitle';
      const layoutStyle = child(slot,'spPr');
      const style = child(node, group ? 'grpSpPr' : 'spPr');
      const transform = child(style,'xfrm') || child(node,'xfrm') || child(layoutStyle,'xfrm')
        || child(child(masterSlots.get(key),'spPr'),'xfrm');
      const off = child(transform,'off'), ext = child(transform,'ext');
      const box: SlideItem = {
        x:x + num(off,'x') * sx, y:y + num(off,'y') * sy,
        w:num(ext,'cx') * sx, h:num(ext,'cy') * sy, angle:num(transform,'rot') / 60000,
      };
      if (group) {
        const origin = child(transform,'chOff'), size = child(transform, 'chExt');
        const ax = box.w / num(size, 'cx') || sx, ay = box.h / num(size,'cy') || sy;
        if (!Number.isFinite(ax + ay)) { page.partial = true; continue; }
        walk(part, node, box.x - num(origin,'x') * ax, box.y - num(origin,'y') * ay, ax, ay, depth + 1);
        continue;
      }
      if (attr(first(node,'cNvPr'),'hidden') === '1') continue;
      const body = child(node, 'txBody');
      const styleRef = child(node, 'style');
      const table = shape === 'graphicFrame' ? first(node, 'tbl') : undefined;
      if (table) {
        box.rows = children(table,'tr').map(row => children(row,'tc').map(cell =>
          descendants(cell,'t').map(el => el.textContent).join('')));
        for (const row of box.rows) {
          const line = row.join(' · ');
          textBudget -= line.length;
          if (part === slide) page.text.push(line);
        }
      } else if (shape === 'graphicFrame') {
        page.partial = true;
        continue;
      }
      if (body) {
        const settings = child(body, 'bodyPr');
        const centered = type === 'ctrTitle' || type === 'subTitle';
        const defaults = child(child(body,'lstStyle'),'lvl1pPr') || child(child(child(slot,'txBody'),'lstStyle'),'lvl1pPr')
          || child(child(textProps, title ? 'titleStyle' : ph ? 'bodyStyle' : 'otherStyle'),'lvl1pPr');
        box.paragraphs = paragraphs(body, title, centered, scale, color, defaults, child(styleRef, 'fontRef'));
        box.anchor = attr(settings,'anchor') || attr(first(slot, 'bodyPr'),'anchor') || (title ? 'ctr' : 't');
        box.padding = ['tIns','rIns','bIns','lIns'].map((key,i) =>
          Math.max(0, Math.min(120, num(settings,key, i%2 ? 91440 : 45720) * scale)) + 'px').join(' ');
        for (const p of box.paragraphs) {
          const line = p.runs.map(r=>r.text).join('');
          textBudget -= line.length;
          if (part === slide) page.text.push(line);
        }
      }
      if (!(box.w > 0 && box.h > 0) || box.w > 9600 || box.h > height * 10) {
        if (body || table || shape === 'pic') page.partial = true;
        continue;
      }
      if (shape === 'pic' || child(style,'blipFill')) box.image = readImage(part, node);
      box.kind = attr(child(style,'prstGeom'), 'prst');
      const fill = child(styleRef,'fillRef');
      box.fill = color(style) || (!child(style,'noFill') && num(fill,'idx') ? color(fill) : undefined);
      box.line = color(child(style, 'ln'));
      if (box.image || box.rows || box.paragraphs?.length || box.fill || box.line) page.items.push(box);
    }
  }
  if (attr(slide.root,'showMasterSp') !== '0') {
    if (master && attr(layout?.root,'showMasterSp') !== '0') walk(master,tree(master),0,0,scale,scale);
    if (layout) walk(layout,tree(layout),0,0,scale,scale);
  }
  walk(slide,tree(slide),0,0,scale,scale);
  if (images.size) {
    let files;
    try { files = parts(data, images, true, thumbnail); }
    catch { page.partial = true; return page; }
    for (const path of images) {
      const image = files[path] && bitmap(files[path]);
      if (image) page.images.set(path, image);
      else page.partial = true;
    }
  }
  return page;
}

export function openPresentation(data: Uint8Array, name: string): Presentation {
  if (data.length < 22 || data.length > PRESENTATION_LIMIT) invalid();
  if (data[0] === 0xd0 && data[1] === 0xcf) {
    const ppt = binarySlides(data);
    return textDeck(ppt.count, ppt.text);
  }
  if (data[0] !== 0x50 || data[1] !== 0x4b) invalid();
  if (/\.odp$/i.test(name)) {
    const content = parts(data, new Set(['content.xml']))['content.xml'];
    const doc = xml(content, 'document-content');
    const pages = children(child(child(doc,'body'),'presentation'),'page');
    return textDeck(pages.length, index => descendants(pages[index], 'p').filter(p => {
      for (let el = p.parentElement; el && el !== pages[index]; el = el.parentElement)
        if (['notes','annotation'].includes(tag(el))) return false;
      return true;
    }).map(p => p.textContent?.trim() || '').filter(Boolean));
  }
  const pres = pagePart(data, 'ppt/presentation.xml', 'presentation');
  const ids = children(child(pres.root,'sldIdLst'), 'sldId');
  if (!ids.length || ids.length > 2000) invalid();
  const slides = ids.map(id => pres.links.get(attr(id, 'r:id')));
  const size = child(pres.root,'sldSz');
  const width = num(size,'cx',12192000), scale = 960 / width;
  const height = num(size,'cy',6858000) * scale;
  if (width < 100000 || !(height >= 100 && height <= 4800)) invalid();
  let previous: { part: string; layout?: Part; master?: Part; color: ReturnType<typeof colors>; partial: boolean } | undefined;
  return {
    count: slides.length, width: 960, height, textOnly: false,
    page(index, thumbnail = false) {
      const path = slides[index];
      if (!path || !/^ppt\/slides\/[^/]+\.xml$/i.test(path)) return invalid();
      const slide = pagePart(data, path, 'sld');
      const part = Array.from(slide.links.values()).find(p => /^ppt\/slideLayouts\/[^/]+\.xml$/i.test(p)) || '';
      if (previous?.part !== part) {
        // A broken template should not hide the slide's own text and shapes.
        let layout, master, theme, partial = false;
        try {
          layout = part ? pagePart(data, part, 'sldLayout') : undefined;
          master = related(data, layout, /^ppt\/slideMasters\/[^/]+\.xml$/i, 'sldMaster');
          theme = related(data, master, /^ppt\/theme\/[^/]+\.xml$/i, 'theme');
        } catch { partial = true; }
        previous = { part, layout, master, color: colors(theme?.root), partial };
      }
      const page = renderSlide(data, slide, previous.layout, previous.master, previous.color, scale, height, thumbnail);
      page.partial ||= previous.partial;
      return page;
    },
  };
}
