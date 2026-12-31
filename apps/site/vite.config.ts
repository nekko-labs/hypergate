import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { renderReleaseHighlights } from './src/release-highlights.mjs';
// @ts-expect-error plain ESM build script
import { buildDocs } from './scripts/build-docs.mjs';

import { addCompare, buildComparisons } from './scripts/compare.mjs';

const comparePages = buildComparisons();
const highlights = new URL('./src/release-highlights.json', import.meta.url);
// The docs hub is generated from docs/hub/*.md before every dev or build run.
const docPages: string[] = buildDocs();

export default defineConfig({
  plugins: [{
    name: 'compare',
    transformIndexHtml: { order: 'pre', handler: addCompare },
  }, {
    name: 'docs-hub',
    configureServer(server) {
      // Sources live in the repo's docs/ folder; the output under apps/site is
      // ignored here so a rebuild cannot trigger itself.
      const sources = fileURLToPath(new URL('../../docs/', import.meta.url));
      server.watcher.add(sources);
      server.watcher.on('change', (file) => {
        if (!file.startsWith(sources) || !/\.(md|json)$/.test(file)) return;
        buildDocs();
        server.ws.send({ type: 'full-reload' });
      });
    },
  }, {
    name: 'release-highlights',
    transformIndexHtml(html, { path }) {
      if (path !== '/release-notes.html') return;
      return renderReleaseHighlights(html, JSON.parse(readFileSync(highlights, 'utf8')));
    },
  }],
  build: {
    rollupOptions: {
      input: ['index.html', 'release-notes.html', 'privacy/index.html', 'terms/index.html', ...docPages, ...comparePages],
    },
  },
});
