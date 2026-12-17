// Wait through a diagonal start. Once locked, don't reclassify a vertical scroll.
export function swipeIntent(x: number, y: number, open: boolean) {
  const forward = open ? -x : x;
  const vertical = Math.abs(y);
  if (Math.max(Math.abs(x), vertical) < 7) return 'wait';
  if (forward > vertical * 1.2) return 'drag';
  if (forward < -8 || vertical > Math.abs(x) * 1.4 || vertical >= 22) return 'cancel';
  return 'wait';
}

export function settleDrawer(open: boolean, distance: number, width: number, velocity: number) {
  const direction = open ? -1 : 1;
  if (distance * direction < 24 || velocity * direction < -0.45) return open;
  return distance * direction >= width * .2 || velocity * direction >= .35 ? !open : open;
}

const excluded = [
  'dialog', '[role=dialog]', 'input', 'select', 'textarea', '[contenteditable]', '[role=slider]',
  'a', 'button:not(.session-card,.drawer-backdrop)', '.composer-wrap', '.custom-select', '.engine-picker',
  'pre', 'table', '.markdown-table-scroll', '.diff-preview-grid', 'img', 'video', 'audio', 'iframe', 'canvas',
].join(',');

type Swipe = {
  id: number; open: boolean; width: number; dragging: boolean; toggle: Element | null;
  x: number; y: number; prevX: number; time: number; speed: number;
};

export function attachDrawerSwipe(shell: HTMLElement, setOpen: (open: boolean) => void) {
  const drawer = shell.querySelector<HTMLElement>('.sidebar')!;
  const backdrop = shell.querySelector<HTMLElement>('.drawer-backdrop')!;
  let swipe: Swipe | undefined;
  let suppressClick = false;

  function reset() {
    const active = swipe;
    swipe = undefined;
    if (!active?.dragging) return;
    if (shell.hasPointerCapture(active.id)) shell.releasePointerCapture(active.id);
    drawer.style.removeProperty('transform');
    backdrop.style.removeProperty('opacity');
    shell.classList.remove('drawer-dragging');
  }

  function start(event: PointerEvent) {
    reset();
    suppressClick = false;
    const target = event.target;
    if (event.pointerType !== 'touch' || !event.isPrimary || !matchMedia('(max-width:760px)').matches ||
        !(target instanceof Element)) return;
    const toggle = target.closest('[data-drawer-toggle]');
    if (!toggle && (target.closest(excluded) || window.getSelection()?.isCollapsed === false ||
        (window.visualViewport?.scale ?? 1) > 1.01)) return;
    const { clientX: x, clientY: y } = event;
    const open = drawer.classList.contains('open');
    if (x < 16 || (!open && !target.closest('.conversation,.engine-work'))) return;
    // A wide code block must keep native horizontal scrolling. Don't disqualify
    // the entire vertical list just because one descendant overflows.
    const root = target.closest('.message-list,.session-list,.engine-history,.engine-list') || shell;
    for (let node: Element | null = target; node && node !== root; node = node.parentElement) {
      if (node.scrollWidth > node.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(node).overflowX)) return;
    }
    swipe = { id: event.pointerId, open, width: drawer.offsetWidth, dragging: false, toggle,
      x, y, prevX: x, time: event.timeStamp, speed: 0 };
  }

  function move(event: PointerEvent) {
    const s = swipe;
    if (!s || event.pointerId !== s.id) return;
    if (drawer.classList.contains('open') !== s.open) return reset();
    const dx = event.clientX - s.x;
    if (!s.dragging) {
      const intent = swipeIntent(dx, event.clientY - s.y, s.open);
      if (intent === 'wait') return;
      if (intent === 'cancel' || window.getSelection()?.isCollapsed === false) return reset();
      s.dragging = true;
      suppressClick = true;
      // Only capture after locking. Taps must still reach the original session.
      if (event.isTrusted) shell.setPointerCapture(s.id);
      shell.classList.add('drawer-dragging');
    }
    const elapsed = event.timeStamp - s.time;
    if (elapsed >= 12) {
      s.speed = (event.clientX - s.prevX) / elapsed;
      s.prevX = event.clientX;
      s.time = event.timeStamp;
    }
    const offset = Math.min(0, Math.max(-s.width, dx - (s.open ? 0 : s.width)));
    drawer.style.transform = 'translateX(' + offset + 'px)';
    backdrop.style.opacity = String(1 + offset / s.width);
  }

  function end(event: PointerEvent) {
    const s = swipe;
    if (!s || event.pointerId !== s.id) return;
    // After a diagonal swipe the browser may omit the next synthetic click.
    if (!s.dragging && s.toggle && event.target instanceof Element && s.toggle.contains(event.target) &&
        Math.hypot(event.clientX - s.x, event.clientY - s.y) < 7) {
      suppressClick = true;
      setOpen(!s.open);
    } else if (s.dragging && drawer.classList.contains('open') === s.open) {
      setOpen(settleDrawer(s.open, event.clientX - s.x, s.width, event.timeStamp - s.time < 90 ? s.speed : 0));
    }
    reset();
  }

  function click(event: MouseEvent) {
    if (!suppressClick || !event.detail) return;
    suppressClick = false;
    event.preventDefault();
    event.stopPropagation();
  }

  shell.addEventListener('pointerdown', start);
  shell.addEventListener('pointermove', move);
  shell.addEventListener('pointerup', end);
  shell.addEventListener('pointercancel', reset);
  shell.addEventListener('click', click, true);
  window.addEventListener('resize', reset);
  return () => {
    reset();
    shell.removeEventListener('pointerdown', start);
    shell.removeEventListener('pointermove', move);
    shell.removeEventListener('pointerup', end);
    shell.removeEventListener('pointercancel', reset);
    shell.removeEventListener('click', click, true);
    window.removeEventListener('resize', reset);
  };
}
