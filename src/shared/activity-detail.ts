const DETAIL_LIMIT = 140;
const COMMAND_LIMIT = 4_096;
const PATH_LIMIT = 2_048;

type ActivityValue = Record<string, any>;
type StepActivity =
  | { kind: 'command'; command: string }
  | { kind: 'image'; path: string }
  | { kind: 'agent'; action: string; names: string[]; count: number }
  | { kind: 'files'; paths: string[] };
export type RunStep = {
  id: string; detail: string; status: 'running' | 'completed' | 'failed' | 'stopped';
  at?: number; activity?: StepActivity;
};
export const MAX_RUN_STEPS = 60;

export function runStep(value: ActivityValue, completed: boolean, at?: number): RunStep | undefined {
  const item = value.item || value;
  const detail = summarizeToolActivity(value);
  if (!detail) return undefined;
  const code = numericValue(item.exitCode, item.exit_code, value.exitCode, value.exit_code);
  const outcome = String(item.status?.type || item.status || value.status || '');
  const failed = (code != null && code !== 0) || /fail|error|declin|reject/i.test(outcome) || item.success === false
    || value.success === false;
  const stopped = /abort|cancel|interrupt/i.test(outcome);
  const activity = stepActivity(value, item);
  return {
    id: String(item.id || item.call_id || item.callId || value.call_id || `${at || ''}:${detail.split(' · ')[0]}`).slice(0, 160),
    detail,
    status: stopped ? 'stopped' : failed ? 'failed' : completed ? 'completed' : 'running',
    ...(at && Number.isFinite(at) ? { at } : {}),
    ...(activity ? { activity } : {}),
  };
}

export function mergeRunSteps(current: RunStep[], incoming: RunStep[]) {
  const items = new Map(current.map(step => [step.id, step]));
  for (const step of incoming) {
    const previous = items.get(step.id);
    const latest = previous && previous.status !== 'running' && step.status === 'running' ? previous : step;
    const activity = latest.activity || previous?.activity || step.activity;
    items.set(step.id, activity && !latest.activity ? { ...latest, activity } : latest);
  }
  return [...items.values()].slice(-MAX_RUN_STEPS);
}

export function normalizeRunSteps(value: unknown): RunStep[] {
  if (!Array.isArray(value)) return [];
  return value.slice(-MAX_RUN_STEPS).flatMap(entry => {
    if (!entry || typeof entry.id !== 'string' || !entry.id || typeof entry.detail !== 'string' ||
      !['running', 'completed', 'failed', 'stopped'].includes(entry.status)) return [];
    const activity = normalizeStepActivity(entry.activity);
    return [{ id: entry.id.slice(0, 160), detail: entry.detail.slice(0, DETAIL_LIMIT), status: entry.status,
      ...(typeof entry.at === 'number' && Number.isFinite(entry.at) ? { at: entry.at } : {}),
      ...(activity ? { activity } : {}) }];
  });
}

function stepActivity(outer: ActivityValue, item: ActivityValue): StepActivity | undefined {
  const type = String(item.type || outer.type || '');
  const name = String(item.name || item.toolName || outer.name || outer.toolName || '');
  const input = String(item.input || item.arguments || outer.input || outer.arguments || '');
  if (/command.?execution|exec_command_(?:begin|end)/i.test(type) || name === 'exec_command') {
    const command = commandText(item.command, outer.command, item.parsed_cmd, outer.parsed_cmd)
      || extractedString(input, 'cmd');
    return normalizeStepActivity({ kind: 'command', command });
  }
  if (/view.?image|image.?view/i.test(type + name)) {
    return normalizeStepActivity({ kind: 'image', path: firstText(item.path, outer.path, extractedString(input, 'path')) });
  }
  if (/collab.?agent|sub.?agent|spawn.?agent/i.test(type + name)) {
    const receivers = item.receiverAgents || item.receiver_agents || [];
    const ids = item.receiverThreadIds || item.receiver_thread_ids || [];
    const names = Array.isArray(receivers) ? receivers.map(agent => firstText(agent?.nickname, agent?.agentNickname,
      agent?.agent_nickname, agent?.name, agent?.role)) : [];
    names.push(firstText(item.agentName, item.agentNickname, item.agent_nickname, item.receiver_agent_nickname,
      item.new_agent_nickname, outer.agentName));
    const action = firstText(item.tool, outer.tool, type.replace(/^collab_agent_|_(?:begin|end)$/g, ''), name);
    return normalizeStepActivity({ kind: 'agent', action, names, count: Array.isArray(ids) ? ids.length : 0 });
  }
  if (/patch_apply|file.?change/i.test(type) || /apply.?patch/i.test(name)) {
    return normalizeStepActivity({ kind: 'files', paths: patchPaths(input, item.changes || outer.changes) });
  }
}

