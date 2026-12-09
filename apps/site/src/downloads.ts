export type ReleaseAsset = {
  name: string;
  browser_download_url: string;
  size: number;
};

export type GithubRelease = {
  tag_name: string;
  name: string | null;
  body: string | null;
  html_url: string;
  published_at: string;
  draft: boolean;
  prerelease: boolean;
  assets: ReleaseAsset[];
};

export type Platform = 'windows' | 'macos' | 'linux' | 'mobile' | 'unknown';
export type Architecture = 'x64' | 'arm64';
type LinuxFormat = 'deb' | 'rpm' | 'tar.gz';

export type Device = {
  platform: Platform;
  architecture: Architecture;
};

export type InstallCommand = {
  shell: string;
  command: string;
};

const API = 'https://api.github.com/repos/nekko-labs/hypergate/releases';
const LATEST_ASSET = 'https://github.com/nekko-labs/hypergate/releases/latest/download';
export const RELEASES_URL = 'https://github.com/nekko-labs/hypergate/releases/latest';
const SITE_RELEASE = '/api/release';

/** One build in the caret menu. `asset` is the stable name every release carries. */
export type DownloadOption = {
  platform: 'windows' | 'macos' | 'linux';
  architecture: Architecture;
  format: string;
  hint: string;
  asset: string;
};

const OS_LABEL: Record<DownloadOption['platform'], string> = { windows: 'Windows', macos: 'macOS', linux: 'Linux' };

/**
 * Every build the site offers, in menu order. Each `asset` is a stable alias
 * the release workflow uploads alongside the versioned files, so
 * /releases/latest/download/<asset> works without asking the API anything.
 */
export const DOWNLOAD_OPTIONS: DownloadOption[] = [
  { platform: 'windows', architecture: 'x64', format: '.exe', hint: 'x64 installer', asset: 'hypergate-windows-x64-setup.exe' },
  { platform: 'windows', architecture: 'arm64', format: '.exe', hint: 'ARM64 installer', asset: 'hypergate-windows-arm64-setup.exe' },
  { platform: 'macos', architecture: 'arm64', format: '.dmg', hint: 'Apple silicon', asset: 'hypergate-macos-apple-silicon.dmg' },
  { platform: 'linux', architecture: 'x64', format: '.deb', hint: 'x64 · Debian, Ubuntu', asset: 'hypergate-linux-x64.deb' },
  { platform: 'linux', architecture: 'x64', format: '.rpm', hint: 'x64 · Fedora, RHEL', asset: 'hypergate-linux-x64.rpm' },
  { platform: 'linux', architecture: 'x64', format: '.tar.gz', hint: 'x64 · other distros', asset: 'hypergate-linux-x64.tar.gz' },
  { platform: 'linux', architecture: 'arm64', format: '.deb', hint: 'ARM64 · Debian, Ubuntu', asset: 'hypergate-linux-arm64.deb' },
  { platform: 'linux', architecture: 'arm64', format: '.rpm', hint: 'ARM64 · Fedora, RHEL', asset: 'hypergate-linux-arm64.rpm' },
  { platform: 'linux', architecture: 'arm64', format: '.tar.gz', hint: 'ARM64 · other distros', asset: 'hypergate-linux-arm64.tar.gz' },
];

/** Where an option downloads from: the release's own asset when we have it, else the latest alias. */
export function optionUrl(option: DownloadOption, release?: GithubRelease): string | null {
  if (!release) return `${LATEST_ASSET}/${option.asset}`;
  return release.assets.find((asset) => asset.name === option.asset)?.browser_download_url ?? null;
}

/** The option the primary button already offers on this device, if any. */
export function currentOption(device: Device): DownloadOption | undefined {
  const url = installerUrlFor(device);
  return url ? DOWNLOAD_OPTIONS.find((option) => url.endsWith(`/${option.asset}`)) : undefined;
}

