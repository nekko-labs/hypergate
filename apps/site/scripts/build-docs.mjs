// Build the docs hub at hypergate.app/docs from Markdown in this repo.
//
// docs/hub/nav.json lists the pages; each renders from one Markdown file.
// vite.config.ts runs this before every dev or build, so the output is
// generated and gitignored:
//   apps/site/docs/**/index.html       the pages (Vite inputs)
//   apps/site/public/docs/<slug>.md    each page as Markdown, for agents
//   apps/site/public/docs/search.json  the client-side search index
//   apps/site/public/llms-full.txt     every page in one file
// It also rewrites the docs section of public/llms.txt and public/sitemap.xml.
// Those two are committed; `--check` exits 1 when they are stale.
//
//   node apps/site/scripts/build-docs.mjs          write the output
//   node apps/site/scripts/build-docs.mjs --check  check llms.txt and sitemap.xml
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Marked } from 'marked';

const site = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repo = resolve(site, '..', '..');
const ORIGIN = 'https://hypergate.app';
const GITHUB = 'https://github.com/nekko-labs/hypergate';

export const pageUrl = (slug) => (slug ? `/docs/${slug}/` : '/docs/');
const mdUrl = (slug) => `/docs/${slug || 'index'}.md`;

export const escapeHtml = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function slugify(text) {
  return String(text)
    .toLowerCase()
    .replace(/<[^>]*>/g, '')
    .replace(/&[a-z]+;|&#\d+;/g, '')
    .replace(/[`*_~]/g, '')
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .trim()
    .replace(/\s+/g, '-');
}

function plainText(html) {
  const chars = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" };
  let out = html;
  let prev;
  do { prev = out; out = out.replace(/<[^>]+>/g, ''); } while (out !== prev);
  return out.replace(/&(amp|lt|gt|quot|#39);/g, (_, n) => chars[n]);
}

export function loadNav(root = repo) {
  const nav = JSON.parse(readFileSync(join(root, 'docs', 'hub', 'nav.json'), 'utf8'));
  const pages = [];
  for (const section of nav.sections) {
    for (const page of section.pages) pages.push({ ...page, section: section.title });
  }
  const slugs = new Set();
  for (const p of pages) {
    if (slugs.has(p.slug)) throw new Error(`nav.json: duplicate slug "${p.slug}"`);
    slugs.add(p.slug);
  }
  return { sections: nav.sections, pages };
}

// A link in a source file: another hub page becomes its /docs URL, any other
// repo file goes to GitHub, and external or same-page links pass through.
function makeResolver(pages, root) {
  const bySource = new Map(pages.map((p) => [posix.normalize(p.source), p]));
  return (href, source) => {
    if (!href || /^(?:[a-z][a-z0-9+.-]*:|#|\/)/i.test(href)) return href;
    const [path, hash = ''] = href.split('#');
    const target = posix.normalize(posix.join(posix.dirname(source), decodeURI(path)));
    const anchor = hash ? `#${hash}` : '';
    const page = bySource.get(target);
    if (page) return pageUrl(page.slug) + anchor;
    if (target.startsWith('..') || !existsSync(join(root, target))) throw new Error(`${source}: broken link: ${href}`);
    return `${GITHUB}/blob/main/${target}${anchor}`;
  };
}

function render(page, resolveHref, root) {
  const source = readFileSync(join(root, page.source), 'utf8').replace(/\r\n/g, '\n');
  const toc = [];
  const used = new Map();
  const ids = [];
  const marked = new Marked({ gfm: true });
  marked.use({
    walkTokens(token) {
      if (token.type === 'link') token.href = resolveHref(token.href, page.source);
      if (token.type === 'heading') {
        let id = slugify(token.text) || 'section';
        const n = used.get(id) ?? 0;
        used.set(id, n + 1);
        if (n) id = `${id}-${n}`;
        ids.push(id);
      }
    },
    hooks: {
      postprocess: (out) => out.replace(/<table>/g, '<div class="table-wrap"><table>').replace(/<\/table>/g, '</table></div>'),
    },
    renderer: {
      heading({ tokens, depth }) {
        const id = ids.shift();
        const inner = this.parser.parseInline(tokens);
        if (depth === 1) return ''; // the layout prints the title
        if (depth === 2 || depth === 3) toc.push({ id, depth, text: plainText(inner) });
        return `<h${depth} id="${id}"><a class="anchor" href="#${id}" aria-hidden="true" tabindex="-1">#</a>${inner}</h${depth}>\n`;
      },
      code({ text, lang }) {
        const language = (lang || '').split(/\s/)[0];
        const label = language ? `<span class="code-lang">${escapeHtml(language)}</span>` : '';
        return `<div class="code">${label}<button class="copy" type="button" aria-label="Copy code">Copy</button><pre><code>${escapeHtml(text)}</code></pre></div>\n`;
      },
      link({ href, title, tokens }) {
        const inner = this.parser.parseInline(tokens);
        const external = /^https?:/i.test(href) && !href.startsWith(ORIGIN);
        const t = title ? ` title="${escapeHtml(title)}"` : '';
        return `<a href="${escapeHtml(href)}"${t}${external ? ' rel="noopener"' : ''}>${inner}</a>`;
      },
    },
  });
  const html = marked.parse(source);
  // The Markdown copy agents read: links made absolute so it stands alone.
  const markdown = source.replace(/\]\(([^)\s]+)\)/g, (m, href) => {
    const r = resolveHref(href, page.source);
    return r.startsWith('/') ? `](${ORIGIN}${r})` : `](${r})`;
  });
  const text = plainText(html).replace(/\s+/g, ' ').trim();
  return { html, toc, markdown, text };
}