function normalizeStepActivity(value: unknown): StepActivity | undefined {
  if (!value || typeof value !== 'object') return;
  const item = value as ActivityValue;
  if (item.kind === 'command' && typeof item.command === 'string' && item.command.trim()) {
    const command = item.command.replace(/\0/g, '').trim();
    if (command) return { kind: 'command', command: command.length > COMMAND_LIMIT ? command.slice(0, COMMAND_LIMIT - 1) + '…' : command };
  }
  if (item.kind === 'image' && typeof item.path === 'string' && item.path.trim() &&
    item.path.length <= PATH_LIMIT && !/[\x00-\x1f]/.test(item.path)) {
    return { kind: 'image', path: item.path };
  }
  if (item.kind === 'agent') {
    const action = firstText(item.action).slice(0, 80);
    const names = Array.isArray(item.names) ? [...new Set(item.names.map(name => firstText(name).slice(0, 120)).filter(Boolean))].slice(0, 12) : [];
    const count = Number.isSafeInteger(item.count) && item.count > 0 ? item.count : names.length;
    if (action || names.length || count) return { kind: 'agent', action, names, count };
  }
  if (item.kind === 'files' && Array.isArray(item.paths)) {
    const paths = item.paths.filter(path => typeof path === 'string' && path && path.length <= 512).slice(0, 12);
    if (paths.length) return { kind: 'files', paths };
  }
}

export function summarizeToolActivity(value: ActivityValue) {
  const outer = value && typeof value === 'object' ? value : {};
  const item = outer.item && typeof outer.item === 'object' ? outer.item : outer;
  const type = String(item.type || outer.type || '');
  const name = String(item.name || item.toolName || outer.name || outer.toolName || '');
  const input = String(item.input || item.arguments || outer.input || outer.arguments || '');
  const query = firstText(item.query, outer.query, item.action?.query, outer.action?.query);

  if (/(?:custom_tool_call|function_call)_output/i.test(type)) return '';

  if (/web.?search/i.test(type) || /web.?search/i.test(name)) {
    return joinDetail('web_search', query);
  }
  if (/patch_apply|file.?change/i.test(type) || /apply.?patch/i.test(name)) {
    return patchDetail(input, item.changes || outer.changes);
  }
  if (/image.?generation/i.test(type) || /image.?gen/i.test(name)) {
    return joinDetail(toolLabel(name || 'image_generation'));
  }
  if (/view.?image|image.?view/i.test(type + name)) {
    return joinDetail('view_image', basename(firstText(item.path, outer.path, extractedString(input, 'path'))));
  }
  if (/collab.?agent|sub.?agent|spawn.?agent/i.test(type + name)) {
    return joinDetail('subagent', toolLabel(firstText(item.agentName, item.tool, outer.agentName, name)));
  }
  if (/mcp.?tool/i.test(type)) {
    const invocation = item.invocation || outer.invocation || {};
    const server = firstText(invocation.server, item.server, outer.server);
    const tool = firstText(invocation.tool, invocation.name, name);
    return joinDetail('mcp', [server, tool].filter(Boolean).map(toolLabel).join('.'));
  }
  if (/command.?execution|exec_command_(?:begin|end)/i.test(type)) {
    const command = commandText(item.parsed_cmd, item.command, outer.parsed_cmd, outer.command);
    const exitCode = numericValue(item.exitCode, item.exit_code, outer.exitCode, outer.exit_code);
    const detail = [safeCommandSummary(command), exitCode == null ? '' : `exit ${exitCode}`]
      .filter(Boolean).join(' · ');
    return joinDetail('command', detail);
  }
  if (/custom_tool_call|function_call|toolCall/i.test(type) || name) {
    const nestedTool = nestedToolName(input);
    const label = toolLabel(nestedTool || name || type);
    if (nestedTool === 'apply_patch') return patchDetail(input);
    if (nestedTool === 'web__run') return joinDetail('web.run', extractedString(input, 'q') || extractedString(input, 'query'));
    if (nestedTool === 'exec_command') return joinDetail('exec_command', safeCommandSummary(extractedString(input, 'cmd')));
    return joinDetail(label);
  }
  return '';
}

