/**
 * Tool update awareness: detecting whether installed CLIs and configured MCP
 * servers have newer stable versions available.
 *
 * All lookup logic is pure (injectable fetcher), so the daemon wires in real
 * fetch and tests use a stub. Version comparison reuses the same comparator as
 * Hypergate's own self-updater.
 *
 * Sources used, by tool type:
 * - CLIs with a known npm package: npm registry `dist-tags.latest`.
 * - CLIs with a known GitHub release repo: GitHub releases API `/releases/latest`.
 * - MCP servers configured as `npx -y @pkg@version ...`: npm registry.
 * - MCP servers configured as `uvx pkg==version`: PyPI JSON API.
 * - Everything else (node, python, docker, git, unpinned servers): skipped.
 *
 * Network calls are batched at most `CONCURRENCY` at a time and each has a
 * per-request timeout. The caller (the daemon) throttles the whole check to
 * at most once per day per item.
 */

import { compareVersions, latestFromNpm, latestFromGithub } from './update.js';

/** Bounded concurrency for update lookups. */
const CONCURRENCY = 4;
const REQUEST_TIMEOUT_MS = 8_000;

// ── CLI update sources ────────────────────────────────────────────────────────

type NpmSource = { kind: 'npm'; package: string };
type GithubSource = { kind: 'github'; repo: string };
type NoSource = { kind: 'none' };
export type CliUpdateSource = NpmSource | GithubSource | NoSource;

/**
 * Which external source carries version info for each curated CLI id.
 *
 * npm: use the registry `dist-tags.latest`.
 * github: use the latest non-draft, non-prerelease release tag.
 * Absent: no reliable public source; skip this CLI.
 */
const CLI_SOURCES: Record<string, NpmSource | GithubSource> = {
  'playwright-cli': { kind: 'npm', package: '@playwright/cli' },
  claude: { kind: 'npm', package: '@anthropic-ai/claude-code' },
  'nekko-agent': { kind: 'npm', package: 'nekko-agent' },
  wrangler: { kind: 'npm', package: 'wrangler' },
  vercel: { kind: 'npm', package: 'vercel' },
  gh: { kind: 'github', repo: 'cli/cli' },
  flyctl: { kind: 'github', repo: 'superfly/flyctl' },
  deno: { kind: 'github', repo: 'denoland/deno' },
  bun: { kind: 'github', repo: 'oven-sh/bun' },
  uv: { kind: 'github', repo: 'astral-sh/uv' },
  supabase: { kind: 'github', repo: 'supabase/cli' },
};

/** Which source to use for a given curated CLI id, or `none` to skip. */
export function cliUpdateSource(id: string): CliUpdateSource {
  return CLI_SOURCES[id] ?? { kind: 'none' };
}

// ── Server package extraction ─────────────────────────────────────────────────

/** An npm package with an optional pinned version, extracted from a server's command. */
export interface NpmPackageSpec {
  package: string;
  /** The version pinned in the config (without `@`), or undefined if `@latest` / unpinned. */
  pinnedVersion?: string;
}

/**
 * Extract an npm package spec from an `npx`/`bunx` process server's args.
 *
 * Matches the patterns the catalog and registry resolver produce:
 *   `npx -y @scope/name@1.2.3 ...`   -> { package: '@scope/name', pinnedVersion: '1.2.3' }
 *   `npx -y @scope/name@latest ...`  -> { package: '@scope/name', pinnedVersion: undefined }
 *   `npx -y name@1.2.3 ...`         -> { package: 'name', pinnedVersion: '1.2.3' }
 *
 * Returns undefined for anything that does not match, including commands that are
 * not `npx`/`bunx` or that have no package argument we recognise.
 */
export function extractNpmPackage(command: string, args: string[]): NpmPackageSpec | undefined {
  const cmd = command.trim().toLowerCase();
  if (cmd !== 'npx' && cmd !== 'bunx') return undefined;
  // Find the first arg that looks like a package spec (not a flag like -y, --yes).
  const spec = args.find((a) => a && !a.startsWith('-'));
  if (!spec) return undefined;
  // Strip a leading `--` passed as the separator before the package name.
  const clean = spec.startsWith('--') ? undefined : spec;
  if (!clean) return undefined;
  // Split on the last `@` that is not the leading `@` of a scoped package.
  const at = clean.lastIndexOf('@');
  const isScoped = clean.startsWith('@');
  if (at <= (isScoped ? 0 : -1)) {
    // No version suffix: `@scope/name` or `name`.
    return { package: clean };
  }
  const pkg = clean.slice(0, at);
  const ver = clean.slice(at + 1);
  if (!pkg) return undefined;
  // `@latest` / `@*` / `@^x` count as unpinned.
  const pinned = /^\d/.test(ver) ? ver : undefined;
  return { package: pkg, pinnedVersion: pinned };
}

/** An PyPI package with an optional pinned version, from a `uvx`/`pipx run` server. */
export interface PypiPackageSpec {
  package: string;
  pinnedVersion?: string;
}

