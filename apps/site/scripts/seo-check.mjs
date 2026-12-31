// Run after Vite: validate the files that will actually be served, not the inputs.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const origin = 'https://hypergate.app';
const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const config = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
const read = (file) => readFileSync(join(dist, file), 'utf8');

function* filesIn(dir = '') {
  for (const entry of readdirSync(join(dist, dir), { withFileTypes: true })) {
    const path = dir + entry.name;
    if (entry.isDirectory()) yield* filesIn(path + '/');
    else if (entry.isFile()) yield path;
  }
}

const files = new Set(filesIn());
const pages = new Map([...files].filter((file) => file.endsWith('.html')).map((file) => [
  '/' + file.replace(/(^|\/)index\.html$/, '$1'), file,
]));
const markdown = new Map([...files].filter((file) => /^docs\/[a-z0-9-]+\.md$/.test(file)).map((file) => [
  '/' + file, '/' + file.replace(/(\/index)?\.md$/, '/'),
]));
const functions = readdirSync(new URL('../api/', import.meta.url))
  .filter((file) => /^(?!.*\.test\.)[^.]+\.(?:js|ts)$/.test(file))
  .map((file) => '/api/' + file.replace(/\.(?:js|ts)$/, ''));

function decodeEntities(value) {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  return value.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);/gi, (entity, name) => {
    if (!name.startsWith('#')) return named[name.toLowerCase()];
    const code = Number(name.slice(1).replace(/^x/i, '0x'));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
  });
}