/** Fill a caret menu: builds grouped by OS, then every release on GitHub. */
export function renderDownloadMenu(menu: HTMLElement, device: Device, release?: GithubRelease): void {
  const current = currentOption(device);
  const nodes: HTMLElement[] = [];
  for (const platform of ['windows', 'macos', 'linux'] as const) {
    const rows = DOWNLOAD_OPTIONS.filter((option) => option.platform === platform)
      .map((option) => ({ option, url: optionUrl(option, release) }))
      .filter((row): row is { option: DownloadOption; url: string } => !!row.url);
    if (!rows.length) continue;
    const head = document.createElement('p');
    head.className = 'download-group';
    head.textContent = OS_LABEL[platform];
    nodes.push(head);
    for (const { option, url } of rows) {
      const link = document.createElement('a');
      link.href = url;
      link.setAttribute('role', 'menuitem');
      link.dataset.downloadOption = option.asset;
      if (option === current) link.setAttribute('aria-current', 'true');
      const format = document.createElement('span');
      format.textContent = option.format;
      const hint = document.createElement('small');
      hint.textContent = option.hint;
      link.append(format, hint);
      nodes.push(link);
    }
  }
  const sep = document.createElement('hr');
  const all = document.createElement('a');
  all.href = release?.html_url ?? RELEASES_URL;
  all.setAttribute('role', 'menuitem');
  all.innerHTML = '<span>All downloads</span><small>GitHub Releases</small>';
  const notes = document.createElement('a');
  notes.href = '/release-notes.html';
  notes.setAttribute('role', 'menuitem');
  notes.innerHTML = '<span>Release notes</span><small>What changed</small>';
  menu.replaceChildren(...nodes, sep, all, notes);
}

/** The box a menu must fit in: the viewport, cut by any ancestor that clips (the hero does). */
function roomFor(picker: HTMLElement): { top: number; bottom: number } {
  let top = document.querySelector('.nav')?.getBoundingClientRect().bottom ?? 0;
  let bottom = window.innerHeight;
  for (let el = picker.parentElement; el && el !== document.body; el = el.parentElement) {
    if (getComputedStyle(el).overflowY === 'visible') continue;
    const box = el.getBoundingClientRect();
    top = Math.max(top, box.top);
    bottom = Math.min(bottom, box.bottom);
  }
  return { top, bottom };
}

/** Open the menu toward the side with more room, and cap it to that room so it scrolls instead of being cut off. */
function placeMenu(picker: HTMLElement): void {
  const menu = picker.querySelector<HTMLElement>('[data-download-menu]');
  if (!menu) return;
  menu.style.maxHeight = '';
  const gap = 12;
  const button = picker.getBoundingClientRect();
  const room = roomFor(picker);
  const below = room.bottom - button.bottom - gap * 2;
  const above = button.top - room.top - gap * 2;
  const up = menu.scrollHeight > below && above > below;
  menu.classList.toggle('download-menu-up', up);
  menu.style.maxHeight = `${Math.max(160, Math.min(560, up ? above : below))}px`;
}

/** Caret menus close on Escape, on a click outside, and when another one opens. */
function wirePickers(): void {
  const pickers = [...document.querySelectorAll<HTMLDetailsElement>('[data-download-picker]')];
  for (const picker of pickers) {
    picker.addEventListener('toggle', () => {
      if (!picker.open) return;
      for (const other of pickers) if (other !== picker) other.open = false;
      placeMenu(picker);
    });
  }
  window.addEventListener('resize', () => {
    for (const picker of pickers) if (picker.open) placeMenu(picker);
  });
  document.addEventListener('click', (event) => {
    for (const picker of pickers) {
      if (picker.open && !(event.target instanceof Node && picker.contains(event.target))) picker.open = false;
    }
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    for (const picker of pickers) {
      if (!picker.open) continue;
      picker.open = false;
      picker.querySelector('summary')?.focus();
    }
  });
}

function hydratePickers(device: Device, release?: GithubRelease): void {
  for (const picker of document.querySelectorAll<HTMLDetailsElement>('[data-download-picker]')) {
    const menu = picker.querySelector<HTMLElement>('[data-download-menu]');
    if (!menu) continue;
    renderDownloadMenu(menu, device, release);
    picker.hidden = false;
  }
}

function normalizeArchitecture(value: string): Architecture {
  return /arm|aarch64/i.test(value) ? 'arm64' : 'x64';
}

function isMobileBrowser(): boolean {
  const uaData = (navigator as Navigator & { userAgentData?: { mobile: boolean } }).userAgentData;
  return !!uaData?.mobile || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
}

export async function detectDevice(): Promise<Device> {
  const ua = navigator.userAgent;
  const uaData = (navigator as Navigator & {
    userAgentData?: {
      mobile: boolean;
      platform: string;
      getHighEntropyValues?: (hints: string[]) => Promise<{ architecture?: string }>;
    };
  }).userAgentData;

  if (isMobileBrowser()) return { platform: 'mobile', architecture: 'arm64' };

  const platformText = `${uaData?.platform ?? ''} ${navigator.platform} ${ua}`;
  const platform: Platform = /Windows/i.test(platformText)
    ? 'windows'
    : /Mac/i.test(platformText)
      ? 'macos'
      : /Linux|X11/i.test(platformText)
        ? 'linux'
        : 'unknown';

  let architecture = normalizeArchitecture(ua);
  if (uaData?.getHighEntropyValues) {
    try {
      const values = await uaData.getHighEntropyValues(['architecture']);
      if (values.architecture) architecture = normalizeArchitecture(values.architecture);
    } catch {
      architecture = normalizeArchitecture(ua);
    }
  } else if (platform === 'macos') {
    architecture = 'arm64';
  }

  return { platform, architecture };
}

