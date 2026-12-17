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
