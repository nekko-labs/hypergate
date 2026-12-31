import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { buildDocs, committedFiles, loadNav, slugify } from './build-docs.mjs';

test('every docs page builds, and its links resolve', () => {
  const inputs = buildDocs();
  const { pages } = loadNav();
  assert.equal(inputs.length, pages.length);
  for (const input of inputs) {
    const html = readFileSync(new URL(`../${input}`, import.meta.url), 'utf8');
    assert.match(html, /<h1>[^<]+<\/h1>/, input);
    assert.doesNotMatch(html, /href="(?!https?:|\/|#|mailto:)/, `${input} has a relative link the build did not resolve`);
  }
});

test('llms.txt and sitemap.xml list every docs page', () => {
  for (const f of committedFiles()) assert.equal(f.current, f.wanted, `${f.path} is stale: run node apps/site/scripts/build-docs.mjs`);
});

test('every page has a description for search engines and llms.txt', () => {
  for (const p of loadNav().pages) assert.ok(p.description && p.description.length <= 160, `${p.slug || 'index'}: description missing or over 160 characters`);
});

test('heading ids match GitHub', () => {
  assert.equal(slugify('Run a command with keys'), 'run-a-command-with-keys');
  assert.equal(slugify('`hypergate run`'), 'hypergate-run');
});

test('MCP security guidance stays on the existing credentials and Claude Code routes', () => {
  buildDocs();
  const docs = (slug) => readFileSync(new URL(`../docs/${slug}/index.html`, import.meta.url), 'utf8');
  const vault = docs('credentials');
  assert.match(vault, /<link rel="canonical" href="https:\/\/hypergate\.app\/docs\/credentials\/"\s*\/?>/);
  assert.match(vault, /id="mcp-security-checklist"/);
  assert.match(vault, /id="test-a-restricted-client"/);
  assert.match(vault, /https:\/\/owasp\.org\/projects\/mcp-top-10/);
  const claude = docs('claude-code');
  assert.match(claude, /href="\/docs\/credentials\/#mcp-security-checklist"/);
  assert.match(claude, /id="secure-claude-code-mcp-access"/);
  for (const slug of ['servers', 'share-servers']) assert.match(docs(slug), /href="\/compare\/docker-mcp-toolkit\/"/);
});
