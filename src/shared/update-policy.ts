export const updateModes = ['auto', 'notify', 'manual'] as const;
export type UpdateMode = (typeof updateModes)[number];
export const updatePhases = [
  'idle',
  'checking',
  'current',
  'available',
  'downloading',
  'waiting',
  'installing',
  'paused',
  'deferred',
  'failed',
] as const;
export const updateErrors = ['query', 'signature', 'download', 'install', 'rollback', 'storage'] as const;
export const installStages=['preflight','drain','files','registration','startup'] as const;
export const installCauses=['locked','denied','timeout','space','unknown'] as const;
export type UpdateReport = {
  stage?:(typeof installStages)[number];
  cause?:(typeof installCauses)[number];
  version: string;
  seq: number;
  mode: UpdateMode;
  phase: (typeof updatePhases)[number];
  error?: (typeof updateErrors)[number];
  latest?: string;
};
export type UpdateCommand = 'refresh' | 'check' | 'install' | 'later' | UpdateMode;
export type UpdatePolicy = { paused: boolean; minimum: number; channel: 'pilot' | 'stable' };
export const releaseVersion = (v: unknown): v is string =>
  typeof v === 'string' && /^[0-9][0-9a-z.-]{0,63}$/i.test(v);
export function cleanReport(raw: Partial<UpdateReport> | null): UpdateReport | null {
  if (
    !raw ||
    !releaseVersion(raw.version) ||
    !Number.isSafeInteger(raw.seq) ||
    raw.seq! < 1 ||
    !updateModes.includes(raw.mode!) ||
    !updatePhases.includes(raw.phase!)
  )
    return null;
  const { version, seq, mode, phase, error, latest } = raw as UpdateReport;
  return {
    version,
    seq,
    mode,
    phase,
    ...(updateErrors.includes(error!) && { error }),
    ...(phase==='failed' && error==='rollback' && installStages.includes(raw.stage!) && {
      stage:raw.stage, cause:installCauses.includes(raw.cause!)?raw.cause:'unknown' as const
    }),
    ...(releaseVersion(latest) && { latest }),
  };
}
