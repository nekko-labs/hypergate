import assert from 'node:assert/strict';
import test from 'node:test';
import { GET, trimRelease } from './release.ts';

const github = {
  tag_name: 'v1.38.9',
  name: 'Hypergate 1.38.9',
  html_url: 'https://github.com/nekko-labs/hypergate/releases/tag/v1.38.9',
  published_at: '2026-12-07T18:51:18Z',
  draft: false,
  prerelease: false,
  body: 'x'.repeat(40_000),
  author: { login: 'someone' },
  assets: [
    { name: 'hypergate-windows-x64-setup.exe', browser_download_url: 'https://example.test/setup.exe', size: 42, uploader: {} },
    { name: 'broken' },
  ],
};

test('keeps only what the download buttons read', () => {
  const release = trimRelease(github);
  assert.equal(release?.tag_name, 'v1.38.9');
  assert.equal(release?.body, null);
  assert.deepEqual(release?.assets, [
    { name: 'hypergate-windows-x64-setup.exe', browser_download_url: 'https://example.test/setup.exe', size: 42 },
  ]);
  assert.ok(!('author' in (release ?? {})));
});

test('refuses something that is not a release', () => {
  assert.equal(trimRelease(null), null);
  assert.equal(trimRelease({ message: 'API rate limit exceeded' }), null);
});

test('caches a good answer at the CDN and never caches a failure', async (t) => {
  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; });

  globalThis.fetch = (async () => Response.json(github)) as typeof fetch;
  const ok = await GET();
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get('cache-control') ?? '', /s-maxage=600/);
  assert.equal((await ok.json()).tag_name, 'v1.38.9');

  globalThis.fetch = (async () => new Response('{"message":"API rate limit exceeded"}', { status: 403 })) as typeof fetch;
  const limited = await GET();
  assert.equal(limited.status, 502);
  assert.equal(limited.headers.get('cache-control'), 'no-store');
});
