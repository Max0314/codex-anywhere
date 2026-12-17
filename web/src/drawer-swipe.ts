// Ignore ambiguous motion early so a vertical scroll cannot become a swipe mid-scroll.
export function swipeIntent(x: number, y: number, open: boolean) {
  if (Math.max(Math.abs(x), Math.abs(y)) < 9) return 'wait';
  return (open ? -x : x) > Math.abs(y) * 1.6 ? 'drag' : 'cancel';
}

export function settleDrawer(open: boolean, distance: number, width: number, velocity: number) {
  const direction = open ? -1 : 1;
  if (distance * direction < 28 || velocity * direction < -0.45) return open;
  return distance * direction >= width * .35 || velocity * direction >= .5 ? !open : open;
}

const excluded = [
  'dialog', '[role=dialog]', 'input', 'select', 'textarea', '[contenteditable]', '[role=slider]',
  'a', 'button:not(.session-card,.drawer-backdrop)', '.composer-wrap', '.custom-select', '.engine-picker',
  'pre', 'table', '.markdown-table-scroll', '.diff-preview-grid', 'img', 'video', 'audio', 'iframe', 'canvas',
].join(',');

export function attachDrawerSwipe(shell: HTMLElement, setOpen: (open: boolean) => void) {
  const drawer = shell.querySelector<HTMLElement>('.sidebar')!;
  const backdrop = shell.querySelector<HTMLElement>('.drawer-backdrop')!;
  let cancel: (() => void) | undefined;

  function start(event: TouchEvent) {
    cancel?.();
    const target = event.target;
    if (event.touches.length !== 1 || !matchMedia('(max-width:760px)').matches ||
        !(target instanceof Element) || target.closest(excluded) || window.getSelection()?.isCollapsed === false ||
        (window.visualViewport?.scale ?? 1) > 1.01) return;
    const { clientX: x, clientY: y } = event.touches[0];
    const open = drawer.classList.contains('open');
    if (x < 28 || x > window.innerWidth - 28 || (!open && !target.closest('.message-list,.topbar,.engine-work,.conversation'))) return;
    for (let node: Element | null = target; node && node !== shell; node = node.parentElement) {
      if (node.scrollWidth > node.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(node).overflowX)) return;
    }
    const width = drawer.offsetWidth;
    let dragging = false;
    let prevX = x, prevTime = event.timeStamp, speed = 0;
    function reset() {
      shell.removeEventListener('touchmove', move);
      shell.removeEventListener('touchend', end);
      shell.removeEventListener('touchcancel', reset);
      window.removeEventListener('resize', reset);
      cancel = undefined;
      if (!dragging) return;
      drawer.style.removeProperty('transform');
      backdrop.style.removeProperty('opacity');
      shell.classList.remove('drawer-dragging');
    }
    function move(e: TouchEvent) {
      if (e.touches.length !== 1 || !e.cancelable || drawer.classList.contains('open') !== open) return reset();
      const touch = e.touches[0];
      const dx = touch.clientX - x;
      if (!dragging) {
        const intent = swipeIntent(dx, touch.clientY - y, open);
        if (intent === 'wait') return;
        if (intent === 'cancel' || window.getSelection()?.isCollapsed === false) return reset();
        dragging = true;
        shell.classList.add('drawer-dragging');
      }
      e.preventDefault();
      const elapsed = e.timeStamp - prevTime;
      if (elapsed >= 12) {
        speed = (touch.clientX - prevX) / elapsed;
        prevX = touch.clientX;
        prevTime = e.timeStamp;
      }
      const offset = Math.min(0, Math.max(-width, dx - (open ? 0 : width)));
      drawer.style.transform = 'translateX(' + offset + 'px)';
      backdrop.style.opacity = String(1 + offset / width);
    }
    function end(e: TouchEvent) {
      if (dragging && e.changedTouches.length && drawer.classList.contains('open') === open) {
        if (e.cancelable) e.preventDefault();
        setOpen(settleDrawer(open, e.changedTouches[0].clientX - x, width, e.timeStamp - prevTime < 90 ? speed : 0));
      }
      reset();
    }
    cancel = reset;
    shell.addEventListener('touchmove', move, { passive: false });
    shell.addEventListener('touchend', end, { passive: false });
    shell.addEventListener('touchcancel', reset);
    window.addEventListener('resize', reset);
  }
  shell.addEventListener('touchstart', start, { passive: true });
  return () => {
    cancel?.();
    shell.removeEventListener('touchstart', start);
  };
}
