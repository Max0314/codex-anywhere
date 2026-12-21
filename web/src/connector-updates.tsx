import { useEffect, useRef, useState } from 'react';
import type { UpdateReport, UpdatePolicy } from '../../src/shared/update-policy';

type Row = UpdatePolicy & {
  id: string;
  label: string;
  online: boolean;
  capable: boolean;
  report?: UpdateReport & { seen: number };
  latest?: string;
  account?: string;
};
type Release = { version: string; seq: number };
type Data = {
  devices: Row[];
  stable?: Release;
  pilot?: Release;
  candidate?: Release;
  paused: boolean;
  minimum: number;
};
const stages={preflight:'安装前检查',drain:'等待旧进程退出',files:'更新文件',registration:'注册启动项',startup:'启动新版'};
const causes={locked:'文件占用',denied:'权限不足',space:'磁盘空间不足',timeout:'等待超时',unknown:'原因待确认'};
const phases = {
  idle: '等待手动检查',
  checking: '正在检查',
  current: '已是最新',
  available: '发现新版本',
  downloading: '正在下载',
  waiting: '等待空闲安装',
  installing: '正在更新，将自动重连',
  paused: '已暂停发布',
  deferred: '已推迟一天',
  failed: '更新失败',
};
const errors = {
  query: '暂时无法检查版本',
  signature: '签名或文件校验未通过',
  download: '下载失败',
  install: '安装未完成',
  rollback: '上次升级未完成，已停止自动重试此版本',
  storage: '无法保存更新偏好',
};
export const notices: Record<string, string> = {
  legacy: '电脑未报告版本，查看升级步骤',
  required: '请更新电脑客户端后再发起新任务',
  available: '电脑客户端有新版本',
  installing: '电脑正在更新，将自动重连',
  failed: '电脑更新未完成，查看详情',
};

