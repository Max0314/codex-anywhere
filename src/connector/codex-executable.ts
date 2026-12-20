import { lstat, readdir, stat } from 'node:fs/promises';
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

const storeBinary = /\\OpenAI\.Codex_[\d.]+_\w+__2p2nqsd0c76g0\\app\\resources\\codex\.exe$/i;

export async function resolveCodexExecutable(
  configured = 'codex',
  options: ResolveCodexExecutableOptions = {},
) {
  const value = String(configured || 'codex').trim() || 'codex';
  const platform = options.platform || process.platform;
  if (platform !== 'win32') return value;
  if (storeBinary.test(value)) {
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

async function newestManagedCodex(root: string, skip = '') {
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return '';
  }
  const candidates = [join(root, 'codex.exe')]
    .concat(entries.filter((entry) => entry.isDirectory() && !entry.name.startsWith('.')).map((entry) => join(root, entry.name, 'codex.exe')));
  const available = await Promise.all(candidates.filter(path => path.toLowerCase() !== skip.toLowerCase()).map(async (path) => {
    try {
      const details = await lstat(path);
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

export type WindowsCodexSource = 'automatic' | 'explicit' | 'managed';

// A custom tools.json entry may be a temporary pin to a Desktop-managed
// build. Only recognize the exact per-user layout, never an arbitrary folder.
export function windowsCodexSource(envBin: string | undefined, custom: string, local = process.env.LOCALAPPDATA): WindowsCodexSource {
  if (envBin?.trim()) return 'explicit';
  if (!custom) return 'automatic';
  if (!local || !isAbsolute(custom)) return 'explicit';
  const child = relative(resolve(local, 'OpenAI', 'Codex', 'bin'), resolve(custom));
  return /^(?:[a-f0-9]{16}[\\/])?codex\.exe$/i.test(child) ? 'managed' : 'explicit';
}

// Only retry a failed process creation. Switching binaries after initialization
// or a business RPC failed could hide an incompatible API or repeat work.
export async function startCodexExecutable(
  configured: string,
  start: (binary: string) => Promise<void>,
  source?: WindowsCodexSource,
  options: ResolveCodexExecutableOptions = {},
  diagnostic?: (message: string) => void,
): Promise<string> {
  if (source === 'explicit') {
    await start(configured);
    return configured;
  }
  // Keep the selected working version until it actually fails to launch.
  const first = source === 'managed' ? configured : await resolveCodexExecutable(configured, options);
  try {
    await start(first);
    return first;
  } catch (error) {
    const { code, syscall } = error as NodeJS.ErrnoException;
    if (!source) {
      if (code !== 'ENOENT') throw error;
      const refreshed = await resolveCodexExecutable(configured, options);
      if (refreshed === first) throw error;
      await start(refreshed);
      return refreshed;
    }
    if (!code || !['ENOENT', 'EACCES', 'EPERM'].includes(code) || !/^spawn(?: |$)/.test(syscall || '')) throw error;
    const store = storeBinary.test(first);
    const local = options.localAppData ?? process.env.LOCALAPPDATA;
    const managed = local ? await newestManagedCodex(resolve(local, 'OpenAI', 'Codex', 'bin'), first) : '';
    let next = managed;
    if (!next || next.toLowerCase() === first.toLowerCase()) {
      next = !store || code === 'ENOENT' ? await (options.rediscover || desktopCodexBinary)() : '';
    }
    const origin = store ? 'store' : isAbsolute(first) ? 'managed' : 'default';
    if (!next || next.toLowerCase() === first.toLowerCase()) {
      diagnostic?.(`source=${origin} code=${code} fallback=none`);
      throw error;
    }
    const fallback = storeBinary.test(next) ? 'store' : 'managed';
    diagnostic?.(`source=${origin} code=${code} fallback=${fallback}`);
    await start(next);
    diagnostic?.(`source=${fallback} initialized`);
    return next;
  }
}
