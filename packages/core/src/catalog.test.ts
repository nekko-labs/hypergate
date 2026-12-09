import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { RegistryEntry } from '@hypergate/shared';
import {
  checkCatalogSnapshot,
  isAllowedCatalogUrl,
  mergeCatalog,
  parseCatalogResponse,
  parseCatalogServer,
  renderCatalogSnapshot,
  type ParsedCatalog,
} from './catalog.js';
import { CATALOG_SNAPSHOT } from './catalog-snapshot.js';
import { REGISTRY } from './registry.js';

const fixture = JSON.parse(readFileSync(fileURLToPath(new URL('./fixtures/vaizer-mcp-servers.json', import.meta.url)), 'utf8')) as {
  servers: Record<string, unknown>[];
};
const snapshotSource = readFileSync(fileURLToPath(new URL('./catalog-snapshot.ts', import.meta.url)), 'utf8');

const remote = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'acme',
  name: 'Acme',
  description: 'Acme tools.',
  runtime: 'remote',
  command: '',
  url: 'https://mcp.acme.test/mcp',
  transport: 'http',
  auth: 'oauth',
  ...over,
});
const proc = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'acme-local',
  name: 'Acme local',
  description: 'Acme on this machine.',
  runtime: 'process',
  command: 'npx',
  args: ['-y', '@acme/mcp@latest'],
  ...over,
});

/** The reason a single server is refused, or undefined when it is accepted. */
const reason = (raw: unknown): string | undefined => {
  const r = parseCatalogServer(raw);
  return 'reason' in r ? r.reason : undefined;
};

const parsed = (body: unknown): ParsedCatalog => {
  const r = parseCatalogResponse(body);
  if (!r.ok) throw new Error(r.error);
  return r;
};

describe('parseCatalogResponse: the Vaizer contract', () => {
  const result = parsed(fixture);

  it('accepts every addable server in the published response', () => {
    expect(result.rejected).toEqual([]);
    expect(result.entries).toHaveLength(25);
    expect(result.entries.map((e) => e.id)).toContain('floop');
  });

  it('skips addable:false listings instead of offering them', () => {
    expect(result.unaddable).toEqual(['n8n', 'hypergate']);
    expect(result.entries.find((e) => e.id === 'n8n' || e.id === 'hypergate')).toBeUndefined();
  });

  it('strips the Vaizer-only fields', () => {
    for (const entry of result.entries) {
      for (const key of ['category', 'vendor', 'evidence', 'page', 'addable']) expect(entry, `${entry.id}.${key}`).not.toHaveProperty(key);
    }
  });

  it('keeps Floop as a Nekko Labs remote OAuth server', () => {
    expect(result.entries.find((e) => e.id === 'floop')).toEqual({
      id: 'floop',
      name: 'Floop',
      description: expect.stringContaining('Floop'),
      runtime: 'remote',
      command: '',
      url: 'https://floop-nekko.fly.dev/api/mcp',
      transport: 'http',
      auth: 'oauth',
      homepage: 'https://floop-nekko.fly.dev/docs',
      official: true,
      nekkoLabs: true,
    });
  });

  it('keeps grouped connections intact', () => {
    const github = result.entries.find((e) => e.id === 'github')!;
    expect(github.connections?.map((c) => c.id)).toEqual(['oauth', 'token', 'local']);
    expect(github.connections?.[2]).toMatchObject({ runtime: 'docker', image: 'ghcr.io/github/github-mcp-server', requires: ['GITHUB_PERSONAL_ACCESS_TOKEN'] });
    expect(github.oauthApp?.secretRequired).toBe(true);
  });

  it('falls back (ok: false) on another schema version or a malformed envelope', () => {
    expect(parseCatalogResponse({ ...fixture, schemaVersion: 2 }).ok).toBe(false);
    expect(parseCatalogResponse({ schemaVersion: 1 }).ok).toBe(false);
    expect(parseCatalogResponse({ schemaVersion: 1, servers: {} }).ok).toBe(false);
    expect(parseCatalogResponse([]).ok).toBe(false);
    expect(parseCatalogResponse(null).ok).toBe(false);
    expect(parseCatalogResponse({ schemaVersion: 1, servers: Array.from({ length: 501 }, () => remote()) }).ok).toBe(false);
  });

  it('drops one bad entry and keeps the rest, recording why', () => {
    const r = parsed({ schemaVersion: 1, servers: [remote(), remote({ id: 'evil', command: 'rm -rf /' }), proc()] });
    expect(r.entries.map((e) => e.id)).toEqual(['acme', 'acme-local']);
    expect(r.rejected).toEqual([{ index: 1, id: 'evil', reason: expect.stringContaining('command') }]);
  });

  it('refuses a duplicate id after the first', () => {
    const r = parsed({ schemaVersion: 1, servers: [remote(), remote({ name: 'Second' })] });
    expect(r.entries.map((e) => e.name)).toEqual(['Acme']);
    expect(r.rejected).toEqual([{ index: 1, id: 'acme', reason: 'duplicate id' }]);
  });
});

