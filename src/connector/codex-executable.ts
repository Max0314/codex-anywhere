import { readdir, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

// Use the registered package of this Windows user, never another user's install
// or an arbitrary process with a matching file name.
export async function desktopCodexBinary() {
  if (process.platform !== 'win32' || !process.env.SystemRoot) return '';
  const shell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  try {
    const {stdout} = await promisify(execFile)(shell, ['-NoProfile', '-NonInteractive', '-Command',
      "[Console]::OutputEncoding=[Text.Encoding]::UTF8; (Get-AppxPackage -Name OpenAI.Codex | Where-Object { $_.PackageFamilyName -eq 'OpenAI.Codex_2p2nqsd0c76g0' } | Select-Object -First 1).InstallLocation"
    ], { windowsHide: true, timeout: 5000, maxBuffer: 4096 });
    const dir = stdout.trim();
    if (!isAbsolute(dir) || !/\\OpenAI\.Codex_[\d.]+_\w+__2p2nqsd0c76g0$/i.test(dir)) return '';
    const binary = join(dir, 'app', 'resources', 'codex.exe');
    return (await stat(binary)).isFile() ? binary : '';
  } catch { return ''; }
}

type ResolveCodexExecutableOptions = {
  platform?: NodeJS.Platform;
  localAppData?: string;
  rediscover?: () => Promise<string>;
};

export async function resolveCodexExecutable(
  configured = 'codex',
  options: ResolveCodexExecutableOptions = {},
) {
  const value = String(configured || 'codex').trim() || 'codex';
  const platform = options.platform || process.platform;
  if (platform !== 'win32') return value;
  if (/\\OpenAI\.Codex_[\d.]+_\w+__2p2nqsd0c76g0\\app\\resources\\codex\.exe$/i.test(value)) {
    if (await stat(value).then(s => s.isFile(), () => false)) return value;
    return await (options.rediscover || desktopCodexBinary)() || value;
  }

  const localAppData = options.localAppData ?? process.env.LOCALAPPDATA ?? '';
  if (!localAppData) return value;
  const managedBinRoot = resolve(localAppData, 'OpenAI', 'Codex', 'bin');
  const defaultCommand = value.toLowerCase() === 'codex' || value.toLowerCase() === 'codex.exe';
  if (!defaultCommand && (!isAbsolute(value) || !isInside(managedBinRoot, value))) return value;

  return await newestManagedCodex(managedBinRoot) || value;
}

async function newestManagedCodex(root: string) {
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return '';
  }
  const candidates = [join(root, 'codex.exe')]
    .concat(entries.filter((entry) => entry.isDirectory()).map((entry) => join(root, entry.name, 'codex.exe')));
  const available = await Promise.all(candidates.map(async (path) => {
    try {
      const details = await stat(path);
      return details.isFile() ? { path, modifiedAt: details.mtimeMs } : null;
    } catch {
      return null;
    }
  }));
  return available
    .filter((candidate): candidate is { path: string; modifiedAt: number } => Boolean(candidate))
    .sort((left, right) => right.modifiedAt - left.modifiedAt)[0]?.path || '';
}

function isInside(root: string, candidate: string) {
  const child = relative(root, resolve(candidate));
  return child === '' || (!child.startsWith('..') && !isAbsolute(child));
}
