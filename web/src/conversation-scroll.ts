type Anchor = { id: string; offset: number; part?: { index: number; signature: string } };
const READING_PARTS = 'p, pre, li, figure, table, .message-image-state';
const signature = (node: HTMLElement) => `${node.tagName}:${(node.textContent || '').slice(0, 160)}`;

/** Own scroll corrections so layout changes cannot masquerade as user scrolling. */
export class ConversationScroll {
  following = true;
  forceBottom = false;
  private anchors: Anchor[] = [];
  private lastTop: number | null = null;
  private suspended = false;
  private height = 0;
  private windowHeight = 0;
  private rows?: NodeListOf<HTMLElement>;

  reset() {
    this.following = true;
    this.forceBottom = false;
    this.anchors = [];
    this.lastTop = null;
    this.height = this.windowHeight = 0;
    this.rows = undefined;
  }

  capture(root: HTMLElement, reuseRows = false) {
    if (!reuseRows) this.rows = undefined;
    if (this.suspended || root.clientHeight <= 0) return;
    this.lastTop = root.scrollTop;
    this.height = root.scrollHeight;
    this.windowHeight = root.clientHeight;
    if (this.following) { this.anchors = []; return; }
    const top = root.getBoundingClientRect().top;
    const anchors: Anchor[] = [];
    const rows = this.rows ??= root.querySelectorAll<HTMLElement>('[data-timeline-id]');
    if (!rows.length) return;
    // Rows are in timeline order. Avoid measuring every earlier message on a swipe.
    let start = 0, end = rows.length;
    while (start < end) {
      const mid = (start + end) >>> 1;
      if (rows[mid].getBoundingClientRect().bottom <= top) start = mid + 1;
      else end = mid;
    }
    for (let i = start; i < rows.length; i++) {
      const node = rows[i];
      const rect = node.getBoundingClientRect();
      if (rect.bottom <= top) continue;
      // A single reply can contain an image above the currently read paragraph.
      // Its outer top stays fixed when that image loads; anchor the paragraph.
      const parts = [...(node.querySelectorAll?.<HTMLElement>(READING_PARTS) || [])];
      const index = parts.findIndex((part) => part.getBoundingClientRect().bottom > top);
      if (index >= 0) anchors.push({
        id: node.dataset.timelineId!, offset: parts[index].getBoundingClientRect().top - top,
        part: { index, signature: signature(parts[index]) },
      });
      anchors.push({ id: node.dataset.timelineId!, offset: rect.top - top });
      if (anchors.length >= 3) break;
    }
    if (anchors.length) this.anchors = anchors;
  }

  pause(root: HTMLElement) {
    this.following = false;
    this.forceBottom = false;
    this.capture(root);
  }

  onScroll(root: HTMLElement) {
    if (this.suspended || root.clientHeight <= 0) return false;
    if (this.lastTop !== null && Math.abs(root.scrollTop - this.lastTop) < 1) return false;
    if (this.following && this.height && (this.height !== root.scrollHeight || this.windowHeight !== root.clientHeight)) {
      this.restore(root);
      return false;
    }
    // Resume only at the bottom, not while reading within the old 180px zone.
    this.following = root.scrollHeight - root.scrollTop - root.clientHeight <= 2;
    this.forceBottom = false;
    this.capture(root, this.height === root.scrollHeight && this.windowHeight === root.clientHeight);
    return true;
  }

  restore(root: HTMLElement) {
    this.rows = undefined;
    if (this.suspended || root.clientHeight <= 0) return;
    if (this.forceBottom || this.following) {
      this.forceBottom = false;
      this.following = true;
      if (root.scrollHeight - root.clientHeight - root.scrollTop > 1) root.scrollTop = root.scrollHeight;
    } else {
      const rows = this.rows = root.querySelectorAll<HTMLElement>('[data-timeline-id]');
      const top = root.getBoundingClientRect().top;
      for (const anchor of this.anchors) {
        let node: HTMLElement | undefined;
        for (const row of rows) {
          if (row.dataset.timelineId === anchor.id) { node = row; break; }
        }
        if (!node) continue;
        if (anchor.part) {
          const parts = [...node.querySelectorAll<HTMLElement>(READING_PARTS)];
          const candidate = parts[anchor.part.index];
          node = candidate && signature(candidate) === anchor.part.signature ? candidate
            : parts.find((part) => signature(part) === anchor.part!.signature);
          if (!node) continue;
        }
        const delta = node.getBoundingClientRect().top - top - anchor.offset;
        if (Math.abs(delta) >= 1) root.scrollTop += delta;
        break;
      }
    }
    this.capture(root, true);
  }

  suspend(root: HTMLElement) {
    if (!this.anchors.length) this.capture(root);
    this.suspended = true;
  }

  latest(root: HTMLElement) {
    this.following = true;
    this.forceBottom = true;
    this.restore(root);
  }

  resume(root: HTMLElement) {
    this.suspended = false;
    this.restore(root);
  }
}
