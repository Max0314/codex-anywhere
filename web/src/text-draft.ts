// Keep one synchronous value for send, session switches and update guards.
// Only the editor subscribes to every keystroke.
export function createTextDraft() {
  let text = '';
  const listeners = new Set<() => void>();
  return {
    get: () => text,
    hasText: () => /\S/.test(text),
    set(next: string) {
      if (next === text) return;
      text = next;
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
