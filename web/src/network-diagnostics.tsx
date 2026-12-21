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

function Details({ row }: { row: Reading }) {
  const d = row.sample,
    total = d.direct + d.relay + d.legacy;
  const items = [
    ['直连 / 中转', bytes(d.direct) + ' / ' + bytes(d.relay + d.legacy)],
    ['直连流量占比', total ? Math.round((100 * d.direct) / total) + '%' : '—'],
    ['最近下载均速', d.downloadMs ? bytes((d.downloadBytes * 1000) / d.downloadMs) + '/s' : '—'],
    ['回退次数', d.retries],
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
      <p>仅统计当前连接，最长 30 分钟。线路和耗时取最近一次，流量按附件字节累计。未回传的页面不计入。</p>
      {rows?.map((row, i) => (
        <Details key={i} row={row} />
      ))}
    </section>
  );
}
