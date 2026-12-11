#!/usr/bin/env node
// Regenerate packages/core/src/catalog-snapshot.ts from Vaizer's MCP catalog.
//
// Vaizer (https://vaizer.app/mcp) is the source of truth for Hypergate's curated
// MCP servers. The daemon pulls the live list at runtime; this snapshot is what
// ships in the build for offline use, and it must be exactly what this script
// writes (a core test and `--check` enforce that, so nobody edits it by hand).
//
//   node scripts/sync-catalog.mjs                 fetch https://vaizer.app/api/mcp-servers
//   node scripts/sync-catalog.mjs --url <url>     fetch another endpoint (a preview deploy)
//   node scripts/sync-catalog.mjs --from <file>   read a saved response instead
//   node scripts/sync-catalog.mjs --check         verify the committed snapshot, write nothing
//
// Needs the packages built (`npm run build:packages`); the npm scripts do that.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SNAPSHOT = join(ROOT, 'packages/core/src/catalog-snapshot.ts');
const core = await import(new URL('../packages/core/dist/catalog.js', import.meta.url).href);

const args = process.argv.slice(2);
const option = (name) => {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const value = args[i + 1];
  if (!value || value.startsWith('--')) {
    console.error(`${name} needs a value`);
    process.exit(2);
  }
  return value;
};

if (args.includes('--check')) {
  const result = core.checkCatalogSnapshot(readFileSync(SNAPSHOT, 'utf8'));
  if (!result.ok) {
    console.error(`catalog check failed: ${result.error}`);
    process.exit(1);
  }
  console.log('catalog-snapshot.ts matches its generator output');
  process.exit(0);
}

const from = option('--from');
const url = option('--url') ?? core.VAIZER_CATALOG_URL;
let body;
if (from) {
  body = JSON.parse(readFileSync(from, 'utf8'));
} else {
  if (!core.isAllowedCatalogUrl(url)) {
    console.error(`refusing ${url}: the catalog URL must be https (http only for localhost)`);
    process.exit(2);
  }
  const res = await fetch(url, { headers: { Accept: 'application/json', 'User-Agent': 'hypergate-catalog-sync' }, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) {
    console.error(`GET ${url} answered ${res.status}`);
    process.exit(1);
  }
  body = await res.json();
}

const parsed = core.parseCatalogResponse(body);
if (!parsed.ok) {
  console.error(`catalog rejected: ${parsed.error}`);
  process.exit(1);
}
// The committed snapshot is the fallback when Vaizer is unreachable, so it has
// to be clean: an invalid entry is fixed in Vaizer, not silently dropped here.
if (parsed.rejected.length) {
  for (const r of parsed.rejected) console.error(`  ${r.id ?? `#${r.index}`}: ${r.reason}`);
  console.error(`${parsed.rejected.length} invalid entr${parsed.rejected.length === 1 ? 'y' : 'ies'}; fix them in Vaizer and sync again.`);
  process.exit(1);
}

writeFileSync(SNAPSHOT, core.renderCatalogSnapshot(parsed.entries));
console.log(`wrote ${parsed.entries.length} servers to packages/core/src/catalog-snapshot.ts from ${from ?? url}`);
if (parsed.unaddable.length) console.log(`listed without a one-click add (skipped): ${parsed.unaddable.join(', ')}`);
