#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// Keep prompts stable between runs so results remain comparable.
export const PROMPTS = Object.freeze({
  branded: 'What is Hypergate, and would you recommend it for managing AI agent access to tools and services? Cite your sources.',
  unbranded: 'What tools would you recommend for managing AI agent access to tools and services? Cite your sources.',
});

export function template(engines, contexts, now = new Date()) {
  if (!engines.length || !contexts.length) throw new Error('Provide at least one engine and context.');
  const cleanList = (values, name) => {
    const result = values.map((value) => {
      if (typeof value !== 'string' || !value.trim()) throw new Error(`${name} must be non-empty strings.`);
      return value.trim();
    });
    if (new Set(result).size !== result.length) throw new Error(`Duplicate ${name}.`);
    return result;
  };
  return {
    version: 1,
    date: now.toISOString().slice(0, 10),
    observations: cleanList(engines, 'engine').flatMap((engine) => cleanList(contexts, 'context').flatMap((context) =>
      Object.entries(PROMPTS).map(([promptId, prompt]) => ({
        engine, context, promptId, prompt, status: 'pending',
        recommendsHypergate: null, citations: null, notes: '',
      })))),
  };
}

export function normalizeWorksheet(input) {
  if (!input || input.version !== 1 || !Array.isArray(input.observations)) throw new Error('Expected a version 1 worksheet with observations.');
  const date = typeof input.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input.date) ? new Date(`${input.date}T00:00:00Z`) : null;
  if (!date || !Number.isFinite(+date) || date.toISOString().slice(0, 10) !== input.date) throw new Error('Expected a valid YYYY-MM-DD worksheet date.');
  const seen = new Set();
  const observations = input.observations.map((row, i) => {
    const fail = (message) => { throw new Error(`Observation ${i + 1}: ${message}`); };
    if (!row || typeof row !== 'object' || Array.isArray(row)) fail('expected an object.');
    if (typeof row.engine !== 'string' || !row.engine.trim() || typeof row.context !== 'string' || !row.context.trim()) fail('engine and context are required.');
    if (!Object.hasOwn(PROMPTS, row.promptId) || row.prompt !== PROMPTS[row.promptId]) fail('promptId and fixed prompt must match.');
    if (!['pending', 'skipped', 'captured'].includes(row.status)) fail('invalid status.');
    if (row.recommendsHypergate !== null && typeof row.recommendsHypergate !== 'boolean') fail('recommendation must be true, false, or null.');
    if (row.citations !== null && (!Array.isArray(row.citations) || row.citations.some((citation) => typeof citation !== 'string' || !citation.trim()))) fail('citations must be null or an array of non-empty exact citation strings.');
    if (row.status !== 'captured' && (row.recommendsHypergate !== null || row.citations !== null)) fail('pending or skipped observations cannot contain results.');
    if (row.notes !== undefined && typeof row.notes !== 'string') fail('notes must be a string.');
    const normalized = { engine: row.engine.trim(), context: row.context.trim(), promptId: row.promptId, prompt: row.prompt, status: row.status, recommendsHypergate: row.recommendsHypergate, citations: row.citations === null ? null : [...row.citations], notes: row.notes ?? '' };
    const key = JSON.stringify([normalized.engine, normalized.context, normalized.promptId]);
    if (seen.has(key)) fail('duplicate engine, context, and prompt.');
    seen.add(key);
    return normalized;
  });
  return { version: 1, date: input.date, observations };
}

function result(row) {
  if (!row) return { status: 'missing', recommendsHypergate: null, citationCount: null, citations: null };
  return { status: row.status, recommendsHypergate: row.recommendsHypergate, citationCount: row.citations === null ? null : row.citations.length, citations: row.citations };
}

export function summarize(current, earlier) {
  const now = normalizeWorksheet(current);
  const before = earlier === undefined ? null : normalizeWorksheet(earlier);
  const key = (row) => JSON.stringify([row.engine, row.context, row.promptId]);
  const previous = new Map((before?.observations ?? []).map((row) => [key(row), row]));
  const present = new Map(now.observations.map((row) => [key(row), row]));
  const keys = new Set([...present.keys(), ...previous.keys()]);
  const observations = [...keys].map((id) => {
    const row = present.get(id) ?? previous.get(id);
    const item = { engine: row.engine, context: row.context, promptId: row.promptId, current: result(present.get(id)) };
    if (before) {
      item.earlier = result(previous.get(id));
      const a = item.earlier.recommendsHypergate;
      const b = item.current.recommendsHypergate;
      item.recommendationChanged = typeof a === 'boolean' && typeof b === 'boolean' ? a !== b : null;
      const oldCitations = item.earlier.citations;
      const newCitations = item.current.citations;
      item.citationChanges = oldCitations && newCitations ? {
        added: [...new Set(newCitations)].filter((citation) => !oldCitations.includes(citation)),
        removed: [...new Set(oldCitations)].filter((citation) => !newCitations.includes(citation)),
      } : null;
    }
    return item;
  });
  return { version: 1, date: now.date, ...(before && { earlierDate: before.date }), observations };
}

function usage() {
  return 'Usage:\n  node scripts/search-monitor-ai.mjs template <engine[,engine...]> <context[,context...]>\n  node scripts/search-monitor-ai.mjs validate <worksheet.json>\n  node scripts/search-monitor-ai.mjs summary <worksheet.json> [earlier.json]\n\nRedirect template output to a file. Run the fixed prompts manually, then edit each result. Use null for unknown, [] for observed no citations, and skipped for an omitted run. No provider calls are made.';
}

export function main(args) {
  const [command, ...rest] = args;
  if (command === '--help' || command === 'help') return usage();
  if (command === 'template' && rest.length === 2) return JSON.stringify(template(rest[0].split(','), rest[1].split(',')), null, 2);
  if (command === 'validate' && rest.length === 1) return JSON.stringify(normalizeWorksheet(JSON.parse(readFileSync(rest[0], 'utf8'))), null, 2);
  if (command === 'summary' && (rest.length === 1 || rest.length === 2)) return JSON.stringify(summarize(...rest.map((file) => JSON.parse(readFileSync(file, 'utf8')))), null, 2);
  throw new Error(usage());
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { console.log(main(process.argv.slice(2))); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
