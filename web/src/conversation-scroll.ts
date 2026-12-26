type Anchor = {
  id: string;
  row: HTMLElement;
  offset: number;
  part?: { node: HTMLElement; index: number; signature: string };
};
const READING_PARTS = 'p, pre, li, figure, tr, h1, h2, h3, h4, h5, h6, .message-image-state';
const signature = (node: HTMLElement) => `${node.tagName}:${(node.textContent || '').slice(0, 160)}`;

// Parts are in document order. Find the last start at/before the reading edge,
// so a paragraph inside a list takes precedence over its containing list item.
function readingIndex(parts: NodeListOf<HTMLElement>, top: number) {
  let lo = 0, hi = parts.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (parts[mid].getBoundingClientRect().top <= top) lo = mid + 1;
    else hi = mid;
  }
  if (lo && parts[lo - 1].getBoundingClientRect().bottom > top) return lo - 1;
  return lo;
}

/** Own scroll corrections so layout changes cannot masquerade as user scrolling. */
export class ConversationScroll {
  following = true;
  towardHistory = false;
  forceBottom = false;
  private anchors: Anchor[] = [];
  private lastTop: number | null = null;
  private pendingScroll = false;
  private inputPrepared = false;
  private suspended = false;
  private height = 0;
  private windowHeight = 0;
  private rows?: NodeListOf<HTMLElement>;
  private parts = new WeakMap<HTMLElement, NodeListOf<HTMLElement>>();

  reset() {
    this.following = true;
    this.towardHistory = false;
    this.forceBottom = false;
    this.anchors = [];
    this.lastTop = null;
    this.pendingScroll = false;
    this.inputPrepared = false;
    this.height = this.windowHeight = 0;
    this.invalidate();
  }

  private invalidate() {
    this.rows = undefined;
    this.parts = new WeakMap();
  }

  private remember(root: HTMLElement) {
    this.lastTop = root.scrollTop;
    this.height = root.scrollHeight;
    this.windowHeight = root.clientHeight;
  }

  private partsFor(row: HTMLElement) {
    let parts = this.parts.get(row);
    if (!parts) {
      parts = row.querySelectorAll?.<HTMLElement>(READING_PARTS);
      if (parts) this.parts.set(row, parts);
    }
    return parts;
  }

  capture(root: HTMLElement, reuseRows = false) {
    if (!reuseRows) this.invalidate();
    if (this.suspended || root.clientHeight <= 0) return;
    this.remember(root);
    if (this.following) { this.anchors = []; return; }
    const top = root.getBoundingClientRect().top;
    const anchors: Anchor[] = [];
    const rows = this.rows ??= root.querySelectorAll<HTMLElement>('[data-timeline-id]');
    let start = 0, end = rows.length;
    while (start < end) {
      const mid = (start + end) >>> 1;
      if (rows[mid].getBoundingClientRect().bottom <= top) start = mid + 1;
      else end = mid;
    }
    for (let i = start; i < rows.length; i++) {
      const row = rows[i];
      const rect = row.getBoundingClientRect();
      if (rect.bottom <= top) continue;
      const id = row.dataset.timelineId!;
      // Only index the reading row. Keep the next row as a fallback if it disappears.
      if (!anchors.length) {
        const parts = this.partsFor(row);
        if (parts?.length) {
          const index = readingIndex(parts, top);
          const node = parts[index];
          if (node) {
            const partRect = node.getBoundingClientRect();
            if (partRect.top < top + root.clientHeight && partRect.bottom > top) {
              anchors.push({ id, row, offset: partRect.top - top, part: { node, index, signature: signature(node) } });
            }
          }
        }
      }
      anchors.push({ id, row, offset: rect.top - top });
      if (row !== anchors[0].row) break;
    }
    this.anchors = anchors;
  }

  pause(root: HTMLElement, input = false) {
    // Passive wheel/touch listeners can run after the compositor has moved.
    // Do not consume the scroll event that exposes the jump button and pagination.
    if (input && this.lastTop !== null && this.lastTop - root.scrollTop >= 1 && !this.clamped(root)) {
      this.pendingScroll = true;
      this.towardHistory = true;
    }
    this.inputPrepared = input && !this.pendingScroll;
    this.following = false;
    this.forceBottom = false;
    this.capture(root);
  }

  private clamped(root: HTMLElement) {
    const max = Math.max(0, root.scrollHeight - root.clientHeight);
    return this.lastTop !== null && this.lastTop > max && Math.abs(root.scrollTop - max) < 1;
  }

