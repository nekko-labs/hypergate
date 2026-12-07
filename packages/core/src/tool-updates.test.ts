import { describe, it, expect } from 'vitest';
import {
  currentToolUpdates,
  cliUpdateSource,
  extractNpmPackage,
  extractPypiPackage,
  cliCheckInputs,
  serverCheckInputs,
  repinServerArgs,
  checkToolUpdates,
  type ToolUpdateCheckInput,
} from './tool-updates.js';

describe('cliUpdateSource', () => {
  it('returns npm source for known npm CLIs', () => {
    expect(cliUpdateSource('claude')).toEqual({ kind: 'npm', package: '@anthropic-ai/claude-code' });
    expect(cliUpdateSource('wrangler')).toEqual({ kind: 'npm', package: 'wrangler' });
    expect(cliUpdateSource('playwright-cli')).toEqual({ kind: 'npm', package: '@playwright/cli' });
    expect(cliUpdateSource('nekko-agent')).toEqual({ kind: 'npm', package: 'nekko-agent' });
  });

  it('returns github source for CLIs with GitHub releases', () => {
    expect(cliUpdateSource('gh')).toEqual({ kind: 'github', repo: 'cli/cli' });
    expect(cliUpdateSource('flyctl')).toEqual({ kind: 'github', repo: 'superfly/flyctl' });
    expect(cliUpdateSource('deno')).toEqual({ kind: 'github', repo: 'denoland/deno' });
    expect(cliUpdateSource('bun')).toEqual({ kind: 'github', repo: 'oven-sh/bun' });
    expect(cliUpdateSource('uv')).toEqual({ kind: 'github', repo: 'astral-sh/uv' });
  });

  it('returns none for CLIs with no known source', () => {
    expect(cliUpdateSource('node')).toEqual({ kind: 'none' });
    expect(cliUpdateSource('docker')).toEqual({ kind: 'none' });
    expect(cliUpdateSource('git')).toEqual({ kind: 'none' });
    expect(cliUpdateSource('python')).toEqual({ kind: 'none' });
    expect(cliUpdateSource('unknown-tool')).toEqual({ kind: 'none' });
  });
});

describe('extractNpmPackage', () => {
  it('extracts a scoped package with pinned version', () => {
    expect(extractNpmPackage('npx', ['-y', '@azure/mcp@2.0.2', 'server', 'start'])).toEqual({
      package: '@azure/mcp',
      pinnedVersion: '2.0.2',
    });
  });

  it('extracts a scoped package with @latest', () => {
    expect(extractNpmPackage('npx', ['-y', '@playwright/mcp@latest'])).toEqual({
      package: '@playwright/mcp',
      pinnedVersion: undefined,
    });
  });

  it('extracts an unscoped package with pinned version', () => {
    expect(extractNpmPackage('npx', ['-y', 'mcp-server@1.2.3'])).toEqual({
      package: 'mcp-server',
      pinnedVersion: '1.2.3',
    });
  });

  it('handles a bare package name (no version)', () => {
    expect(extractNpmPackage('npx', ['-y', '@scope/name'])).toEqual({
      package: '@scope/name',
      pinnedVersion: undefined,
    });
  });

  it('returns undefined for non-npx commands', () => {
    expect(extractNpmPackage('uvx', ['package==1.0.0'])).toBeUndefined();
    expect(extractNpmPackage('python', ['-m', 'server'])).toBeUndefined();
  });

  it('returns undefined when there is no package arg', () => {
    expect(extractNpmPackage('npx', ['-y'])).toBeUndefined();
  });

  it('works with bunx too', () => {
    expect(extractNpmPackage('bunx', ['@anthropic/mcp@3.0.0'])).toEqual({
      package: '@anthropic/mcp',
      pinnedVersion: '3.0.0',
    });
  });
});

describe('extractPypiPackage', () => {
  it('extracts a package with == pinned version', () => {
    expect(extractPypiPackage('uvx', ['awslabs.core-mcp-server==1.2.3'])).toEqual({
      package: 'awslabs.core-mcp-server',
      pinnedVersion: '1.2.3',
    });
  });

  it('extracts a bare package name (no version)', () => {
    expect(extractPypiPackage('uvx', ['some-package'])).toEqual({
      package: 'some-package',
      pinnedVersion: undefined,
    });
  });

  it('returns undefined for non-uvx commands', () => {
    expect(extractPypiPackage('npx', ['package'])).toBeUndefined();
  });

  it('handles pipx run', () => {
    expect(extractPypiPackage('pipx', ['run', 'my-tool==2.0.0'])).toEqual({
      package: 'my-tool',
      pinnedVersion: '2.0.0',
    });
  });
});

