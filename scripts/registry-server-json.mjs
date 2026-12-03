// The server.json that goes to the official MCP Registry for one release.
//
// The committed server.json carries everything that doesn't change per release
// (name, description, links) and the npm package. A release adds what only it
// knows: its version, and the `.mcpb` bundle attached to it, by URL and SHA-256.
// The npm package is listed only when that version is really on npm, because the
// registry refuses an entry whose package it can't find.
//
//   node scripts/registry-server-json.mjs --version 1.38.5 --mcpb-url <url> --mcpb-sha256 <hex> [--npm] > out.json
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Builds the release's server.json from the committed one. Throws on input the registry would refuse. */
export function registryServerJson(base, { version, mcpbUrl, mcpbSha256, npm = false }) {
  if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) throw new Error(`version must be X.Y.Z, got ${version}`);
  if (!/^https:\/\/github\.com\/[^/]+\/[^/]+\/releases\/download\/[^/]+\/[^/]+\.mcpb$/.test(mcpbUrl ?? '')) {
    throw new Error(`the .mcpb must be a GitHub release asset ending in .mcpb, got ${mcpbUrl}`);
  }
  if (!/^[0-9a-f]{64}$/.test(mcpbSha256 ?? '')) throw new Error('mcpb-sha256 must be 64 lowercase hex characters');
  const npmPackage = (base.packages ?? []).find((p) => p.registryType === 'npm');
  if (npm && !npmPackage) throw new Error('--npm was given but the committed server.json lists no npm package');
  const packages = [
    { registryType: 'mcpb', identifier: mcpbUrl, fileSha256: mcpbSha256, transport: { type: 'stdio' } },
    ...(npm ? [{ ...npmPackage, version }] : []),
  ];
  return { ...base, version, packages };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const opt = (name) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const base = JSON.parse(readFileSync(join(ROOT, 'server.json'), 'utf8'));
  const out = registryServerJson(base, {
    version: opt('version'),
    mcpbUrl: opt('mcpb-url'),
    mcpbSha256: opt('mcpb-sha256'),
    npm: args.includes('--npm'),
  });
  process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
}