export function ConnectorUpdates({ account, admin }: { account: string; admin: boolean }) {
  const [data, setData] = useState<Data>();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [minimum, setMinimum] = useState('');
  const seq = useRef(0);
  const url = '/api/devices/updates';
  const headers = { 'x-codex-account': account, 'content-type': 'application/json' };
  async function refresh() {
    const current = ++seq.current;
    try {
      const result = await fetch(url + (admin ? '?admin=1' : ''), { headers, cache: 'no-store' });
      if (!result.ok) throw Error();
      const rows = await result.json();
      if (current === seq.current) {
        setData(rows);
        setMessage((m) => (m.startsWith('暂时无法读取') ? '' : m));
      }
    } catch {
      if (current === seq.current) {
        setData(undefined);
        setMessage('暂时无法读取更新状态，请稍后重试。');
      }
    }
  }
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void refresh();
    }, 5000);
    return () => {
      seq.current++;
      clearInterval(timer);
    };
  }, [account, admin]);
  async function send(action: string, id?: string, version?: number) {
    if (busy) return;
    setBusy(true);
    setMessage('');
    try {
      const r = await fetch('/api/access', { cache: 'no-store' });
      if (!r.ok) throw Error();
      const profile = await r.json();
      if (profile.accountKey !== account) throw Error();
      const result = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({ action, id, seq: version, csrf: profile.csrf }),
      });
      if (!result.ok) throw Error();
      setMessage(admin ? '发布设置已提交。' : '已发送请求，以电脑回报的状态为准。');
      setMinimum('');
      await refresh();
    } catch {
      setMessage('操作未完成，请刷新并核对设备连接、账号和发布版本。');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="update-panel">
      {message && <p role="status">{message}</p>}
      {!data && !message && <p>正在读取版本…</p>}
      {admin && data && (
        <section className="update-card">
          <div className="update-title">
            <strong>Windows 发布</strong>
            <span>{data.paused ? '已暂停' : '发布中'}</span>
          </div>
          <p>
            稳定版 {data.stable?.version || '未发布'}
            <br />
            体验版 {data.pilot?.version || '未发布'}
          </p>
          <div className="update-actions">
            <button disabled={busy} onClick={() => void send('refresh')}>
              通知检查
            </button>
            <button disabled={busy} onClick={() => void send(data.paused ? 'resume' : 'pause')}>
              {data.paused ? '恢复发布' : '暂停发布'}
            </button>
            {data.candidate && data.candidate.seq > (data.pilot?.seq || 0) && (
              <button
                disabled={busy}
                onClick={() => {
                  if (confirm('将 ' + data.candidate?.version + ' 发布给管理员的电脑？'))
                    void send('pilot', undefined, data.candidate?.seq);
                }}
              >
                发布体验版 {data.candidate.version}
              </button>
            )}
            {data.pilot && data.pilot.seq > (data.stable?.seq || 0) && (
              <button
                disabled={busy}
                onClick={() => {
                  if (confirm('已验证 ' + data.pilot?.version + '，向所有用户发布？'))
                    void send('promote', undefined, data.pilot?.seq);
                }}
              >
                推广到稳定版
              </button>
            )}
          </div>
          <details>
            <summary>最低兼容版本 · {data.minimum ? '序号 ' + data.minimum : '未限制'}</summary>
            <p>低于此序号的支持设备将暂停发起新任务。0 关闭限制，当前稳定版序号为 {data.stable?.seq || 0}。</p>
            <div className="update-actions">
              <input
                aria-label="最低兼容序号"
                inputMode="numeric"
                placeholder={String(data.minimum)}
                value={minimum}
                onChange={(e) => setMinimum(e.target.value)}
              />
              <button
                disabled={busy || !/^\d+$/.test(minimum) || Number(minimum) > (data.stable?.seq || 0)}
                onClick={() => {
                  if (confirm('确认更改最低兼容序号？')) void send('minimum', undefined, Number(minimum));
                }}
              >
                应用
              </button>
            </div>
          </details>
        </section>
      )}
      {data && !data.devices.length && <p>尚未连接电脑。</p>}
      {data?.devices.map((d) => {
        const r = d.report;
        const installing = r?.phase === 'installing' && Date.now() - r.seen < 120000;
        const pending =
          r &&
          d.latest &&
          d.latest !== r.version &&
          ['waiting', 'available', 'failed', 'deferred'].includes(r.phase);
        return (
          <section className="update-card" key={d.id}>
            <div className="update-title">
              <strong>{d.label}</strong>
              <span>
                {d.online ? '在线' : '离线'} · {d.channel === 'pilot' ? '体验版' : '稳定版'}
              </span>
            </div>
            {admin && <p>{d.account}</p>}
            <p>
              当前 {r?.version || '版本未知'}　可用 {d.latest || '待确认'}
            </p>
            <p className="update-phase">
              {installing
                ? phases.installing
                : !d.online
                  ? '等待上线'
                  : !d.capable
                    ? '未报告更新能力'
                    : d.paused
                      ? '发布已暂停'
                      : r?.error
                        ? errors[r.error]
                        : r
                          ? phases[r.phase]
                          : ''}
            </p>
            {admin && r?.error==='rollback' && <p>{r.stage?stages[r.stage]+' · '+causes[r.cause||'unknown']:'安装已交接，未确认新版启动。旧版未报告具体阶段。'}</p>}
            {r && d.minimum > r.seq && <p>版本低于最低要求，请先更新。</p>}
            {d.online && !d.capable && (
              <details open={!admin}>
                <summary>如何升级</summary>
                <p>
                  Windows 用户请在电脑打开 Fribench Codex
                  Connector，点击「检查更新」再「安装更新」。旧版需要手动升级一次。
                </p>
                <a href="/download" target="_blank" rel="noreferrer">
                  打开客户端下载页
                </a>
              </details>
            )}
            {!admin && d.capable && r && (
              <>
                <select
                  aria-label={d.label + ' 更新方式'}
                  disabled={busy || installing}
                  value={r.mode}
                  onChange={(e) => void send(e.target.value, d.id)}
                >
                  <option value="auto">自动更新 · 空闲 3 分钟后安装</option>
                  <option value="notify">仅提醒</option>
                  <option value="manual">手动检查</option>
                </select>
                {!installing && !d.paused && (
                  <div className="update-actions">
                    <button disabled={busy} onClick={() => void send('check', d.id)}>
                      检查更新
                    </button>
                    {pending && (
                      <button
                        className="update-primary"
                        disabled={busy}
                        onClick={() => {
                          if (confirm('安装后将短暂断开，已有任务结束后再安装。')) void send('install', d.id);
                        }}
                      >
                        立即更新
                      </button>
                    )}
                    {(pending || r.phase === 'downloading') && (
                      <button disabled={busy} onClick={() => void send('later', d.id)}>
                        推迟一天
                      </button>
                    )}
                  </div>
                )}
              </>
            )}
          </section>
        );
      })}
    </div>
  );
}
