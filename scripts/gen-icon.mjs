// The website favicon is the source for the colored web and macOS icons. The
// tile-less native mark is the source for the Windows/Linux tray, window,
// taskbar and launcher `.ico`, where the system already draws the backdrop.
// Regeneration is a design-time task, not a requirement for building the app or installers.
// Run with Playwright and its Chromium installed, either locally or via
// PLAYWRIGHT_MODULE=/absolute/path/to/node_modules/playwright node scripts/gen-icon.mjs
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const output = (relative) => new URL(`../${relative}`, import.meta.url);
const source = 'apps/site/public/favicon.svg';
const nativeSource = 'apps/shell/assets/hypergate-mark.svg';
const manifest = 'scripts/icon-checksums.json';
const inputs = [source, nativeSource, 'scripts/gen-icon.mjs'];
const targets = [
  'apps/web/public/favicon.svg',
  'apps/web/public/favicon.ico',
  'apps/web/public/icon-128.png',
  'apps/site/public/icon-192.png',
  'apps/site/public/icon-512.png',
  'apps/shell/assets/hypergate.ico',
  'apps/shell/assets/hypergate-1024.png',
  'packages/core/src/icon-64.png',
  'packages/core/src/icon-data.ts',
];

// CI verifies the committed source, generator and artifacts as a set. It
// needn't install a renderer or depend on platform-specific raster bytes.
// `--check` also compares the artifacts against a fresh Chromium rendering.
function checksums() {
  return Object.fromEntries([...inputs, ...targets].map((path) => {
    const binary = /\.(png|ico)$/.test(path);
    const bytes = binary ? readFileSync(output(path)) : readFileSync(output(path), 'utf8').replace(/\r\n/g, '\n');
    return [path, createHash('sha256').update(bytes).digest('hex')];
  }));
}

function verifyChecksums() {
  const actual = checksums();
  const expected = JSON.parse(readFileSync(output(manifest), 'utf8'));
  const stale = [...new Set([...Object.keys(actual), ...Object.keys(expected)])]
    .filter((path) => actual[path] !== expected[path]);
  if (stale.length) {
    throw new Error(`Icon checksums are out of date: ${stale.join(', ')}. Regenerate with node scripts/gen-icon.mjs.`);
  }
  console.log('Icon checksums match the committed artwork and generated assets.');
}

if (process.argv.includes('--verify-checksums')) {
  verifyChecksums();
  process.exit(0);
}
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
const read = (path) => readFileSync(output(path), 'utf8').replace(/\r\n/g, '\n');
const svg = read(source);
const nativeSvg = read(nativeSource);
const webSizes = [16, 32, 48];
const tileSizes = [...webSizes, 64, 128, 192, 512, 1024];
// Every size Windows asks for at 100/125/150/200% scaling: small icons (16,
// 20, 24, 32), taskbar buttons (24, 30, 36, 48), plus the shell's larger views.
// An exact frame is drawn as-is; any other size is resampled by the system.
// Keep in step with `SIZES` in apps/shell/src/icon.rs.
const nativeSizes = [16, 20, 24, 30, 32, 36, 40, 48, 64, 96, 128, 256];
const check = process.argv.includes('--check');

function save(path, data) {
  if (!targets.includes(path)) throw new Error(`Missing icon target in checksum list: ${path}`);
  if (check) {
    const committed = typeof data === 'string'
      ? Buffer.from(readFileSync(output(path), 'utf8').replace(/\r\n/g, '\n'))
      : readFileSync(output(path));
    if (!committed.equals(Buffer.from(data))) throw new Error(`${path} is out of date`);
  } else {
    writeFileSync(output(path), data);
    console.log(`Wrote ${path}`);
  }
}

// Standard ICO directory. Native launchers and NSIS use 32-bit DIBs rather than
// PNG payloads for compatibility; the manager's existing legacy favicon uses PNG.
function ico(sizes, makeFrame) {
  const dir = Buffer.alloc(6 + sizes.length * 16);
  dir.writeUInt16LE(1, 2);
  dir.writeUInt16LE(sizes.length, 4);
  let offset = dir.length;
  const frames = sizes.map((size, i) => {
    const body = makeFrame(size);
    const entry = 6 + i * 16;
    dir[entry] = dir[entry + 1] = size % 256;
    dir.writeUInt16LE(1, entry + 4);
    dir.writeUInt16LE(32, entry + 6);
    dir.writeUInt32LE(body.length, entry + 8);
    dir.writeUInt32LE(offset, entry + 12);
    offset += body.length;
    return body;
  });
  return Buffer.concat([dir, ...frames]);
}

function dib(size, rgba) {
  const maskStride = Math.ceil(size / 32) * 4;
  const maskOffset = 40 + rgba.length;
  const body = Buffer.alloc(maskOffset + maskStride * size);
  body.writeUInt32LE(40, 0);
  body.writeInt32LE(size, 4);
  body.writeInt32LE(size * 2, 8); // height includes the 1-bit fallback mask
  body.writeUInt16LE(1, 12);
  body.writeUInt16LE(32, 14);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const from = (y * size + x) * 4;
      const row = size - 1 - y;
      const to = 40 + (row * size + x) * 4;
      body.set([rgba[from + 2], rgba[from + 1], rgba[from], rgba[from + 3]], to);
      if (!rgba[from + 3]) body[maskOffset + row * maskStride + (x >> 3)] |= 128 >> (x % 8);
    }
  }
  return body;
}

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  const render = async (svg, size, needsRgba) => {
    const result = await page.evaluate(async ({ svg, size, needsRgba }) => {
      const canvas = Object.assign(document.createElement('canvas'), { width: size, height: size });
      const image = new Image();
      image.src = 'data:image/svg+xml,' + encodeURIComponent(svg.replace('<svg', `<svg width="${size}" height="${size}"`));
      await image.decode();
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0);
      return {
        png: canvas.toDataURL().split(',')[1],
        rgba: needsRgba ? Array.from(ctx.getImageData(0, 0, size, size).data) : [],
      };
    }, { svg, size, needsRgba });
    return { png: Buffer.from(result.png, 'base64'), rgba: result.rgba };
  };
  const tile = new Map();
  for (const size of tileSizes) tile.set(size, await render(svg, size, false));
  const native = new Map();
  for (const size of nativeSizes) native.set(size, await render(nativeSvg, size, true));
  const png = (size) => tile.get(size).png;
  save('apps/web/public/favicon.svg', svg);
  save('apps/web/public/favicon.ico', ico(webSizes, png));
  save('apps/web/public/icon-128.png', png(128));
  save('apps/site/public/icon-192.png', png(192));
  save('apps/site/public/icon-512.png', png(512));
  save('apps/shell/assets/hypergate.ico', ico(nativeSizes, (size) => dib(size, native.get(size).rgba)));
  save('apps/shell/assets/hypergate-1024.png', png(1024));
  save('packages/core/src/icon-64.png', png(64));
  save('packages/core/src/icon-data.ts', [
    '// Generated by scripts/gen-icon.mjs from the 64px Hypergate icon.',
    '// Inlined so MCP clients can render it without fetching a URL.',
    'export const HYPERGATE_ICON_64_PNG_BASE64 =',
    `  '${png(64).toString('base64')}';`,
    '',
  ].join('\n'));
} finally {
  await browser.close();
}

if (check) verifyChecksums();
else {
  writeFileSync(output(manifest), `${JSON.stringify(checksums(), null, 2)}\n`);
  console.log(`Wrote ${manifest}`);
}
