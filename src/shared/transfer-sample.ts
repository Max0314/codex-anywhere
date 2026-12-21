// Small, fixed vocabulary. No addresses, filenames, thread/account IDs or free text.
export const paths = ['unknown', 'legacy', 'relay', 'p2p', 'ipv4', 'ipv6', 'lan4', 'lan6'] as const;
export type DataPath = (typeof paths)[number];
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
] as const;
export type TransferSample = { path: DataPath } & Record<(typeof metricNames)[number], number>;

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
  return out;
}
