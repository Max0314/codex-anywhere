import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { BridgeRequest } from './bridge-request-manager';
import './task-notices.css';

type Settings = {
  global: boolean;
  once: boolean;
  count: number;
  titles: boolean;
  push: boolean;
  email: boolean;
  ready: boolean;
  key?: string;
  canMail: boolean;
};
async function call(account: string, data: object) {
  const access = await fetch('/api/access', { cache: 'no-store' }).then((r) => r.json());
  if (!access.csrf || access.accountKey !== account) throw Error();
  const response = await fetch('/api/devices/notices', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Codex-Account': account },
    body: JSON.stringify({ ...data, csrf: access.csrf }),
    cache: 'no-store',
  });
  if (!response.ok) throw Error();
  return response.json();
}
export function useNoticeTarget(
  account: string | undefined,
  ready: boolean,
  route: string,
  online: boolean,
  choose: (value: string) => void,
  select: (value: { id: string; title: string }) => void,
) {
  const [pending, setPending] = useState<{ route: string; thread: string }>();
  useEffect(() => {
    if (!account || !ready) return;
    let disposed = false;
    function open() {
      const token = /^#notice=([\w-]{32})$/.exec(location.hash)?.[1];
      if (!token) return;
      void call(account!, { action: 'open', token })
        .then((data) => {
          if (disposed || location.hash !== '#notice=' + token) return;
          history.replaceState(null, '', location.pathname + location.search);
          setPending(data);
          choose(data.route);
        })
        .catch(() => {});
    }
    const message = (e: MessageEvent) => {
      if (
        e.source === navigator.serviceWorker.controller &&
        e.data?.type === 'anywhere.notice' &&
        /^[\w-]{32}$/.test(e.data.token)
      )
        location.hash = 'notice=' + e.data.token;
    };
    open();
    window.addEventListener('hashchange', open);
    navigator.serviceWorker?.addEventListener('message', message);
    return () => {
      disposed = true;
      window.removeEventListener('hashchange', open);
      navigator.serviceWorker?.removeEventListener('message', message);
    };
  }, [account, ready, choose]);
  useEffect(() => {
    if (pending && route === pending.route && online) {
      select({ id: pending.thread, title: '' });
      setPending(undefined);
    }
  }, [route, online, select, pending]);
}
const supported = () =>
  typeof Notification !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window;
