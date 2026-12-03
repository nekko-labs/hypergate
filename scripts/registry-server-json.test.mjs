import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { registryServerJson } from './registry-server-json.mjs';

const committed = JSON.parse(readFileSync(new URL('../server.json', import.meta.url), 'utf8'));
const url = 'https://github.com/nekko-labs/hypergate/releases/download/v1.38.5/hypergate-1.38.5.mcpb';
const sha = 'a'.repeat(64);

test('the committed server.json claims the domain-verified Nekko Labs namespace', () => {
  // Hypergate's own officialFromNamespace() calls io.github.* community and a
  // reverse-DNS namespace official; the nekkolabs.com TXT record proves this one.
  assert.equal(committed.name, 'com.nekkolabs/hypergate');
  assert.match(committed.description, /\S/);
  assert.ok(committed.description.length <= 100, 'the registry caps descriptions at 100 characters');
});

test('a release lists its .mcpb by URL and hash, at the release version', () => {
  const out = registryServerJson(committed, { version: '1.38.5', mcpbUrl: url, mcpbSha256: sha });
  assert.equal(out.version, '1.38.5');
  assert.equal(out.name, committed.name);
  assert.deepEqual(out.packages, [{ registryType: 'mcpb', identifier: url, fileSha256: sha, transport: { type: 'stdio' } }]);
  // The registry only accepts an MCPB URL containing "mcp".
  assert.match(out.packages[0].identifier, /mcp/);
});

test('the npm package is added only when asked, at the release version', () => {
  const out = registryServerJson(committed, { version: '1.38.5', mcpbUrl: url, mcpbSha256: sha, npm: true });
  const npm = out.packages.find((p) => p.registryType === 'npm');
  assert.equal(npm.identifier, 'hypergated');
  assert.equal(npm.version, '1.38.5');
});

test('input the registry would refuse is rejected here first', () => {
  assert.throws(() => registryServerJson(committed, { version: 'v1.38.5', mcpbUrl: url, mcpbSha256: sha }), /X\.Y\.Z/);
  assert.throws(() => registryServerJson(committed, { version: '1.38.5', mcpbUrl: 'https://example.com/h.mcpb', mcpbSha256: sha }), /GitHub release/);
  assert.throws(() => registryServerJson(committed, { version: '1.38.5', mcpbUrl: url, mcpbSha256: 'XYZ' }), /64/);
  assert.throws(() => registryServerJson({ ...committed, packages: [] }, { version: '1.38.5', mcpbUrl: url, mcpbSha256: sha, npm: true }), /no npm package/);
});
