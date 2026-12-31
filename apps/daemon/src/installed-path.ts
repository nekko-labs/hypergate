import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, posix, win32 } from 'node:path';
import { promisify } from 'node:util';
import { loginShellPath, wellKnownDirs } from './login-path.ts';

/** Never put new locations ahead of trusted existing entries or add the working directory. */
export function appendInstallDirs(current: string, extra: string[], windows: boolean, exists = existsSync): string {
  const path = windows ? win32 : posix;
  const parts = current.split(path.delimiter).filter(Boolean);
  const key = (dir: string) => windows ? path.normalize(dir).toLowerCase() : path.normalize(dir);
  const seen = new Set(parts.map(key));
  for (const item of extra) {
    const dir = item.trim().replace(/^"|"$/g, '');
    if (!path.isAbsolute(dir) || seen.has(key(dir)) || !exists(dir)) continue;
    if (windows && !/^[a-z]:[\\/]/i.test(dir)) continue;
    seen.add(key(dir));
    parts.push(dir);
  }
  return parts.join(path.delimiter);
}

/** Read OS-scoped PATH values, not an installer-controlled line of output. */
async function windowsPaths() {
  const powershell = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const { stdout } = await promisify(execFile)(powershell, ['-NoProfile', '-NonInteractive', '-Command',
    "[Console]::OutputEncoding=[Text.Encoding]::UTF8; [Environment]::GetEnvironmentVariable('Path','Machine'); [Environment]::GetEnvironmentVariable('Path','User')"],
  { windowsHide: true, timeout: 3500, maxBuffer: 128_000 });
  return stdout.split(/[;\r\n]/);
}

export async function refreshInstallPath(command: string) {
  const win = process.platform === 'win32';
  const paths = win ? await windowsPaths().catch(() => [])
    : [...(await loginShellPath() ?? '').split(':'), ...wellKnownDirs()];
  if (command === 'flyctl') paths.push(join(homedir(), '.fly', 'bin'));
  process.env.PATH = appendInstallDirs(process.env.PATH ?? '', paths, win);
}