async function subscribe(key: string) {
  if (!supported() || (await Notification.requestPermission()) !== 'granted') throw Error('permission');
  await navigator.serviceWorker.register('/media-worker.js', { scope: '/', updateViaCache: 'none' });
  const manager = (await navigator.serviceWorker.ready).pushManager;
  return (
    (await manager.getSubscription()) ||
    (await manager.subscribe({ userVisibleOnly: true, applicationServerKey: key }))
  );
}
export function TaskBell({
  account,
  route,
  thread,
  request,
  active,
}: {
  account: string;
  route: string;
  thread: string | null;
  request: BridgeRequest;
  active: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [settings, set] = useState<Settings>();
  const [busy, setBusy] = useState(false);
  const [message, show] = useState('');
  const initial = useRef<Settings | undefined>(undefined);
  useEffect(() => {
    if (!open) return;
    let live = true;
    ref.current?.showModal();
    set(undefined);
    show('');
    void call(account, { route, thread, action: 'get' })
      .then((data: Settings) => {
        if (!live) return;
        initial.current = data;
        set({
          ...data,
          push: data.push || (!data.email && !!data.key && supported() && Notification.permission !== 'denied'),
        });
      })
      .catch(() => {
        if (live) show('暂时无法读取提醒设置，请重新连接后再试。');
      });
    return () => {
      live = false;
    };
  }, [open, route, thread, account]);
  async function save() {
    if (!settings || busy) return;
    setBusy(true);
    show('');
    try {
      const s = settings;
      const enabled = s.global || s.once || s.count > Number(initial.current?.once);
      const push = enabled && s.push && s.key ? await subscribe(s.key) : undefined;
      if (enabled && !push && !s.email) throw Error('channel');
      const arm = s.once && !initial.current?.once;
      const turn = arm ? (await request<{ turn: string }>('notification.current', { thread })).turn : undefined;
      if (arm && !turn) throw Error('finished');
      const result = await call(account, {
        action: 'save',
        route,
        thread,
        global: s.global,
        titles: s.titles,
        email: enabled && s.email,
        once: arm ? true : !s.once ? false : undefined,
        turn,
        push,
      });
      set(result);
      initial.current = result;
      if (!enabled && supported()) {
        const registration = await navigator.serviceWorker.getRegistration('/').catch(() => undefined);
        await registration?.pushManager
          .getSubscription()
          .then((p) => p?.unsubscribe())
          .catch(() => {});
      }
      ref.current?.close();
    } catch (e) {
      const error = (e as Error).message;
      show(
        error === 'permission'
          ? '请在系统设置中允许通知。'
          : error === 'channel'
            ? '请选择一种可用的提醒方式。'
            : error === 'finished'
              ? '当前任务已结束或未能确认任务，请检查会话状态。'
              : '未能保存，请检查网络和通知权限后重试。',
      );
    } finally {
      setBusy(false);
    }
  }
  const toggle = (field: 'once' | 'global' | 'titles' | 'push' | 'email', label: string, disabled = false) => (
    <label>
      <span>{label}</span>
      <input
        type="checkbox"
        checked={!!settings?.[field]}
        disabled={busy || disabled}
        onChange={(e) => set({ ...settings!, [field]: e.target.checked })}
      />
    </label>
  );
  const enabled = settings && (settings.global || settings.once || settings.count > Number(initial.current?.once));
  return (
    <>
      <button
        type="button"
        className="session-rename-button task-bell"
        onClick={() => setOpen(true)}
        title="任务提醒"
        aria-label="任务提醒"
      >
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M18 9a6 6 0 0 0-12 0c0 6-2.5 6-2.5 8h17C20.5 15 18 15 18 9ZM10 20a2.3 2.3 0 0 0 4 0" />
        </svg>
      </button>
      {open &&
        createPortal(
          <dialog
            className="task-notices"
            ref={ref}
            aria-label="任务提醒"
            onClose={() => setOpen(false)}
            onCancel={(e) => {
              if (busy) e.preventDefault();
            }}
            onClick={(e) => {
              if (!busy && e.target === ref.current) ref.current.close();
            }}
          >
            <section>
              <header>
                <strong>任务提醒</strong>
                <button aria-label="关闭" disabled={busy} onClick={() => ref.current?.close()}>
                  ×
                </button>
              </header>
              {settings ? (
                <>
                  {toggle(
                    'once',
                    '本次任务结束时提醒我',
                    !settings.once && (!thread || !active || !settings.ready),
                  )}
                  {toggle('global', '所有电脑的 Codex 任务', !settings.global && !settings.ready)}
                  <p>
                    {!settings.ready
                      ? '这台电脑需要新版连接器在线。'
                      : '仅本次提醒跟随当前任务，结束后自动关闭，最长保留 24 小时。'}
                  </p>
                  {enabled && (
                    <>
                      <hr />
                      {toggle('push', '此设备的系统通知', !supported() || !settings.key)}
                      {!supported() && <p>iPhone 请从主屏幕打开此应用，再允许通知。</p>}
                      {supported() && Notification.permission === 'denied' && (
                        <p>系统通知已被关闭，请在系统设置中允许通知。</p>
                      )}
                      {settings.canMail && toggle('email', 'Fribench 绑定邮箱')}
                      {toggle('titles', '显示会话标题')}
                      <p>默认仅显示电脑名和任务状态。标题可能包含私密信息。</p>
                    </>
                  )}
                </>
              ) : (
                !message && <p>读取中…</p>
              )}
              {message && <p role="alert">{message}</p>}
              <button className="notice-save" disabled={busy || !settings} onClick={() => void save()}>
                {busy ? '正在保存…' : '保存'}
              </button>
            </section>
          </dialog>,
          document.body,
        )}
    </>
  );
}
