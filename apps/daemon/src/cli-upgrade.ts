import { execFile } from 'node:child_process';
import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import { CLI_MANAGERS, parseCuratedCommand } from '@hypergate/core';
import type { CliCatalogEntry, CliUpgradePlan } from '@hypergate/shared';

const WIN = process.platform === 'win32';

/** Resolve and run the same file. cmd shims need explicit, verbatim cmd.exe quoting. */
export function managerInvocation(file: string, args: string[]) {
  if (WIN && /\.(cmd|bat)$/i.test(file)) {
    if (/["%!?^&|<>\r\n]/.test(file) || args.some((arg) => !/^[-@a-zA-Z0-9_.:/]+$/.test(arg))) {
      throw new Error('cannot safely invoke this Windows package manager shim');
    }
    return {
      file: process.env.ComSpec ?? 'cmd.exe',
      args: ['/d', '/v:off', '/s', '/c', '""' + file + '" ' + args.join(' ') + '"'],
      windowsVerbatimArguments: true,
    };
  }
  return { file, args, windowsVerbatimArguments: false };
}

/** PATH files alone aren't enough: require an executable and a successful, bounded version probe. */
export async function probeCliManager(command: string, env = process.env): Promise<string | undefined> {
  const suffixes = WIN
    ? (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter((ext) => /^\.(com|exe|bat|cmd)$/i.test(ext))
    : [''];
  for (const dir of (env.PATH ?? '').split(delimiter).map((part) => part.replace(/^"|"$/g, ''))) {
    if (!isAbsolute(dir)) continue;
    for (const suffix of suffixes) {
      const file = join(dir, command + suffix);
      try {
        if (!statSync(file).isFile()) continue;
        accessSync(file, WIN ? constants.F_OK : constants.X_OK);
      } catch {
        continue;
      }
      try {
        const invocation = managerInvocation(file, ['--version']);
        const version = await new Promise<string>((resolve, reject) => {
          const child = execFile(invocation.file, invocation.args, {
            timeout: 2500, maxBuffer: 64_000, windowsHide: true,
            windowsVerbatimArguments: invocation.windowsVerbatimArguments,
            // Corepack must not fetch a missing manager during detection.
            env: { ...env, COREPACK_ENABLE_NETWORK: '0', COREPACK_ENABLE_AUTO_PIN: '0' },
          }, (error, stdout, stderr) => error ? reject(error) : resolve(stdout.trim() || stderr.trim()));
          child.stdin?.end();
        });
        // Yarn Berry has no global install/update commands.
        if (/v?\d+\.\d+/.test(version) && (command !== 'yarn' || /^v?1\./.test(version))) return file;
      } catch {
        // Broken or timed out. An executable earlier on PATH shadows later copies.
      }
      return undefined;
    }
  }
  return undefined;
}

const ownership: ReadonlyArray<[RegExp, string]> = [
  [/\/(?:cellar|caskroom|opt\/homebrew|\.linuxbrew)\//, 'brew'],
  [/\/winget\/(?:links|packages)\//, 'winget'],
  [/\/scoop\/(?:shims|apps)\//, 'scoop'],
  [/\/chocolatey\/bin\//, 'choco'],
  [/\/pnpm\/(?:global\/|[^/]+$)/, 'pnpm'],
  [/\/(?:\.yarn\/bin|yarn\/bin|yarn\/data\/global)\//, 'yarn'],
  [/\/\.bun\/bin\//, 'bun'],
  [/\/pipx\/venvs\//, 'pipx'],
  [/\/uv\/tools\//, 'uv'],
  [/\/\.cargo\/bin\//, 'cargo'],
  [/\/(?:appdata\/roaming\/npm|lib\/node_modules)\//, 'npm'],
];

/** Install recommendations are not ownership. Use recognizable resolved paths or decline. */
export function installedCliManager(path: string): string | undefined {
  let target = path;
  try { target = realpathSync(path); } catch { /* the shim path can still identify its manager */ }
  for (const candidate of [target, path]) {
    const normalized = candidate.replaceAll('\\', '/').toLowerCase();
    const owner = ownership.find(([pattern]) => pattern.test(normalized));
    if (owner) return owner[1];
  }
  return undefined;
}

export async function resolveCliUpgrade(entry: CliCatalogEntry, path: string | undefined, managerFile: (command: string) => Promise<string | undefined>): Promise<{ plan: CliUpgradePlan; argv?: string[] }> {
  if (!path) return { plan: { reason: 'This tool is not installed.' } };
  const manager = installedCliManager(path);
  if (!manager) return { plan: { reason: 'The install method could not be identified. Update this copy the way it was installed.' } };
  const label = CLI_MANAGERS.find((m) => m.id === manager)?.label ?? manager;
  const command = entry.installs?.find((option) => option.manager === manager)?.upgrade;
  const argv = command && parseCuratedCommand(command);
  if (!command || !argv || argv[0] !== manager) {
    return { plan: { manager, label, reason: 'Hypergate has no upgrade command for this copy via ' + label + '.' } };
  }
  const file = await managerFile(argv[0]);
  if (!file) return { plan: { manager, label, reason: label + ' is not available to run this upgrade.' } };
  return { plan: { manager, label, command }, argv: [file, ...argv.slice(1)] };
}
