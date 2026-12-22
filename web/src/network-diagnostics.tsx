import { useEffect, useState } from 'react';
import type { TransferSample } from '../../src/shared/transfer-sample';

type Reading = { label: string; account: string; version?: string; sample: TransferSample };
const paths = {
  unknown: '暂无传输',
  legacy: '兼容中转',
  relay: '服务器中转',
  p2p: 'P2P 直连',
  ipv4: 'IPv4 直连',
  ipv6: 'IPv6 直连',
  lan4: '局域网 IPv4',
  lan6: '局域网 IPv6',
};
const bytes = (n: number) => (n >= 1048576 ? (n / 1048576).toFixed(1) + ' MiB' : Math.ceil(n / 1024) + ' KiB');
const time = (n: number) => (n ? (n >= 1000 ? (n / 1000).toFixed(2) + ' 秒' : n + ' ms') : '—');
const events = {
  starting: '尝试直连',
  ready: '直连就绪',
  timeout: '多次确认超时',
  slow: '直连持续偏慢',
  lost: '直连中断',
  ice: '协商未完成',
  busy: '连接器忙',
  switch: '重新探测网络',
  unsupported: '直连不可用',
  download: '下载完成',
  stall: '视频缓冲',
};

function Details({ row }: { row: Reading }) {
  const d = row.sample,
    total = d.direct + d.relay + d.legacy;
  const items = [
    ['直连 / 中转', bytes(d.direct) + ' / ' + bytes(d.relay + d.legacy)],
    ['直连流量占比', total ? Math.round((100 * d.direct) / total) + '%' : '—'],
    ['直连尝试 / 建立耗时', (d.attempts ?? 0) + ' / ' + time(d.directMs)],
    ['当前传输速度', d.recentBps ? bytes(d.recentBps) + '/s' : '—'],
    ['最近下载均速', d.downloadMs ? bytes((d.downloadBytes * 1000) / d.downloadMs) + '/s' : '—'],
    ['线路切换 / 补发', (d.switches ?? 0) + ' / ' + d.retries],
    ['视频首帧', time(d.firstFrameMs)],
    ['缓冲 / 播放失败', d.stalls + ' / ' + d.videoErrors],
    ['会话列表', time(d.listMs)],
    ['打开至显示', time(d.renderMs)],
    ['历史首页', time(d.openMs)],
    ['实时状态', time(d.liveMs)],
    ['更早消息', time(d.olderMs)],
    ['安全握手', time(d.reconnectMs)],
  ];
  return (
    <article className="update-card">
      <div className="update-title">
        <strong>
          {row.account} · {row.label}
        </strong>
        <span>{paths[d.path]}</span>
      </div>
      <small>{row.version}</small>
      <dl>
        {items.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {!!d.recent?.length && (
        <details>
          <summary>近期记录 · {d.recent.length}</summary>
          <dl>
            {[...d.recent].reverse().map((entry, i) => (
              <div key={i}>
                <dt>
                  {new Date(entry.at).toLocaleTimeString('zh-CN', { hour12: false })} {events[entry.event]}
                </dt>
                <dd>
                  {entry.event === 'download' && entry.ms
                    ? paths[entry.path] + ' · ' + bytes((entry.bytes * 1000) / entry.ms) + '/s'
                    : entry.event === 'ready'
                      ? paths[entry.path] + ' · ' + time(entry.ms)
                      : paths[entry.path]}
                </dd>
              </div>
            ))}
          </dl>
        </details>
      )}
    </article>
  );
}

export function NetworkDiagnostics({ account }: { account: string }) {
  const [rows, setRows] = useState<Reading[]>();
  const [busy, setBusy] = useState(true);
  const [failed, setFailed] = useState(false);
  const [attempt, refresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let cooldown: ReturnType<typeof setTimeout>;
    const start = setTimeout(async () => {
      try {
        const r = await fetch('/api/devices/network', {
          headers: { 'x-codex-account': account },
          cache: 'no-store',
          signal: controller.signal,
        });
        if (!r.ok) throw Error();
        const data = await r.json();
        if (!controller.signal.aborted) setRows(data);
      } catch {
        if (!controller.signal.aborted) {
          setRows(undefined);
          setFailed(true);
        }
      } finally {
        if (!controller.signal.aborted) cooldown = setTimeout(() => setBusy(false), 3000);
      }
    }, 0);
    return () => {
      controller.abort();
      clearTimeout(start);
      clearTimeout(cooldown);
    };
  }, [attempt, account]);
  const totals = rows?.reduce(
    (sum, { sample: d }) => {
      sum.direct += d.direct;
      sum.relay += d.relay + d.legacy;
      if (d.direct + d.relay + d.legacy > 0) sum.active++;
      if (d.direct > 0) sum.peers++;
      return sum;
    },
    { direct: 0, relay: 0, peers: 0, active: 0 },
  );
  const status = failed
    ? '暂时无法读取，请稍后刷新'
    : !rows
      ? '正在读取…'
      : rows.length
        ? rows.length + ' 个在线页面'
        : '暂无在线页面回传数据';
  return (
    <section className="update-panel network-panel">
      <div className="update-actions">
        <strong role="status">{status}</strong>
        <button
          disabled={busy}
          onClick={() => {
            setBusy(true);
            setRows(undefined);
            setFailed(false);
            refresh((n) => n + 1);
          }}
        >
          刷新
        </button>
      </div>
      {totals && totals.active > 0 && (
        <p className="network-summary">
          有传输的 {totals.active} 个页面中，{totals.peers} 个用过直连。直连占总流量{' '}
          {Math.round((100 * totals.direct) / (totals.direct + totals.relay))}%
        </p>
      )}
      <p>流量统计当前连接，最长 30 分钟。近期记录由在线页面提供，最多显示 24 小时内的 12 条。服务器不保存。</p>
      {rows?.map((row, i) => (
        <Details key={i} row={row} />
      ))}
    </section>
  );
}