function sidebar(sections, current) {
  return sections.map((s) => `<section><h2>${escapeHtml(s.title)}</h2><ul>${s.pages.map((p) => {
    const cur = p.slug === current.slug ? ' aria-current="page"' : '';
    return `<li><a href="${pageUrl(p.slug)}"${cur}>${escapeHtml(p.title)}</a></li>`;
  }).join('')}</ul></section>`).join('');
}

function tocHtml(toc) {
  if (toc.length < 2) return '';
  return `<nav class="docs-toc" aria-label="On this page"><h2>On this page</h2><ul>${toc
    .map((t) => `<li class="d${t.depth}"><a href="#${t.id}">${escapeHtml(t.text)}</a></li>`).join('')}</ul></nav>`;
}

const MARK = `<svg class="nav-mark" viewBox="0 0 32 32" aria-hidden="true"><circle cx="16" cy="16" r="11" fill="none" stroke="url(#dG)" stroke-width="4.5"/><defs><linearGradient id="dG" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#6d5efc"/><stop offset="1" stop-color="#22d3ee"/></linearGradient></defs></svg>`;

function layout({ page, pages, sections, body, toc }) {
  const i = pages.indexOf(page);
  const prev = pages[i - 1];
  const next = pages[i + 1];
  const titleLabel = page.searchTitle || (page.slug ? page.title : '');
  const title = titleLabel ? `${titleLabel} · Hypergate docs` : 'Hypergate docs';
  const url = ORIGIN + pageUrl(page.slug);
  const pager = (prev || next) ? `<nav class="docs-pager" aria-label="Previous and next">${
    prev ? `<a class="prev" href="${pageUrl(prev.slug)}"><span>Previous</span>${escapeHtml(prev.title)}</a>` : '<span></span>'}${
    next ? `<a class="next" href="${pageUrl(next.slug)}"><span>Next</span>${escapeHtml(next.title)}</a>` : ''}</nav>` : '';
  return `<!doctype html>
<!-- Generated by apps/site/scripts/build-docs.mjs from ${page.source}. Edit that file, not this one. -->
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)}</title>
  <meta name="description" content="${escapeHtml(page.description)}" />
  <link rel="canonical" href="${url}" />
  <link rel="alternate" type="text/markdown" href="${mdUrl(page.slug)}" />
  <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
  <meta property="og:type" content="article" />
  <meta property="og:site_name" content="Hypergate" />
  <meta property="og:url" content="${url}" />
  <meta property="og:title" content="${escapeHtml(title)}" />
  <meta property="og:description" content="${escapeHtml(page.description)}" />
  <meta property="og:image" content="${ORIGIN}/og.png" />
  <link rel="stylesheet" href="/src/styles.css" />
  <link rel="stylesheet" href="/src/docs.css" />
</head>
<body data-docs-page="${escapeHtml(page.slug || 'index')}">
  <a class="skip" href="#content">Skip to content</a>
  <header class="nav scrolled docs-nav" id="nav">
    <button class="docs-menu" type="button" aria-label="Docs menu" aria-controls="docs-side" aria-expanded="false"><svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><path d="M2 4.5h14M2 9h14M2 13.5h14" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></button>
    <a class="nav-brand" href="/">${MARK}Hypergate</a>
    <a class="docs-crumb" href="/docs/">Docs</a>
    <button class="docs-search" type="button" aria-haspopup="dialog"><svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="5" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="m11 11 3.5 3.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg><span>Search</span><kbd>/</kbd></button>
    <nav class="nav-links" aria-label="Main navigation">
      <a href="/">Overview</a><a href="/release-notes.html">Release notes</a><a href="${GITHUB}" rel="noopener">GitHub ↗</a>
    </nav>
  </header>
  <div class="docs-shell">
    <aside class="docs-side" id="docs-side" aria-label="Docs">${sidebar(sections, page)}</aside>
    <main id="content" class="docs-main">
      <article class="prose">
        <p class="feat-k">${escapeHtml(page.section)}</p>
        <h1>${escapeHtml(page.title)}</h1>
        <p class="docs-tools"><a href="${mdUrl(page.slug)}">Markdown</a><button type="button" data-copy-page="${mdUrl(page.slug)}">Copy page</button><a href="/llms.txt">llms.txt</a><a href="${GITHUB}/edit/main/${page.source}" rel="noopener">Edit</a></p>
${body}
        ${pager}
      </article>
    </main>
    ${tocHtml(toc)}
  </div>
  <footer class="foot">
    <div class="foot-in">
      <span>Hypergate · local-first · MIT</span>
      <span class="foot-dim">Built by <a href="https://github.com/nekko-labs" rel="noopener">Nekko Labs</a></span>
      <span class="foot-links"><a href="/docs/">Docs</a><a href="/release-notes.html">Release notes</a><a href="${GITHUB}" rel="noopener">GitHub</a></span>
      <nav class="foot-links" aria-label="Legal and privacy">
        <a href="/privacy/">Privacy</a><a href="/terms/">Terms</a><a href="/docs/licenses/">Licenses</a>
        <button type="button" data-analytics-settings aria-haspopup="dialog" hidden>Privacy choices</button>
      </nav>
    </div>
  </footer>
  <script type="module" src="/src/docs.ts"></script>
</body>
</html>
`;
}

