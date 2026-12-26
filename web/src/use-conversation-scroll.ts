import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { ConversationScroll } from './conversation-scroll';

export function useConversationScroll(
  rootRef: RefObject<HTMLDivElement | null>, contentRef: RefObject<HTMLDivElement | null>,
  scope: string, bootstrapPending: boolean, timeline: unknown, earlier?: unknown,
) {
  const controllerRef = useRef<ConversationScroll | null>(null);
  const controller = controllerRef.current ??= new ConversationScroll();
  useLayoutEffect(() => { controller.reset(); }, [controller, scope]);
  // Correct React updates before paint; ResizeObserver covers deferred images,
  // diagrams and composer resizing without a second, stale animation-frame jump.
  useLayoutEffect(() => {
    if (rootRef.current) controller.restore(rootRef.current);
  }, [bootstrapPending, controller, rootRef, scope, timeline, earlier]);
  useEffect(() => {
    const root = rootRef.current;
    const content = contentRef.current;
    if (!root || !content) return undefined;
    const pauseOnWheel = (event: WheelEvent) => {
      if (controller.following && !event.ctrlKey && -event.deltaY > Math.abs(event.deltaX)) controller.pause(root, true);
    };
    const pauseOnKey = (event: KeyboardEvent) => {
      if (controller.following && !event.defaultPrevented &&
          !(event.target as HTMLElement)?.closest('input, textarea, select, [contenteditable]') &&
          ['ArrowUp', 'PageUp', 'Home'].includes(event.key)) controller.pause(root, true);
    };
    let origin: Touch | undefined;
    const touchStart = (event: TouchEvent) => { origin = event.touches.length === 1 ? event.touches[0] : undefined; };
    const touchMove = (event: TouchEvent) => {
      if (!origin || event.touches.length !== 1) return;
      const next = event.touches[0];
      const dy = next.clientY - origin.clientY, dx = Math.abs(next.clientX - origin.clientX);
      if (Math.max(dx, Math.abs(dy)) < 3) return;
      if (dx > Math.abs(dy)) { origin = undefined; return; }
      if (controller.following && dy > 0 && !event.defaultPrevented) controller.pause(root, true);
      origin = next;
    };
    const visibility = () => {
      if (document.visibilityState === 'hidden') controller.suspend(root);
      else controller.resume(root);
    };
    const pageHide = () => controller.suspend(root);
    const pageShow = (event: PageTransitionEvent) => { if (event.persisted && document.visibilityState === 'visible') controller.resume(root); };
    const observer = typeof ResizeObserver === 'undefined' ? null
      : new ResizeObserver(() => controller.resize(root));
    observer?.observe(root);
    observer?.observe(content);
    root.addEventListener('wheel', pauseOnWheel, { passive: true });
    root.addEventListener('keydown', pauseOnKey);
    root.addEventListener('touchstart', touchStart, { passive: true });
    root.addEventListener('touchmove', touchMove, { passive: true });
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pagehide', pageHide);
    window.addEventListener('pageshow', pageShow);
    visibility();
    return () => {
      observer?.disconnect();
      root.removeEventListener('wheel', pauseOnWheel);
      root.removeEventListener('keydown', pauseOnKey);
      root.removeEventListener('touchstart', touchStart);
      root.removeEventListener('touchmove', touchMove);
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', pageHide);
      window.removeEventListener('pageshow', pageShow);
    };
  }, [bootstrapPending, contentRef, controller, rootRef, scope]);
  return controller;
}
