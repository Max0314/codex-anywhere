// Run after npm run build:node. Inspect schemas and catalog only. Do not open
// a thread or change any settings to find out whether a command is supported.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { CodexAppServer } from '../build/connector/codex-app-server.js';
import { CodexDesktopClient } from '../build/connector/codex-desktop.js';
import { desktopCodexBinary, resolveCodexExecutable } from '../build/connector/codex-executable.js';
import { tierSpeed } from '../build/shared/service-tier.js';

const bin = await desktopCodexBinary() || await resolveCodexExecutable();
const desktop = new CodexDesktopClient();
const app = new CodexAppServer({ bin });
try {
  const version = await promisify(execFile)(bin, ['--version'], { timeout: 5000, windowsHide: true });
  const models = await app.listModels({ refresh: true });
  const modes = await app.rpcRaw('collaborationMode/list', {}, 4000).catch(() => null);
  const hasPlan = ['plan', 'default'].every(mode => Array.isArray(modes?.data) && modes.data.some(m => m?.mode === mode));
  const target = models.find(m => m.model === 'gpt-6.3-astra') || models.find(m => m.isDefault);
  const supported = target?.supportedReasoningEfforts || [];
  const report = {
    version: version.stdout.match(/\d+\.\d+\.\d+[\w.-]*/)?.[0] || 'unknown',
    catalogSize: models.length, model: target?.model === 'gpt-6.3-astra' ? 'gpt-6.3-astra' : 'default',
    appServer: { plan: hasPlan, persistent: hasPlan && supported.some(e => e.reasoningEffort === 'persistent') },
  };
  if (process.platform === 'win32') {
    const caps = await desktop.getCapabilities();
    report.desktop = { transport: caps.inputTransport, nativeControls: caps.controlsAvailable, nativeImages: caps.imagesAvailable };
    if (!caps.inputAvailable) process.exitCode = 2;
    if (caps.inputTransport === 'appTools' && target) {
      // A synthetic id is used only to look up in-memory overrides, never sent.
      const config = await desktop.messageModels.read('compatibility-check', { model: target.model, models }, true);
      const selected = config.models.find(m => m.model === target.model);
      report.desktop.modelControls = Boolean(selected && !config.readOnly);
      report.desktop.plan = Boolean(config.planSupported);
      report.desktop.persistent = Boolean(!config.readOnly && selected?.supportedReasoningEfforts.some(e => e.reasoningEffort === 'persistent'));
      report.desktop.speeds = (config.desktopSpeeds || []).filter(speed =>
        speed === 'standard' || selected?.serviceTiers.some(t => tierSpeed(t.id, t.name) === speed));
    }
  }
  console.log(JSON.stringify(report, null, 2));
} catch {
  console.error('Codex capability check incomplete. Verify the local runtime and Desktop connection.');
  process.exitCode = 1;
} finally {
  desktop.close();
  await app.close();
}
