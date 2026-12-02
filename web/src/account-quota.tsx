import { useEffect, useRef, useState } from 'react';
import type { BridgeRequest } from './bridge-request-manager';
import type { ExecutionState } from './app-types';
import { presenceLabel } from './app-utils';

export function quotaWindows(value: any) {
  const buckets = value?.rateLimitsByLimitId && Object.keys(value.rateLimitsByLimitId).length
    ? Object.entries(value.rateLimitsByLimitId) : value?.rateLimits ? [[value.rateLimits.limitId || 'codex',value.rateLimits]] : [];
  return buckets.flatMap(([limitId, bucket]: any) => ['primary', 'secondary'].flatMap(key => {
    const window = bucket?.[key];
    if (!Number.isFinite(window?.usedPercent) || !Number.isFinite(window?.windowDurationMins) || window.windowDurationMins <= 0) return [];
    const minutes = window.windowDurationMins;
    const label = minutes === 10080 ? '本周' : minutes % 1440 === 0 ? `${minutes / 1440} 天` : minutes % 60 === 0 ? `${minutes / 60} 小时` : `${minutes} 分钟`;
    return [{ limitId, label: `${bucket.limitName || (limitId === 'codex' ? 'Codex' : limitId)} · ${label}`, remaining: Math.max(0, Math.min(100, 100 - window.usedPercent)), resetsAt: Number.isFinite(window.resetsAt) ? window.resetsAt : null }];
  }));
}

type QuotaSnapshot = { updatedAt: number; windows: ReturnType<typeof quotaWindows> };
const QUOTA_TTL = 24 * 60 * 60_000;
export function quotaCacheKey(account: string, environment: string, instance = '') {
  return 'bridge.quota.v1.' + JSON.stringify([account, environment, instance]);
}

export function availableQuota(value: QuotaSnapshot | null, now = Date.now()) {
  if (!value || !Number.isFinite(value.updatedAt) || value.updatedAt > now
    || now - value.updatedAt >= QUOTA_TTL || !Array.isArray(value.windows)) return [];
  return value.windows.filter(window => window && typeof window.limitId === 'string'
    && typeof window.label === 'string' && Number.isFinite(window.remaining) && window.remaining >= 0
    && window.remaining <= 100 && (window.resetsAt === null || (Number.isFinite(window.resetsAt) && window.resetsAt * 1000 > now)));
}

export function AccountQuota({ cacheKey, online, executionState, statusText, request }: {
  cacheKey: string; online: boolean; executionState: ExecutionState; statusText: string; request: BridgeRequest;
}) {
  const [value, setValue] = useState<QuotaSnapshot | null>(() => {
    try { return JSON.parse(sessionStorage.getItem(cacheKey) || 'null'); } catch { return null; }
  });
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [, setClock] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const refresh = useRef<() => void>(() => {});
  useEffect(() => {
    let valid = true, pending = false;
    setLoading(false);
    const read = async () => {
      if (!online || pending) return;
      pending = true; setLoading(true);
      try {
        const result = await request('account.rate-limits.read', {}, { timeoutMs: 12000 });
        if (!valid) return;
        const snapshot = { updatedAt: Date.now(), windows: quotaWindows(result) };
        const available = availableQuota(snapshot);
        setFailed(!available.length);
        if (available.length) {
          setValue(snapshot);
          try { sessionStorage.setItem(cacheKey, JSON.stringify(snapshot)); } catch { /* keep in memory */ }
        }
      } catch { if (valid) setFailed(true); }
      finally { pending = false; if (valid) setLoading(false); }
    };
    refresh.current = () => void read();
    void read();
    const foreground = () => {
      if (document.visibilityState !== 'visible') return;
      setClock(Date.now());
      void read();
    };
    const timer = setInterval(foreground, 60000);
    document.addEventListener('visibilitychange', foreground);
    return () => { valid = false; clearInterval(timer); document.removeEventListener('visibilitychange', foreground); };
  }, [cacheKey, online, request]);
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [open]);
  const windows = availableQuota(value);
  const summary = windows.filter(window => window.limitId === 'codex');
  const current = summary;
  const state = presenceLabel(online, executionState, statusText);
  return <div className="account-quota" ref={root}>
    <button className={`quota-summary presence ${online ? 'online' : 'offline'} ${online ? executionState : ''}`} type="button" onClick={() => setOpen(!open)} aria-expanded={open} aria-label={`剩余额度 · ${state}`} title={state}>
      <svg className="presence-context-ring" viewBox="0 0 30 30" aria-hidden="true"><circle className="presence-context-track" cx="15" cy="15" r="12.5" pathLength="100" /></svg>
      <i aria-hidden="true" />
      <strong>{current.length ? `${Math.round(Math.min(...current.map(window => window.remaining)))}%` : loading ? '…' : '—'}</strong>
    </button>
    {open && <section className="quota-popover"><header><strong>Codex 剩余额度</strong><span>{state}</span></header>
      {windows.length ? <>
        <p>上次更新 {new Date(value!.updatedAt).toLocaleString()}{online && failed && !loading ? ' · 刷新失败' : ''}</p>
        {windows.map((window, index) => <div className="quota-window" key={index}><span>{window.label}</span><strong>{Math.round(window.remaining)}%</strong><progress max="100" value={window.remaining} />{window.resetsAt && <small>{new Date(window.resetsAt * 1000).toLocaleString()} 重置</small>}</div>)}
      </> : <p>{!online ? '电脑离线，连接后可读取额度。' : loading ? '正在读取额度…' : '当前电脑暂未返回额度信息。'}</p>}
      <button type="button" disabled={!online || loading} onClick={() => refresh.current()}>{loading ? '读取中…' : '刷新额度'}</button>
    </section>}
  </div>;
}
