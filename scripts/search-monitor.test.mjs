import assert from 'node:assert/strict';
import test from 'node:test';
import { allowsPath, monitor, origin, pageMetadata, parseRobots, parseSitemap, summary } from './search-monitor.mjs';

const xml = (...paths) => `<urlset>${paths.map((path) => `<url><loc>${origin}${path}</loc></url>`).join('')}</urlset>`;
const html = (path) => `<head><title>Hypergate</title><meta name="description" content="Guide"><link rel="canonical" href="${origin}${path}">${path === '/docs/' ? '<link rel="alternate" type="text/markdown" href="/docs/index.md">' : ''}</head>`;
const robotsTxt = `User-agent: *\nAllow: /\nSitemap: ${origin}/sitemap.xml`;
const response = (body, type, headers = {}) => new Response(body, { headers: { ...headers, 'Content-Type': type } });
function fixtures(overrides = {}) {
  const seen = [];
  const routes = {
    '/robots.txt': () => response(robotsTxt, 'text/plain'),
    '/sitemap.xml': () => response(xml('/', '/docs/', '/release-notes.html'), 'application/xml'),
    '/': () => response(html('/'), 'text/html'),
    '/docs/': () => response(html('/docs/'), 'text/html'),
    '/release-notes.html': () => response(html('/release-notes.html'), 'text/html'),
    '/docs/index.md': () => response('# Hypergate docs', 'text/markdown'),
    '/llms.txt': () => response('# Hypergate\n[Docs](/docs/index.md)', 'text/plain'),
    '/llms-full.txt': () => response('# Hypergate full reference', 'text/plain'),
    ...overrides,
  };
  return { seen, fetchImpl: async (url, options) => {
    seen.push(url);
    assert.equal(new URL(url).origin, origin);
    assert.equal(options.redirect, 'manual');
    return routes[new URL(url).pathname]();
  } };
}

test('reads checked-in sitemap shape and rejects unsafe and duplicate URLs', () => {
  assert.deepEqual(parseSitemap(`<?xml version="1.0"?>\n<!-- note -->${xml('/', '/docs/')}`), [`${origin}/`, `${origin}/docs/`]);
  assert.throws(() => parseSitemap(xml('/', '/')), /duplicate/);
  assert.throws(() => parseSitemap(xml('/docs/?q=1')), /off-site/);
  assert.throws(() => parseSitemap('<urlset><url><loc>https://elsewhere.test/</loc></url></urlset>'), /off-site/);
  assert.throws(() => parseSitemap('<urlset><url></url></urlset>'), /one <loc>/);
  assert.throws(() => parseSitemap('<html></html>'), /urlset/);
});

test('applies robot-specific rules, wildcard fallback, precedence and anchors', () => {
  const robots = parseRobots(`User-agent: *\nDisallow: /docs/\n\nUser-Agent: Googlebot\nUser-Agent: Bingbot\nDisallow: /*.md$\nAllow: /docs/good.md\n# ignored\nUser-agent: googlebot\nDisallow: /private/`);
  assert.equal(allowsPath(robots, 'Claude-SearchBot', '/docs/'), false);
  assert.equal(allowsPath(robots, 'Googlebot', '/docs/'), true);
  assert.equal(allowsPath(robots, 'Bingbot', '/docs/index.md'), false);
  assert.equal(allowsPath(robots, 'Bingbot', '/docs/good.md'), true);
  assert.equal(allowsPath(robots, 'Bingbot', '/docs/index.md/read'), true);
  assert.equal(allowsPath(robots, 'Googlebot', '/private/'), false);
});

test('extracts head metadata independent of order and ignores fake tags', () => {
  const metadata = pageMetadata(`<head><!-- <link rel=canonical href=wrong> --><script>const x = '<meta name=robots content=noindex>';</script><title>A &amp; B</title><meta content='A > B' NAME=description><link href="${origin}/" rel="CANONICAL"><meta name=googlebot content=none></head><meta name=robots content=noindex>`);
  assert.deepEqual(metadata, { title: 'A & B', description: 'A > B', canonicals: [`${origin}/`], robots: ['none'], markdown: '' });
});

test('reports sitemap, production metadata, and Markdown health without external traffic', async () => {
  const report = await monitor(fixtures());
  assert.equal(report.ok, true, JSON.stringify(report.checks));
  assert.equal(report.checks.length, 9);
  assert.match(summary(report), /9\/9 checks passed/);
});

test('reports crawler blocks, noindex, redirects, invalid alternates and soft 404s', async () => {
  const { fetchImpl, seen } = fixtures({
    '/robots.txt': () => response(`${robotsTxt}\nUser-agent: OAI-SearchBot\nDisallow: /docs/`, 'text/plain'),
    '/': () => response(html('/'), 'text/html', { 'X-Robots-Tag': 'googlebot: noindex' }),
    '/docs/': () => response(html('/docs/').replace('/docs/index.md', 'https://['), 'text/html'),
    '/release-notes.html': () => Response.redirect('https://elsewhere.test/'),
    '/llms.txt': () => response('<html>not found</html>', 'text/html'),
  });
  const report = await monitor({ fetchImpl });
  assert.equal(report.ok, false);
  assert.equal(report.checks.filter(({ ok }) => !ok).length, 5);
  assert.match(summary(report), /OAI-SearchBot: \/docs\//);
  assert.match(summary(report), /noindex/);
  assert.match(summary(report), /redirect/);
  assert.match(summary(report), /production \/docs\//);
  assert.ok(!seen.includes('https://elsewhere.test/'));
});

test('checks critical pages even if sitemap fails, and escapes report text', async () => {
  const report = await monitor(fixtures({ '/sitemap.xml': () => { throw new Error('<fake>|broken'); } }));
  assert.equal(report.ok, false);
  assert.equal(report.checks.filter(({ name, ok }) => name === 'HTML' && ok).length, 3);
  assert.match(summary(report), /&#60;fake&#62;&#124;broken/);
});