// These are Vite's static pages; ignore comments and raw script/style text,
// then scan start tags and attributes without treating a quoted > as a tag end.
function tags(html) {
  return [...html.replace(/<!--[\s\S]*?-->|(<(?:script|style)\b[^>]*>)[\s\S]*?<\/(?:script|style)\s*>/gi, '$1')
    .matchAll(/<([a-z][\w:-]*)\b((?:[^"'<>]|"[^"]*"|'[^']*')*)>/gi)].map(([, tag, raw]) => ({
      tag: tag.toLowerCase(),
      attrs: Object.fromEntries([...raw.matchAll(/([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)]
        .map(([, name, double, single, bare]) => [name.toLowerCase(), decodeEntities(double ?? single ?? bare ?? '')])),
    }));
}

const htmlPages = new Map([...pages].map(([path, file]) => [path, tags(read(file))]));
const fragments = new Map([...htmlPages].map(([path, elements]) => [path, new Set(elements.flatMap(({ tag, attrs }) => [
  attrs.id, tag === 'a' ? attrs.name : undefined,
]).filter(Boolean))]));
const hasRel = (attrs, rel) => attrs.rel?.toLowerCase().split(/\s+/).includes(rel);

function verify(check) {
  const errors = [];
  check((ok, message) => { if (!ok) errors.push(message); });
  assert.equal(errors.length, 0, '\n' + errors.map((message) => `  ${message}`).join('\n'));
}

test('all built HTML pages have a canonical URL and exactly one sitemap entry', () => verify((expect) => {
  const sitemap = read('sitemap.xml').replace(/<!--[\s\S]*?-->/g, '');
  const urls = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(([, url]) => decodeEntities(url.trim()));
  const expected = new Set([...pages.keys()].map((path) => origin + path));
  expect(expected.has(origin + '/') && expected.has(origin + '/docs/'), 'Home and the docs hub must both be built');
  expect(urls.length === new Set(urls).size, 'sitemap.xml: duplicate URL');
  expect([...sitemap.matchAll(/<url\s*>/g)].length === urls.length, 'sitemap.xml: each URL entry needs one <loc>');
  for (const url of urls) expect(expected.has(url), `sitemap.xml: not a canonical built page: ${url}`);
  const listed = new Set(urls);
  for (const [path, elements] of htmlPages) {
    const url = origin + path;
    const canonicals = elements.filter(({ tag, attrs }) => tag === 'link' && hasRel(attrs, 'canonical'));
    expect(listed.has(url), `sitemap.xml: missing ${url}`);
    expect(canonicals.length === 1 && canonicals[0].attrs.href === url, `${path}: expected one canonical link to ${url}`);
    expect(!elements.some(({ tag, attrs }) => tag === 'meta' && /^(robots|googlebot|bingbot)$/i.test(attrs.name)
      && /\b(?:noindex|none)\b/i.test(attrs.content)), `${path}: sitemap page is marked noindex`);
  }
  expect(/^Sitemap:\s*https:\/\/hypergate\.app\/sitemap\.xml\s*$/im.test(read('robots.txt')), 'robots.txt: missing canonical Sitemap declaration');
}));

test('built HTML links point to existing canonical pages, fragments, or files', () => verify((expect) => {
  for (const [path, elements] of htmlPages) {
    for (const { tag, attrs } of elements) {
      if (!['a', 'area', 'link'].includes(tag) || attrs.href === undefined) continue;
      const href = attrs.href;
      try {
        const url = new URL(href, origin + path);
        if (url.hostname !== 'hypergate.app' || !['http:', 'https:'].includes(url.protocol)) continue;
        const target = decodeURIComponent(url.pathname);
        const isPage = pages.has(target);
        const isFile = files.has(target.slice(1)) && !/(^|\/)index\.html$/.test(target);
        expect(url.origin === origin && (isPage || isFile || functions.includes(target)), `${path}: broken or noncanonical link ${href}`);
        const fragment = decodeURIComponent(url.hash.slice(1).split(':~:')[0]);
        if (isPage && fragment && fragment.toLowerCase() !== 'top') {
          expect(fragments.get(target).has(fragment), `${path}: missing fragment in ${href}`);
        }
      } catch {
        expect(false, `${path}: malformed link ${href}`);
      }
    }
  }
}));

// The config uses a small path-to-regexp subset: explicit regex groups with
// optional suffixes, named captures and escaped dots. Model that subset with
// strict, case-sensitive matching; do not rely on Vite preview for Vercel rules.
const compile = (source) => new RegExp(`^(?:${source.replace(/:(\w+)\(/g, '(?<$1>')})$`);
const interpolate = (value, match) => value.replace(/:(\w+)/g, (_, key) => match.groups?.[key] ?? '');
const matching = (rules, path) => rules.flatMap((rule) => {
  const match = rule.pattern.exec(path);
  return match ? [{ rule, match }] : [];
});

test('Vercel redirects only known directory aliases, directly and permanently', () => verify((expect) => {
  expect(config.trailingSlash === undefined && config.cleanUrls !== true, 'vercel.json: global URL normalization can redirect canonical pages or unrelated paths');
  const redirects = config.redirects.map((rule) => ({ ...rule, pattern: compile(rule.source) }));
  const aliases = new Map();
  for (const [path, file] of pages) {
    if (!path.endsWith('/')) continue;
    aliases.set('/' + file, path);
    if (path !== '/') aliases.set(path.slice(0, -1), path);
  }
  for (const [alias, canonical] of aliases) {
    const matches = matching(redirects, alias);
    expect(matches.length === 1 && matches[0].rule.permanent === true
      && interpolate(matches[0].rule.destination, matches[0].match) === canonical,
    `vercel.json: ${alias} must permanently redirect to ${canonical} (add the directory to the route allowlist)`);
  }
  const stable = new Set([...pages.keys(), ...[...files].map((file) => '/' + file), ...functions,
    '/compare', '/compare/index.html', '/docs/not-a-page', '/docs/not-a-page/index.html', '/other/index.html',
    '/docs/install/indexXhtml', '/docs/install/index.html/', '/docs/install.html', '/docs/install.md/', '/index', '/indexXhtml',
    '/.well-known', '/assets', '/oauth', '/fonts']);
  for (const path of stable) {
    if (!aliases.has(path)) expect(!matching(redirects, path).length, `vercel.json: must not redirect ${path}`);
  }
}));

test('each docs Markdown file is served with a Link header to its HTML canonical', () => verify((expect) => {
  const headers = config.headers.map((rule) => ({ ...rule, pattern: compile(rule.source) }));
  for (const [path, canonical] of markdown) {
    expect(pages.has(canonical), `${path}: missing HTML counterpart ${canonical}`);
  }
  for (const [path, elements] of htmlPages) {
    if (!path.startsWith('/docs/')) continue;
    const alternates = elements.filter(({ tag, attrs }) => tag === 'link' && hasRel(attrs, 'alternate') && attrs.type === 'text/markdown');
    expect(alternates.length === 1 && markdown.get(alternates[0].attrs.href) === path, `${path}: expected a built Markdown alternate`);
  }
  for (const path of new Set([...pages.keys(), ...[...files].map((file) => '/' + file), ...functions])) {
    const values = matching(headers, path).flatMap(({ rule, match }) => rule.headers
      .filter(({ key }) => key.toLowerCase() === 'link').map(({ value }) => interpolate(value, match)));
    const canonical = markdown.get(path);
    const expected = canonical ? [`<${origin}${canonical}>; rel="canonical"`] : [];
    expect(values.length === expected.length && values.every((value, i) => value === expected[i]),
      `vercel.json: ${path} must have ${expected[0] || 'no Link header'}`);
  }
}));

test('Docker alternative uses the existing canonical and the local-server setup CTA', () => {
  const html = readFileSync(new URL('../dist/compare/docker-mcp-toolkit/index.html', import.meta.url), 'utf8');
  assert.match(html, /<link rel="canonical" href="https:\/\/hypergate\.app\/compare\/docker-mcp-toolkit\/">/);
  assert.match(html, /<h1>Do you need Docker to share MCP servers\?<\/h1>/);
  assert.match(html, /<h2>Try one read-only tool<\/h2>/);
  assert.match(html, /href="\/docs\/servers\/#add-a-server">Connect your first local server/);
});
