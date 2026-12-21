export function noticeToken(hash: string) {
  return /^#notice=([\w-]{32})$/.exec(hash)?.[1];
}

// Start listening before authentication. A PWA can be resumed while its
// socket is still connecting. Only an opaque token belongs in the fragment.
export function installNoticeTarget() {
  if (location.hash && !noticeToken(location.hash))
    history.replaceState(null, '', location.pathname + location.search);
  navigator.serviceWorker?.addEventListener('message', (event) => {
    if (
      !event.source ||
      event.source !== navigator.serviceWorker.controller ||
      event.data?.type !== 'anywhere.notice'
    )
      return;
    const hash = '#notice=' + event.data.token;
    if (!noticeToken(hash)) return;
    history.replaceState(history.state, '', location.pathname + location.search + hash);
    window.dispatchEvent(new Event('hashchange'));
  });
}
