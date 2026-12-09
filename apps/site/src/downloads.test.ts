import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DOWNLOAD_OPTIONS,
  currentOption,
  fetchLatestRelease,
  findInstaller,
  installerUrlFor,
  installCommandFor,
  optionUrl,
  type GithubRelease,
} from './downloads.ts';

const macRelease = {
  tag_name: 'v1.9.0',
  html_url: 'https://github.com/nekko-labs/hypergate/releases/tag/v1.9.0',
  assets: [
    { name: 'hypergate-1.9.0-macos-arm64.dmg', browser_download_url: 'https://example.test/versioned.dmg' },
    { name: 'hypergate-macos-apple-silicon.dmg', browser_download_url: 'https://example.test/alias.dmg' },
  ],
};

test('keeps a direct Windows installer fallback before release metadata loads', () => {
  assert.equal(
    installerUrlFor({ platform: 'windows', architecture: 'x64' }),
    'https://github.com/nekko-labs/hypergate/releases/latest/download/hypergate-windows-x64-setup.exe',
  );
});

test('builds a PowerShell install and launch command for Windows', () => {
  const install = installCommandFor({ platform: 'windows', architecture: 'arm64' });
  assert.equal(install?.shell, 'PowerShell');
  assert.match(install?.command ?? '', /hypergate-windows-arm64-setup\.exe/);
  assert.match(install?.command ?? '', /Start-Process .* -Wait/);
  assert.match(install?.command ?? '', /hypergate\.exe" app$/);
});

test('builds a macOS disk image download and open command', () => {
  const install = installCommandFor({ platform: 'macos', architecture: 'arm64' });
  assert.equal(install?.shell, 'Terminal');
  assert.match(install?.command ?? '', /hypergate-macos-apple-silicon\.dmg/);
  assert.doesNotMatch(install?.command ?? '', /sudo/);
  assert.match(install?.command ?? '', /open .*hypergate\.dmg$/);
});

test('builds a Debian package install and launch command for Linux', () => {
  const install = installCommandFor({ platform: 'linux', architecture: 'arm64' });
  assert.equal(install?.shell, 'Bash · Debian / Ubuntu');
  assert.match(install?.command ?? '', /hypergate-linux-arm64\.deb/);
  assert.match(install?.command ?? '', /sudo apt-get install/);
  assert.match(install?.command ?? '', /hypergate app$/);
});

test('names the Mac download the way a Mac owner reads it', () => {
  assert.equal(
    installerUrlFor({ platform: 'macos', architecture: 'arm64' }),
    'https://github.com/nekko-labs/hypergate/releases/latest/download/hypergate-macos-apple-silicon.dmg',
  );
});

test('prefers the Apple silicon alias over the versioned disk image', () => {
  const asset = findInstaller(macRelease, { platform: 'macos', architecture: 'arm64' });
  assert.equal(asset?.name, 'hypergate-macos-apple-silicon.dmg');
});

test('falls back to the versioned disk image on a release without the alias', () => {
  const older = { ...macRelease, assets: [macRelease.assets[0]] };
  const asset = findInstaller(older, { platform: 'macos', architecture: 'arm64' });
  assert.equal(asset?.name, 'hypergate-1.9.0-macos-arm64.dmg');
});

test('offers nothing to an Intel Mac, which cannot run the Apple silicon build', () => {
  assert.equal(installerUrlFor({ platform: 'macos', architecture: 'x64' }), null);
  assert.equal(installCommandFor({ platform: 'macos', architecture: 'x64' }), null);
  assert.equal(findInstaller(macRelease, { platform: 'macos', architecture: 'x64' }), undefined);
});

test('does not offer a terminal command on unsupported devices', () => {
  assert.equal(installCommandFor({ platform: 'mobile', architecture: 'arm64' }), null);
  assert.equal(installCommandFor({ platform: 'unknown', architecture: 'x64' }), null);
});

const release = (tag: string, names: string[]): GithubRelease => ({
  tag_name: tag,
  name: null,
  body: null,
  html_url: `https://github.com/nekko-labs/hypergate/releases/tag/${tag}`,
  published_at: '2026-12-07T18:51:18Z',
  draft: false,
  prerelease: false,
  assets: names.map((name) => ({ name, browser_download_url: `https://example.test/${name}`, size: 1 })),
});

test('reads the version from the site cache, not the rate-limited GitHub API', async () => {
  const asked: string[] = [];
  const get = (async (url: string) => {
    asked.push(url);
    return Response.json(release('v1.38.9', ['hypergate-windows-x64-setup.exe']));
  }) as unknown as typeof fetch;
  assert.equal((await fetchLatestRelease(get)).tag_name, 'v1.38.9');
  assert.deepEqual(asked, ['/api/release']);
});

test('falls back to GitHub when the site cache is missing or not a release', async () => {
  for (const cache of [
    new Response('<!doctype html>', { status: 200 }), // a static preview serving index.html
    new Response('{}', { status: 502 }),
  ]) {
    const asked: string[] = [];
    const get = (async (url: string) => {
      asked.push(url);
      return url === '/api/release' ? cache : Response.json(release('v1.38.8', []));
    }) as unknown as typeof fetch;
    assert.equal((await fetchLatestRelease(get)).tag_name, 'v1.38.8');
    assert.equal(asked.length, 2);
    assert.match(asked[1], /api\.github\.com\/repos\/nekko-labs\/hypergate\/releases\/latest$/);
  }
});

test('the menu offers every build by its stable alias before the release loads', () => {
  assert.equal(DOWNLOAD_OPTIONS.length, 9);
  for (const option of DOWNLOAD_OPTIONS) {
    assert.equal(
      optionUrl(option),
      `https://github.com/nekko-labs/hypergate/releases/latest/download/${option.asset}`,
    );
  }
});

test('the menu drops a build the release did not publish', () => {
  const published = release('v1.38.9', ['hypergate-windows-x64-setup.exe']);
  const [winX64, winArm] = DOWNLOAD_OPTIONS;
  assert.equal(optionUrl(winX64, published), 'https://example.test/hypergate-windows-x64-setup.exe');
  assert.equal(optionUrl(winArm, published), null);
});

test('every alias the menu offers is in a real release', () => {
  // The asset list of v1.38.9, as published.
  const published = [
    'hypergate-linux-arm64.deb', 'hypergate-linux-arm64.rpm', 'hypergate-linux-arm64.tar.gz',
    'hypergate-linux-x64.deb', 'hypergate-linux-x64.rpm', 'hypergate-linux-x64.tar.gz',
    'hypergate-macos-apple-silicon.dmg', 'hypergate-windows-arm64-setup.exe', 'hypergate-windows-x64-setup.exe',
  ];
  for (const option of DOWNLOAD_OPTIONS) assert.ok(published.includes(option.asset), option.asset);
});

test('marks the build the primary button already offers', () => {
  assert.equal(currentOption({ platform: 'windows', architecture: 'arm64' })?.asset, 'hypergate-windows-arm64-setup.exe');
  assert.equal(currentOption({ platform: 'linux', architecture: 'x64' })?.asset, 'hypergate-linux-x64.deb');
  assert.equal(currentOption({ platform: 'macos', architecture: 'x64' }), undefined);
});