/**
 * Extract a PyPI package from a `uvx` or `pipx run` server's command + args.
 *
 * Patterns:
 *   command='uvx', args=['package==1.2.3', ...]  -> { package: 'package', pinnedVersion: '1.2.3' }
 *   command='uvx', args=['package', ...]         -> { package: 'package' }
 */
export function extractPypiPackage(command: string, args: string[]): PypiPackageSpec | undefined {
  const cmd = command.trim().toLowerCase();
  if (cmd !== 'uvx' && !(cmd === 'pipx' && args[0] === 'run')) return undefined;
  const offset = cmd === 'pipx' ? 1 : 0;
  const spec = args[offset];
  if (!spec || spec.startsWith('-')) return undefined;
  const eq = spec.indexOf('==');
  if (eq !== -1) {
    return { package: spec.slice(0, eq), pinnedVersion: spec.slice(eq + 2) };
  }
  return { package: spec };
}

/**
 * The server's args with its pinned package moved to `version`, or undefined when
 * the command is not a pinned `npx`/`bunx` or `uvx`/`pipx run` package (nothing
 * to move). Only the package argument changes; every other arg stays as it was.
 */
export function repinServerArgs(command: string, args: string[], version: string): string[] | undefined {
  const npm = extractNpmPackage(command, args);
  if (npm?.pinnedVersion) {
    const at = args.findIndex((a) => a && !a.startsWith('-'));
    return args.map((a, i) => (i === at ? `${npm.package}@${version}` : a));
  }
  const pypi = extractPypiPackage(command, args);
  if (pypi?.pinnedVersion) {
    const at = command.trim().toLowerCase() === 'pipx' ? 1 : 0;
    return args.map((a, i) => (i === at ? `${pypi.package}==${version}` : a));
  }
  return undefined;
}

// ── Registry fetchers ─────────────────────────────────────────────────────────

type FetchFn = typeof fetch;

/**
 * Fetch JSON from a URL.
 *
 * Network failures (the fetch itself rejecting) propagate to the caller so
 * they can be recorded in the result's `error` field. HTTP non-200 responses
 * and JSON parse errors return undefined silently.
 */
async function fetchJson(url: string, signal: AbortSignal, fetchImpl: FetchFn): Promise<unknown> {
  const res = await fetchImpl(url, { signal, headers: { 'User-Agent': 'hypergate', Accept: 'application/json' } });
  if (!res.ok) return undefined;
  try {
    return await res.json();
  } catch {
    return undefined;
  }
}

/** Latest stable version from the npm registry for a package. Never returns a prerelease. */
export async function latestNpmVersion(
  pkg: string,
  signal: AbortSignal,
  fetchImpl: FetchFn = fetch,
): Promise<string | undefined> {
  // The dist-tags.latest endpoint is small and fast.
  const url = `https://registry.npmjs.org/${encodeURIComponent(pkg).replace('%40', '@').replace('%2F', '/')}`;
  const doc = await fetchJson(url, signal, fetchImpl);
  return latestFromNpm(doc);
}

/** Latest stable version from GitHub releases. Never returns a prerelease or draft. */
export async function latestGithubVersion(
  repo: string,
  signal: AbortSignal,
  fetchImpl: FetchFn = fetch,
): Promise<string | undefined> {
  const url = `https://api.github.com/repos/${repo}/releases/latest`;
  const doc = await fetchJson(url, signal, fetchImpl);
  return latestFromGithub(doc);
}

/** Latest stable version from the PyPI JSON API. */
export async function latestPypiVersion(
  pkg: string,
  signal: AbortSignal,
  fetchImpl: FetchFn = fetch,
): Promise<string | undefined> {
  const url = `https://pypi.org/pypi/${encodeURIComponent(pkg)}/json`;
  const doc = await fetchJson(url, signal, fetchImpl);
  if (!doc || typeof doc !== 'object') return undefined;
  const info = (doc as { info?: { version?: unknown } }).info;
  const v = info?.version;
  return typeof v === 'string' && v ? v : undefined;
}

// ── Batch checker ─────────────────────────────────────────────────────────────

export interface ToolUpdateResult {
  /** The latest stable version available, when found. */
  latestVersion?: string;
  /** True only when latest is strictly newer than the installed/pinned version. */
  updateAvailable: boolean;
  /** The version this result was compared against (installed CLI version or pinned server version). */
  currentVersion?: string;
  /** An error message when the lookup failed. */
  error?: string;
}

/** One item to check: a CLI or a server. */
export interface ToolUpdateCheckInput {
  /** Stable key: `cli:<id>` or `server:<id>`. */
  key: string;
  /** The version currently installed or pinned. Undefined = no comparison possible. */
  currentVersion?: string;
  source:
    | { kind: 'npm'; package: string }
    | { kind: 'github'; repo: string }
    | { kind: 'pypi'; package: string };
}

/**
 * Run update checks for a batch of items, respecting `CONCURRENCY`.
 *
 * Returns a map keyed by `ToolUpdateCheckInput.key`.
 */
