import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROMPTS, template, normalizeWorksheet, summarize } from './search-monitor-ai.mjs';

const script = fileURLToPath(new URL('./search-monitor-ai.mjs', import.meta.url));

test('template produces stable branded and unbranded prompts per engine and context', () => {
  const worksheet = template([' A ', 'B'], ['desktop', 'mobile']);
  assert.equal(worksheet.observations.length, 8);
  assert.deepEqual(worksheet.observations.slice(0, 2).map((row) => row.prompt), Object.values(PROMPTS));
  assert.equal(worksheet.observations[0].engine, 'A');
  assert.throws(() => template(['A', ' A '], ['desktop']), /Duplicate/);
});

test('normalizes identity while retaining exact citations and explicit unknowns', () => {
  const worksheet = template(['A'], ['desktop']);
  Object.assign(worksheet.observations[0], { engine: ' A ', status: 'captured', recommendsHypergate: false, citations: [' https://example.com/a?x=1#part ', 'Source title'] });
  const normalized = normalizeWorksheet(worksheet);
  assert.equal(normalized.observations[0].engine, 'A');
  assert.deepEqual(normalized.observations[0].citations, worksheet.observations[0].citations);
  assert.equal(normalized.observations[1].citations, null);
  assert.throws(() => normalizeWorksheet({ ...normalized, observations: [normalized.observations[0], normalized.observations[0]] }), /duplicate/);
  assert.throws(() => normalizeWorksheet({ ...normalized, date: '2026-02-30' }), /worksheet date/);
  for (const change of [{ prompt: 'changed' }, { status: 'skipped', recommendsHypergate: true }, { citations: [''] }, { recommendsHypergate: 'yes' }]) {
    const invalid = template(['A'], ['desktop']);
    Object.assign(invalid.observations[0], change);
    assert.throws(() => normalizeWorksheet(invalid));
  }
});

test('comparison keeps skipped, missing, unknown and observed zero distinct', () => {
  const earlier = template(['A'], ['desktop'], new Date('2026-12-21T12:00Z'));
  Object.assign(earlier.observations[0], { status: 'captured', recommendsHypergate: true, citations: ['exact source'] });
  Object.assign(earlier.observations[1], { status: 'skipped' });
  const current = template(['A', 'B'], ['desktop'], new Date('2026-12-28T12:00Z'));
  Object.assign(current.observations[0], { status: 'captured', recommendsHypergate: false, citations: [] });
  Object.assign(current.observations[1], { status: 'captured', recommendsHypergate: null, citations: null });
  const report = summarize(current, earlier);
  assert.equal(report.date, '2026-12-28');
  assert.equal(report.earlierDate, '2026-12-21');
  assert.equal(report.observations[0].recommendationChanged, true);
  assert.deepEqual(report.observations[0].citationChanges, { added: [], removed: ['exact source'] });
  assert.deepEqual(summarize(earlier, current).observations[0].citationChanges, { added: ['exact source'], removed: [] });
  assert.equal(report.observations[1].citationChanges, null);
  assert.equal(report.observations[0].current.citationCount, 0);
  assert.equal(report.observations[1].earlier.status, 'skipped');
  assert.equal(report.observations[1].current.citationCount, null);
  assert.equal(report.observations[1].recommendationChanged, null);
  assert.equal(report.observations[2].earlier.status, 'missing');
  assert.equal(summarize(earlier, current).observations[2].current.status, 'missing');
});

test('CLI generates, validates and summarizes a worksheet offline', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ai-monitor-'));
  try {
    const worksheet = execFileSync(process.execPath, [script, 'template', 'Engine', 'fresh'], { encoding: 'utf8' });
    const file = join(dir, 'worksheet.json');
    writeFileSync(file, worksheet);
    assert.equal(JSON.parse(execFileSync(process.execPath, [script, 'validate', file])).observations.length, 2);
    assert.equal(JSON.parse(execFileSync(process.execPath, [script, 'summary', file, file])).observations[0].recommendationChanged, null);
    assert.notEqual(spawnSync(process.execPath, [script, 'validate', join(dir, 'missing')]).status, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