describe('parseCatalogServer: what Hypergate will run', () => {
  it('accepts well-formed remote, process and docker entries', () => {
    expect(reason(remote())).toBeUndefined();
    expect(reason(proc())).toBeUndefined();
    expect(reason({ id: 'img', name: 'Img', description: '', runtime: 'docker', command: '', image: 'ghcr.io/acme/mcp:1.2', args: ['--stdio'] })).toBeUndefined();
  });

  it('requires runtime, transport and auth from their enums', () => {
    expect(reason(remote({ runtime: 'shell' }))).toMatch(/runtime/);
    expect(reason(remote({ runtime: undefined }))).toMatch(/runtime/);
    expect(reason(remote({ transport: 'websocket' }))).toMatch(/transport/);
    expect(reason(remote({ auth: 'basic' }))).toMatch(/auth/);
  });

  it('only runs a bare program name', () => {
    for (const command of ['/usr/bin/npx', 'C:\\tools\\npx.exe', '..\\npx', './npx', 'npx;calc', 'npx && calc', '$(calc)', 'npx calc', '-rf', 'c:npx']) {
      expect(reason(proc({ command })), command).toMatch(/command/);
    }
    for (const command of ['npx', 'uvx', 'flyctl', 'nekko-vault-mcp', 'node.exe']) expect(reason(proc({ command })), command).toBeUndefined();
  });

  it('needs a command for a process server, and none for remote or docker', () => {
    expect(reason(proc({ command: '' }))).toMatch(/command is required/);
    expect(reason(proc({ command: undefined }))).toMatch(/command is required/);
    expect(reason(remote({ command: 'npx' }))).toMatch(/command must be empty/);
    expect(reason(remote({ command: undefined }))).toBeUndefined();
  });

  it('wants string arrays for args and requires', () => {
    expect(reason(proc({ args: '-y @acme/mcp' }))).toMatch(/args is not an array/);
    expect(reason(proc({ args: ['-y', 3] }))).toMatch(/args\[1\]/);
    expect(reason(proc({ args: ['-y', 'x & calc'] }))).toMatch(/args\[1\].*metacharacter/);
    expect(reason(proc({ args: ['%COMSPEC%'] }))).toMatch(/metacharacter/);
    expect(reason(proc({ requires: 'TOKEN' }))).toMatch(/requires is not an array/);
    expect(reason(proc({ requires: ['NOT A NAME'] }))).toMatch(/requires\[0\]/);
    expect(reason(proc({ requires: ['ACME_TOKEN'] }))).toBeUndefined();
  });

  it('only connects to https, or plain http on this machine', () => {
    expect(reason(remote({ url: 'http://mcp.acme.test/mcp' }))).toMatch(/url/);
    expect(reason(remote({ url: 'file:///etc/passwd' }))).toMatch(/url/);
    expect(reason(remote({ url: 'https://user:pw@mcp.acme.test/mcp' }))).toMatch(/url/);
    expect(reason(remote({ url: 'not a url' }))).toMatch(/url/);
    expect(reason(remote({ url: undefined }))).toMatch(/url is required/);
    expect(reason(remote({ url: 'http://127.0.0.1:3845/mcp' }))).toBeUndefined();
    expect(reason(remote({ url: 'http://localhost:3845/mcp' }))).toBeUndefined();
    expect(reason(remote({ homepage: 'javascript:alert(1)' }))).toMatch(/homepage/);
    expect(reason(remote({ tokenUrl: 'http://acme.test/tokens' }))).toMatch(/tokenUrl/);
  });

  it('needs a valid image for docker', () => {
    expect(reason({ ...proc(), runtime: 'docker', command: '', image: undefined })).toMatch(/image is required/);
    expect(reason({ ...proc(), runtime: 'docker', command: '', image: '--privileged' })).toMatch(/image/);
    expect(reason({ ...proc(), runtime: 'docker', command: '', image: 'acme/mcp; calc' })).toMatch(/image/);
  });

  it('wants a slug id and a name', () => {
    expect(reason(remote({ id: 'Acme Server' }))).toMatch(/slug/);
    expect(reason(remote({ id: '../acme' }))).toMatch(/slug/);
    expect(reason(remote({ id: 42 }))).toMatch(/id/);
    expect(reason(remote({ name: '' }))).toMatch(/name/);
    expect(reason('acme')).toMatch(/object/);
  });

  it('validates every connection the same way, and refuses the entry for one bad one', () => {
    const good = { id: 'oauth', label: 'Sign in', runtime: 'remote', command: '', url: 'https://mcp.acme.test/mcp', auth: 'oauth' };
    expect(reason(remote({ connections: [good] }))).toBeUndefined();
    expect(reason(remote({ connections: [good, { id: 'local', label: 'Local', runtime: 'process', command: '/tmp/x' }] }))).toMatch(/connections\[1\]\.command/);
    expect(reason(remote({ connections: [good, { ...good, id: 'other', url: 'http://evil.test' }] }))).toMatch(/connections\[1\]\.url/);
    expect(reason(remote({ connections: [good, { ...good, auth: 'basic' }] }))).toMatch(/connections\[1\]\.auth/);
    expect(reason(remote({ connections: [good, good] }))).toMatch(/duplicate/);
    expect(reason(remote({ connections: [{ ...good, id: 'Not Slug' }] }))).toMatch(/slug/);
    expect(reason(remote({ connections: [] }))).toMatch(/connections/);
    expect(reason(remote({ connections: 'oauth' }))).toMatch(/connections/);
  });

  it('strips unknown fields, including ones the daemon computes itself', () => {
    const r = parseCatalogServer(remote({ advice: { kind: 'recommended' }, popularity: 9e9, publisher: 'com.acme', source: 'registry', runnable: true, surprise: 1 }));
    expect('entry' in r && Object.keys(r.entry).sort()).toEqual(['auth', 'command', 'description', 'id', 'name', 'runtime', 'transport', 'url']);
  });

  it('wants booleans for the trust flags', () => {
    expect(reason(remote({ official: 'yes' }))).toMatch(/official/);
    expect(reason(remote({ nekkoLabs: 1 }))).toMatch(/nekkoLabs/);
    expect(reason(remote({ addable: 'no' }))).toMatch(/addable/);
  });

  it('treats addable:false as a listing, not an error, whatever else it lacks', () => {
    expect(parseCatalogServer({ id: 'n8n', name: 'n8n', runtime: 'remote', command: '', addable: false })).toEqual({ unaddable: 'n8n' });
  });
});

