// Small, fixed vocabulary. No addresses, filenames, thread/account IDs or free text.
export const paths = ['unknown', 'legacy', 'relay', 'p2p', 'ipv4', 'ipv6', 'lan4', 'lan6'] as const;
export type DataPath = (typeof paths)[number];
export const pathEvents = [
  'starting',
  'ready',
  'timeout',
  'slow',
  'lost',
  'ice',
  'busy',
  'switch',
  'unsupported',
  'download',
  'stall',
] as const;
export type PathEvent = (typeof pathEvents)[number];
export type TransferEvent = { at: number; event: PathEvent; path: DataPath; bytes: number; ms: number };
export function recentTransfers(input: unknown, now = Date.now()): TransferEvent[] {
  if (!Array.isArray(input)) return [];
  return input.slice(-12).flatMap((row) => {
    if (
      !row ||
      !pathEvents.includes(row.event) ||
      !paths.includes(row.path) ||
      ![row.at, row.bytes, row.ms].every((n) => Number.isSafeInteger(n) && n >= 0 && n <= 2 ** 46) ||
      row.at < now - 86400000 ||
      row.at > now + 60000
    )
      return [];
    return [{ at: row.at, event: row.event, path: row.path, bytes: row.bytes, ms: row.ms }];
  });
}
export const metricNames = [
  'direct',
  'relay',
  'legacy',
  'retries',
  'downloadBytes',
  'downloadMs',
  'firstFrameMs',
  'videoErrors',
  'listMs',
  'openMs',
  'liveMs',
  'olderMs',
  'renderMs',
  'reconnectMs',
  'stalls',
  'attempts',
  'directMs',
  'switches',
  'recentBps',
] as const;
export type TransferSample = { path: DataPath; recent?: TransferEvent[] } & Record<
  (typeof metricNames)[number],
  number
>;

export function transferSample(input: unknown): TransferSample | undefined {
  if (!input || typeof input !== 'object') return;
  const obj = input as Record<string, unknown>;
  if (!paths.includes(obj.path as DataPath)) return;
  const out = { path: obj.path as DataPath } as TransferSample;
  for (const k of metricNames) {
    const v = obj[k] ?? 0;
    if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0 || v > 2 ** 46) return;
    out[k] = v;
  }
  if (Array.isArray(obj.recent)) out.recent = recentTransfers(obj.recent);
  return out;
}
