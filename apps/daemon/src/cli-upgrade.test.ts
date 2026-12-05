import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cliCatalogEntry, enrichCliInstalls, knownCli } from '@hypergate/core';
import { CliJobRunner } from './cli-jobs.ts';
import { installedCliManager, probeCliManager, resolveCliUpgrade } from './cli-upgrade.ts';

const win = process.platform === 'win32';
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const tool = enrichCliInstalls(cliCatalogEntry(knownCli('vercel')!, process.platform));
const npmShim = 'C:/Users/fixture/AppData/Roaming/npm/vercel.cmd';
const fakeManager = (name: string, version: string, exit = 0) => {
  const dir = mkdtempSync(join(tmpdir(), 'hypergate fake manager '));
  dirs.push(dir);
  const file = join(dir, name + (win ? '.CMD' : ''));
  const script = win
    ? '@echo off\r\nif "%1"=="--version" (\r\n  echo ' + version + '\r\n  exit /b ' + exit + '\r\n)\r\necho %*\r\n'
    : '#!/bin/sh\nif [ "$1" = --version ]; then echo ' + version + '; exit ' + exit + '; fi\nprintf "%s\\n" "$*"\n';
  writeFileSync(file, script, { mode: 0o755 });
  return { file, env: { ...process.env, PATH: dir, PATHEXT: '.COM;.EXE;.BAT;.CMD' } };
};

describe('installed CLI upgrades', () => {
  it.each([
    [npmShim, 'npm'],
    ['/home/fixture/.local/share/pnpm/vercel', 'pnpm'],
    ['/home/fixture/.bun/bin/vercel', 'bun'],
    ['/opt/homebrew/Cellar/gh/1/bin/gh', 'brew'],
    ['C:/Fixture/Local/Microsoft/WinGet/Links/gh.exe', 'winget'],
    ['C:/Fixture/scoop/shims/gh.exe', 'scoop'],
    ['C:/Program Files/GitHub CLI/gh.exe', undefined],
    ['/home/fixture/custom-npm/vercel', undefined],
  ])('infers ownership only from a recognized path: %s', (path, owner) => {
    expect(installedCliManager(path)).toBe(owner);
  });

  it('does not fall back to an available manager, install or repair', async () => {
    const lookup = vi.fn(async (manager: string) => manager === 'bun' ? '/fake/bun' : undefined);
    const unavailable = await resolveCliUpgrade(tool, npmShim, lookup);
    expect(unavailable).toEqual({ plan: { manager: 'npm', label: 'npm', reason: 'npm is not available to run this upgrade.' } });
    expect(lookup).toHaveBeenCalledExactlyOnceWith('npm');
    expect((await resolveCliUpgrade(tool, '/manual/vercel', lookup)).argv).toBeUndefined();
    expect((await resolveCliUpgrade(tool, undefined, lookup)).argv).toBeUndefined();
    expect((await resolveCliUpgrade(tool, '/home/fixture/.cargo/bin/vercel', lookup)).argv).toBeUndefined();
  });

  it('rejects missing or broken launchers and Yarn Berry', async () => {
    const broken = fakeManager('npm', '11.0.0', 1);
    expect(await probeCliManager('npm', broken.env)).toBeUndefined();
    expect(await probeCliManager('pnpm', broken.env)).toBeUndefined();
    expect(await probeCliManager('yarn', fakeManager('yarn', '4.9.1').env)).toBeUndefined();
    const classic = fakeManager('yarn', '1.22.22');
    expect(await probeCliManager('yarn', classic.env)).toBe(classic.file);
  });

  it('spawns only the resolved fake manager with dedicated upgrade arguments', async () => {
    const fake = fakeManager('npm', '11.0.0');
    const { argv, plan } = await resolveCliUpgrade(tool, npmShim, (command) => probeCliManager(command, fake.env));
    expect(argv).toEqual([fake.file, 'update', '-g', 'vercel']);
    const runner = new CliJobRunner();
    const job = runner.start({ cliId: 'vercel', name: 'Vercel', action: 'upgrade', argv: argv!, command: plan.command! });
    await vi.waitFor(() => expect(runner.get(job.id)?.status).toBe('succeeded'));
    expect(runner.get(job.id)?.lines).toEqual(['update -g vercel']);
  });
});