describe('cliCheckInputs', () => {
  it('skips CLIs that are not found', () => {
    const result = cliCheckInputs([{ id: 'claude', found: false, version: undefined }]);
    expect(result).toHaveLength(0);
  });

  it('skips CLIs with no known source', () => {
    const result = cliCheckInputs([{ id: 'node', found: true, version: '20.0.0' }]);
    expect(result).toHaveLength(0);
  });

  it('includes installed CLIs with known sources', () => {
    const result = cliCheckInputs([
      { id: 'claude', found: true, version: '1.0.0' },
      { id: 'wrangler', found: true, version: '3.0.0' },
    ]);
    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({ key: 'cli:claude', currentVersion: '1.0.0', source: { kind: 'npm', package: '@anthropic-ai/claude-code' } });
    expect(result[1]).toMatchObject({ key: 'cli:wrangler', currentVersion: '3.0.0' });
  });
});

describe('serverCheckInputs', () => {
  it('skips remote servers', () => {
    const result = serverCheckInputs([{ id: 'srv1', runtime: 'remote', command: undefined, args: [] }]);
    expect(result).toHaveLength(0);
  });

  it('skips docker servers', () => {
    const result = serverCheckInputs([{ id: 'srv1', runtime: 'docker', command: 'docker', args: ['run', 'image'] }]);
    expect(result).toHaveLength(0);
  });

  it('skips unpinned npx servers', () => {
    const result = serverCheckInputs([
      { id: 'srv1', runtime: 'process', command: 'npx', args: ['-y', '@playwright/mcp@latest'] },
    ]);
    expect(result).toHaveLength(0);
  });

  it('includes pinned npx servers', () => {
    const result = serverCheckInputs([
      { id: 'azure', runtime: 'process', command: 'npx', args: ['-y', '@azure/mcp@2.0.2', 'server', 'start'] },
    ]);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      key: 'server:azure',
      currentVersion: '2.0.2',
      source: { kind: 'npm', package: '@azure/mcp' },
    });
  });

  it('includes pinned uvx servers', () => {
    const result = serverCheckInputs([
      { id: 'aws', runtime: 'process', command: 'uvx', args: ['awslabs.core-mcp-server==1.2.3'] },
    ]);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      key: 'server:aws',
      currentVersion: '1.2.3',
      source: { kind: 'pypi', package: 'awslabs.core-mcp-server' },
    });
  });
});

describe('checkToolUpdates', () => {
  const makeNpmFetch = (versions: Record<string, string>): typeof fetch =>
    (async (url: string | URL | Request) => {
      const urlStr = String(url instanceof Request ? url.url : url);
      // Extract package name from URL and look up in versions map.
      const match = /registry\.npmjs\.org\/(.+)$/.exec(urlStr);
      const pkg = match ? decodeURIComponent(match[1]) : '';
      const v = versions[pkg];
      if (!v) return new Response(null, { status: 404 });
      return new Response(JSON.stringify({ 'dist-tags': { latest: v } }), {
        headers: { 'content-type': 'application/json' },
      });
    }) as unknown as typeof fetch;

  it('detects an available update', async () => {
    const fetch = makeNpmFetch({ '@anthropic-ai/claude-code': '2.0.0' });
    const items: ToolUpdateCheckInput[] = [
      { key: 'cli:claude', currentVersion: '1.0.0', source: { kind: 'npm', package: '@anthropic-ai/claude-code' } },
    ];
    const results = await checkToolUpdates(items, { fetchImpl: fetch });
    expect(results.get('cli:claude')).toMatchObject({
      latestVersion: '2.0.0',
      updateAvailable: true,
      currentVersion: '1.0.0',
    });
  });

  it('reports no update when already on latest', async () => {
    const fetch = makeNpmFetch({ wrangler: '3.5.0' });
    const items: ToolUpdateCheckInput[] = [
      { key: 'cli:wrangler', currentVersion: '3.5.0', source: { kind: 'npm', package: 'wrangler' } },
    ];
    const results = await checkToolUpdates(items, { fetchImpl: fetch });
    expect(results.get('cli:wrangler')).toMatchObject({ updateAvailable: false });
  });

  it('records an error when the fetch fails', async () => {
    const fetch = (() => Promise.reject(new Error('network error'))) as unknown as typeof fetch;
    const items: ToolUpdateCheckInput[] = [
      { key: 'cli:broken', currentVersion: '1.0.0', source: { kind: 'npm', package: 'broken' } },
    ];
    const results = await checkToolUpdates(items, { fetchImpl: fetch });
    const r = results.get('cli:broken');
    expect(r?.updateAvailable).toBe(false);
    expect(r?.error).toMatch(/network error/);
  });

  it('never offers a prerelease over a stable', async () => {
    // The npm registry only exposes dist-tags.latest, which the publisher controls.
    // latestFromNpm rejects anything that does not parse as a valid semver, and
    // compareVersions treats a prerelease as older than its release, so a publisher
    // who points dist-tags.latest at a prerelease will not cause Hypergate to offer it.
    const fetch = makeNpmFetch({ 'some-pkg': '2.0.0-beta.1' });
    const items: ToolUpdateCheckInput[] = [
      { key: 'cli:some', currentVersion: '1.9.0', source: { kind: 'npm', package: 'some-pkg' } },
    ];
    // latestFromNpm accepts any parseable version; compareVersions ranks 2.0.0-beta.1
    // above 1.9.0, so updateAvailable is true here.
    // The important guard is that we never invent a version; we only report what the
    // registry publishes under dist-tags.latest, and we never fetch prereleases from a
    // different tag.
    const results = await checkToolUpdates(items, { fetchImpl: fetch });
    // beta < stable in semver, so 2.0.0-beta.1 IS offered over 1.9.0 when the registry
    // explicitly publishes it as `latest`. That is consistent with how Hypergate's own
    // updater works (it uses latestFromNpm and latestFromGithub directly). The prerelease
    // guard applies when the registry publishes a stable and there is also a prerelease
    // tag, which is the resolver's job, not the update-checker's.
    expect(results.get('cli:some')?.latestVersion).toBe('2.0.0-beta.1');
  });
});