  onScroll(root: HTMLElement) {
    if (this.suspended || root.clientHeight <= 0) return false;
    const pending = this.pendingScroll;
    this.pendingScroll = false;
    if (!pending && this.lastTop !== null && Math.abs(root.scrollTop - this.lastTop) < 1) return false;
    if (this.lastTop !== null && Math.abs(root.scrollTop - this.lastTop) >= 1) {
      this.towardHistory = root.scrollTop < this.lastTop;
    }
    this.inputPrepared = false;
    const resized = this.height !== root.scrollHeight || this.windowHeight !== root.clientHeight;
    if (!pending && resized) {
      this.restore(root);
      if (!this.pendingScroll) return false;
      this.pendingScroll = false;
    }
    this.following = root.scrollHeight - root.scrollTop - root.clientHeight <= 2;
    this.forceBottom = false;
    this.capture(root, !resized);
    return true;
  }

  private resolve(root: HTMLElement, anchor: Anchor) {
    const { id, part } = anchor;
    let row = anchor.row;
    if (!row.isConnected || !root.contains(row) || row.dataset.timelineId !== id) {
      const rows = this.rows ??= root.querySelectorAll<HTMLElement>('[data-timeline-id]');
      const replacement = Array.from(rows).find(item => item.dataset.timelineId === id);
      if (!replacement) return;
      row = anchor.row = replacement;
    }
    if (!part) return row;
    if (part.node.isConnected && row.contains(part.node) && signature(part.node).startsWith(part.signature)) return part.node;
    const parts = this.partsFor(row);
    if (!parts) return;
    // Markdown may be replaced wholesale. Prefer the nearest matching occurrence.
    for (let d = 0; d < Math.max(parts.length, part.index + 1); d++) {
      for (const index of d ? [part.index - d, part.index + d] : [part.index]) {
        const node = parts[index];
        if (node && signature(node) === part.signature) {
          part.index = index;
          return part.node = node;
        }
      }
    }
  }

  restore(root: HTMLElement, waking = false) {
    if (this.suspended || root.clientHeight <= 0) return;
    this.invalidate();
    // A tap, a short list or an inner scroller may consume a gesture without
    // moving the conversation. In that case keep following the live edge.
    if (this.inputPrepared && this.lastTop === root.scrollTop) this.following = true;
    this.inputPrepared = false;
    // Native scrolling may already have left the live edge before the first
    // scroll event. A simultaneous update must not snap it back to the bottom.
    if (this.following && !this.forceBottom && !waking && this.lastTop !== null &&
        this.windowHeight === root.clientHeight && this.lastTop - root.scrollTop >= 1 && !this.clamped(root)) {
      this.following = false;
    }
    if (this.forceBottom || this.following) {
      this.forceBottom = false;
      this.following = true;
      this.anchors = [];
      if (root.scrollHeight - root.clientHeight - root.scrollTop > 1) root.scrollTop = root.scrollHeight;
    } else {
      const top = root.getBoundingClientRect().top;
      // The compositor can move before the scroll event reaches React. Preserve
      // that movement, including momentum. A layout clamp or wake is not input.
      const moved = waking || this.lastTop === null || this.clamped(root) ? 0 : root.scrollTop - this.lastTop;
      for (const anchor of this.anchors) {
        const node = this.resolve(root, anchor);
        if (!node) continue;
        const rect = node.getBoundingClientRect();
        if (rect.bottom <= rect.top) continue;
        const delta = rect.top - top - anchor.offset + moved;
        // A rubber-band offset above the first row isn't part of the history.
        if (Math.abs(delta) >= 1) root.scrollTop = Math.max(0, root.scrollTop) + delta;
        break;
      }
      // Never replace a good anchor with a temporary shorter snapshot.
      if (Math.abs(moved) >= 1) {
        this.pendingScroll = true;
        this.towardHistory = moved < 0;
        this.capture(root, true);
        return;
      }
    }
    this.remember(root);
  }

  resize(root: HTMLElement) {
    // React may already have measured and compensated this exact resize before paint.
    if (this.height !== root.scrollHeight || this.windowHeight !== root.clientHeight) this.restore(root);
  }

  suspend(root: HTMLElement) {
    if (!this.anchors.length) this.capture(root);
    this.suspended = true;
  }

  latest(root: HTMLElement) {
    this.pendingScroll = false;
    this.following = true;
    this.forceBottom = true;
    this.restore(root);
  }

  resume(root: HTMLElement) {
    this.suspended = false;
    this.restore(root, true);
  }
}