function replaceBetween(text, begin, end, inner, file) {
  const a = text.indexOf(begin);
  const b = text.indexOf(end);
  if (a < 0 || b < a) throw new Error(`${file}: missing ${begin} … ${end}`);
  return text.slice(0, a + begin.length) + inner + text.slice(b);
}

export function llmsSection(sections) {
  return '\n' + sections.map((s) => `### ${s.title}\n\n${s.pages
    .map((p) => `- [${p.title}](${ORIGIN}${mdUrl(p.slug)}): ${p.description}`).join('\n')}\n`).join('\n');
}

export function sitemapSection(pages) {
  return '\n' + pages.map((p) => `  <url><loc>${ORIGIN}${pageUrl(p.slug)}</loc></url>`).join('\n') + '\n  ';
}

const LLMS = ['<!-- docs:begin (generated by apps/site/scripts/build-docs.mjs) -->', '<!-- docs:end -->'];
const SITEMAP = ['<!-- docs:begin (generated by apps/site/scripts/build-docs.mjs) -->', '<!-- docs:end -->'];

export function committedFiles(root = repo) {
  const { sections, pages } = loadNav(root);
  const siteDir = join(root, 'apps', 'site');
  const llmsPath = join(siteDir, 'public', 'llms.txt');
  const sitemapPath = join(siteDir, 'public', 'sitemap.xml');
  const llms = readFileSync(llmsPath, 'utf8');
  const sitemap = readFileSync(sitemapPath, 'utf8');
  return [
    { path: llmsPath, current: llms, wanted: replaceBetween(llms, ...LLMS, llmsSection(sections), 'llms.txt') },
    { path: sitemapPath, current: sitemap, wanted: replaceBetween(sitemap, ...SITEMAP, sitemapSection(pages), 'sitemap.xml') },
  ];
}

/** Write every generated file. Returns the HTML entry points, relative to apps/site. */
export function buildDocs(root = repo) {
  const { sections, pages } = loadNav(root);
  const siteDir = join(root, 'apps', 'site');
  const outHtml = join(siteDir, 'docs');
  const outPublic = join(siteDir, 'public', 'docs');
  rmSync(outHtml, { recursive: true, force: true });
  rmSync(outPublic, { recursive: true, force: true });
  mkdirSync(outPublic, { recursive: true });
  const resolveHref = makeResolver(pages, root);
  const inputs = [];
  const index = [];
  const full = ['# Hypergate docs\n\nEvery page of https://hypergate.app/docs in one file.\n'];
  for (const page of pages) {
    const { html, toc, markdown, text } = render(page, resolveHref, root);
    const dir = page.slug ? join(outHtml, page.slug) : outHtml;
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'index.html'), layout({ page, pages, sections, body: html, toc }));
    inputs.push(posix.join('docs', page.slug, 'index.html'));
    writeFileSync(join(outPublic, `${page.slug || 'index'}.md`), markdown);
    full.push(`\n---\n\nSource: ${ORIGIN}${pageUrl(page.slug)}\n\n${markdown.trim()}\n`);
    index.push({ title: page.title, section: page.section, url: pageUrl(page.slug), description: page.description,
      headings: toc.map((t) => ({ text: t.text, id: t.id })), text: text.slice(0, 4000) });
  }
  writeFileSync(join(outPublic, 'search.json'), JSON.stringify(index));
  writeFileSync(join(siteDir, 'public', 'llms-full.txt'), full.join(''));
  for (const f of committedFiles(root)) if (f.current !== f.wanted) writeFileSync(f.path, f.wanted);
  return inputs;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--check')) {
    const stale = committedFiles().filter((f) => f.current !== f.wanted);
    for (const f of stale) console.error(`stale: ${f.path} (run node apps/site/scripts/build-docs.mjs)`);
    process.exit(stale.length ? 1 : 0);
  }
  console.log(`docs: ${buildDocs().length} pages`);
}