async function fetchJson<T>(url: string): Promise<T> {
  const response = await fetch(url, { headers: { Accept: 'application/vnd.github+json' } });
  if (!response.ok) throw new Error(`GitHub returned ${response.status}`);
  return response.json() as Promise<T>;
}

/**
 * The latest release, from the site's own cached copy first.
 *
 * Asking api.github.com from the browser is unauthenticated, so GitHub allows
 * 60 calls an hour per visitor IP and then answers 403. Offices, VPNs and
 * anyone who opened the site a few times hit that, and the button lost its
 * version. `/api/release` is served from the CDN cache, so a visitor never
 * spends GitHub's budget; the direct call is only the fallback (local preview,
 * or the function being down).
 */
export async function fetchLatestRelease(get: typeof fetch = fetch): Promise<GithubRelease> {
  try {
    const response = await get(SITE_RELEASE, { headers: { Accept: 'application/json' } });
    if (response.ok) {
      const release = (await response.json()) as GithubRelease;
      if (typeof release?.tag_name === 'string' && Array.isArray(release.assets)) return release;
    }
  } catch {
    // fall through to GitHub
  }
  const response = await get(`${API}/latest`, { headers: { Accept: 'application/vnd.github+json' } });
  if (!response.ok) throw new Error(`GitHub returned ${response.status}`);
  return response.json() as Promise<GithubRelease>;
}

export async function fetchReleases(): Promise<GithubRelease[]> {
  const releases = await fetchJson<GithubRelease[]>(`${API}?per_page=30`);
  return releases.filter((release) => !release.draft);
}

function architectureTerms(architecture: Architecture): string[] {
  return architecture === 'arm64' ? ['arm64', 'aarch64'] : ['x64', 'amd64', 'x86_64'];
}

export function findInstaller(
  release: GithubRelease,
  device: Device,
  linuxFormat: LinuxFormat = 'deb',
): ReleaseAsset | undefined {
  if (device.platform === 'macos') {
    // The stable alias is the asset that says Apple silicon, so it is the name
    // a visitor sees in their downloads folder; the versioned disk image (still
    // arm64, because the in-app updater asks for that exact file) is the
    // fallback for releases published before the alias existed.
    if (device.architecture !== 'arm64') return undefined;
    return release.assets.find((asset) => asset.name === 'hypergate-macos-apple-silicon.dmg')
      ?? release.assets.find((asset) => asset.name.toLowerCase().endsWith('-macos-arm64.dmg'));
  }
  const terms = architectureTerms(device.architecture);
  return release.assets.find((asset) => {
    const name = asset.name.toLowerCase();
    if (!terms.some((term) => name.includes(term))) return false;
    if (device.platform === 'windows') return name.endsWith('-setup.exe');
    if (device.platform === 'linux') return linuxFormat === 'tar.gz' ? name.endsWith('.tar.gz') : name.endsWith(`.${linuxFormat}`);
    return false;
  });
}

function platformName(platform: Platform): string {
  if (platform === 'windows') return 'Windows';
  if (platform === 'macos') return 'macOS';
  if (platform === 'linux') return 'Linux';
  return 'your computer';
}

/**
 * Hypergate on macOS is Apple silicon only, and an Intel Mac cannot run the
 * arm64 build at all (Rosetta translates the other way), so those visitors are
 * told that rather than handed a disk image that will not open.
 */
function unsupportedMac(device: Device): boolean {
  return device.platform === 'macos' && device.architecture !== 'arm64';
}

export function installerUrlFor(device: Device): string | null {
  const arch = device.architecture;
  if (unsupportedMac(device)) return null;
  if (device.platform === 'windows') return `${LATEST_ASSET}/hypergate-windows-${arch}-setup.exe`;
  if (device.platform === 'macos') return `${LATEST_ASSET}/hypergate-macos-apple-silicon.dmg`;
  if (device.platform === 'linux') return `${LATEST_ASSET}/hypergate-linux-${arch}.deb`;
  return null;
}