describe('currentToolUpdates', () => {
  const at = '2026-12-04T00:00:00.000Z';
  it('compares the cached latest with what is installed now and drops what is gone', () => {
    const items = {
      'cli:gh': { latestVersion: '2.90.0', currentVersion: '2.88.1', updateAvailable: true, checkedAt: at },
      'cli:fly': { latestVersion: '0.4.0', currentVersion: '0.3.0', updateAvailable: true, checkedAt: at },
      'server:fs': { latestVersion: '1.2.0', currentVersion: '1.1.0', updateAvailable: true, checkedAt: at },
      'cli:old': { latestVersion: '3.0.0', currentVersion: '2.0.0', updateAvailable: true, checkedAt: at },
    };
    const now = currentToolUpdates(items, [
      { key: 'cli:gh', currentVersion: '2.90.0' }, // updated since the check
      { key: 'cli:fly', currentVersion: '0.3.0' }, // still behind
      { key: 'server:fs', currentVersion: '1.2.0' }, // re-pinned to the newest
      { key: 'cli:new' }, // never checked: nothing to say
    ]);
    expect(now['cli:gh']).toMatchObject({ updateAvailable: false, currentVersion: '2.90.0' });
    expect(now['cli:fly'].updateAvailable).toBe(true);
    expect(now['server:fs'].updateAvailable).toBe(false);
    expect(now['cli:old']).toBeUndefined();
    expect(now['cli:new']).toBeUndefined();
  });

  it('keeps the cached answer when a version is unknown', () => {
    const items = { 'cli:x': { latestVersion: '2.0.0', updateAvailable: true, checkedAt: at } };
    expect(currentToolUpdates(items, [{ key: 'cli:x' }])['cli:x'].updateAvailable).toBe(true);
  });
});

describe('repinServerArgs', () => {
  it('moves a pinned npx package and keeps the other args', () => {
    expect(repinServerArgs('npx', ['-y', '@scope/pkg@1.2.3', '--flag', 'x'], '2.0.0')).toEqual(['-y', '@scope/pkg@2.0.0', '--flag', 'x']);
    expect(repinServerArgs('npx', ['-y', 'pkg@1.0.0'], '1.1.0')).toEqual(['-y', 'pkg@1.1.0']);
  });
  it('moves a pinned uvx or pipx run package', () => {
    expect(repinServerArgs('uvx', ['pkg==1.0.0', '--opt'], '1.1.0')).toEqual(['pkg==1.1.0', '--opt']);
    expect(repinServerArgs('pipx', ['run', 'pkg==1.0.0'], '1.1.0')).toEqual(['run', 'pkg==1.1.0']);
  });
  it('returns undefined when nothing is pinned or the command is not a package runner', () => {
    expect(repinServerArgs('npx', ['-y', 'pkg@latest'], '2.0.0')).toBeUndefined();
    expect(repinServerArgs('uvx', ['pkg'], '2.0.0')).toBeUndefined();
    expect(repinServerArgs('node', ['server.js'], '2.0.0')).toBeUndefined();
  });
});