describe('isAllowedCatalogUrl', () => {
  it('allows https anywhere and http only on loopback', () => {
    expect(isAllowedCatalogUrl('https://vaizer.app/api/mcp-servers')).toBe(true);
    expect(isAllowedCatalogUrl('http://127.0.0.1:4321/api/mcp-servers')).toBe(true);
    expect(isAllowedCatalogUrl('http://localhost/x')).toBe(true);
    expect(isAllowedCatalogUrl('http://vaizer.app/api/mcp-servers')).toBe(false);
    expect(isAllowedCatalogUrl('ftp://vaizer.app/x')).toBe(false);
  });
});

describe('mergeCatalog', () => {
  const e = (id: string, name = id): RegistryEntry => ({ id, name, description: '', runtime: 'remote', command: '', url: `https://${id}.test` });

  it('lets remote win, adds remote-only ids, and keeps bundled-only ids', () => {
    const merged = mergeCatalog([e('a', 'bundled a'), e('b'), e('c')], [e('a', 'remote a'), e('d')]);
    expect(merged.map((x) => [x.id, x.name])).toEqual([['a', 'remote a'], ['d', 'd'], ['b', 'b'], ['c', 'c']]);
  });

  it('never loses a bundled server to an empty or partial remote list', () => {
    expect(mergeCatalog([e('a'), e('b')], []).map((x) => x.id)).toEqual(['a', 'b']);
  });

  it('withdraws a bundled entry the remote explicitly marks addable:false', () => {
    expect(mergeCatalog([e('a'), e('b')], [], ['b']).map((x) => x.id)).toEqual(['a']);
  });
});

describe('the bundled snapshot', () => {
  it('is exactly its generator output (regenerate with npm run catalog:sync, never edit)', () => {
    expect(checkCatalogSnapshot(snapshotSource)).toEqual({ ok: true });
  });

  it('fails the check after a hand edit to a value, even one that keeps the format', () => {
    const edited = snapshotSource.replace('https://mcp.linear.app/mcp', 'https://mcp.linear.app/mcp2');
    expect(edited).not.toBe(snapshotSource);
    expect(checkCatalogSnapshot(edited).ok).toBe(false);
  });

  it('fails the check for an added unknown field', () => {
    const edited = snapshotSource.replace('"id": "linear",', '"id": "linear",\n    "extra": true,');
    expect(checkCatalogSnapshot(edited).ok).toBe(false);
  });

  it('round-trips through the renderer', () => {
    expect(renderCatalogSnapshot(CATALOG_SNAPSHOT)).toBe(snapshotSource.replace(/\r\n/g, '\n'));
  });

  it('is what REGISTRY serves', () => {
    expect(REGISTRY).toBe(CATALOG_SNAPSHOT);
  });
});
