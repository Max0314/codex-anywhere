import { useLayoutEffect, useRef, useState, type RefObject } from 'react';

export function useComposerLayout(input: RefObject<HTMLTextAreaElement | null>, text: string, expanded: boolean) {
  const [wrapped, setWrapped] = useState(false);
  const measure = useRef<(() => void) | null>(null);
  const native = typeof CSS !== 'undefined' && CSS.supports('field-sizing', 'content')
    && typeof ResizeObserver !== 'undefined';

  useLayoutEffect(() => {
    const box = input.current;
    if (!box) return;
    if (expanded) {
      const panel = box.closest('footer');
      const viewport = window.visualViewport;
      const resize = () => {
        panel?.style.setProperty('--editor-height', (viewport?.height || window.innerHeight) + 'px');
        panel?.style.setProperty('--editor-top', (viewport?.offsetTop || 0) + 'px');
      };
      box.style.height = '';
      resize();
      window.addEventListener('resize', resize);
      viewport?.addEventListener('resize', resize);
      viewport?.addEventListener('scroll', resize);
      return () => {
        window.removeEventListener('resize', resize);
        viewport?.removeEventListener('resize', resize);
        viewport?.removeEventListener('scroll', resize);
      };
    }
    if (native) {
      const observer = new ResizeObserver(() => setWrapped(box.clientHeight > 48));
      observer.observe(box);
      return () => observer.disconnect();
    }
    // Older browsers need an explicit measurement. Coalesce edits and resize
    // events without delaying the value used by shortcuts or the send button.
    let frame = 0;
    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const scroll = box.scrollTop;
        box.style.height = 'auto';
        const height = box.scrollHeight;
        box.style.height = Math.max(38, height) + 'px';
        if (scroll) box.scrollTop = scroll;
        setWrapped(height > 48);
      });
    };
    measure.current = schedule;
    window.addEventListener('resize', schedule);
    return () => {
      cancelAnimationFrame(frame);
      measure.current = null;
      window.removeEventListener('resize', schedule);
    };
  }, [input, expanded, native]);

  useLayoutEffect(() => { measure.current?.(); }, [text, expanded]);

  return wrapped || text.length > 80;
}
