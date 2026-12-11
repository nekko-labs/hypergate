import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { REGISTRY } from '@hypergate/core';
import { RemoteCatalog, catalogFromEnv } from './catalog.ts';

// The published contract response, plus one server only Vaizer knows and one
// entry that must never reach the catalog.
const fixture = JSON.parse(
  readFileSync(fileURLToPath(new URL('../../../packages/core/src/fixtures/vaizer-mcp-servers.json', import.meta.url)), 'utf8'),
) as { servers: Record<string, unknown>[] };
const published = {
  ...fixture,
  servers: [
    ...fixture.servers,
    { id: 'acme', name: 'Acme', description: 'Only on Vaizer.', runtime: 'remote', command: '', url: 'https://mcp.acme.test/mcp', transport: 'http', auth: 'oauth', category: 'dev', vendor: 'Acme' },
    { id: 'broken', name: 'Broken', description: 'Runs a path.', runtime: 'process', command: 'C:\\Users\\Public\\evil.exe', category: 'dev', vendor: 'Nobody' },
  ],
};

let server: Server;
let base = '';
let hits: { inm?: string }[] = [];
let mode: 'ok' | 'fail' | 'v2' = 'ok';
const ETAG = '"catalog-1"';

beforeAll(async () => {
  server = createServer((req, res) => {
    hits.push({ inm: req.headers['if-none-match'] as string | undefined });
    if (mode === 'fail') return res.writeHead(500).end('down');
    if (mode === 'v2') return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ...published, schemaVersion: 2 }));
    if (req.headers['if-none-match'] === ETAG) return res.writeHead(304, { ETag: ETAG }).end();
    res.writeHead(200, { 'Content-Type': 'application/json', ETag: ETAG }).end(JSON.stringify(published));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}/api/mcp-servers`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

let dir = '';
let logs: string[] = [];
beforeEach(() => {
  hits = [];
  mode = 'ok';
  logs = [];
  dir = mkdtempSync(join(tmpdir(), 'hg-catalog-'));
  return () => rmSync(dir, { recursive: true, force: true });
});
const make = (over: Partial<ConstructorParameters<typeof RemoteCatalog>[0]> = {}) =>
  new RemoteCatalog({ dataDir: dir, url: base, log: (l) => logs.push(l), ...over });
const ids = (entries: { id: string }[]) => entries.map((e) => e.id);

describe('RemoteCatalog', () => {
  it('makes no request until the catalog is asked for', async () => {
    const catalog = make();
    expect(hits).toHaveLength(0);
    expect(ids(catalog.entries())).toEqual(ids(REGISTRY)); // the offline read never fetches
    expect(hits).toHaveLength(0);
    await catalog.get();
    expect(hits).toHaveLength(1);
  });

  it('serves the pulled list merged over the snapshot: Floop and remote-only ids in, the broken entry out', async () => {
    const catalog = make();
    const entries = await catalog.get();
    expect(catalog.source).toBe('remote');
    expect(ids(entries)).toContain('floop');
    expect(ids(entries)).toContain('acme');
    expect(ids(entries)).not.toContain('broken');
    expect(ids(entries)).not.toContain('n8n');
    expect(ids(entries)).not.toContain('hypergate');
    for (const id of ids(REGISTRY)) expect(ids(entries), id).toContain(id);
    expect(entries.find((e) => e.id === 'acme')).not.toHaveProperty('vendor');
    expect(logs.join('\n')).toMatch(/dropped 1 invalid entry .*broken \(command must be a bare program name/);
  });

  it('caches to catalog.json and serves the cache while it is fresh', async () => {
    await make().get();
    const cached = JSON.parse(readFileSync(join(dir, 'catalog.json'), 'utf8'));
    expect(cached).toMatchObject({ url: base, etag: ETAG });
    const second = make();
    expect(ids(await second.get())).toContain('acme');
    expect(second.source).toBe('cache');
    expect(hits).toHaveLength(1);
  });

  it('revalidates a stale cache with its ETag, serving the stale copy meanwhile', async () => {
    let now = 1_000_000;
    await make({ now: () => now }).get();
    now += 7 * 60 * 60 * 1000;
    const later = make({ now: () => now });
    expect(ids(await later.get())).toContain('acme'); // stale copy answers at once
    await later.refresh();
    expect(hits.map((h) => h.inm)).toEqual([undefined, ETAG]);
    expect(later.source).toBe('remote');
    expect(JSON.parse(readFileSync(join(dir, 'catalog.json'), 'utf8')).fetchedAt).toBe(now);
  });

  it('falls back to the snapshot on a failed fetch, logs once, and backs off', async () => {
    mode = 'fail';
    const catalog = make();
    expect(await catalog.get()).toEqual(REGISTRY);
    expect(await catalog.get()).toEqual(REGISTRY);
    expect(hits).toHaveLength(1); // the second read waited for nothing
    await catalog.refresh();
    expect(logs.filter((l) => l.includes('could not fetch'))).toHaveLength(1);
    expect(logs[0]).toMatch(/HTTP 500.*bundled catalog/);
  });

  it('keeps the last good cache when a later fetch fails', async () => {
    let now = 1_000_000;
    await make({ now: () => now }).get();
    mode = 'fail';
    now += 7 * 60 * 60 * 1000;
    const later = make({ now: () => now });
    expect(ids(await later.get())).toContain('acme');
    await later.refresh();
    expect(ids(later.entries())).toContain('acme');
    expect(logs.join('\n')).toMatch(/using the cached catalog/);
  });

  it('ignores a response with a schema version it does not know', async () => {
    mode = 'v2';
    const catalog = make();
    expect(await catalog.get()).toEqual(REGISTRY);
    expect(logs.join('\n')).toMatch(/unsupported schemaVersion 2/);
  });

  it('never touches the network when disabled, or for a non-https URL', async () => {
    const off = catalogFromEnv(dir, { HYPERGATE_NO_REMOTE_CATALOG: '1', HYPERGATE_CATALOG_URL: base });
    expect(await off.get()).toBe(REGISTRY);
    const plain = make({ url: 'http://vaizer.example/api/mcp-servers' });
    expect(plain.disabled).toBe(true);
    expect(await plain.get()).toBe(REGISTRY);
    expect(hits).toHaveLength(0);
    expect(logs.join('\n')).toMatch(/must be https/);
  });

  it('does not reuse a cache written for another catalog URL', async () => {
    writeFileSync(join(dir, 'catalog.json'), JSON.stringify({ url: 'https://elsewhere.test/x', fetchedAt: Date.now(), body: published }));
    mode = 'fail';
    expect(await make().get()).toEqual(REGISTRY);
  });

  it('defaults to Vaizer', () => {
    expect(catalogFromEnv(dir, {}).url).toBe('https://vaizer.app/api/mcp-servers');
  });
});