function patchPaths(input: string, changes?: unknown) {
  const paths = [...String(input || '').matchAll(/^\*{3} (?:Update|Add|Delete) File:\s*(.+)$/gm)].map(match => match[1].trim());
  if (!paths.length && changes && typeof changes === 'object') {
    paths.push(...(Array.isArray(changes)
      ? changes.map(change => firstText(change?.path, change?.filePath, change?.file_path)).filter(Boolean)
      : Object.keys(changes)));
  }
  return [...new Set(paths)];
}

function patchDetail(input: string, changes?: unknown) {
  const unique = [...new Set(patchPaths(input, changes).map(basename).filter(Boolean))];
  const visible = unique.slice(0, 2).join(', ');
  const remainder = unique.length > 2 ? ` +${unique.length - 2}` : '';
  return joinDetail('apply_patch', `${visible}${remainder}`);
}

function nestedToolName(input: string) {
  return /\btools\.([A-Za-z0-9_]+)\s*\(/.exec(input)?.[1] || '';
}

function extractedString(input: string, key: string) {
  const match = new RegExp(`["']?${key}["']?\\s*:\\s*("(?:\\\\.|[^"\\\\])*")`, 'i').exec(input);
  if (!match) return '';
  try { return JSON.parse(match[1]); } catch { return ''; }
}

function safeCommandSummary(command: string) {
  const text = String(command || '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const patterns = [
    /\bnpm\s+run\s+[\w:.-]+/ig,
    /\bnpm\s+(?:test|ci|install)\b/ig,
    /\bgit\s+(?:status|diff|log|show|add|commit|push|pull|fetch|rev-parse)\b/ig,
    /\bdocker\s+compose\s+(?:up|build|ps|logs|pull|restart)\b/ig,
    /\bkubectl\s+(?:apply|create|delete|describe|exec|get|logs|patch|rollout|scale|set|top|wait)\b/ig,
    /\bhelm\s+(?:install|list|rollback|status|test|uninstall|upgrade)\b/ig,
    /\b(?:df|du|free|journalctl|netstat|openssl|ping|ps|ss|systemctl|top|traceroute)\b/ig,
    /\b(?:Get-Content|Get-ChildItem|Get-CimInstance|Get-NetTCPConnection|Invoke-RestMethod|Invoke-WebRequest|Select-String|Start-Process|Stop-Process|Test-Path|Wait-Process)\b/ig,
    /\b(?:curl|node|npx|python|rg|ssh|tsc|tsx|vite)\b/ig,
  ];
  const matches = patterns.flatMap((pattern) => [...text.matchAll(pattern)]
    .map((match) => ({ index: match.index || 0, text: match[0] })))
    .sort((left, right) => left.index - right.index);
  return [...new Set(matches.map((match) => match.text))].slice(0, 2).join(' + ');
}

function commandText(...values: unknown[]) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (!Array.isArray(value)) continue;
    const structured = value
      .map((entry) => entry && typeof entry === 'object' ? String((entry as ActivityValue).cmd || '') : '')
      .filter(Boolean);
    if (structured.length) return structured.join('; ');
    const parts = value.map((entry) => typeof entry === 'string' ? entry : '').filter(Boolean);
    if (!parts.length) continue;
    const shellIndex = parts.findIndex((part) => /^(?:-c|-command)$/i.test(part));
    return (shellIndex >= 0 ? parts.slice(shellIndex + 1) : parts).join(' ');
  }
  return '';
}

function numericValue(...values: unknown[]) {
  for (const value of values) {
    const numeric = typeof value === 'number' ? value : Number.NaN;
    if (Number.isInteger(numeric)) return numeric;
  }
  return null;
}

function joinDetail(label: string, detail = '') {
  const text = [label, detail].filter(Boolean).join(' · ');
  return text.length <= DETAIL_LIMIT ? text : `${text.slice(0, DETAIL_LIMIT - 1).trimEnd()}…`;
}

function toolLabel(value: string) {
  return String(value || '').replace(/__+/g, '.').replace(/\s+/g, ' ').trim();
}

function basename(value: string) {
  return String(value || '').split(/[\\/]/).filter(Boolean).at(-1) || '';
}

function firstText(...values: unknown[]) {
  return values.map((value) => typeof value === 'string' ? value.trim() : '').find(Boolean) || '';
}

export const internals = { commandText, extractedString, nestedToolName, patchDetail, safeCommandSummary };
