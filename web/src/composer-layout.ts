import { useLayoutEffect, useState, type RefObject } from 'react';

export function useComposerLayout(input: RefObject<HTMLTextAreaElement | null>, text: string, scope: string) {
  const [expanded, setExpanded] = useState(false);
  const [multiline, setMultiline] = useState(false);
  useLayoutEffect(() => setExpanded(false), [scope]);
  useLayoutEffect(() => {
    const box = input.current;
    if (!box) return;
    const resize = () => {
      const viewport = window.visualViewport;
      const panel = box.closest('footer');
      if (panel && expanded) {
        panel.style.setProperty('--editor-height', (viewport?.height || window.innerHeight) + 'px');
        panel.style.setProperty('--editor-top', (viewport?.offsetTop || 0) + 'px');
      }
      if (expanded) {
        box.style.height = '';
        return;
      }
      const scroll = box.scrollTop;
      box.style.height = '0px';
      const h = box.scrollHeight;
      box.style.height = Math.max(38, h) + 'px';
      if (scroll) box.scrollTop = scroll;
      setMultiline(h > 48 || text.length > 80);
    };
    resize();
    window.addEventListener('resize', resize);
    window.visualViewport?.addEventListener('resize', resize);
    window.visualViewport?.addEventListener('scroll', resize);
    return () => {
      window.removeEventListener('resize', resize);
      window.visualViewport?.removeEventListener('resize', resize);
      window.visualViewport?.removeEventListener('scroll', resize);
    };
  }, [input, text, scope, expanded]);
  return { expanded, setExpanded, multiline };
}