export function installCommandFor(device: Device): InstallCommand | null {
  const arch = device.architecture;
  if (unsupportedMac(device)) return null;
  if (device.platform === 'windows') {
    const asset = `${LATEST_ASSET}/hypergate-windows-${arch}-setup.exe`;
    return {
      shell: 'PowerShell',
      command: `$i="$env:TEMP\\hypergate-setup.exe"; irm "${asset}" -OutFile $i; Start-Process $i -ArgumentList "/S" -Wait; & "$env:LOCALAPPDATA\\Programs\\Hypergate\\hypergate.exe" app`,
    };
  }
  if (device.platform === 'macos') {
    const asset = `${LATEST_ASSET}/hypergate-macos-apple-silicon.dmg`;
    return {
      shell: 'Terminal',
      command: `curl -fsSL "${asset}" -o /tmp/hypergate.dmg && open /tmp/hypergate.dmg`,
    };
  }
  if (device.platform === 'linux') {
    const asset = `${LATEST_ASSET}/hypergate-linux-${arch}.deb`;
    return {
      shell: 'Bash · Debian / Ubuntu',
      command: `curl -fsSL "${asset}" -o /tmp/hypergate.deb && sudo apt-get install -y /tmp/hypergate.deb && hypergate app`,
    };
  }
  return null;
}

function hydrateInstallCommand(device: Device, onCommandCopied?: () => void): void {
  const install = installCommandFor(device);
  for (const block of document.querySelectorAll<HTMLElement>('[data-install-command]')) {
    if (!install) {
      block.hidden = true;
      continue;
    }
    const shell = block.querySelector<HTMLElement>('[data-install-shell]');
    const command = block.querySelector<HTMLElement>('[data-install-command-text]');
    const copy = block.querySelector<HTMLButtonElement>('[data-copy-install]');
    if (shell) shell.textContent = install.shell;
    if (command) command.textContent = install.command;
    if (copy) {
      copy.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(install.command);
        } catch {
          copy.textContent = 'Copy failed';
          setTimeout(() => { copy.textContent = 'Copy'; }, 1200);
          return;
        }
        onCommandCopied?.();
        copy.textContent = 'Copied';
        setTimeout(() => { copy.textContent = 'Copy'; }, 1200);
      });
    }
  }
}

/** The label on the primary button, once we know what this device can run. */
function downloadLabel(device: Device, hasDownload: boolean): string {
  if (unsupportedMac(device)) return 'Needs an Apple silicon Mac';
  if (!hasDownload) return 'View latest downloads';
  // "Apple silicon" is said out loud, because a Mac owner knows that phrase from
  // their own About This Mac window and may not know it means arm64.
  if (device.platform === 'macos') return 'Download for Mac (Apple silicon)';
  return `Download for ${platformName(device.platform)}`;
}

export async function hydrateDownloadCtas(onCommandCopied?: () => void): Promise<void> {
  const groups = [...document.querySelectorAll<HTMLElement>('[data-download-group]')];
  if (!groups.length) return;
  if (isMobileBrowser()) document.documentElement.dataset.downloadPlatform = 'mobile';

  const device = await detectDevice();
  hydrateInstallCommand(device, onCommandCopied);
  if (device.platform === 'mobile') {
    for (const group of groups) group.hidden = true;
    return;
  }

  const fallbackUrl = installerUrlFor(device);
  wirePickers();
  hydratePickers(device);
  for (const group of groups) {
    const link = group.querySelector<HTMLAnchorElement>('[data-download-primary]');
    const label = group.querySelector<HTMLElement>('[data-download-label]');
    if (link) link.href = fallbackUrl ?? RELEASES_URL;
    if (label) label.textContent = downloadLabel(device, !!fallbackUrl);
  }

  try {
    const release = await fetchLatestRelease();
    const asset = findInstaller(release, device);
    for (const group of groups) {
      const link = group.querySelector<HTMLAnchorElement>('[data-download-primary]');
      const label = group.querySelector<HTMLElement>('[data-download-label]');
      const version = group.querySelector<HTMLElement>('[data-download-version]');
      if (link) link.href = asset?.browser_download_url ?? fallbackUrl ?? release.html_url;
      if (label) label.textContent = downloadLabel(device, !!(asset || fallbackUrl));
      // A version number beside "Needs an Apple silicon Mac" would read as an
      // offer, so the chip stays empty when there is nothing to download.
      if (version) version.textContent = unsupportedMac(device) ? '' : release.tag_name;
    }
    hydratePickers(device, release);
  } catch {
    for (const group of groups) {
      const link = group.querySelector<HTMLAnchorElement>('[data-download-primary]');
      const label = group.querySelector<HTMLElement>('[data-download-label]');
      const version = group.querySelector<HTMLElement>('[data-download-version]');
      if (!fallbackUrl && link) link.href = RELEASES_URL;
      if (!fallbackUrl && label) label.textContent = downloadLabel(device, false);
      if (version) version.textContent = '';
    }
  }
}
