import { appendFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

export const origin = 'https://hypergate.app';
const required = ['/', '/docs/', '/release-notes.html'];
const bots = ['*', 'Googlebot', 'Bingbot', 'OAI-SearchBot', 'Claude-SearchBot', 'PerplexityBot'];
const agents = [['/llms.txt', /^#\s+Hypergate\b/m], ['/llms-full.txt', /^#\s+Hypergate\b/m]];
const maxUrls = 100;
const maxBytes = 4 * 1024 * 1024;
const decode = (value) => value.replace(/&(amp|lt|gt|quot|apos|#39);/g, (_, name) => ({
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'",
})[name]);

export function parseRobots(text) {
  const groups = [];
  const sitemaps = [];
  let group;
  for (const line of text.split(/\r?\n/)) {
    const match = line.split('#', 1)[0].match(/^\s*([\w-]+)\s*:\s*(.*?)\s*$/);
    if (!match) continue;
    const [, field, value] = match;
    switch (field.toLowerCase()) {
      case 'user-agent':
        if (!group || group.hasRules) groups.push(group = { agents: [], rules: [], hasRules: false });
        group.agents.push(value.toLowerCase());
        break;
      case 'allow':
      case 'disallow':
        if (group) {
          group.hasRules = true;
          if (value.startsWith('/')) group.rules.push({ allow: field.toLowerCase() === 'allow', value });
        }
        break;
      case 'sitemap':
        sitemaps.push(value);
        break;
    }
  }
  return { groups, sitemaps };
}

export function allowsPath({ groups }, bot, path) {
  const exact = groups.filter((group) => group.agents.includes(bot.toLowerCase()));
  const selected = exact.length ? exact : groups.filter((group) => group.agents.includes('*'));
  let best = { allow: true, length: -1 };
  for (const { allow, value } of selected.flatMap((group) => group.rules)) {
    const anchored = value.endsWith('$');
    const pattern = (anchored ? value.slice(0, -1) : value).split('*')
      .map((literal) => literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*');
    if (new RegExp(`^${pattern}${anchored ? '$' : ''}`).test(path) &&
      (value.length > best.length || (value.length === best.length && allow))) {
      best = { allow, length: value.length };
    }
  }
  return best.allow;
}

function sitePage(value) {
  try {
    const url = new URL(value);
    return url.origin === origin && url.href === value &&
      !url.username && !url.password && !url.search && !url.hash && !/[?#]/.test(value);
  } catch {
    return false;
  }
}

export function parseSitemap(text) {
  const xml = text.replace(/<!--[\s\S]*?-->/g, '').replace(/^\s*<\?xml\b[^>]*\?>/, '').trim();
  const set = xml.match(/^<urlset\b[^>]*>([\s\S]*)<\/urlset>$/);
  if (!set) throw new Error('expected a sitemap <urlset>');
  const entries = [...set[1].matchAll(/<url\b[^>]*>([\s\S]*?)<\/url>/g)];
  if (!entries.length || set[1].replace(/<url\b[^>]*>[\s\S]*?<\/url>/g, '').trim()) {
    throw new Error('expected one or more sitemap <url> entries');
  }
  if (entries.length > maxUrls) throw new Error(`sitemap exceeds ${maxUrls} entries`);
  const urls = entries.map(([, entry]) => {
    const locations = [...entry.matchAll(/<loc>\s*([^<>]*?)\s*<\/loc>/g)];
    if (locations.length !== 1) throw new Error('expected one <loc> per sitemap entry');
    const url = decode(locations[0][1]);
    if (!sitePage(url)) throw new Error('sitemap contains a noncanonical or off-site URL');
    return url;
  });
  if (new Set(urls).size !== urls.length) throw new Error('duplicate sitemap URLs');
  return urls;
}

function attrs(tag) {
  return Object.fromEntries([...tag.matchAll(/([^\s=<>]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)]
    .map(([, key, double, single, bare]) => [key.toLowerCase(), decode(double ?? single ?? bare)]));
}

export function pageMetadata(html) {
  const head = html.replace(/<!--[\s\S]*?-->/g, '')
    .match(/<head\b[^>]*>([\s\S]*?)<\/head\s*>/i)?.[1]
    ?.replace(/<(script|style|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '') ?? '';
  const metas = [...head.matchAll(/<meta\b(?:"[^"]*"|'[^']*'|[^'">])*>/gi)].map(([tag]) => attrs(tag));
  const links = [...head.matchAll(/<link\b(?:"[^"]*"|'[^']*'|[^'">])*>/gi)].map(([tag]) => attrs(tag));
  const withRel = (link, rel) => link.rel?.toLowerCase().split(/\s+/).includes(rel);
  return {
    title: decode(head.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i)?.[1] ?? '').trim(),
    description: metas.find(({ name }) => name?.toLowerCase() === 'description')?.content?.trim() ?? '',
    canonicals: links.filter((link) => withRel(link, 'canonical')).map(({ href }) => href ?? ''),
    robots: metas.filter(({ name }) => name?.toLowerCase() === 'robots' ||
      bots.slice(1).some((bot) => bot.toLowerCase() === name?.toLowerCase())).map(({ content }) => content ?? ''),
    markdown: links.find((link) => withRel(link, 'alternate') && link.type === 'text/markdown')?.href ?? '',
  };
}

async function getText(url, fetchImpl) {
  const response = await fetchImpl(url, {
    redirect: 'manual', signal: AbortSignal.timeout(12_000),
    headers: { 'User-Agent': 'HypergateSearchMonitor/1.0' },
  });
  if (response.status !== 200) {
    await response.body?.cancel();
    throw new Error(`HTTP ${response.status}${response.status >= 300 && response.status < 400 ? ' (redirect)' : ''}`);
  }
  const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  const decoder = new TextDecoder();
  let text = '';
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength;
    if (size > maxBytes) throw new Error('response exceeds 4 MiB');
    text += decoder.decode(chunk, { stream: true });
  }
  return { text: text + decoder.decode(), type, headers: response.headers };
}

