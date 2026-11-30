import { useEffect, useState } from "react";
import type { BridgeRequest } from "./bridge-request-manager";
import type { EngineInfo } from "../../src/shared/engines";
import "./engine-workspace.css";

export const engineLabel = {
  codex: "Codex",
  opencode: "OpenCode",
  claude: "Claude Code",
};
export function useEngineChoices(
  supported: boolean,
  request: BridgeRequest,
  scope: string,
  windows: boolean,
  online: boolean,
  refreshEpoch: number,
) {
  const [inventory, setInventory] = useState<{
    scope: string;
    items: EngineInfo[];
    windows: boolean;
  } | null>(null);
  const [selection, setSelection] = useState<{
    scope: string;
    id: string;
    engine?: EngineInfo["engine"];
  } | null>(null);
  const [failedScope, setFailedScope] = useState("");
  useEffect(() => {
    let current = true;
    if (!online) return;
    if (supported)
      void request<{ items: EngineInfo[] }>("engine.list", {})
        .then((page) => {
          if (current) {
            setFailedScope("");
            setInventory({ scope, items: page.items, windows });
          }
        })
        .catch(() => { if (current) setFailedScope(scope); });
    else setInventory(null);
    return () => {
      current = false;
    };
  }, [supported, request, scope, online, windows, refreshEpoch]);
  const items =
    (supported || !online) && inventory?.scope === scope ? inventory.items : [];
  windows = inventory?.scope === scope ? inventory.windows : windows;
  const installed=items.filter(item=>item.installed);
  const choices = installed.length || windows ? installed : items;
  const defaultId = windows
    ? "desktop"
    : choices.find((v) => v.installed)?.instanceId ||
      choices[0]?.instanceId ||
      "";
  const candidate = selection?.scope === scope ? selection.id : defaultId;
  const selected =
    choices.find((item) => item.instanceId === candidate) ||
    (selection?.scope === scope ? choices.find((item) => item.engine === selection.engine) : undefined) ||
    (!windows ? choices.find((x) => x.instanceId === defaultId) : undefined);
  const selector =
    choices.length && (windows || choices.length > 1) ? (
      <label className="engine-picker">
        编程工具
        <select
          value={selected?.instanceId || "desktop"}
          onChange={(e) => setSelection({ scope, id: e.target.value, engine: choices.find(item => item.instanceId === e.target.value)?.engine })}
        >
          {windows && <option value="desktop">Codex</option>}
          {choices.map((item) => (
            <option key={item.instanceId} value={item.instanceId}>
              {engineLabel[item.engine]}
            </option>
          ))}
        </select>
      </label>
    ) : null;
  return { selected, selector, failed: failedScope === scope };
}
