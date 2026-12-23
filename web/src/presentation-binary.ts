// Read just the two named streams at the root of an MS-CFB document.
// Linked objects, macros, thumbnails, notes and previous slide revisions
// are never used as sources of preview text.
const invalid = () => { throw Error('presentation_invalid'); };
const utf16 = new TextDecoder('utf-16le');
const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

function streams(data: Uint8Array) {
  const header = view(data);
  const sectorSize = 2 ** header.getUint16(30, true);
  if (header.getUint32(0) !== 0xd0cf11e0 || header.getUint32(4) !== 0xa1b11ae1 ||
      ![512, 4096].includes(sectorSize) || header.getUint16(32, true) !== 6) invalid();
  const count = Math.floor(data.length / sectorSize) - 1;
  const sector = (n: number) => {
    if (n < 0 || n >= count) invalid();
    return data.subarray((n + 1) * sectorSize, (n + 2) * sectorSize);
  };
  const fatCount = header.getUint32(44, true);
  if (fatCount > Math.ceil(count * 4 / sectorSize) + 1) invalid();
  const fat: DataView[] = [];
  let dif = header, next = header.getUint32(68, true);
  while (fat.length < fatCount) {
    for (let i = dif === header ? 76 : 0; i < (dif === header ? 512 : sectorSize - 4) && fat.length < fatCount; i += 4)
      fat.push(view(sector(dif.getUint32(i, true))));
    if (fat.length < fatCount) {
      dif = view(sector(next));
      next = dif.getUint32(sectorSize - 4, true);
    }
  }
  function chain(id: number, length: number, mini?: { table: DataView; pool: Uint8Array }) {
    if (length < 0 || length > data.length) invalid();
    const result = new Uint8Array(length);
    const step = mini ? 64 : sectorSize;
    const seen = new Set<number>();
    let at = 0;
    while (at < length && id !== 0xfffffffe) {
      if (seen.has(id)) invalid();
      seen.add(id);
      const block = mini ? mini.pool.subarray(id * 64, id * 64 + 64) : sector(id);
      if (block.length !== step) invalid();
      result.set(block.subarray(0, length - at), at);
      at += step;
      id = mini ? mini.table.getUint32(id * 4, true) :
        fat[Math.floor(id * 4 / sectorSize)].getUint32(id * 4 % sectorSize, true);
    }
    return result.subarray(0, at);
  }
  const directory = chain(header.getUint32(48, true), Math.min(data.length, 2 * 1024 * 1024));
  const dir = view(directory);
  const entries = new Map<string, number>();
  const pending = [dir.getUint32(76, true)];
  const visited = new Set<number>();
  while (pending.length) {
    const id = pending.pop()!;
    if (id === 0xffffffff) continue;
    if (visited.has(id)) invalid();
    visited.add(id);
    const pos = id * 128;
    pending.push(dir.getUint32(pos + 68, true), dir.getUint32(pos + 72, true));
    const length = dir.getUint16(pos + 64, true);
    if (dir.getUint8(pos + 66) === 2 && length >= 2 && length <= 64)
      entries.set(utf16.decode(directory.subarray(pos, pos + length - 2)), pos);
  }
  if (entries.has('EncryptedPackage')) throw Error('presentation_locked');
  const mini = {
    table: view(chain(header.getUint32(60, true), header.getUint32(64, true) * sectorSize)),
    pool: chain(dir.getUint32(116, true), dir.getUint32(120, true)),
  };
  return (name: string) => {
    const pos = entries.get(name) ?? invalid();
    const size = dir.getUint32(pos + 120, true);
    const bytes = chain(dir.getUint32(pos + 116, true), size, size < 4096 ? mini : undefined);
    if (bytes.length !== size) invalid();
    return view(bytes);
  };
}

export function binarySlides(data: Uint8Array) {
  const stream = streams(data);
  const user = stream('Current User');
  if (user.getUint32(12, true) !== 0xe391c05f) throw Error('presentation_locked');
  const doc = stream('PowerPoint Document');
  const u32 = (at: number) => doc.getUint32(at, true);
  function record(offset: number, type?: number, limit = doc.byteLength) {
    const start = offset + 8, end = start + u32(offset + 4);
    const kind = doc.getUint16(offset + 2, true);
    if (end > limit || (type && kind !== type)) invalid();
    return { kind, start, end, instance: doc.getUint16(offset, true) >>> 4 };
  }
  type RecordInfo = ReturnType<typeof record>;
  function* children(parent: RecordInfo) {
    for (let i = parent.start; i < parent.end;) {
      const item = record(i, undefined, parent.end);
      yield item;
      i = item.end;
    }
  }

  // MS-PPT UserEditAtom points at a persist directory. Newer offsets win.
  const objects = new Map<number, number>();
  let edit = user.getUint32(16, true);
  const root = u32(edit + 24);
  let budget = 100_000;
  while (edit) {
    const u = record(edit, 0x0ff5);
    if (u.end - u.start < 28 || --budget < 0) invalid();
    const directory = record(u32(u.start + 12), 0x1772);
    for (let at = directory.start; at < directory.end;) {
      const packed = u32(at), id = packed & 0xfffff, n = packed >>> 20;
      at += 4;
      if (!n || at + n * 4 > directory.end || (budget -= n) < 0) invalid();
      for (let i = 0; i < n; i++, at += 4)
        if (!objects.has(id + i)) objects.set(id + i, u32(at));
    }
    const previous = u32(u.start + 8);
    if (previous >= edit) invalid();
    edit = previous;
  }
  const get = (id: number, type: number) => record(objects.get(id) ?? invalid(), type);
  const pages: { id: number; text: RecordInfo[] }[] = [];
  const isText = (kind: number) => kind === 0x0fa0 || kind === 0x0fa8;
  for (const list of children(get(root, 0x03e8))) {
    if (list.kind !== 0x0ff0 || list.instance !== 0) continue;
    for (const entry of children(list)) {
      if (entry.kind === 0x03f3) pages.push({ id: u32(entry.start), text: [] });
      else if (isText(entry.kind)) pages.at(-1)?.text.push(entry);
      if (pages.length > 2000 || --budget < 0) invalid();
    }
  }
  if (!pages.length) invalid();
  return {
    count: pages.length,
    text(index: number) {
      const page = pages[index];
      const lines = new Set<string>();
      let left = 100_000, records = 30_000;
      function add({ start, end, kind }: RecordInfo) {
        if (!left) return;
        const bytes = new Uint8Array(doc.buffer, doc.byteOffset + start, Math.min(end - start, left));
        left -= bytes.length;
        const text = kind === 0x0fa0 ? utf16.decode(bytes) : Array.from(bytes, b => String.fromCharCode(b)).join('');
        for (const line of text.split(/[\r\n\v]+/)) if (line.trim()) lines.add(line.trim());
      }
      // Some text belongs to the slide's own OfficeArt client textboxes.
      function shapes(parent: RecordInfo, depth: number) {
        if (depth > 20) invalid();
        for (const item of children(parent)) {
          if (--records < 0) invalid();
          if (parent.kind === 0xf00d && isText(item.kind)) add(item);
          if ([0x040c, 0xf002, 0xf003, 0xf004, 0xf00d].includes(item.kind)) shapes(item, depth + 1);
        }
      }
      page.text.forEach(add);
      shapes(get(page.id, 0x03ee), 0);
      return [...lines];
    },
  };
}
