export function drawerStartAllowed(x: number, viewportWidth: number, open: boolean) {
  return x >= 16 && (open || x <= viewportWidth / 3);
}

// Wait through small diagonal starts. Once locked, never switch axes.
export function swipeIntent(x: number, y: number, open: boolean) {
  const forward = open ? -x : x;
  const vertical = Math.abs(y);
  if (Math.max(Math.abs(x), vertical) < 7) return 'wait';
  if (forward >= 8 && forward > vertical) return 'drag';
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
  const mobile = matchMedia('(max-width:760px)');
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
    if (event.pointerType !== 'touch' || !event.isPrimary || !mobile.matches ||
        !(target instanceof Element)) return;
    const toggle = target.closest('[data-drawer-toggle]');
    if (!toggle && (target.closest(excluded) || window.getSelection()?.isCollapsed === false ||
        (window.visualViewport?.scale ?? 1) > 1.01)) return;
    const { clientX: x, clientY: y } = event;
    const open = drawer.classList.contains('open');
    if (!drawerStartAllowed(x, window.innerWidth, open) ||
        (!open && !target.closest('.conversation,.engine-work'))) return;
    // A wide code block must keep native horizontal scrolling. Don't disqualify
    // the entire vertical list just because one descendant overflows.
    const root = target.closest('.message-list,.session-list,.engine-history,.engine-list') || shell;
    for (let node: Element | null = target; node && node !== root; node = node.parentElement) {
      if (node.scrollWidth > node.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(node).overflowX)) return;
    }
    swipe = { id: event.pointerId, open, width: drawer.offsetWidth, dragging: false, toggle,
      x, y, prevX: x, time: event.timeStamp, speed: 0 };
  }

  function lock(s: Swipe, x: number, y: number, capture: boolean) {
    if (drawer.classList.contains('open') !== s.open) { reset(); return false; }
    if (s.dragging) return true;
    const intent = swipeIntent(x - s.x, y - s.y, s.open);
    if (intent === 'wait') return false;
    if (intent === 'cancel' || window.getSelection()?.isCollapsed === false) {
      reset();
      return false;
    }
    s.dragging = true;
    suppressClick = true;
    if (capture) shell.setPointerCapture(s.id);
    shell.classList.add('drawer-dragging');
    return true;
  }

  // Pointer capture routes events but doesn't stop a browser pan. Register before
  // contact so the first cancelable touchmove can reserve a confirmed drawer drag.
  function guardScroll(event: TouchEvent) {
    if (!swipe) return;
    if (event.touches.length !== 1) return reset();
    const point = event.touches[0];
    if (event.cancelable && lock(swipe, point.clientX, point.clientY, event.isTrusted)) {
      event.preventDefault();
    }
  }

  function move(event: PointerEvent) {
    const s = swipe;
    if (!s || event.pointerId !== s.id || !lock(s, event.clientX, event.clientY, event.isTrusted)) return;
    const dx = event.clientX - s.x;
    const elapsed = event.timeStamp - s.time;
    if (elapsed >= 12) {
      const speed = (event.clientX - s.prevX) / elapsed;
      // Smooth sampling jitter without carrying a flick across a pause or reversal.
      s.speed = elapsed < 80 && speed * s.speed > 0 ? s.speed * .35 + speed * .65 : speed;
      s.prevX = event.clientX;
      s.time = event.timeStamp;
    }
    const offset = Math.min(0, Math.max(-s.width, dx - (s.open ? 0 : s.width)));
    drawer.style.transform = 'translate3d(' + offset + 'px,0,0)';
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

  function bindScrollGuard() {
    reset();
    if (mobile.matches) shell.addEventListener('touchmove', guardScroll, { capture: true, passive: false });
    else shell.removeEventListener('touchmove', guardScroll, true);
  }
  bindScrollGuard();
  mobile.addEventListener('change', bindScrollGuard);
  shell.addEventListener('pointerdown', start);
  shell.addEventListener('pointermove', move);
  shell.addEventListener('pointerup', end);
  shell.addEventListener('pointercancel', reset);
  shell.addEventListener('click', click, true);
  window.addEventListener('resize', reset);
  return () => {
    reset();
    mobile.removeEventListener('change', bindScrollGuard);
    shell.removeEventListener('touchmove', guardScroll, true);
    shell.removeEventListener('pointerdown', start);
    shell.removeEventListener('pointermove', move);
    shell.removeEventListener('pointerup', end);
    shell.removeEventListener('pointercancel', reset);
    shell.removeEventListener('click', click, true);
    window.removeEventListener('resize', reset);
  };
}