const blocksIndexing = (value) => /(?:^|[\s,:])(?:noindex|none)(?:$|[\s,;])/i.test(value);
const requireType = (type, ...allowed) => {
  if (!allowed.includes(type)) throw new Error(`expected ${allowed.join(' or ')}, got ${type ?? 'no content type'}`);
};

export async function monitor({ fetchImpl = fetch, now = new Date() } = {}) {
  const checks = [];
  async function check(name, url, inspect) {
    try {
      const result = await inspect(await getText(url, fetchImpl));
      checks.push({ name, url, ok: true, detail: result?.detail ?? 'OK', ...(result?.data && { data: result.data }) });
      return result?.data;
    } catch (error) {
      checks.push({ name, url, ok: false, detail: error.message });
    }
  }
  const [robots, sitemap] = await Promise.all([
    check('robots.txt', `${origin}/robots.txt`, ({ text, type }) => {
      requireType(type, 'text/plain');
      const data = parseRobots(text);
      if (!data.groups.length) throw new Error('no user-agent groups');
      if (!data.sitemaps.includes(`${origin}/sitemap.xml`)) throw new Error('production sitemap is not advertised');
      return { data };
    }),
    check('Sitemap', `${origin}/sitemap.xml`, ({ text, type }) => {
      requireType(type, 'application/xml', 'text/xml');
      const data = parseSitemap(text);
      const missing = required.filter((path) => !data.includes(`${origin}${path}`));
      if (missing.length) throw new Error(`missing required URLs: ${missing.join(', ')}`);
      return { data, detail: `${data.length} URLs` };
    }),
    ...agents.map(([path, heading]) => check('Agent docs', `${origin}${path}`, ({ text, type }) => {
      requireType(type, 'text/plain', 'text/markdown');
      if (!heading.test(text) || (path === '/llms.txt' && !text.includes('/docs/index.md'))) {
        throw new Error('missing Hypergate heading or docs index link');
      }
    })),
  ]);
  const pages = sitemap ?? required.map((path) => `${origin}${path}`);
  if (robots) {
    const blocked = [...pages, ...agents.map(([path]) => `${origin}${path}`)].flatMap((url) => {
      const path = new URL(url).pathname;
      return bots.filter((bot) => !allowsPath(robots, bot, path)).map((bot) => `${bot}: ${path}`);
    });
    checks.push({ name: 'Crawler access', url: `${origin}/robots.txt`, ok: !blocked.length,
      detail: blocked.length ? `Blocked: ${blocked.join(', ')}` : 'Sampled crawlers allowed' });
  }
  for (let i = 0; i < pages.length; i += 5) {
    await Promise.all(pages.slice(i, i + 5).map(async (url) => {
      const metadata = await check('HTML', url, ({ text, type, headers }) => {
        requireType(type, 'text/html');
        const data = pageMetadata(text);
        const problems = [];
        if (!data.title) problems.push('missing title');
        if (!data.description) problems.push('missing meta description');
        if (data.canonicals.length !== 1 || data.canonicals[0] !== url) problems.push('expected one exact self-canonical');
        if ([headers.get('x-robots-tag') ?? '', ...data.robots].some(blocksIndexing)) problems.push('noindex/none directive');
        if (new URL(url).pathname.startsWith('/docs/') && !data.markdown) problems.push('missing Markdown alternate');
        if (problems.length) throw new Error(problems.join('; '));
        return { data };
      });
      if (metadata?.markdown) {
        const alternate = URL.parse(metadata.markdown, url);
        if (!alternate || !sitePage(alternate.href) || !alternate.pathname.startsWith('/docs/') || !alternate.pathname.endsWith('.md')) {
          checks.push({ name: 'Markdown alternate', url, ok: false, detail: 'expected a production /docs/*.md URL' });
        } else {
          await check('Markdown alternate', alternate.href, ({ text, type }) => {
            requireType(type, 'text/markdown', 'text/plain');
            if (!text.trim() || /^\s*<(?:!doctype|html)\b/i.test(text)) throw new Error('expected nonempty Markdown');
          });
        }
      }
    }));
  }
  checks.sort((a, b) => a.name.localeCompare(b.name) || a.url.localeCompare(b.url));
  return { version: 1, checkedAt: now.toISOString(), origin, ok: checks.every(({ ok }) => ok), checks };
}

export function summary(report) {
  const failures = report.checks.filter(({ ok }) => !ok);
  // Prevent fetched or thrown text from injecting Markdown/HTML or table cells.
  const escape = (text) => text.replace(/[&<>|`\r\n]/g, (char) => `&#${char.charCodeAt(0)};`);
  return [
    '# Production search monitor', '',
    `${report.checkedAt} · ${report.checks.length - failures.length}/${report.checks.length} checks passed.`, '',
    '| Result | Check | URL | Detail |', '| --- | --- | --- | --- |',
    ...[...failures, ...report.checks.filter(({ ok }) => ok)].map(({ name, url, ok, detail }) =>
      `| ${ok ? 'Pass' : 'Fail'} | ${name} | ${escape(url)} | ${escape(detail)} |`), '',
    'Crawl and metadata checks are not evidence of indexing, ranking, or AI recommendations. See the manual AI worksheet.', '',
  ].join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const report = await monitor();
  const markdown = summary(report);
  if (process.argv[2]) await writeFile(process.argv[2], `${JSON.stringify(report, null, 2)}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, markdown);
  process.stdout.write(markdown);
  if (!report.ok) process.exitCode = 1;
}
