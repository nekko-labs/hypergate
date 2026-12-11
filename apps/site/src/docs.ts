import { initSiteAnalytics } from './analytics';

initSiteAnalytics('docs');

async function copy(text: string, button: HTMLButtonElement) {
  const label = button.textContent;
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = 'Copied';
  } catch {
    button.textContent = 'Copy failed';
  }
  setTimeout(() => { button.textContent = label; }, 1400);
}

// Code blocks and the whole page, as Markdown.
document.addEventListener('click', (e) => {
  const target = e.target as HTMLElement;
  const code = target.closest<HTMLButtonElement>('.code .copy');
  if (code) void copy(code.parentElement!.querySelector('code')!.textContent ?? '', code);
  const page = target.closest<HTMLButtonElement>('[data-copy-page]');
  if (page) {
    void fetch(page.dataset.copyPage!).then((r) => r.text()).then((md) => copy(md, page), () => {
      page.textContent = 'Copy failed';
    });
  }
});

// Mobile sidebar.
const menu = document.querySelector<HTMLButtonElement>('.docs-menu');
const side = document.getElementById('docs-side');
function setMenu(open: boolean) {
  document.body.classList.toggle('docs-menu-open', open);
  menu?.setAttribute('aria-expanded', String(open));
}
menu?.addEventListener('click', () => setMenu(!document.body.classList.contains('docs-menu-open')));
side?.addEventListener('click', (e) => { if ((e.target as HTMLElement).closest('a')) setMenu(false); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setMenu(false); });

// "On this page": mark the section being read.
const tocLinks = [...document.querySelectorAll<HTMLAnchorElement>('.docs-toc a')];
if (tocLinks.length && 'IntersectionObserver' in window) {
  const byId = new Map(tocLinks.map((a) => [decodeURIComponent(a.hash.slice(1)), a]));
  const visible = new Set<string>();
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (entry.isIntersecting) visible.add(entry.target.id);
      else visible.delete(entry.target.id);
    }
    const first = [...byId.keys()].find((id) => visible.has(id));
    if (!first) return;
    for (const a of tocLinks) a.classList.toggle('active', a === byId.get(first));
  }, { rootMargin: '-72px 0px -60% 0px' });
  for (const id of byId.keys()) {
    const heading = document.getElementById(id);
    if (heading) observer.observe(heading);
  }
}

// Search: a client-side index of every page and heading.
type Entry = { title: string; section: string; url: string; description: string; headings: { text: string; id: string }[]; text: string };
type Hit = { title: string; detail: string; url: string; score: number };
let index: Promise<Entry[]> | undefined;
const dialog = document.createElement('dialog');
dialog.className = 'docs-dialog';
dialog.setAttribute('aria-label', 'Search the docs');
dialog.innerHTML = `<form method="dialog" role="search"><input type="search" placeholder="Search the docs" aria-label="Search the docs" aria-controls="docs-results" autocomplete="off" /><kbd>Esc</kbd></form><ul id="docs-results" role="listbox"></ul>`;
document.body.append(dialog);
const input = dialog.querySelector('input')!;
const results = dialog.querySelector('ul')!;
let selected = 0;

function search(entries: Entry[], query: string): Hit[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return entries.map((e) => ({ title: e.title, detail: e.section, url: e.url, score: 0 }));
  const hits: Hit[] = [];
  for (const e of entries) {
    const title = e.title.toLowerCase();
    const body = `${e.description} ${e.text}`.toLowerCase();
    if (terms.every((t) => title.includes(t) || body.includes(t))) {
      hits.push({ title: e.title, detail: e.description, url: e.url, score: terms.filter((t) => title.includes(t)).length * 10 + 1 });
    }
    for (const h of e.headings) {
      const text = h.text.toLowerCase();
      if (terms.every((t) => text.includes(t))) hits.push({ title: h.text, detail: e.title, url: `${e.url}#${h.id}`, score: 5 });
    }
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, 20);
}

function escape(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

async function update() {
  index ??= fetch('/docs/search.json').then((r) => r.json() as Promise<Entry[]>);
  const hits = search(await index, input.value);
  selected = 0;
  results.innerHTML = hits.length
    ? hits.map((h, i) => `<li><a href="${escape(h.url)}" role="option" aria-selected="${i === 0}"><strong>${escape(h.title)}</strong><small>${escape(h.detail)}</small></a></li>`).join('')
    : '<li class="empty">No matches. Try fewer words.</li>';
}

function move(by: number) {
  const links = [...results.querySelectorAll('a')];
  if (!links.length) return;
  selected = (selected + by + links.length) % links.length;
  links.forEach((a, i) => a.setAttribute('aria-selected', String(i === selected)));
  links[selected].scrollIntoView({ block: 'nearest' });
}

function openSearch() {
  if (dialog.open) return;
  dialog.showModal();
  input.select();
  void update();
}

document.querySelector('.docs-search')?.addEventListener('click', openSearch);
input.addEventListener('input', () => void update());
input.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
  if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
  if (e.key === 'Enter') {
    e.preventDefault();
    const link = results.querySelectorAll('a')[selected];
    if (link) location.href = link.href;
  }
});
dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });
document.addEventListener('keydown', (e) => {
  const typing = (e.target as HTMLElement).closest('input, textarea, [contenteditable]');
  if ((e.key === '/' && !typing) || (e.key.toLowerCase() === 'k' && (e.metaKey || e.ctrlKey))) {
    e.preventDefault();
    openSearch();
  }
});