export async function checkToolUpdates(
  items: ToolUpdateCheckInput[],
  opts: { fetchImpl?: FetchFn; timeoutMs?: number } = {},
): Promise<Map<string, ToolUpdateResult>> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? REQUEST_TIMEOUT_MS;
  const results = new Map<string, ToolUpdateResult>();

  // Process in batches of CONCURRENCY.
  for (let i = 0; i < items.length; i += CONCURRENCY) {
    const batch = items.slice(i, i + CONCURRENCY);
    const settled = await Promise.allSettled(
      batch.map(async (item): Promise<[string, ToolUpdateResult]> => {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), timeoutMs);
        try {
          let latest: string | undefined;
          if (item.source.kind === 'npm') {
            latest = await latestNpmVersion(item.source.package, ctrl.signal, fetchImpl);
          } else if (item.source.kind === 'github') {
            latest = await latestGithubVersion(item.source.repo, ctrl.signal, fetchImpl);
          } else {
            latest = await latestPypiVersion(item.source.package, ctrl.signal, fetchImpl);
          }
          const updateAvailable =
            !!latest && !!item.currentVersion && compareVersions(latest, item.currentVersion) > 0;
          return [item.key, { latestVersion: latest, updateAvailable, currentVersion: item.currentVersion }];
        } catch (e) {
          return [
            item.key,
            {
              updateAvailable: false,
              currentVersion: item.currentVersion,
              error: e instanceof Error ? e.message : 'lookup failed',
            },
          ];
        } finally {
          clearTimeout(timer);
        }
      }),
    );
    for (const s of settled) {
      if (s.status === 'fulfilled') {
        const [key, result] = s.value;
        results.set(key, result);
      }
    }
  }
  return results;
}

/**
 * Build the list of items to check for a set of installed CLIs.
 *
 * Only CLIs that are both installed (found on PATH) and have a known source are
 * included; uninstalled CLIs are silently skipped because there is nothing to
 * compare a latest version against.
 */
export function cliCheckInputs(
  clis: Array<{ id: string; found: boolean; version?: string }>,
): ToolUpdateCheckInput[] {
  const out: ToolUpdateCheckInput[] = [];
  for (const cli of clis) {
    if (!cli.found) continue;
    const source = cliUpdateSource(cli.id);
    if (source.kind === 'none') continue;
    out.push({ key: `cli:${cli.id}`, currentVersion: cli.version, source });
  }
  return out;
}

/**
 * Build the list of items to check for a set of configured MCP servers.
 *
 * Only process servers with a pinned (non-latest) version are included; remote
 * and Docker servers, and servers configured with `@latest` or no version, are
 * skipped.
 */
export function serverCheckInputs(
  servers: Array<{ id: string; runtime: string; command?: string; args?: string[] }>,
): ToolUpdateCheckInput[] {
  const out: ToolUpdateCheckInput[] = [];
  for (const srv of servers) {
    if (srv.runtime !== 'process') continue;
    const command = srv.command ?? '';
    const args = srv.args ?? [];
    // Try npm first (npx / bunx).
    const npm = extractNpmPackage(command, args);
    if (npm) {
      if (!npm.pinnedVersion) continue; // @latest or unpinned: nothing to compare
      out.push({ key: `server:${srv.id}`, currentVersion: npm.pinnedVersion, source: { kind: 'npm', package: npm.package } });
      continue;
    }
    // Try PyPI (uvx / pipx).
    const pypi = extractPypiPackage(command, args);
    if (pypi?.pinnedVersion) {
      out.push({ key: `server:${srv.id}`, currentVersion: pypi.pinnedVersion, source: { kind: 'pypi', package: pypi.package } });
    }
  }
  return out;
}

/** A cached check result, as `~/.hypergate/tool-updates.json` keeps it. */
export interface CachedToolUpdate {
  latestVersion?: string;
  currentVersion?: string;
  updateAvailable: boolean;
  checkedAt: string;
  error?: string;
}

/**
 * The cache as it applies now: each item is compared again with the version
 * installed or pinned at this moment (`inputs`, from the live CLI scan and
 * server config), so a tool updated since the last check stops showing an
 * update, and an item that is no longer installed or configured is left out.
 * The latest version itself still comes from the last check: nothing here
 * touches the network.
 */
export function currentToolUpdates(
  items: Record<string, CachedToolUpdate>,
  inputs: Array<Pick<ToolUpdateCheckInput, 'key' | 'currentVersion'>>,
): Record<string, CachedToolUpdate> {
  const out: Record<string, CachedToolUpdate> = {};
  for (const input of inputs) {
    const item = items[input.key];
    if (!item) continue;
    const current = input.currentVersion ?? item.currentVersion;
    const updateAvailable =
      item.latestVersion && current ? compareVersions(item.latestVersion, current) > 0 : item.updateAvailable;
    out[input.key] = { ...item, currentVersion: current, updateAvailable };
  }
  return out;
}
