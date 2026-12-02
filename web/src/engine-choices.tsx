import { useEffect, useState } from 'react';
import type { BridgeRequest } from './bridge-request-manager';
import type { EngineInfo } from '../../src/shared/engines';
import { t } from './i18n';
import './engine-workspace.css';

export const engineLabel = { codex: 'Codex', opencode: 'OpenCode', claude: 'Claude Code' } as const;
type Choice = { id: string; engine: EngineInfo['engine']; installed: boolean; writable: boolean; version?: string };
type SavedChoice = { scope: string; id: string; engine: EngineInfo['engine'] };
const desktop: Choice = { id: 'desktop', engine: 'codex', installed: true, writable: true };
const choiceKey = (scope: string) => 'bridge.engine.preference.' + scope;

function savedChoice(scope: string): SavedChoice | null {
  try {
    const saved = JSON.parse(localStorage.getItem(choiceKey(scope)) || 'null') as SavedChoice | null;
    return saved?.scope === scope && saved.engine in engineLabel ? saved : null;
  } catch { return null; }
}

export function EnginePicker({ options, selected, onChange }: {
  options: Choice[]; selected: string; onChange: (id: string) => void;
}) {
  const current = options.find(item => item.id === selected);
  if (options.length < 2) return current ? <div className="engine-picker engine-picker-static">
    <span>{t('编程工具', 'Coding tool')}</span><strong>{engineLabel[current.engine]}</strong>
  </div> : null;
  return <details className="engine-picker">
    <summary>
      <span>{t('编程工具', 'Coding tool')}</span>
      <strong>{current ? engineLabel[current.engine] : t('选择工具', 'Choose tool')}</strong>
      <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4" /></svg>
    </summary>
    <div className="engine-picker-options">
      {options.map(choice => <button key={choice.id} type="button" aria-pressed={choice.id === selected}
        disabled={!choice.installed} onClick={event => {
          event.currentTarget.closest('details')?.removeAttribute('open');
          onChange(choice.id);
        }}>
        <span><strong>{engineLabel[choice.engine]}</strong>
          <small>{!choice.installed ? t('请在电脑上安装或配置', 'Install or set up on the computer')
            : !choice.writable ? t('可查看会话', 'Read sessions') : choice.version || t('已就绪', 'Ready')}</small></span>
        {choice.id === selected && <span className="engine-picker-check" aria-hidden="true">✓</span>}
      </button>)}
    </div>
  </details>;
}

export function useEngineChoices(
  supported: boolean, request: BridgeRequest, scope: string, windows: boolean, online: boolean, refreshEpoch: number,
) {
  const [inventory, setInventory] = useState<{ scope: string; items: EngineInfo[]; windows: boolean } | null>(null);
  const [selection, setSelection] = useState<SavedChoice | null>(null);
  const [failedScope, setFailedScope] = useState('');
  useEffect(() => {
    let current = true;
    if (!online) return;
    if (supported) {
      void request<{ items: EngineInfo[] }>('engine.list', {}).then(page => {
        if (!current) return;
        setFailedScope('');
        setInventory({ scope, items: page.items, windows });
      }).catch(() => { if (current) setFailedScope(scope); });
    } else setInventory(null);
    return () => { current = false; };
  }, [supported, request, scope, online, windows, refreshEpoch]);
  const items = (supported || !online) && inventory?.scope === scope ? inventory.items : [];
  const hasDesktop = inventory?.scope === scope ? inventory.windows : windows;
  const options = [...(hasDesktop ? [desktop] : []), ...items.map(item => ({ ...item, id: item.instanceId }))];
  const saved = selection?.scope === scope ? selection : savedChoice(scope);
  const current = options.find(item => item.id === saved?.id && item.installed)
    || options.find(item => item.engine === saved?.engine && item.installed)
    || options.find(item => item.installed)
    || options[0];
  const select = (id: string) => {
    const choice = options.find(item => item.id === id && item.installed);
    if (!choice) return;
    const next = { scope, id, engine: choice.engine };
    setSelection(next);
    try { localStorage.setItem(choiceKey(scope), JSON.stringify(next)); } catch { /* private storage unavailable */ }
  };
  const selector = options.length ? <EnginePicker options={options} selected={current?.id || ''} onChange={select} /> : null;
  return { selected: items.find(item => item.instanceId === current?.id), selector, options,
    selectionId: current?.id || '', select, failed: failedScope === scope };
}
