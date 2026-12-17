// Treat the tier id as authoritative when recognised. A label such as
// "Ultra Fast" must never make an ordinary Fast request select that tier.
export function tierSpeed(id: string, name = '') {
  for (const value of [id, name]) {
    switch (value.toLowerCase().replace(/[ _-]/g, '')) {
      case 'ultrafast': return 'ultrafast';
      case 'priority': case 'fast': return 'fast';
      case 'standard': case 'default': return 'standard';
    }
  }
}

type Tier = { id: string; name: string };
export function selectServiceTier(tiers: Tier[], defaultId: string | null, fast: boolean) {
  const available = tiers.filter(t => tierSpeed(t.id, t.name) === (fast ? 'fast' : 'standard'));
  if (fast) return available[0]?.id;
  const preferred = tiers.find(t => t.id === defaultId);
  if (preferred && tierSpeed(preferred.id, preferred.name) === 'standard') return preferred.id;
  if (available.length) return available[0].id;
  if (defaultId && tierSpeed(defaultId, preferred?.name) === 'standard') return defaultId;
  return undefined;
}
