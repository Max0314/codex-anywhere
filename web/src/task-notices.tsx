import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { BridgeRequest } from './bridge-request-manager';
import { noticeToken } from './notice-target';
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
      const token = noticeToken(location.hash);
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
    open();
    window.addEventListener('hashchange', open);
    return () => {
      disposed = true;
      window.removeEventListener('hashchange', open);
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
  if (
    !supported() ||
    (Notification.permission !== 'granted' && (await Notification.requestPermission()) !== 'granted')
  )
    throw Error('permission');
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
      const push = enabled && (s.push || (!s.canMail && !s.email)) && s.key ? await subscribe(s.key) : undefined;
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
  const toggle = (
    field: 'once' | 'global' | 'titles' | 'push' | 'email',
    label: string,
    disabled = false,
    hint?: string,
  ) => (
    <label>
      <span>
        {label}
        {hint && <small>{hint}</small>}
      </span>
      <input
        type="checkbox"
        checked={!!settings?.[field]}
        disabled={busy || disabled}
        onChange={(e) => {
          show('');
          set({ ...settings!, [field]: e.target.checked });
        }}
      />
    </label>
  );
  const enabled = settings && (settings.global || settings.once || settings.count > Number(initial.current?.once));
  const pushAvailable = supported() && !!settings?.key;
  const singleChannel = settings && !settings.canMail && !settings.email;
  const unavailable = enabled && singleChannel && (!pushAvailable || Notification.permission === 'denied');
  const onceHint = !settings?.ready
    ? '请连接已更新的电脑'
    : settings.global && !settings.once
      ? '已包含在所有任务提醒中'
      : !settings.once && (!thread || !active)
        ? '任务运行时可开启'
        : '结束后自动关闭，最长 24 小时';
  return (
    <>
      <button
        type="button"
        className="session-rename-button task-bell"
        onClick={() => setOpen(true)}
        title="任务提醒"
        aria-label="任务提醒"
        aria-haspopup="dialog"
        aria-expanded={open}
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
                    !settings.once && (!thread || !active || !settings.ready || settings.global),
                    onceHint,
                  )}
                  {toggle(
                    'global',
                    '所有任务结束时提醒我',
                    !settings.global && !settings.ready,
                    '覆盖账号下各电脑的 Codex 任务',
                  )}
                  {enabled && (
                    <>
                      <hr />
                      {!singleChannel && toggle('push', '此设备的系统通知', !pushAvailable)}
                      {!settings.key && <p>系统通知暂不可用，请稍后重试。</p>}
                      {!supported() && <p>iPhone 请从主屏幕打开此应用，再允许通知。</p>}
                      {supported() && Notification.permission === 'denied' && (
                        <p>系统通知已被关闭，请在系统设置中允许通知。</p>
                      )}
                      {(settings.canMail || settings.email) &&
                        toggle('email', 'Fribench 绑定邮箱', !settings.canMail && !settings.email)}
                      {toggle(
                        'titles',
                        '显示会话标题',
                        false,
                        settings.titles ? '锁屏可见，标题最多 16 个字' : '默认仅显示电脑名和任务状态',
                      )}
                      {singleChannel && !unavailable && <p className="notice-delivery">通过此设备的系统通知送达</p>}
                    </>
                  )}
                </>
              ) : (
                !message && <p>读取中…</p>
              )}
              {message && <p role="alert">{message}</p>}
              <button
                className="notice-save"
                disabled={busy || !settings || !!unavailable}
                onClick={() => void save()}
              >
                {busy ? '正在保存…' : '保存'}
              </button>
            </section>
          </dialog>,
          document.body,
        )}
    </>
  );
}
