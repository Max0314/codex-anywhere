import { useEffect, useRef, useState } from 'react';
import { t } from './i18n';

type Output = { id: string; text: string; kind?: string; role?: string; image?: string; attachment?: { path: string } };

// Mounted only while browsing older messages. Compare content, never layout,
// so a prepend, image decode or an unchanged reconnect snapshot stays quiet.
export function JumpLatest({ items, onLatest }: { items: Output[]; onLatest: () => void }) {
  let tail: Output | undefined;
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    const role = item.kind ?? item.role;
    if (role === 'assistant' || role === 'user') { tail = item; break; }
  }
  const previous = useRef(tail);
  const [unread, setUnread] = useState(false);
  useEffect(() => {
    const last = previous.current;
    previous.current = tail;
    if (!tail || !last || unread || (tail.kind ?? tail.role) !== 'assistant') return;
    const image = tail.image || tail.attachment?.path;
    if ((image && image !== (last.image || last.attachment?.path)) ||
        (tail.id === last.id && tail.text.length > last.text.length) ||
        (tail.id !== last.id && items.some(item => item.id === last.id))) setUnread(true);
  }, [tail, unread, items]);
  const label = unread ? t('有新回复，回到最新消息', 'New reply, jump to latest') : t('回到最新消息', 'Jump to latest');
  return <button className="jump-latest" type="button" onClick={onLatest} aria-label={label} title={label}>
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v16m-7-7 7 7 7-7"/></svg>
    {unread && <span aria-hidden="true" />}
  </button>;
}
