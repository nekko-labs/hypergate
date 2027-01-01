import { UPDATE_CHECK_INTERVAL_MS, TOOL_UPDATE_CHECK_INTERVAL_MS } from '@hypergate/shared';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFileSync, writeFileSync, mkdirSync, existsSync, statSync, renameSync, rmSync } from 'node:fs';
import { join, extname, dirname, resolve, delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir, networkInterfaces } from 'node:os';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { projectSetup } from './cloud-setup.ts';
import { catalogFromEnv } from './catalog.ts';
import { Approvals, commandConsent } from './approvals.ts';
import { hostOf, knownAppForServer, type OpenManagerResponse, type SignInProgress } from '@hypergate/shared';
import { APP_RULES, changeRule, appIdForServer, ruleOf, toolRuleKind, type SetAppRuleRequest } from '@hypergate/shared';
import type { GatewayRules } from '@hypergate/core';
import { directoryTool, searchConnectors, toolAllowed, NS } from '@hypergate/core';
import { isSetup, fields } from '@hypergate/shared';
import { resolveUserPath } from './login-path.ts';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { auth, discoverOAuthServerInfo, startAuthorization } from '@modelcontextprotocol/sdk/client/auth.js';
import { mintAccessToken, AccessTokenCache } from './signin-token.ts';
import {
  Supervisor,
  createGateway,
  createProxy,
  agentNameFromKey,
  agentSlug,
  matchAgents,
  registryEntry,
  searchRegistry,
  resolveServer,
  planSetup,
  serverConfigFromEntry,
  KNOWN_CLIS,
  adviceForCli,
  adviceForServer,
  cliCatalogEntry,
  knownCli,
  matchesCli,
  searchCliCatalog,
  CLI_MANAGERS,
  chooseInstall,
  enrichCliInstalls,
  orderInstalls,
  parseCuratedScript,
  parseCuratedCommand,
  CONNECT_TARGETS,
  ENTRY_NAME,
  agentConnectTarget,
  configPathFor,
  connectArgv,
  migrateLegacyAgentNames,
  connectTarget,
  defaultShellFor,
  formatCommand,
  shellsFor,
  HypergateOAuthProvider,
  refusalForMissing,
  signInFor,
  REGISTRY,
  oauthProviderFor,
  scopeForPermissions,
  permissionsInScope,
  HYPERGATE_OAUTH_IDENTITY,
  HYPERGATE_CLIENT_METADATA_URL,
  setServerAllowed,
  BUILTIN_NS,
  CREDENTIAL_GUIDES,
  credentialEnv,
  isCredentialAllowed,
  isValidEnvVar,
  setCredentialAllowed,
  collisionMessage,
  envCollisions,
  inProfile,
  matchProfile,
  normaliseProfileName,
  setProfileRule,
  type GatewayBuiltinTool,
  createSecretGuard,
  computeInsights,
  updatePolicy,
  type SecretRef,
  assetsFromGithub,
  assetsFromNpm,
  detectInstallChannel,
  isNewerVersion,
  latestFromGithub,
  releaseNotesFromGithub,
  latestFromNpm,
  macosInstallerFromGithub,
  releaseUrlFor,
  shellPackageFor,
  updatePlan,
  windowsInstallerFromGithub,
  GITHUB_FEED_URL,
  NPM_FEED_URL,
  accountFromTokens,
  accountFromUserinfo,
  authorizationServersOf,
  decodeJwtClaims,
  userinfoEndpoint,
  type OAuthStore,
  type InstructionsHarness,
  gatewayIdentity,
  checkToolUpdates as runToolUpdateChecks,
  cliCheckInputs,
  serverCheckInputs,
  repinServerArgs,
  currentToolUpdates,
  NEW_KEY_FORMS,
  parseNewKeyAsk,
} from '@hypergate/core';
import { registryConnections } from '@hypergate/shared';
import { openStore } from './store.ts';
import { CredentialVault } from './vault.ts';
import { AgentInstructions } from './instructions.ts';
import { CredentialRequestStore } from './requests.ts';
import { NewKeyDesk } from './new-key-desk.ts';
import { ServerInstallRequestStore } from './server-requests.ts';
import { CliInstallRequestStore } from './cli-requests.ts';
import { refreshInstallPath } from './installed-path.ts';
import { CliJobRunner } from './cli-jobs.ts';
import { probeCliManager, resolveCliUpgrade } from './cli-upgrade.ts';
import { GithubLogin } from './github-login.ts';
import { LoginConfirmations, LoginRequestStore, LOGIN_SERVICES, loginService, existingLogin } from './login-requests.ts';
import {
  NpmLogin,
  isNpmProgram,
  npmSessionCommandAllowed,
  npmSessionUserconfig,
  npmSubcommand,
  revokeNpmSession,
  type NpmCommand,
} from './npm-login.ts';
import { raiseManager } from './raise.ts';
import { OpenTarget, SignIns } from './signins.ts';
import { createAmbientService } from './ambient-service.ts';
import { hostname, userInfo } from 'node:os';
import * as shell from './shell.ts';
import * as autostart from './autostart.ts';
import { Updater } from './updater.ts';
import { startBridge, bridgeEndpoint, type BridgeHandle } from './cloud-bridge.ts';
import { agentForApp, flushRevokes, refusedCall } from './remote-apps.ts';
import { isAllowedHost, isAllowedMutationRequest } from './security.ts';
import { presenceGate, programPathError, runReason } from './lockdown.ts';
import {
  checkLockdownRun,
  defaultProgramsFor,
  gatewayInstructions,
  guideForService,
  lockdownRunLine,
  loginWriterFor,
  loginWriterRefusal,
  normalisePrograms,
  programName,
} from '@hypergate/core';
import type {
  CredentialMeta,
  CredentialRefusal,
  ServerPermissionsInfo,
  InsightsResponse,
  SetAgentToolsRequest,
  TeamAddress,
  TeamInfo,
  TeamSettings,
  BridgeState,
  CloudBridgeInfo,
  CloudBridgeSettings,
  UsageEvent,
  LockdownStatus,
  SetCredentialProgramsRequest,
  ActiveProfile,
  ProfilesInfo,
  SetCredentialProfileRequest,
  SetProfileRuleRequest,
  SetLockdownRequest,
  SetLockdownResponse,
} from '@hypergate/shared';
import type { CuratedScript } from '@hypergate/core';
import type {
  ManagedServerConfig,
  GatewayInfo,
  AgentClient,
  AgentClientInfo,
  AnalyticsSnapshot,
  ServerStatus,
  DaemonSettings,
  SettingsInfo,
  UpdateSettingsRequest,
  RegistryEntry,
  PopularityMap,
  CliStatus,
  CliCatalogEntry,
  CliCheckResult,
  CliJobAction,
  CliManagerInfo,
  StartCliJobRequest,
  OAuthAppInfo,
  ConnectTargetStatus,
  ConnectTargetsInfo,
  AgentConnectInfo,
  ConnectResult,
  SetAgentServerRequest,
  AgentCredentialListing,
  CreateCredentialRequest,
  CredentialGuideInfo,
  CredentialInfo,
  CredentialRequestsResponse,
  DeleteCredentialResponse,
  ResolveCredentialRequestResponse,
  SaveNewKeyRequest,
  RevealCredentialResponse,
  ResolveCredentialsRequest,
  RollCredentialRequest,
  StartGithubLoginRequest,
  SetAgentCredentialRequest,
  ShutdownResponse,
  UpdateInfo,
  UpdateAsset,
  ApplyUpdateResponse,
  InstallChannel,
  ServerAccount,
  InstructionsStatusResponse,
  InstructionsWriteRequest,
  InstructionsWriteResponse,
  ToolUpdatesCache,
  ToolUpdatesInfo,
  FileLoginRequest,
  FileLoginResponse,
  LoginRequestsResponse,
  LoginService,
} from '@hypergate/shared';

/**
 * hypergated — the Hypergate daemon. Two modes:
 *   • default: one localhost port serving the management API, the web UI, and
 *     the streamable-HTTP MCP gateway at /mcp (bearer-token auth).
 *   • `--stdio`: connect the aggregating gateway to stdio so an agent harness
 *     (Claude Code, Cursor, Nekko Agent) can spawn `hypergated --stdio` as ONE
 *     MCP endpoint that fans out to all enabled servers.
 *
 * Local-first: binds to localhost. The daemon makes outbound calls only for
 * user-initiated actions — registry search, and connecting to the remote MCP
 * servers a user adds (plus their OAuth login/token exchange). OAuth tokens are
 * stored in the OS keychain (via the `hypergate` shell binary), falling back to
 * ~/.hypergate/oauth/ where no keychain exists. Nothing phones home on its own.
 *
 * Durable state (usage history, server logs) lives in SQLite at
 * ~/.hypergate/hypergate.db — see store.ts.
 */
const DATA_DIR = process.env.HYPERGATE_DIR ?? join(homedir(), '.hypergate');
// One-time migration from the pre-rename data dir (NekkoMCP → Hypergate, v0.7.0):
// adopt ~/.nekko-mcp wholesale so servers, tokens, analytics, and OAuth grants survive.
if (!process.env.HYPERGATE_DIR && !existsSync(DATA_DIR)) {
  const legacyDir = join(homedir(), '.nekko-mcp');
  if (existsSync(legacyDir)) {
    try {
      renameSync(legacyDir, DATA_DIR);
    } catch {
      /* cross-device or locked: fall through and start fresh */
    }
  }
}
const CONFIG_PATH = join(DATA_DIR, 'servers.json');
const TOKEN_PATH = join(DATA_DIR, 'gateway-token');
const ANALYTICS_PATH = join(DATA_DIR, 'analytics.json');
const CLIENTS_PATH = join(DATA_DIR, 'clients.json');
const SETTINGS_PATH = join(DATA_DIR, 'settings.json');
const POPULARITY_PATH = join(DATA_DIR, 'popularity.json');
/** The curated MCP catalog: Vaizer's list over the bundled snapshot, cached to catalog.json (see catalog.ts). */
const curatedCatalog = catalogFromEnv(DATA_DIR);
const UPDATE_PATH = join(DATA_DIR, 'update.json');
const TOOL_UPDATES_PATH = join(DATA_DIR, 'tool-updates.json');
const OAUTH_DIR = join(DATA_DIR, 'oauth');
const TOKEN_KEY = 'bearerToken';
// `HYPERGATE_PORT` first, because that's what the shell and CLI read: a user who
// sets only `PORT` still works, but one who sets only `HYPERGATE_PORT` would
// otherwise get a daemon on 7777 that the CLI then looks for somewhere else.
const PORT = Number(process.env.HYPERGATE_PORT ?? process.env.PORT ?? 7777);
const LISTEN_HOST = '127.0.0.1';
const CLOUD_API = process.env.HYPERGATE_CLOUD_API ?? 'https://nekko-agent-api.fly.dev';
const BRIDGE_URL = process.env.HYPERGATE_BRIDGE_URL ?? 'wss://mcp.hypergate.app/v1/hypergate/bridge';
const VERSION = '1.38.0';
/**
 * `--stdio` is a transient spawn by an agent harness, not the resident daemon.
 * It deliberately does NOT open the durable store: the rolled-up aggregates are
 * written as absolute values, so a short-lived process starting from an empty
 * in-memory state would stomp the resident daemon's counts with lower ones.
 * (Its calls therefore go unrecorded, exactly as before this store existed.)
 */
const STDIO_MODE = process.argv.includes('--stdio');
/** How long a fetched popularity snapshot stays fresh before we refetch (24h). */
const POPULARITY_TTL = 24 * 60 * 60 * 1000;
/** Where OAuth providers send the user back after the browser login. */
const OAUTH_REDIRECT = `http://localhost:${PORT}/oauth/callback`;

const loadConfig = (): ManagedServerConfig[] => {
  try {
    if (existsSync(CONFIG_PATH)) return JSON.parse(readFileSync(CONFIG_PATH, 'utf8')) as ManagedServerConfig[];
  } catch {
    /* fall through to empty */
  }
  return [];
};
const saveConfig = (servers: ManagedServerConfig[]): void => {
  mkdirSync(DATA_DIR, { recursive: true });
  writeFileSync(CONFIG_PATH, JSON.stringify(servers, null, 2));
};

/**
 * The durable store (SQLite/WAL). Undefined in `--stdio` mode (see STDIO_MODE)
 * and on a runtime without `node:sqlite`, in which case analytics fall back to
 * the legacy JSON snapshot below and stay in-memory-only.
 */
const store = STDIO_MODE ? undefined : openStore(DATA_DIR);

/** Legacy fallback: the pre-SQLite snapshot, used only when the store is unavailable. */
const loadLegacyAnalytics = (): AnalyticsSnapshot | undefined => {
  try {
    if (existsSync(ANALYTICS_PATH)) return JSON.parse(readFileSync(ANALYTICS_PATH, 'utf8')) as AnalyticsSnapshot;
  } catch {
    /* ignore a corrupt snapshot */
  }
  return undefined;
};

/** Connected agents: named gateway tokens each scoped to an allow-list of servers. */
const loadClients = (): AgentClient[] => {
  try {
    if (existsSync(CLIENTS_PATH)) {
      const arr = JSON.parse(readFileSync(CLIENTS_PATH, 'utf8')) as AgentClient[];
      if (Array.isArray(arr)) return arr;
    }
  } catch {
    /* fall through to empty */
  }
  return [];
};
const saveClients = (list: AgentClient[]): void => {
  mkdirSync(DATA_DIR, { recursive: true });
  writeFileSync(CLIENTS_PATH, JSON.stringify(list, null, 2));
};

/** Trailing debounce: coalesce bursts of writes into one. */
const debounce = (fn: () => void, ms: number): (() => void) => {
  let t: ReturnType<typeof setTimeout> | undefined;
  return () => {
    if (t) clearTimeout(t);
    t = setTimeout(fn, ms);
  };
};

/**
 * The gateway bearer token: generated once, persisted, never logged.
 *
 * Resolution order is keychain → legacy plaintext file → mint a new one. When
 * the shell launches the daemon it passes the token in `HYPERGATE_TOKEN` (which
 * wins over all of this), so in the normal desktop flow the token lives only in
 * the OS keychain and no plaintext copy is ever written. A bare daemon with no
 * shell keeps the old file behaviour.
 */
const loadToken = (): string => {
  if (shell.hasShell()) {
    const fromKeychain = shell.secretGet('gateway-token')?.trim();
    if (fromKeychain) return fromKeychain;
  }
  try {
    if (existsSync(TOKEN_PATH)) {
      const t = readFileSync(TOKEN_PATH, 'utf8').trim();
      if (t) return t;
    }
  } catch {
    /* regenerate below */
  }
  const t = randomBytes(24).toString('hex');
  // Prefer the keychain for a freshly minted token; only fall back to a file.
  if (shell.hasShell() && shell.secretSet('gateway-token', t)) return t;
  mkdirSync(DATA_DIR, { recursive: true });
  writeFileSync(TOKEN_PATH, t);
  return t;
};

// ── desktop / service settings (autostart + tray behavior) ─────────────────
// Preferences live in ~/.hypergate/settings.json. `runOnStartup` is backed by a
// real OS login item, so it reflects reality even when changed outside the app.
//
// The login item goes through the `hypergate` shell binary when it is installed
// (it owns the idiomatic per-user mechanism on each platform), and is written by
// the daemon itself when it isn't — see autostart.ts. Either way the toggle
// works, which it previously did not on an install with no shell.
const pexecFile = promisify(execFile);

// ── popularity ranking (lazy, cached; never fetched on boot) ────────────────
// The catalog sorts the recommended set first, then the rest by popularity. We
// fetch that signal (npm monthly downloads, else GitHub stars) ONLY when the UI
// asks — i.e. when the user opens the catalog — never on boot, so SPEC §1's
// "no outbound calls on its own" invariant holds. Results cache to disk (24h).
interface PopularityCache {
  fetchedAt: number;
  scores: PopularityMap;
}
const loadPopularityCache = (): PopularityCache | undefined => {
  try {
    if (existsSync(POPULARITY_PATH)) return JSON.parse(readFileSync(POPULARITY_PATH, 'utf8')) as PopularityCache;
  } catch {
    /* ignore a corrupt cache */
  }
  return undefined;
};
const savePopularityCache = (c: PopularityCache): void => {
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(POPULARITY_PATH, JSON.stringify(c));
  } catch {
    /* best-effort; popularity is non-critical */
  }
};
// ── Tool update cache ─────────────────────────────────────────────────────────
// Persisted to ~/.hypergate/tool-updates.json. The check runs at most once per
// 24h when the manager is open (same pattern as popularity and self-update).

const loadToolUpdatesCache = (): ToolUpdatesCache | undefined => {
  try {
    if (existsSync(TOOL_UPDATES_PATH)) return JSON.parse(readFileSync(TOOL_UPDATES_PATH, 'utf8')) as ToolUpdatesCache;
  } catch {
    /* ignore a corrupt cache */
  }
  return undefined;
};
const saveToolUpdatesCache = (c: ToolUpdatesCache): void => {
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(TOOL_UPDATES_PATH, JSON.stringify(c));
  } catch {
    /* best-effort; non-critical */
  }
};
/** What is installed and pinned right now, as the check would read it. */
const toolUpdateInputsNow = async () => [
  ...cliCheckInputs(await detectClisCached()),
  ...serverCheckInputs(loadConfig().map((c) => ({ id: c.id, runtime: c.runtime, command: c.command, args: c.args }))),
];

/**
 * The cache compared again with what is installed now, so a tool updated (or a
 * server re-pinned) since the last check stops counting at once.
 */
const toolUpdatesInfo = async (cache?: ToolUpdatesCache): Promise<ToolUpdatesInfo> => {
  const c = cache ?? loadToolUpdatesCache();
  const enabled = loadSettings().checkToolUpdates !== false;
  const items = c?.items ? currentToolUpdates(c.items, await toolUpdateInputsNow()) : {};
  return { items, checkedAt: c?.checkedAt, enabled };
};

/** The cached latest version for one row, compared with the version it has now. */
const updateFor = (key: string, current: string | undefined, cache: ToolUpdatesCache | undefined) => {
  const item = cache?.items?.[key];
  if (!item) return undefined;
  return currentToolUpdates({ [key]: item }, [{ key, currentVersion: current }])[key];
};

/** Merge tool update status into an array of CliStatus entries from the cache. */
const withCliUpdates = (clis: CliStatus[], cache?: ToolUpdatesCache): CliStatus[] => {
  const c = cache ?? loadToolUpdatesCache();
  if (!c?.items) return clis;
  return clis.map((cli) => {
    const item = cli.found ? updateFor(`cli:${cli.id}`, cli.version, c) : undefined;
    if (!item) return cli;
    return { ...cli, latestVersion: item.latestVersion, updateAvailable: item.updateAvailable };
  });
};

/** Merge tool update status into an array of ServerStatus entries from the cache. */
const withServerUpdates = <T extends { id: string }>(servers: T[], cache?: ToolUpdatesCache): (T & { latestVersion?: string; updateAvailable?: boolean })[] => {
  const c = cache ?? loadToolUpdatesCache();
  if (!c?.items) return servers;
  const pinned = new Map(
    serverCheckInputs(loadConfig().map((s) => ({ id: s.id, runtime: s.runtime, command: s.command, args: s.args }))).map((i) => [i.key, i.currentVersion]),
  );
  return servers.map((srv) => {
    const key = `server:${srv.id}`;
    // Not pinned any more (or removed): nothing to compare.
    if (!pinned.has(key)) return srv;
    const item = updateFor(key, pinned.get(key), c);
    if (!item) return srv;
    return { ...srv, latestVersion: item.latestVersion, updateAvailable: item.updateAvailable };
  });
};

/**
 * Run a tool update check and merge results into the existing cache.
 * Only runs when the setting is on and the cache is older than 24h (or force=true).
 * Returns the updated cache.
 */
const runToolUpdatesCheck = async (force = false): Promise<ToolUpdatesCache> => {
  const existing = loadToolUpdatesCache();
  const enabled = loadSettings().checkToolUpdates !== false;
  if (!enabled && !force) return existing ?? { items: {} };
  const now = Date.now();
  const stale = !existing?.checkedAt || now - new Date(existing.checkedAt).getTime() > TOOL_UPDATE_CHECK_INTERVAL_MS;
  if (!stale && !force) return existing ?? { items: {} };

  const clis = await detectClisCached();
  const configs = loadConfig();
  const inputs = [
    ...cliCheckInputs(clis),
    ...serverCheckInputs(configs.map((c) => ({ id: c.id, runtime: c.runtime, command: c.command, args: c.args }))),
  ];

  const results = await runToolUpdateChecks(inputs);
  const checkedAt = new Date().toISOString();
  const items: ToolUpdatesCache['items'] = { ...(existing?.items ?? {}) };
  for (const [key, result] of results) {
    items[key] = {
      latestVersion: result.latestVersion,
      currentVersion: result.currentVersion,
      updateAvailable: result.updateAvailable,
      checkedAt,
      error: result.error,
    };
  }
  const updated: ToolUpdatesCache = { checkedAt, items };
  saveToolUpdatesCache(updated);
  return updated;
};

/** The npm package a curated `npx` entry installs, minus any trailing @version. */
const npmPackage = (e: RegistryEntry): string | undefined => {
  if (e.command !== 'npx') return undefined;
  const arg = (e.args ?? []).find((a) => a && !a.startsWith('-'));
  if (!arg) return undefined;
  const at = arg.lastIndexOf('@');
  return (at > 0 ? arg.slice(0, at) : arg) || undefined; // keep a leading scope @
};
/** `owner/repo` from a github.com homepage, for a GitHub-stars fallback. */
const githubRepo = (e: RegistryEntry): string | undefined => {
  const m = /github\.com\/([^/]+)\/([^/#?]+)/.exec(e.homepage ?? '');
  return m ? `${m[1]}/${m[2].replace(/\.git$/, '')}` : undefined;
};
const fetchNpmDownloads = async (pkg: string, signal: AbortSignal): Promise<number | undefined> => {
  const res = await fetch(`https://api.npmjs.org/downloads/point/last-month/${pkg.replace('/', '%2F')}`, { signal });
  if (!res.ok) return undefined;
  const d = (await res.json()) as { downloads?: number };
  return typeof d.downloads === 'number' ? d.downloads : undefined;
};
const fetchGithubStars = async (repo: string, signal: AbortSignal): Promise<number | undefined> => {
  const res = await fetch(`https://api.github.com/repos/${repo}`, {
    signal,
    headers: { 'User-Agent': 'hypergate', Accept: 'application/vnd.github+json' },
  });
  if (!res.ok) return undefined;
  const d = (await res.json()) as { stargazers_count?: number };
  return typeof d.stargazers_count === 'number' ? d.stargazers_count : undefined;
};
/** Score every curated entry we can (npm downloads first, GitHub stars fallback). */
const computePopularity = async (): Promise<PopularityMap> => {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  const scores: PopularityMap = {};
  try {
    await Promise.allSettled(
      (await curatedCatalog.get()).map(async (e) => {
        const pkg = npmPackage(e);
        let score = pkg ? await fetchNpmDownloads(pkg, ctrl.signal).catch(() => undefined) : undefined;
        if (score === undefined) {
          const repo = githubRepo(e);
          if (repo) score = await fetchGithubStars(repo, ctrl.signal).catch(() => undefined);
        }
        if (typeof score === 'number') scores[e.id] = score;
      }),
    );
  } finally {
    clearTimeout(timer);
  }
  return scores;
};

// ── updates (lazy, cached; never fetched on boot) ───────────────────────────
// "Is there a newer Hypergate, and can we install it for you." The check is an
// outbound call, so it follows the popularity rule exactly: only when the UI asks
// (i.e. when someone opens the manager, or presses Check for updates), cached to
// disk for six hours, soft-failing to whatever we last knew. `GET /api/update` never
// touches the network at all.
//
// Feeds, in order: the npm registry (the package `npm install -g` would fetch),
// then the GitHub release. Either URL can be pointed elsewhere for a test or an
// internal mirror.
const NPM_URL = process.env.HYPERGATE_UPDATE_NPM_URL ?? NPM_FEED_URL;
const GITHUB_URL = process.env.HYPERGATE_UPDATE_GITHUB_URL ?? GITHUB_FEED_URL;

interface UpdateCache {
  checkedAt: string;
  latest?: string;
  source?: 'npm' | 'github';
  releaseUrl?: string;
  releaseNotes?: string;
  error?: string;
  /** The files an update would pull, resolved during the check that found it. */
  assets?: UpdateAsset[];
}

/** The one download job, watched by the UI and handed to the shell to install. */
const updater = new Updater(DATA_DIR);
const loadUpdateCache = (): UpdateCache | undefined => {
  try {
    if (existsSync(UPDATE_PATH)) return JSON.parse(readFileSync(UPDATE_PATH, 'utf8')) as UpdateCache;
  } catch {
    /* ignore a corrupt cache */
  }
  return undefined;
};
const saveUpdateCache = (c: UpdateCache): void => {
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(UPDATE_PATH, JSON.stringify(c));
  } catch {
    /* best-effort; an update check is not critical */
  }
};

/**
 * How this copy was installed, which decides whether we may replace it.
 * `process.execPath` matters as much as the module path: in the compiled
 * standalone daemon there is no module path on disk at all.
 */
const installChannel = (): InstallChannel =>
  detectInstallChannel({
    daemonPath: fileURLToPath(import.meta.url),
    execPath: process.execPath,
    platform: process.platform,
  });

const fetchJson = async (url: string, signal: AbortSignal): Promise<unknown | undefined> => {
  const res = await fetch(url, { signal, headers: { 'User-Agent': 'hypergate', Accept: 'application/json' } });
  if (!res.ok) return undefined;
  return (await res.json()) as unknown;
};
const fetchText = async (url: string, signal: AbortSignal): Promise<string | undefined> => {
  const res = await fetch(url, { signal, headers: { 'User-Agent': 'hypergate', Accept: 'text/plain' } });
  if (!res.ok) return undefined;
  return res.text();
};

/** Where an `installer` channel copy updates itself from its release's own installer. */
const NATIVE_UPDATE_PLATFORMS = new Set(['darwin', 'win32']);

/** The platform shell package for this machine, on whichever registry we use. */
const SHELL_PKG = shellPackageFor(process.platform, process.arch);
const SHELL_NPM_URL = NPM_URL.replace(/\/[^/]+$/, `/${SHELL_PKG}`);

/**
 * Ask the feeds what the newest published version is, and (only when that turns
 * out to be an upgrade) what downloading it would involve. Never throws.
 *
 * Resolving the assets is deferred behind `isNewerVersion` on purpose: the
 * common answer is "you're current", and that must stay a single lookup.
 */
const fetchLatest = async (): Promise<UpdateCache> => {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  const checkedAt = new Date().toISOString();
  try {
    // A native install replaces itself from the release's own signed installer,
    // which only the GitHub release carries, so it skips the npm feed entirely.
    const nativeInstaller = installChannel() === 'installer' && NATIVE_UPDATE_PLATFORMS.has(process.platform);
    const npmDoc = nativeInstaller ? undefined : await fetchJson(NPM_URL, ctrl.signal).catch(() => undefined);
    const fromNpm = latestFromNpm(npmDoc);
    if (fromNpm) {
      const newer = isNewerVersion(fromNpm, VERSION);
      const [shellDoc, releaseDoc] = newer ? await Promise.all([
        fetchJson(SHELL_NPM_URL, ctrl.signal).catch(() => undefined),
        fetchJson(GITHUB_URL.replace(/\/latest(?=[?#]|$)/, `/tags/v${encodeURIComponent(fromNpm)}`), ctrl.signal).catch(() => undefined),
      ]) : [];
      const assets = newer ? assetsFromNpm({ main: npmDoc, shell: shellDoc }, fromNpm, process.platform, process.arch) : [];
      return { checkedAt, latest: fromNpm, source: 'npm', releaseUrl: releaseUrlFor(fromNpm),
        releaseNotes: releaseNotesFromGithub(releaseDoc, fromNpm), assets };
    }
    const ghDoc = await fetchJson(GITHUB_URL, ctrl.signal).catch(() => undefined);
    const fromGithub = latestFromGithub(ghDoc);
    if (fromGithub) {
      // The release carries the npm tarballs, the signed macOS disk images and
      // the signed Windows setups, so each install channel downloads the
      // artifact it can replace itself with.
      const sumsAsset = (ghDoc as { assets?: { name?: string; browser_download_url?: string }[] } | undefined)?.assets?.find(
        (a) => a.name === 'SHA256SUMS',
      );
      const sums = sumsAsset?.browser_download_url
        ? await fetchText(sumsAsset.browser_download_url, ctrl.signal).catch(() => undefined)
        : undefined;
      const assets = !isNewerVersion(fromGithub, VERSION)
        ? []
        : !nativeInstaller
          ? assetsFromGithub(ghDoc, fromGithub, process.platform, process.arch, sums)
          : process.platform === 'darwin'
            ? macosInstallerFromGithub(ghDoc, fromGithub, process.arch, sums)
            : windowsInstallerFromGithub(ghDoc, fromGithub, process.arch, sums);
      return { checkedAt, latest: fromGithub, source: 'github', releaseUrl: releaseUrlFor(fromGithub), releaseNotes: releaseNotesFromGithub(ghDoc, fromGithub), assets };
    }
    // Neither feed has a release. Today that is simply the truth (nothing is
    // published yet), so it is recorded as a successful check with no version
    // rather than an error the UI has to apologise for.
    return { checkedAt };
  } catch (e) {
    return { checkedAt, error: e instanceof Error ? e.message : 'could not reach the update feed' };
  } finally {
    clearTimeout(timer);
  }
};

/** The `/api/update` payload: what we know, plus what updating would take here. */
const updateInfo = (cache = loadUpdateCache()): UpdateInfo => {
  const channel = installChannel();
  const latest = cache?.latest;
  const available = isNewerVersion(latest, VERSION);
  // The plan names the version it would install, so it only mentions one when
  // that version is actually an upgrade.
  const plan = updatePlan(channel, available ? latest : undefined, process.platform);
  const assets = available ? (cache?.assets ?? []) : [];
  const staged = updater.staged();
  const size = assets.reduce((n, a) => n + (a.size ?? 0), 0);
  return {
    current: VERSION,
    latest,
    updateAvailable: available,
    checkedAt: cache?.checkedAt,
    source: cache?.source,
    releaseUrl: cache?.releaseUrl,
    releaseNotes: cache?.releaseNotes,
    channel,
    error: cache?.error,
    // A staged copy of a version we have since outgrown is not an offer.
    staged: staged && isNewerVersion(staged.version, VERSION) ? staged.version : undefined,
    skipped: loadSettings().skippedUpdate,
    canDownload: assets.length > 0,
    downloadSize: size || undefined,
    ...plan,
    // No checksummed native installer for this machine in the release: say so
    // instead of offering a button that can only fail.
    ...(available && channel === 'installer' && NATIVE_UPDATE_PLATFORMS.has(process.platform) && assets.length === 0
      ? {
          canApply: false,
          note:
            process.platform === 'darwin'
              ? 'This release does not carry a signed disk image for this Mac.'
              : 'This release does not carry a signed installer for this PC. Download it from the release page and run it.',
        }
      : {}),
  };
};

/** The assets for a version, from the cache the last check filled in. */
const updateAssets = (version: string): UpdateAsset[] => {
  const cache = loadUpdateCache();
  return cache?.latest === version ? (cache.assets ?? []) : [];
};

// ── CLI detection (local, shell-free; powers the CLIs section) ──────────────
// "Is this command-line tool installed, where, and what version." Pure PATH
// scanning + a bounded `--version` probe — no network, no shell (so an ad-hoc
// search can't be turned into command injection).
const WIN = process.platform === 'win32';
// Prefer real executable extensions (node.exe, npm.cmd) over an extensionless
// shim of the same name — a bare name isn't runnable on Windows anyway, and the
// shim (e.g. a git-bash script) can't be version-probed. Extensionless is tried
// last so tools that only ship that way are still detected.
const PATH_EXTS = WIN
  ? [...(process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').map((e) => e.trim()).filter(Boolean), '']
  : [''];
/** Resolve a bare command name to an absolute path on PATH, or undefined. */
const resolveOnPath = (command: string): string | undefined => {
  for (const dir of (process.env.PATH ?? '').split(delimiter).filter(Boolean)) {
    for (const ext of PATH_EXTS) {
      const candidate = join(dir, command + ext);
      try {
        if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
      } catch {
        /* unreadable dir/entry — skip */
      }
    }
  }
  return undefined;
};
/** First version-looking token in some `--version` output. */
const parseVersion = (out: string): string | undefined => {
  const line = out.split('\n').map((l) => l.trim()).find((l) => l.length > 0);
  if (!line) return undefined;
  const m = line.match(/\d+\.\d+(?:\.\d+)?(?:[-+][\w.]+)?/);
  return m ? m[0] : line.slice(0, 48);
};
/** Best-effort `<file> --version`, bounded + shell-free. `.cmd`/`.bat` go via cmd.exe. */
const probeVersion = async (file: string, args: string[]): Promise<string | undefined> => {
  const opts = { timeout: 4000, windowsHide: true, maxBuffer: 1_000_000 } as const;
  const low = file.toLowerCase();
  const viaCmd = WIN && (low.endsWith('.cmd') || low.endsWith('.bat'));
  try {
    const { stdout, stderr } = viaCmd
      ? await pexecFile(process.env.ComSpec ?? 'cmd.exe', ['/c', file, ...args], opts)
      : await pexecFile(file, args, opts);
    return parseVersion(stdout || stderr);
  } catch (e) {
    // Many tools print --version to stderr and/or exit non-zero — still usable.
    const err = e as { stdout?: string; stderr?: string };
    return parseVersion(`${err.stdout ?? ''}\n${err.stderr ?? ''}`) || undefined;
  }
};
/** Detect every known CLI (parallel, each bounded). */
const detectClis = async (): Promise<CliStatus[]> =>
  Promise.all(
    KNOWN_CLIS.map(async (c): Promise<CliStatus> => {
      const path = resolveOnPath(c.command);
      if (!path) return { ...c, found: false };
      return { ...c, found: true, path, version: await probeVersion(path, c.versionArgs ?? ['--version']) };
    }),
  );
// Short in-memory memo so opening/closing the section doesn't re-spawn ~20 probes.
let cliMemo: { at: number; result: CliStatus[] } | undefined;
const detectClisCached = async (): Promise<CliStatus[]> => {
  if (cliMemo && Date.now() - cliMemo.at < 10_000) return cliMemo.result;
  const result = await detectClis();
  cliMemo = { at: Date.now(), result };
  return result;
};

/**
 * Looking up a tool you could install (as opposed to detecting one you have).
 *
 * The lookup itself is in core (npm registry + Homebrew formulae — see
 * cli-search.ts for why those two). Here we add the two things only the daemon
 * knows: whether the command is already on this machine, and the verdict on
 * whether it's the tool the vendor actually recommends.
 *
 * `installed` is set to `true` or left absent, never `false`, for a looked-up
 * Homebrew formula: the API doesn't list a formula's executables, so `ripgrep`
 * installing `rg` would otherwise be reported as missing. Curated and npm entries
 * carry a real command, so those can answer both ways.
 */
/**
 * Which install launchers this machine has. Ranking a route needs to know
 * whether its manager exists here, and the catalog asks about the same dozen
 * names for every tool, so the answer is probed once and memoed rather than
 * rescanning PATH ~80 times per catalog build.
 */
const LAUNCHER_NAMES = [...new Set([...CLI_MANAGERS.map((m) => m.command), 'npx', 'pip', 'curl', 'wget', 'powershell'])];
const managerNames = new Set(CLI_MANAGERS.map((m) => m.command));
let launcherMemo: { at: number; files: Promise<Map<string, string>> } | undefined;
const availableLaunchers = (): Promise<Map<string, string>> => {
  if (launcherMemo && Date.now() - launcherMemo.at < 10_000) return launcherMemo.files;
  const files = Promise.all(LAUNCHER_NAMES.map(async (name) => [
    name, managerNames.has(name) ? await probeCliManager(name) : resolveOnPath(name),
  ] as const)).then((entries) => new Map(entries.filter((entry): entry is readonly [string, string] => !!entry[1])));
  launcherMemo = { at: Date.now(), files };
  return files;
};

const withCliUpgradePlans = async (clis: CliStatus[]): Promise<CliStatus[]> => Promise.all(clis.map(async (cli) => {
  const tool = cli.updateAvailable && knownCli(cli.id);
  if (!tool) return cli;
  const entry = enrichCliInstalls(cliCatalogEntry(tool, process.platform));
  const { plan } = await resolveCliUpgrade(entry, cli.path, async (name) => (await availableLaunchers()).get(name));
  return { ...cli, upgrade: plan };
}));

const annotateCli = async (entry: CliCatalogEntry): Promise<CliCatalogEntry> => {
  const path = resolveOnPath(entry.command);
  const known = path
    ? { installed: true, path, version: await probeVersion(path, entry.versionArgs ?? ['--version']) }
    : entry.channel === 'brew'
      ? {}
      : { installed: false };
  // Lifecycle enrichment: manager ids, mechanical uninstall/repair commands,
  // and the pnpm/yarn/bun equivalents of an npm route (see cli-actions.ts).
  const enriched = enrichCliInstalls(entry);
  // Only the daemon can say what this machine has, so it answers `available`
  // and re-ranks with it; core stays pure and every surface reads one order.
  const here = await availableLaunchers();
  const installs = enriched.installs && orderInstalls(enriched.installs.map((o) => ({ ...o, available: o.requires ? here.has(o.requires) : undefined })));
  const annotated = { ...enriched, installs, ...known };
  // `install` is what the CLI prints and what `hypergate cli install` runs, so
  // it names the route that actually won rather than the catalog's first guess.
  const best = chooseInstall(annotated);
  return { ...annotated, install: best?.command ?? annotated.install, advice: adviceForCli(annotated) };
};

const searchClis = async (query: string, limit: number, signal: AbortSignal): Promise<CliCatalogEntry[]> => {
  const found = await searchCliCatalog(query, { limit, signal, platform: process.platform });
  return Promise.all(found.map(annotateCli));
};

/** Curated catalog rows, so the CLI section can offer tools with no search typed. */
const cliCatalog = async (): Promise<CliCatalogEntry[]> =>
  Promise.all(KNOWN_CLIS.map((tool) => annotateCli(cliCatalogEntry(tool, process.platform))));

/**
 * The catalog with its trust verdicts attached. Computed here rather than in the
 * browser so the UI, the CLI and any future surface read the same sentence, and
 * so `@hypergate/core` never has to be bundled into the web app.
 */
const withAdvice = (entries: RegistryEntry[], query = ''): RegistryEntry[] =>
  entries.map((entry) => ({ ...entry, advice: adviceForServer(entry, query) }));

// ── connecting agent harnesses (the "Connected agents" one-click) ───────────
// Same PATH scan as above, over the clients we know how to wire up. For a `cli`
// client we can run its own `mcp add` for the user; the argv comes from the
// table in @hypergate/core, never from the request, and is spawned shell-free.
const connectTargetStatus = async (): Promise<ConnectTargetStatus[]> =>
  Promise.all(
    CONNECT_TARGETS.map(async (t): Promise<ConnectTargetStatus> => {
      const configPath = configPathFor(t.id, process.platform);
      if (t.method !== 'cli' || !t.command) return { ...t, found: true, configPath };
      const path = resolveOnPath(t.command);
      if (!path) return { ...t, found: false, configPath };
      return { ...t, found: true, configPath, version: await probeVersion(path, ['--version']) };
    }),
  );
let connectMemo: { at: number; result: ConnectTargetStatus[] } | undefined;
const connectTargetsCached = async (): Promise<ConnectTargetStatus[]> => {
  if (connectMemo && Date.now() - connectMemo.at < 10_000) return connectMemo.result;
  const result = await connectTargetStatus();
  connectMemo = { at: Date.now(), result };
  return result;
};
/**
 * Run a client's CLI. Bounded, shell-free, output captured for the UI so a
 * failure shows the client's own message instead of a bare "didn't work".
 * `.cmd`/`.bat` shims go through cmd.exe — Node refuses to spawn them directly.
 */
const runClientCli = async (file: string, args: string[]): Promise<{ ok: boolean; output: string }> => {
  const opts = { timeout: 30_000, windowsHide: true, maxBuffer: 1_000_000 } as const;
  const low = file.toLowerCase();
  const viaCmd = WIN && (low.endsWith('.cmd') || low.endsWith('.bat'));
  try {
    const { stdout, stderr } = viaCmd
      ? await pexecFile(process.env.ComSpec ?? 'cmd.exe', ['/c', file, ...args], opts)
      : await pexecFile(file, args, opts);
    return { ok: true, output: `${stdout}\n${stderr}`.trim() };
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string; message?: string };
    const out = `${err.stdout ?? ''}\n${err.stderr ?? ''}`.trim();
    return { ok: false, output: out || err.message || 'the command failed' };
  }
};

const defaultSettings = (): DaemonSettings => ({ runOnStartup: false, startMinimized: true, closeAction: 'ask' });
const loadSettings = (): DaemonSettings => {
  try {
    if (existsSync(SETTINGS_PATH)) {
      const s = JSON.parse(readFileSync(SETTINGS_PATH, 'utf8')) as Partial<DaemonSettings>;
      return { ...defaultSettings(), ...s };
    }
  } catch {
    /* fall through to defaults */
  }
  return defaultSettings();
};
const saveSettings = (s: DaemonSettings): void => {
  mkdirSync(DATA_DIR, { recursive: true });
  writeFileSync(SETTINGS_PATH, JSON.stringify(s, null, 2));
};

/** The `/api/settings` payload: persisted prefs reconciled with the real OS autostart state. */
const settingsInfo = (): SettingsInfo => {
  const s = loadSettings();
  const startupVia = autostart.via();
  return {
    // Read from the OS, not from the file: the login item can be removed in
    // Task Manager or System Settings, and the toggle must not lie about it.
    runOnStartup: startupVia === 'none' ? false : autostart.enabled(),
    startMinimized: s.startMinimized,
    closeAction: s.closeAction,
    platform: process.platform,
    startupSupported: startupVia !== 'none',
    startupVia,
    startupCommand: autostart.startupCommand(),
    skippedUpdate: s.skippedUpdate,
    agentsSeeAllCredentialNames: s.agentsSeeAllCredentialNames !== false,
    credentialLockdown: s.credentialLockdown === true,
    autoQuarantine: s.autoQuarantine === true,
    alertWebhookFormat: s.alertWebhookFormat ?? 'json',
    instructionsPromptDismissed: s.instructionsPromptDismissed === true,
    ...ambient.settingsInfo(),
    // Probed rather than assumed: a Mac with no Touch ID sensor and a Linux box
    // with no polkit both need the reveal button disabled with a reason, and
    // only the shell binary can tell us which case we are in.
    authorize: shell.authorizeCapability(),
  };
};

// ── OAuth for remote servers ───────────────────────────────────────────────
// Each remote server's OAuth state (registered client, tokens, PKCE verifier,
// CSRF state) is one blob. It now lives in the OS keychain under `oauth:<id>`,
// via the `hypergate` shell binary, instead of plaintext JSON under
// ~/.hypergate/oauth/. The whole blob is one keychain entry, cached in memory,
// so a boot costs one subprocess per remote server rather than one per key.
//
// Without the shell (or without a working keychain, e.g. headless Linux with no
// Secret Service) this falls back to exactly the previous file behaviour, so
// nothing breaks; the grants are simply no better protected than before.
const oauthFile = (id: string): string => join(OAUTH_DIR, `${encodeURIComponent(id)}.json`);

/** Keychain entry name for one server's grant blob. */
const oauthKey = (id: string): string => `oauth:${id}`;
/** Where a registered OAuth app falls back to when there is no keychain. */
const appFile = (id: string): string => join(OAUTH_DIR, `${encodeURIComponent(id)}.app.json`);
/** In-memory cache, so repeated `load()` calls don't each spawn a subprocess. */
const blobCache = new Map<string, Record<string, string>>();
/** Whether the keychain is usable. Probed once; false means stay on files. */
let keychainOk: boolean | undefined;
const useKeychain = (): boolean => {
  // Explicit opt-out, mainly so test daemons on developer machines cannot
  // write scratch secrets into the person's real keychain.
  if (process.env.HYPERGATE_NO_KEYCHAIN === '1') return false;
  if (keychainOk === undefined) keychainOk = shell.hasShell() && shell.keychainAvailable();
  return keychainOk;
};

const readFileBlob = (file: string): Record<string, string> => {
  try {
    if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>;
  } catch {
    /* corrupt file → start fresh */
  }
  return {};
};

const readBlob = (key: string, file: string, migrateLabel?: string): Record<string, string> => {
  const cached = blobCache.get(key);
  if (cached) return cached;

  let blob: Record<string, string> = {};
  if (useKeychain()) {
    const raw = shell.secretGet(key);
    if (raw) {
      try {
        blob = JSON.parse(raw) as Record<string, string>;
      } catch {
        /* corrupt entry → start fresh */
      }
    } else if (migrateLabel) {
      // One-time migration: adopt an existing plaintext blob, then delete it.
      const fromFile = readFileBlob(file);
      if (Object.keys(fromFile).length > 0 && shell.secretSet(key, JSON.stringify(fromFile))) {
        blob = fromFile;
        try {
          rmSync(file);
          process.stderr.write(`[oauth] moved ${migrateLabel} into the OS keychain\n`);
        } catch {
          /* best-effort */
        }
      }
    }
  } else {
    blob = readFileBlob(file);
  }
  blobCache.set(key, blob);
  return blob;
};

const writeBlob = (key: string, file: string, blob: Record<string, string>): void => {
  blobCache.set(key, blob);
  if (useKeychain() && shell.secretSet(key, JSON.stringify(blob))) return;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(blob, null, 2));
};

/** One keychain entry (or file, without a keychain) as a keyed store. */
const secretStoreFor = (key: string, file: string, migrateLabel?: string): OAuthStore => ({
  load: (k) => readBlob(key, file, migrateLabel)[k],
  save: (k, value) => writeBlob(key, file, { ...readBlob(key, file, migrateLabel), [k]: value }),
  remove: (k) => {
    const blob = { ...readBlob(key, file, migrateLabel) };
    delete blob[k];
    writeBlob(key, file, blob);
  },
});

/** A server's OAuth grant: tokens, PKCE state, the cached account. */
const secretStore = (id: string): OAuthStore => secretStoreFor(oauthKey(id), oauthFile(id), `${id} grant`);
/**
 * Pre-registered OAuth credentials for a provider that lacks dynamic registration
 * (e.g. GitHub). Resolved from the server config, or from env so they can be set
 * without a rebuild and kept out of the repo/catalog:
 *   HYPERGATE_CLIENTID_GITHUB=Iv1...   HYPERGATE_CLIENTSECRET_GITHUB=...
 * The secret is only needed by servers that require client auth at the token
 * endpoint even with PKCE; DCR providers (Context7) need neither.
 */
const envKey = (prefix: string, id: string): string | undefined =>
  process.env[`${prefix}_${id.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`];

/**
 * …or registered by the user, in the app.
 *
 * Env vars mean whoever packaged Hypergate has to have registered an app with
 * the provider, and for GitHub nobody has: `github.com/login/oauth` advertises no
 * `registration_endpoint`, so dynamic registration is impossible and sign-in
 * simply failed for every user. Registering an OAuth app takes two minutes in a
 * browser, so the app now walks the user through it once and keeps the result
 * here — in the same keychain entry as that server's grant, never in servers.json.
 */
const K_APP_CLIENT_ID = 'client_id';
const K_APP_CLIENT_SECRET = 'client_secret';
/**
 * The registered app lives in its own keychain entry (`oauth-app:<id>`), not in
 * the server's grant blob, because the two have different lifetimes: removing a
 * server is meant to erase the sign-in (v0.16.1's "Remove is the whole eraser"),
 * while the app is provider configuration the user spent minutes registering at
 * the provider. Sharing the blob meant one Remove, or one rolled-back add, sent
 * them back to GitHub's form to make another one.
 */
const appStore = (id: string): OAuthStore => secretStoreFor(`oauth-app:${id}`, appFile(id));
const storedClientId = (id: string): string | undefined => appStore(id).load(K_APP_CLIENT_ID);
const storedClientSecret = (id: string): string | undefined => appStore(id).load(K_APP_CLIENT_SECRET);
/**
 * The full resolution order for the OAuth flow itself: what the packager set,
 * then what the user registered in the app.
 */
const resolvedClientId = (cfg: ManagedServerConfig): string | undefined =>
  packagerClientId(cfg) || storedClientId(cfg.id);
const resolvedClientSecret = (cfg: ManagedServerConfig): string | undefined =>
  cfg.clientSecret || envKey('HYPERGATE_CLIENTSECRET', cfg.id) || bakedClient(cfg.id)?.secret || storedClientSecret(cfg.id);
/**
 * Only what a *packager* set, which is the narrower question `usesOAuth` asks.
 *
 * A config/env client id is a deliberate statement that this provider's token
 * entries should really go through OAuth. An app the user registered is not: they
 * may well have set one up and then chosen "API key or token" anyway, and letting
 * the stored app answer here turned that explicit choice into a sign-in the user
 * never asked for, with the pasted token saved and never used.
 */
const packagerClientId = (cfg: ManagedServerConfig): string | undefined =>
  cfg.clientId || envKey('HYPERGATE_CLIENTID', cfg.id) || bakedClient(cfg.id)?.id;
/**
 * The OAuth client Nekko Labs registered for a provider, put into the build by
 * the release (`HYPERGATE_BUILD_OAUTH`, a JSON object by server id, read when the
 * daemon is bundled), never into source. With it a user never sees app setup.
 * Dev runs and builds without it have none, and keep the one-time dialog.
 */
declare const __HYPERGATE_BUILD_OAUTH__: string | undefined;
const BAKED_OAUTH: Record<string, { id?: string; secret?: string }> = (() => {
  try {
    return typeof __HYPERGATE_BUILD_OAUTH__ === 'string' && __HYPERGATE_BUILD_OAUTH__ ? JSON.parse(__HYPERGATE_BUILD_OAUTH__) : {};
  } catch {
    return {};
  }
})();
function bakedClient(id: string): { id?: string; secret?: string } | undefined {
  const c = BAKED_OAUTH[id];
  return c?.id ? c : undefined;
}
/**
 * Enough of a credential to recognise it, and never enough to use it. A client id
 * is not a secret, but returning it whole would make the API a way to read one
 * back out of the keychain, which is a habit worth not having.
 */
const maskCredential = (value: string): string =>
  value.length <= 10 ? `${value.slice(0, 2)}…` : `${value.slice(0, 6)}…${value.slice(-4)}`;
/** Where a resolved client id came from, for the setup UI to report honestly. */
const clientIdSource = (cfg: ManagedServerConfig): OAuthAppInfo['source'] =>
  cfg.clientId ? 'config' : envKey('HYPERGATE_CLIENTID', cfg.id) ? 'env' : bakedClient(cfg.id) ? 'build' : storedClientId(cfg.id) ? 'keychain' : undefined;
/** Token-auth entries can still use OAuth when the user has supplied an app id. */
const usesOAuth = (cfg: ManagedServerConfig): boolean => cfg.auth === 'oauth' || (cfg.auth === 'token' && !!packagerClientId(cfg));
const storedBearerToken = (cfg: ManagedServerConfig): string | undefined => secretStore(cfg.id).load(TOKEN_KEY);
const makeProvider = (cfg: ManagedServerConfig): HypergateOAuthProvider =>
  new HypergateOAuthProvider(secretStore(cfg.id), {
    redirectUrl: OAUTH_REDIRECT,
    // Offered only to a server that cannot register clients (see the provider).
    clientMetadataUrl: HYPERGATE_CLIENT_METADATA_URL,
    clientName: HYPERGATE_OAUTH_IDENTITY.clientName,
    clientUri: HYPERGATE_OAUTH_IDENTITY.clientUri,
    logoUri: HYPERGATE_OAUTH_IDENTITY.logoUri,
    softwareId: HYPERGATE_OAUTH_IDENTITY.softwareId,
    clientId: resolvedClientId(cfg),
    clientSecret: resolvedClientSecret(cfg),
    // A provider with a profile (Google) gets exactly the scopes chosen, never
    // everything its server lists, and the parameters it needs for a refresh token.
    scope: profileOf(cfg) ? scopeForPermissions(profileOf(cfg)!, permissionsFor(cfg)) : cfg.scope,
    authorizationParams: profileOf(cfg)?.authorizationParams,
    omitResource: profileOf(cfg)?.omitResource,
  });
const profileOf = (cfg: Pick<ManagedServerConfig, 'url'>) => oauthProviderFor(cfg.url);
const K_PENDING_PERMISSIONS = 'pending_permissions';
/** Permissions asked for and not yet approved in the browser, else the ones in force. */
const pendingPermissions = (id: string): string[] | undefined => {
  const raw = secretStore(id).load(K_PENDING_PERMISSIONS);
  if (!raw) return undefined;
  try {
    const v = JSON.parse(raw) as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : undefined;
  } catch {
    return undefined;
  }
};
const permissionsFor = (cfg: ManagedServerConfig): string[] | undefined => pendingPermissions(cfg.id) ?? cfg.permissions;
/** A remote server with no usable credential yet needs the user to authenticate. */
const needsAuth = (cfg: ManagedServerConfig): boolean =>
  cfg.runtime === 'remote' &&
  (usesOAuth(cfg) ? !makeProvider(cfg).hasTokens() : cfg.auth === 'token' && !storedBearerToken(cfg));

// ── which account each remote server is signed in as ────────────────────────
// "Connected" is only half the answer: a remote server is reached with one
// person's grant, and which one decides what the agent can see. The cheap route
// is the grant itself (an id_token, or a JWT access token) and costs nothing.
// When the token is opaque — which plenty of providers issue — we ask the
// provider once, following the same discovery chain the MCP OAuth flow already
// used, and cache the answer in the grant blob so it is one call per sign-in,
// not one per poll.
const K_ACCOUNT = 'account';
/** Set by the first sign-in that works and kept after it ends. */
const K_SIGNED_IN_BEFORE = 'signedInBefore';

/** Servers we've already asked the network about, so a miss costs one attempt. */
const accountProbed = new Set<string>();

/**
 * Derived accounts, memoised against the access token they came from.
 *
 * `/api/servers` is polled every couple of seconds and would otherwise decode a
 * JWT per remote server every time. Keying on the token means a refresh or a
 * re-login invalidates the memo for free; a successful `userinfo` probe has to
 * clear it explicitly, since it lands after the "nothing found" answer was
 * already memoised.
 */
const accountMemo = new Map<string, { token: string; account?: ServerAccount }>();

const cachedAccount = (id: string): ServerAccount | undefined => {
  const raw = secretStore(id).load(K_ACCOUNT);
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as ServerAccount;
  } catch {
    return undefined;
  }
};
const cacheAccount = (id: string, account: ServerAccount): void => {
  secretStore(id).save(K_ACCOUNT, JSON.stringify(account));
};
const forgetAccount = (id: string): void => {
  secretStore(id).remove(K_ACCOUNT);
  accountProbed.delete(id);
  accountMemo.delete(id);
};

/**
 * Drop a server's grant entirely: tokens, the registered client, the PKCE
 * verifier, the CSRF state, the cached account — the whole entry, not its keys
 * one at a time.
 *
 * Removing a server used to leave this behind. The config row went, the
 * process stopped, and the grant stayed in the keychain forever, so re-adding
 * the same server came back already signed in as whoever set it up last, and
 * "remove" quietly meant "hide". A grant is the most sensitive thing we hold
 * on a user's behalf; when they remove the server they are done with it.
 *
 * The OAuth *app* the user registered at the provider is deliberately not in
 * here: it lives in its own entry (see `appStore`), because it is configuration
 * for the provider rather than part of any one sign-in, and re-registering one is
 * a trip to the provider's website.
 */
const deleteOAuth = (id: string): void => {
  blobCache.delete(oauthKey(id));
  accountProbed.delete(id);
  accountMemo.delete(id);
  if (useKeychain()) shell.secretDelete(oauthKey(id));
  try {
    rmSync(oauthFile(id));
  } catch {
    /* absent is the outcome we wanted anyway */
  }
};

// ── the credential vault ─────────────────────────────────────────────────────
// Named secret values (API keys, access tokens) for CLIs and MCP servers.
// Values live in the OS keychain (`cred:<id>`) with the same file fallback the
// OAuth grants use; metadata lives in ~/.hypergate/credentials.json and never
// carries a value. See vault.ts for the storage rules and the three doors a
// value can leave through.
const vault = new CredentialVault(DATA_DIR, {
  available: () => useKeychain(),
  get: (k) => shell.secretGet(k),
  set: (k, v) => shell.secretSet(k, v),
  delete: (k) => shell.secretDelete(k),
});

/**
 * The secret guard's view of the vault: every value, by credential name.
 *
 * Reading a value can mean a keychain round trip, so the set is cached and
 * re-read only when the vault's metadata changes (a credential added, rolled
 * or deleted changes its id list or `rotatedAt`) or after a minute, whichever
 * comes first. Values never leave this closure except as the guard's matches.
 */
let secretCache: { sig: string; at: number; refs: SecretRef[] } | undefined;
const vaultSecrets = (): SecretRef[] => {
  const metas = vault.list();
  const sig = metas.map((m) => `${m.id}:${m.rotatedAt ?? m.createdAt}`).join('|');
  if (secretCache && secretCache.sig === sig && Date.now() - secretCache.at < 60_000) return secretCache.refs;
  const refs: SecretRef[] = [];
  for (const m of metas) {
    const value = vault.value(m.id);
    if (value) refs.push({ label: m.name, value });
  }
  secretCache = { sig, at: Date.now(), refs };
  return refs;
};
/** Refuses tool calls carrying a vault value; redacts vault values from results. */
const secretGuard = createSecretGuard(vaultSecrets);

// Only the resident daemon owns the queue; a standalone stdio process must not overwrite it.
const credentialRequests = new CredentialRequestStore(
  Date.now, STDIO_MODE ? undefined : join(DATA_DIR, 'credential-requests.json'),
);

/** Where a user goes to answer one request. Clickable from a terminal. */
const requestUrl = (credentialId: string): string =>
  `http://localhost:${PORT}/#credentials/${encodeURIComponent(credentialId)}/request`;

// ── credential lockdown ───────────────────────────────────────────────────────
// Read live from settings on every use: flipping the switch changes the very
// next gateway session and the very next `hypergate run`, with nothing to
// restart. Policy lives in core's lockdown.ts; the IO half in ./lockdown.ts.
const approvals = new Approvals();
const appFor = (id: string) => appIdForServer(supervisor.status(id) ?? { id });
const appRule = (agentId?: string): GatewayRules['ruleFor'] => (id, hints) =>
  ruleOf(loadSettings().appRules?.[appFor(id)], toolRuleKind(hints), agentId);

// Per-agent grants do not apply to the owner's master token. App rules do.
function gatewayRules(agent?: AgentClient, connection?: AbortSignal): GatewayRules {
  const token = agent?.token;
  return {
    ruleFor: appRule(agent?.id),
    async ask({ serverId, tool, hints, args, signal }) {
      const denied = { ok: false as const, reason: 'No approval for this call. Retry and answer in Hypergate within 50 seconds.' };
      if (STDIO_MODE) return { ok: false, reason: 'Start the Hypergate daemon to approve calls.' };
      const detail = JSON.stringify(args);
      if (detail.length > 32000) return { ok: false, reason: 'Too large to review safely. Send a smaller request.' };
      const appId = appFor(serverId);
      const appName = supervisor.status(serverId)?.name ?? serverId;
      const agentName = agent ? agent.name + ' (' + agent.id + ')' : 'Local master';
      const waiting = approvals.wait({ agentName, agentId: agent?.id, appId, appName, kind: toolRuleKind(hints), what: serverId + NS + tool, detail },
        connection ? AbortSignal.any([connection, signal]) : signal);
      void bringForward('tool-review', 15000, 'Hypergate', 'A call needs your approval. Open Requests.');
      if (!await waiting || appFor(serverId) !== appId || connection?.aborted) return denied;
      if (agent && (!agentRoster().includes(agent) || agent.token !== token ||
          (agent.servers !== '*' && !agent.servers.includes(serverId)) || !toolAllowed(agent.tools, serverId, tool, hints).ok)) return denied;
      return { ok: true };
    },
  };
}

const lockdownOn = (): boolean => loadSettings().credentialLockdown === true;

/** The programs a credential gets when nobody bound it: its guide's CLIs. */
const defaultProgramsOf = (row: CredentialMeta): string[] =>
  defaultProgramsFor(row.service ? guideForService(row.service)?.clis : undefined, (id) =>
    KNOWN_CLIS.find((c) => c.id === id)?.command,
  );

/** A key put into one command by `hypergate run`, counted apart from a value returned to an agent. */
const KEY_RUN = 'credential_run';

/** A lockdown refusal, in analytics beside every other vault door. */
const recordLockdownRefusal = (tool: string, client: string, error: string): void =>
  supervisor.record({
    at: new Date().toISOString(),
    serverId: BUILTIN_NS,
    server: 'Hypergate',
    tool,
    client,
    ok: false,
    ms: 0,
    bytesIn: 0,
    bytesOut: 0,
    error,
  });

/** Under lockdown, an action that hands out or widens access needs a person. */
async function approveKeys(agent: AgentClient, ids: string[], action: string) {
  const token = agent.token;
  const locked = lockdownOn();
  const snapshot = JSON.stringify(ids.map(id => vault.get(id)));
  return commandConsent(agent, ids,
    () => agentRoster().includes(agent) && agent.token === token && locked === lockdownOn() && snapshot === JSON.stringify(ids.map(id => vault.get(id))),
    async keys => {
      const names = keys.map(id => shell.consentSafeName(id)).join(', ');
      const reason = 'let ' + shell.consentSafeName(agent.name) + ' ' + action + ' once: ' + names;
      return reason.length <= 240 && (await shell.authorize(reason)).authorized;
    });
}

const requirePresence = presenceGate({
  authorize: (reason) => shell.authorize(reason),
  recordRefusal: recordLockdownRefusal,
});

const lockdownStatus = (): LockdownStatus => ({ enabled: lockdownOn(), presence: shell.authorizeCapability() });

/**
 * The gateway's own credential tools, built per request with the caller's
 * scope closed over. Master reaches everything; an agent reaches exactly its
 * allow-list (absent = nothing). Calls and refusals are recorded through the
 * normal usage path, so analytics answers "who took which key, when".
 *
 * `asker` is the agent behind the call, present only for agent-scoped callers.
 * It is what lets a refusal become a request: a master caller has nothing to
 * ask for and nobody to ask.
 */
const credentialBuiltins = (
  scope: '*' | string[] | undefined,
  asker?: { id: string; name: string },
): GatewayBuiltinTool[] => {
  /**
   * File a request, if there is anyone to file it as. Returns the URL to hand
   * the user, or undefined when the caller is master (which cannot be refused,
   * so never reaches here) or when the credential does not exist.
   */
  const fileRequest = (credentialId: string, credentialName: string, reason?: string): string | undefined => {
    if (!asker) return undefined;
    credentialRequests.file({
      credentialId,
      credentialName,
      agentId: asker.id,
      agentName: asker.name,
      reason,
    });
    return requestUrl(credentialId);
  };
  const lockdown = lockdownOn();

  return [
    {
      name: 'credentials_list',
      title: 'List vault credentials',
      description:
        'List the vault credentials on this machine: metadata only (id, name, env var), never values. Rows with "allowed": true can be fetched with credential_env; rows with "allowed": false need the user to approve access first, via credential_request.',
      // Metadata only, and nothing is written: safe for a client to call
      // without stopping to ask the user.
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: { type: 'object', properties: {} },
      call: (): AgentCredentialListing[] => {
        // The opacity switch. On (the default) an agent sees every name so it
        // can ask for one by id; off restores v1.7.0, where a credential it was
        // not granted does not exist as far as it can tell.
        const showAll = loadSettings().agentsSeeAllCredentialNames !== false;
        const rows: AgentCredentialListing[] = [];
        for (const r of vault.list()) {
          const allowed = scope === '*' || isCredentialAllowed(scope, r.id);
          if (!allowed && (!showAll || !asker)) continue;
          rows.push({
            id: r.id,
            name: r.name,
            kind: r.kind,
            service: r.service,
            envVar: r.envVar,
            profile: r.profile,
            allowed,
            rotatedAt: r.rotatedAt,
            // No hint on an unpermitted row: a masked value is still four
            // characters of a secret the caller was not granted.
            ...(allowed ? {} : { requestUrl: requestUrl(r.id) }),
          });
        }
        return rows;
      },
    },
    {
      name: 'credential_env',
      title: lockdown ? 'How to run a command with a credential' : 'Fetch a credential as environment variables',
      description: lockdown
        ? 'Credential lockdown is on: this never returns a value. For one allowed credential it returns the env var names it supplies and the exact "hypergate run" line that injects it into the command that needs it. If access has not been granted, this files a request and tells you the URL to give the user.'
        : 'Fetch one allowed credential as environment variables. Returns {env: {VAR: value, …}, value}. Set the env on the process that needs the key (e.g. before re-running a CLI) instead of asking the user to re-authenticate by hand. If access has not been granted, this files a request and tells you the URL to give the user.',
      // Deliberately not read-only. It stamps the credential's last-used time
      // and files a request when access was refused, and more to the point it
      // hands back a live secret: a client that read `readOnlyHint: true` could
      // auto-approve dispensing a key with the user never in the loop.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: { id: { type: 'string', description: 'Credential id, from credentials_list' } },
        required: ['id'],
      },
      // Lockdown and browser sign-ins answer with a command to run, not a key.
      // `credential_env` itself is left to refusals and to events from before the
      // split, which mixed keys shown with keys used.
      recordAs: (data) => ('env' in (data as object) ? 'credential_value' : 'credential_env_line'),
      call: async (args) => {
        const id = String(args.id ?? '').trim();
        const row = vault.get(id);
        if (!row) {
          const r = refusalForMissing({ id, exists: false, distinguish: true, hint: setupHint(id) });
          throw new Error(`${r.error} (code: ${r.code}) Use credentials_list to see what exists.`);
        }
        if (scope !== '*' && !isCredentialAllowed(scope, id)) {
          // The refusal files the request itself, so an agent that never
          // thought to call credential_request still ends up with something
          // the user can act on rather than a dead end.
          const url = fileRequest(id, row.name);
          throw new Error(
            url
              ? `Not allowed (code: not_allowed): this client may not use "${id}". A request has been filed. Ask the user to approve it at ${url}, then try again.`
              : `Not allowed (code: not_allowed): this client may not use "${id}". The user can grant it in Hypergate.`,
          );
        }
        if (lockdown) {
          // The names, never the values: env var names are what an agent needs
          // to reason about a failing CLI, and the run line is the only way a
          // value moves. The value is not even read, and the credential is not
          // stamped as used, because nothing was handed out.
          const programs = row.programs ?? defaultProgramsOf(row);
          return {
            id,
            lockdown: true,
            envVars: Object.keys(credentialEnv(row, '')),
            programs,
            run: lockdownRunLine(id, asker?.id),
            message: `Credential lockdown is on, so the value is not returned. Run the command that needs it through Hypergate: ${lockdownRunLine(id, asker?.id)}${
              programs.length ? ` (it is injected only into: ${programs.join(', ')})` : ' (it is not bound to any program yet; the user can bind one in Hypergate)'
            }.`,
          };
        }
        // A browser sign-in (Gmail) is never a value an agent holds either: it
        // reaches a command through `hypergate run`, as a short-lived token.
        if (row.signin) {
          const line = `hypergate run --agent ${asker?.id ?? '<agent>'} --with ${id} -- <command>`;
          return {
            id,
            session: true,
            envVars: Object.keys(credentialEnv(row, '')),
            run: line,
            message: `"${id}" is a browser sign-in, so no value is returned. Run the command that needs it through Hypergate; it gets a short-lived access token as ${row.envVar}: ${line}`,
          };
        }
        // A sign-in session is never handed out as a value: with it, an agent
        // could mint a long-lived token. It reaches npm only through run.
        if (isNpmSession(row)) {
          return {
            id,
            session: true,
            run: `hypergate run --agent ${asker?.id ?? '<agent>'} --with ${id} -- npm <publish|stage|trust|whoami|view|pack|dist-tag> ...`,
            message: `"${id}" is an npm sign-in session, so its value is not returned. Run npm through Hypergate instead: hypergate run --agent ${asker?.id ?? '<agent>'} --with ${id} -- npm publish ...`,
          };
        }
        if (asker) {
          const agent = agentRoster().find(a => a.id === asker.id);
          if (!agent || !await approveKeys(agent, [id], 'receive the key value') || lockdownOn()) throw new Error('Key handoff not approved.');
        }
        const value = vault.value(id);
        if (value === undefined) throw new Error(`Credential "${id}" has no stored value. Roll it in Hypergate.`);
        vault.touch(id);
        return { id, envVar: row.envVar, env: credentialEnv(row, value), value };
      },
    },
    {
      name: 'credential_request',
      title: 'Request access to a credential',
      description:
        'Ask the user for a credential. Pass "id" for one that is stored but not allowed. For one that is not stored yet, pass "service" (such as "fly"), or "name" and "envVar" for a service Hypergate has no guide for: Hypergate opens a form where the user pastes the key, so it never enters this conversation. Asking grants nothing by itself; ask again once the user is done, and "allowed": true with an "id" means you can use it.',
      // Files pending state, so not read-only — but idempotent: `file()` keys on
      // (agent, credential) and bumps `attempts` rather than adding a row, so
      // asking twice still leaves the user a single decision to make.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'A stored credential id, from credentials_list' },
          service: { type: 'string', description: 'A service whose key is not stored yet, such as fly, stripe or openai' },
          name: { type: 'string', description: 'With envVar: what to call a key for a service Hypergate has no guide for' },
          envVar: { type: 'string', description: 'With name: the environment variable the command reads, such as ACME_API_KEY' },
          profile: { type: 'string', description: 'Which account, when the user has several' },
          reason: {
            type: 'string',
            description: 'One short line on what the key is for. Shown to the user beside the request. Never put a secret in it.',
          },
        },
      },
      call: (args) => {
        const id = String(args.id ?? '').trim();
        if (!id) return newKeys.ask(args, asker, scope);
        const reason = typeof args.reason === 'string' ? args.reason.slice(0, 200) : undefined;
        const row = vault.get(id);
        if (!row) {
          const r = refusalForMissing({ id, exists: false, distinguish: true, hint: setupHint(id) });
          throw new Error(`${r.error} (code: ${r.code}) Use credentials_list to see what exists. ${NEW_KEY_FORMS}`);
        }
        if (args.profile !== undefined && (typeof args.profile !== 'string' || !row.profile || normaliseProfileName(args.profile) !== row.profile))
          throw new Error('The requested credential does not match the profile.');
        // Already granted: say so rather than filing a request the user would
        // open to find nothing to decide.
        if (scope === '*' || isCredentialAllowed(scope, id))
          return { filed: false, allowed: true, message: `Access to "${id}" is already granted. Call credential_env.` };
        const url = fileRequest(id, row.name, reason);
        if (!url) throw new Error('Only a connected agent can request credential access.');
        return {
          filed: true,
          allowed: false,
          url,
          message: `Ask the user to approve access to "${row.name}" at ${url}, then call credential_env again.`,
        };
      },
    },
    {
      name: 'login_request',
      title: 'Ask the user to sign a CLI in',
      description:
        'Ask the user to sign in to npm or GitHub through Hypergate, instead of running "npm login" or "gh auth login" yourself or asking them to. Hypergate opens with a prompt; they sign in with their own passkey, the session goes into the vault (never ~/.npmrc), and it is allowed for you. Then run the command through "hypergate run --agent <you> -- npm ...". For GitHub, pass the exact profile when selecting a personal or organization credential. Returns allowed: true only for an existing local grant, not verified repository access.',
      // Files a request and may bring Hypergate's window forward; idempotent per service.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          service: { type: 'string', enum: Object.keys(LOGIN_SERVICES), description: 'Which CLI to sign in: npm or github.' },
          profile: { type: 'string', description: 'GitHub account label, for example personal or work. Never falls back to another account.' },
          reason: { type: 'string', description: 'One short line on what the sign-in is for, shown to the user (e.g. "publish 5 packages").' },
        },
        required: ['service'],
      },
      call: async (args) => {
        if (!asker) throw new Error('Only a connected agent can ask for a sign-in. Sign in from Hypergate\'s Credentials page.');
        return fileLogin(args.service, asker, scope, typeof args.reason === 'string' ? args.reason : undefined, args.profile);
      },
    },
  ];
};

// ── CLI lifecycle: jobs the daemon runs, and installs agents may request ─────

/**
 * Lifecycle jobs (install / uninstall / repair / reauth). Finishing one clears
 * the detection memo, so the installed list reflects the change on its next
 * poll instead of ten seconds later.
 */
const cliJobs = new CliJobRunner(() => {
  cliMemo = undefined;
  connectMemo = undefined;
}, async job => {
  const tool = knownCli(job.cliId);
  await refreshInstallPath(tool?.command ?? '');
  // Arbitrary registry packages need not expose a binary with the package name.
  if (!tool) return undefined;
  const file = await probeCliManager(tool.command);
  if (!file) return job.name + ' installer exited successfully, but ' + tool.command +
    ' did not pass its version check. Check PATH or try another install method.';
  return undefined;
});

/**
 * Restart every running server that references a credential, so a new value
 * takes effect now instead of the old one failing at some later moment.
 */
const restartCredentialUsers = async (credentialId: string): Promise<string[]> => {
  const restarted: string[] = [];
  for (const cfg of servers) {
    if (!Object.values(cfg.credentialRefs ?? {}).includes(credentialId)) continue;
    if (supervisor.status(cfg.id)?.state === 'ready') {
      await supervisor.restart(cfg);
      restarted.push(cfg.id);
    }
  }
  return restarted;
};

/** Where the person's own gh keeps its config (the same lookup the ambient sweep uses). */
const realGhConfigDir = (): string =>
  process.env.GH_CONFIG_DIR ||
  (process.env.XDG_CONFIG_HOME
    ? join(process.env.XDG_CONFIG_HOME, 'gh')
    : WIN
      ? join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'GitHub CLI')
      : join(homedir(), '.config', 'gh'));

/**
 * Sign in with GitHub (github-login.ts). The target is chosen when the
 * sign-in starts, so the route can show it and gate it under lockdown before
 * any browser opens; `store` only applies that choice.
 */
let githubLoginTarget: { into?: string; profile?: string } = {};
const githubLogin = new GithubLogin({
  gh: () => {
    const file = resolveOnPath('gh');
    return file ? { file, args: [] } : undefined;
  },
  tmpRoot: join(DATA_DIR, 'tmp'),
  realConfigDir: realGhConfigDir(),
  store: async (token, login) => {
    const into = githubLoginTarget.into ? vault.get(githubLoginTarget.into) : undefined;
    if (into) {
      const meta = vault.roll(into.id, token);
      if (!meta) throw new Error(`the credential ${into.id} was deleted during sign-in`);
      grantAfterLogin('github', meta.id);
      return { credentialId: meta.id, replaced: true, restarted: await restartCredentialUsers(meta.id) };
    }
    const meta = vault.create({
      name: githubLoginTarget.profile ? `GitHub login (${githubLoginTarget.profile})` : 'GitHub login',
      profile: githubLoginTarget.profile,
      value: token,
      service: 'github',
      kind: 'token',
      note: `Signed in${login ? ` as ${login}` : ''} with GitHub CLI's OAuth app; reaches every org the account can see.`,
    });
    grantAfterLogin('github', meta.id);
    return { credentialId: meta.id, replaced: false, restarted: [] };
  },
});

// ── sign-ins agents ask for (login-requests.ts, npm-login.ts, raise.ts) ─────
// An agent that needs npm or GitHub signed in asks Hypergate, which opens its
// window with a prompt. The person signs in there, with their own passkey; the
// session goes into the vault, never into ~/.npmrc or gh's config, and reaches
// commands only through `hypergate run`.
const loginRequests = new LoginRequestStore();
const loginUrl = (id: string): string => `http://localhost:${PORT}/#login/${encodeURIComponent(id)}`;
/** When each pending request last brought the window forward, so a retry loop does not keep stealing focus. */
const raisedAt = new Map<string, number>();
const LOGIN_RAISE_EVERY_MS = 60_000;
/** Longer for a key: the person leaves for the provider's site to create one, and may take a while. */
const NEW_KEY_RAISE_EVERY_MS = 10 * 60_000;

/**
 * Put a request in front of the person: the window, else a notification, else
 * nothing (the caller hands out the URL). `onShow` runs only when this call
 * really brings it forward, not when it did so a moment ago.
 */
const bringForward = async (
  id: string,
  everyMs: number,
  title: string,
  body: string,
  onShow?: () => void,
): Promise<FileLoginResponse['shown']> => {
  const last = raisedAt.get(id);
  if (last !== undefined && Date.now() - last <= everyMs) return 'window';
  raisedAt.set(id, Date.now());
  onShow?.();
  if ((await raiseManager({ port: PORT, shellBin: shell.shellBin })) !== 'none') return 'window';
  return shell.notify(title, body) ? 'notification' : 'none';
};

/**
 * Agents a sign-in in progress will be handed to. Filled when the person
 * starts the sign-in from an agent's prompt (after the OS asked them to
 * confirm the grant), emptied when it lands.
 */
const confirmations = new LoginConfirmations();
const loginGrants = new Map<LoginService, Set<string>>();

/** The connected agents, owned by the boot scope below; set there once they are loaded. */
let agentRoster: () => AgentClient[] = () => [];

/** Catalog servers that sign in with OAuth (bundled list), for steering a key ask to a sign-in. */
const oauthCatalogServers = (): Array<{ id: string; name: string }> =>
  REGISTRY.filter((e) => registryConnections(e).some((c) => c.auth === 'oauth')).map((e) => ({ id: e.id, name: e.name }));

/** The sentence that leads from a missing id to the sign-in a command can use instead, when one does. */
const setupHint = (id: string): string | undefined => {
  const route = signInFor({ id }, oauthCatalogServers());
  return route?.covers === 'commands' ? route.instruction : undefined;
};

// ── keys agents need that the vault does not have (new-key-desk.ts) ─────────
const newKeys = new NewKeyDesk({
  store: credentialRequests,
  vault,
  agents: () => agentRoster(),
  saveAgents: (clients) => saveClients(clients),
  lockdown: lockdownOn,
  namesVisible: () => loadSettings().agentsSeeAllCredentialNames !== false,
  authorize: (reason) => shell.authorize(reason),
  recordRefusal: recordLockdownRefusal,
  show: (id, title, body) => bringForward(id, NEW_KEY_RAISE_EVERY_MS, title, body, () => credentialRequests.markShown(id)),
  baseUrl: `http://localhost:${PORT}`,
  signInFor: (named) => signInFor(named, oauthCatalogServers()),
});

/** Give a finished sign-in to the agents that asked for it, and close their requests. */
function grantAfterLogin(service: LoginService, credentialId: string): string[] {
  const asked = loginGrants.get(service) ?? new Set<string>();
  loginGrants.delete(service);
  const granted: string[] = [];
  const clients = agentRoster();
  for (const agentId of asked) {
    const agent = clients.find((c) => c.id === agentId);
    if (!agent) continue;
    agent.credentials = setCredentialAllowed(agent.credentials, credentialId, true, vault.ids());
    granted.push(agent.id);
  }
  if (granted.length) saveClients(clients);
  for (const r of loginRequests.resolveService(service, service === 'github' ? githubLoginTarget.profile : undefined)) raisedAt.delete(r.id);
  return granted;
}

const npmCommand = (): NpmCommand | undefined => {
  const file = resolveOnPath('npm');
  return file ? { file, args: [] } : undefined;
};

/** An npm sign-in session (as opposed to a token someone pasted). */
const isNpmSession = (row: CredentialMeta | undefined): boolean => row?.service === 'npm' && !!row.expiresAt;
const sessionLive = (row: CredentialMeta | undefined): boolean => !!row?.expiresAt && Date.parse(row.expiresAt) > Date.now();

/**
 * The npm user config `hypergate run` points npm at while it holds a session:
 * the person's own settings without credentials, plus `${NPM_TOKEN}`. Rewritten
 * on each use so a change to their ~/.npmrc carries over. Holds no secret.
 */
const npmSessionConfigPath = (): string => {
  const dir = join(DATA_DIR, 'npm');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const real = process.env.NPM_CONFIG_USERCONFIG || process.env.npm_config_userconfig || join(homedir(), '.npmrc');
  let text = '';
  try {
    text = readFileSync(real, 'utf8');
  } catch {
    /* no config of their own */
  }
  const file = join(dir, 'session.npmrc');
  writeFileSync(file, npmSessionUserconfig(text), { mode: 0o600 });
  return file;
};

const npmLogin = new NpmLogin({
  npm: npmCommand,
  tmpRoot: join(DATA_DIR, 'tmp'),
  store: async (token, login, expiresAt) => {
    // One npm session at a time. A new sign-in replaces the old one in place,
    // so its grants carry over, and the old session is ended at the registry.
    const previous = vault.list().find(isNpmSession);
    const note = `npm sign-in${login ? ` as ${login}` : ''}. A two-hour session: Hypergate hands it only to npm (publish, stage, trust, whoami, view, pack, dist-tag) and ends it when it expires.`;
    let id: string;
    if (previous) {
      const old = vault.value(previous.id);
      if (!vault.roll(previous.id, token)) throw new Error('the npm sign-in was deleted while signing in');
      if (old) void revokeNpmSession(npmCommand(), join(DATA_DIR, 'tmp'), old);
      id = previous.id;
    } else {
      id = vault.create({ name: login ? `npm sign-in (${login})` : 'npm sign-in', value: token, service: 'npm', kind: 'token', note }).id;
    }
    vault.setExpiry(id, expiresAt);
    grantAfterLogin('npm', id);
    return { credentialId: id };
  },
});

/**
 * File (or re-ask) a sign-in request for an agent, and put the prompt in
 * front of the person. Already signed in and allowed: say so, file nothing.
 */
const fileLogin = async (
  serviceInput: unknown,
  asker: { id: string; name: string },
  scope: '*' | string[] | undefined,
  reason?: string,
  requestedProfile?: unknown,
): Promise<FileLoginResponse> => {
  const service = loginService(serviceInput);
  if (!service) {
    throw new Error(`Hypergate can run the sign-in for ${Object.keys(LOGIN_SERVICES).join(' and ')}; "${String(serviceInput ?? '')}" is not one of them.`);
  }
  const profile = typeof requestedProfile === 'string' ? normaliseProfileName(requestedProfile) : undefined;
  if (requestedProfile !== undefined && (!profile || service !== 'github'))
    throw new Error('Use a GitHub profile name such as personal or work.');
  if (service === 'github') {
    // Share exact account matching and existing-key consent with credential_request.
    const match = await newKeys.ask({ service, profile, reason }, asker, scope);
    if (match.allowed && match.id) return existingLogin(service, asker.id, match.id);
    if (match.filed) return { filed: true, allowed: false, shown: match.shown ?? 'none', url: match.url, message: match.message };
  } else {
    const ready = vault.list().find(row => isNpmSession(row) && sessionLive(row) && isCredentialAllowed(scope, row.id));
    if (ready) return existingLogin(service, asker.id, ready.id);
  }
  const { request } = loginRequests.file({ service, profile, agentId: asker.id, agentName: asker.name, reason });
  const url = loginUrl(request.id);
  const shown = await bringForward(
    request.id,
    LOGIN_RAISE_EVERY_MS,
    `${asker.name} needs you to sign in to ${request.serviceName}`,
    'Open Hypergate to sign in.',
  );
  return {
    filed: true,
    allowed: false,
    url,
    shown,
    message:
      `Hypergate ${shown === 'window' ? 'opened' : 'is showing'} a prompt asking the user to sign in to ${request.serviceName}. ` +
      `Tell them to finish it in Hypergate${shown === 'none' ? ` at ${url}` : ''}, then repeat this request to get the exact --with credential ID. Do not run a login command yourself.`,
  };
};

/**
 * Delete a credential and everything that points at it: the value, the
 * metadata, agent grants, server references and pending requests (the v0.16.1
 * rule). Shared by the delete route and the session sweeper.
 */
const removeCredential = (id: string): { servers: string[]; agents: string[] } | undefined => {
  if (!vault.delete(id)) return undefined;
  credentialRequests.forgetCredential(id);
  const clients = agentRoster();
  const prunedAgents: string[] = [];
  for (const c of clients) {
    if (!isCredentialAllowed(c.credentials, id)) continue;
    c.credentials = setCredentialAllowed(c.credentials, id, false, vault.ids());
    prunedAgents.push(c.id);
  }
  if (prunedAgents.length) saveClients(clients);
  const prunedServers: string[] = [];
  for (const cfg of servers) {
    const refs = cfg.credentialRefs ?? {};
    const keys = Object.keys(refs).filter((k) => refs[k] === id);
    if (!keys.length) continue;
    for (const k of keys) delete refs[k];
    if (!Object.keys(refs).length) delete cfg.credentialRefs;
    prunedServers.push(cfg.id);
  }
  if (prunedServers.length) saveConfig(servers);
  return { servers: prunedServers, agents: prunedAgents };
};

// ── browser sign-ins that can stand in for a key ─────────────────────────────
// A managed OAuth server whose provider has a profile with `runToken` (Google
// only, today) gets a vault row, so `hypergate run --with gmail` is governed by
// the same grants, program bindings, lockdown and audit as any key. The row has
// no value: the access token is minted from the sign-in's refresh token when a
// command asks for it, and only the access token (about an hour) leaves here.
const signinTokens = new AccessTokenCache();

/** Where a provider's tokens are refreshed. A loopback URL may stand in for it in tests only. */
const signinTokenUrl = (profile: NonNullable<ReturnType<typeof profileOf>>): string => {
  const override = process.env.HYPERGATE_TEST_TOKEN_URL;
  if (override) {
    try {
      const u = new URL(override);
      if (u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1')) return override;
    } catch {
      /* fall through to the real endpoint */
    }
  }
  return profile.runToken!.tokenUrl;
};

/** Make sure a connected sign-in has its row. Called wherever a sign-in completes. */
const syncSigninCredential = (cfg: ManagedServerConfig): void => {
  const profile = profileOf(cfg);
  if (!profile?.runToken || !makeProvider(cfg).hasTokens()) return;
  vault.ensureSignin({
    id: cfg.id,
    name: profile.runToken.credentialName(cfg.name),
    envVar: profile.runToken.envVar,
    serverId: cfg.id,
    provider: profile.id,
  });
};

/** Does this sign-in row still have a sign-in behind it? Cheap: no network. */
const signinIsLive = (row: CredentialMeta): boolean => {
  const cfg = row.signin ? servers.find((s) => s.id === row.signin!.serverId) : undefined;
  return !!cfg && !!makeProvider(cfg).tokens()?.refresh_token;
};

/** A fresh access token for a sign-in row, or why there is none. */
const mintSigninToken = async (
  row: CredentialMeta,
): Promise<{ ok: true; envVar: string; token: string } | { ok: false; reason: 'signed_out' | 'unavailable'; detail: string }> => {
  const cfg = row.signin ? servers.find((s) => s.id === row.signin!.serverId) : undefined;
  const profile = cfg ? profileOf(cfg) : undefined;
  const envVar = profile?.runToken?.envVar;
  if (!cfg || !profile?.runToken || !envVar) return { ok: false, reason: 'signed_out', detail: 'the sign-in is gone' };
  const cached = signinTokens.get(cfg.id);
  if (cached) return { ok: true, envVar, token: cached };
  const provider = makeProvider(cfg);
  const refresh = provider.tokens()?.refresh_token;
  const clientId = resolvedClientId(cfg);
  if (!refresh || !clientId) return { ok: false, reason: 'signed_out', detail: 'not signed in' };
  const minted = await mintAccessToken({
    tokenUrl: signinTokenUrl(profile),
    clientId,
    clientSecret: resolvedClientSecret(cfg),
    refreshToken: refresh,
  });
  if (!minted.ok) {
    // A dead grant is dropped, so the server reads "needs sign-in" instead of
    // failing quietly on every call.
    if (minted.reason === 'signed_out') {
      secretStore(cfg.id).remove('tokens');
      signinTokens.forget(cfg.id);
    }
    return minted;
  }
  signinTokens.set(cfg.id, minted.accessToken, minted.expiresInSeconds);
  return { ok: true, envVar, token: minted.accessToken };
};

/**
 * `hypergate run --with <sign-in id>` with the sign-in gone or never made: the
 * same "not set up" the CLI turns into exit 78, with the one next step.
 */
const signedOutRefusal = (row: CredentialMeta, detail?: string): CredentialRefusal => {
  const cfg = row.signin ? servers.find((s) => s.id === row.signin!.serverId) : undefined;
  const where = cfg ? `${cfg.name} is signed out` : `${row.name} is gone`;
  return {
    code: 'not_set_up',
    id: row.id,
    name: cfg?.name ?? row.name,
    error: `${where}${detail ? ` (${detail})` : ''}. Sign in again in Hypergate (Servers, ${cfg?.name ?? row.name}), then run again.`,
  };
};

/** End expired sign-in sessions: revoke at the registry, then remove from the vault. */
const sweepExpiredSessions = async (): Promise<void> => {
  for (const row of vault.list()) {
    if (!row.expiresAt || sessionLive(row)) continue;
    const value = vault.value(row.id);
    if (value && row.service === 'npm') await revokeNpmSession(npmCommand(), join(DATA_DIR, 'tmp'), value);
    removeCredential(row.id);
  }
};
setInterval(() => void sweepExpiredSessions().catch(() => {}), 60_000).unref();

/** Pending agent install requests: same memory-not-file reasoning as requests.ts. */
const cliInstallRequests = new CliInstallRequestStore();
const serverInstallRequests = new ServerInstallRequestStore();

/** Where a user goes to answer CLI install requests. Clickable from a terminal. */
const cliRequestUrl = (): string => `http://localhost:${PORT}/#cli/requests`;
const serverRequestUrl = (): string => `http://localhost:${PORT}/#servers/requests`;

/** A safe npm package / Homebrew formula name (the same shape cli-search accepts). */
const SAFE_CLI_PACKAGE = /^[@a-zA-Z0-9._/-]{1,214}$/;

/**
 * Turn a job request into the argv the runner may spawn. The command is always
 * assembled here from catalog data (curated entries, or a validated package
 * name in a fixed template) and re-checked against the curated-launcher
 * grammar; nothing from the request body ever reaches a command line as text.
 */
const deriveCliJob = async (
  input: StartCliJobRequest,
): Promise<
  | { cliId: string; name: string; action: CliJobAction; argv: string[]; command: string; script?: CuratedScript }
  | { error: string; status: number }
> => {
  const action = input.action;
  if (!['install', 'uninstall', 'repair', 'upgrade', 'reauth'].includes(action)) return { error: 'unknown action', status: 400 };

  if (action === 'upgrade') {
    // Re-resolve both binaries at execution time; a cached UI choice is not authority.
    const tool = input.cliId && knownCli(String(input.cliId));
    if (!tool) return { error: 'unknown tool: upgrade needs an installed curated cliId', status: 404 };
    const entry = enrichCliInstalls(cliCatalogEntry(tool, process.platform));
    const { plan, argv } = await resolveCliUpgrade(entry, resolveOnPath(tool.command), probeCliManager);
    if (!argv || !plan.command) return { error: plan.reason ?? 'no upgrade route', status: 409 };
    if (input.manager && input.manager !== plan.manager) return { error: 'selected manager does not match this installation', status: 409 };
    return { cliId: entry.id, name: entry.name, action, argv, command: plan.command };
  }

  let entry: CliCatalogEntry | undefined;
  if (input.cliId) {
    const tool = knownCli(String(input.cliId));
    if (tool) entry = enrichCliInstalls(cliCatalogEntry(tool, process.platform));
  }
  if (!entry && input.package && (input.channel === 'npm' || input.channel === 'brew')) {
    const pkg = String(input.package);
    if (!SAFE_CLI_PACKAGE.test(pkg)) return { error: 'invalid package name', status: 400 };
    const install =
      input.channel === 'npm'
        ? { label: 'npm', command: `npm install -g ${pkg}@latest` }
        : { label: 'Homebrew', command: `brew install ${pkg}` };
    entry = enrichCliInstalls({
      id: pkg,
      name: pkg,
      command: pkg,
      description: '',
      category: 'other',
      channel: input.channel,
      package: pkg,
      installs: [install],
    });
  }
  if (!entry) return { error: 'unknown tool: pass a curated cliId, or channel + package', status: 404 };

  if (action === 'reauth') {
    const auth = entry.auth;
    if (!auth) return { error: `${entry.name} has no known sign-in command`, status: 400 };
    if (!auth.runnable) {
      return { error: auth.note ?? `${auth.command} needs an interactive terminal; run it yourself`, status: 409 };
    }
    const argv = auth.command.trim().split(/\s+/);
    // The command is curated data, but hold it to its own grammar anyway: it
    // must invoke this tool's binary with plain word arguments.
    if (argv[0] !== entry.command || argv.some((w) => !/^[a-zA-Z0-9._=-]+$/.test(w)))
      return { error: 'malformed auth command', status: 500 };
    const file = resolveOnPath(entry.command);
    if (!file) return { error: `${entry.command} is not installed`, status: 409 };
    return { cliId: entry.id, name: entry.name, action, argv: [file, ...argv.slice(1)], command: auth.command };
  }

  const route = chooseInstall(entry, input.manager);
  if (!route) {
    return {
      error: input.manager
        ? `no runnable ${input.manager} route for ${entry.name} on this platform`
        : `${entry.name} has no install route Hypergate can run; use the copyable command instead`,
      status: 409,
    };
  }
  const command = action === 'uninstall' ? route.uninstall : action === 'repair' ? (route.repair ?? route.command) : route.command;
  if (!command) return { error: `no ${action} command for the ${route.label} route`, status: 409 };
  // A vendor install script is the one command that needs a shell. It is
  // re-validated here from scratch rather than trusted because the route said
  // so: the string has to be a curated one, in the documented grammar, from an
  // allowlisted host (see parseCuratedScript). `repair` re-runs the installer,
  // which is how these vendors document upgrading in place; `uninstall` never
  // reaches here, since a script route has no derived uninstall to run.
  const script = parseCuratedScript(command);
  if (script) return { cliId: entry.id, name: entry.name, action, argv: [], script, command };
  const argv = parseCuratedCommand(command);
  if (!argv) return { error: `the ${route.label} route is not runnable in-app`, status: 409 };
  return { cliId: entry.id, name: entry.name, action, argv, command };
};

/**
 * The gateway's own CLI tools: every caller may look, and any *agent* may ask
 * for an install; only the user, in the manager, approves and runs one. The
 * master token's owner is the user, who has the UI and `hypergate cli install`,
 * so master callers are told to use those rather than given a request queue to
 * talk to themselves through.
 */
const cliBuiltins = (asker?: { id: string; name: string }): GatewayBuiltinTool[] => [
  {
    name: 'clis_list',
    description:
      'List the command-line tools Hypergate manages on this machine, with version, path and update status when installed. `updateAvailable: true` means a newer stable version exists; `latestVersion` names it. Pass "query" to also search the installable catalog (npm registry + Homebrew formulae) for tools to add. Check here before installing a CLI some other way or asking the user to.',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string', description: 'Optional: search the catalog for tools to install.' } },
    },
    call: async (args) => {
      const query = typeof args.query === 'string' ? args.query.trim() : '';
      const rawClis = await detectClisCached();
      const cliCache = loadToolUpdatesCache();
      const installed = withCliUpdates(rawClis, cliCache).map((c) => ({
        id: c.id,
        name: c.name,
        command: c.command,
        installed: c.found,
        version: c.version,
        path: c.path,
        description: c.description,
        latestVersion: c.latestVersion,
        updateAvailable: c.updateAvailable ?? false,
      }));
      if (!query) return { clis: installed };
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 8000);
      try {
        const found = await searchClis(query, 8, ctrl.signal);
        return {
          clis: installed,
          catalog: found.map((e) => ({
            id: e.id,
            name: e.name,
            command: e.command,
            channel: e.channel,
            package: e.package,
            installed: e.installed ?? false,
            official: e.official,
            description: e.description,
          })),
        };
      } finally {
        clearTimeout(timer);
      }
    },
  },
  {
    name: 'cli_install_request',
    description:
      'Ask the user to install a command-line tool through Hypergate. Pass a curated id from clis_list, or channel ("npm" | "brew") plus package for anything else, and a short reason. Returns a URL to give the user; approving runs the install in Hypergate with a visible log. Filing installs nothing by itself; call clis_list again after approval to see the tool land.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Curated tool id, from clis_list' },
        channel: { type: 'string', enum: ['npm', 'brew'], description: 'For non-curated tools: which catalog the package lives in' },
        package: { type: 'string', description: 'For non-curated tools: the npm package or Homebrew formula' },
        reason: { type: 'string', description: 'One short line on why the tool is needed. Shown to the user.' },
      },
    },
    call: async (args) => {
      if (!asker) throw new Error('Only a connected agent can request a CLI install. You hold the master token: run the install from the manager, or with `hypergate cli install <id>`.');
      const reason = typeof args.reason === 'string' ? args.reason.slice(0, 200) : undefined;
      const id = typeof args.id === 'string' ? args.id.trim() : '';
      const pkg = typeof args.package === 'string' ? args.package.trim() : '';
      const channel = args.channel === 'npm' || args.channel === 'brew' ? args.channel : undefined;
      const tool = id ? knownCli(id) : undefined;
      if (!tool && !(pkg && channel)) {
        throw new Error('Name the tool: a curated id from clis_list, or channel ("npm" | "brew") plus package.');
      }
      if (!tool && !SAFE_CLI_PACKAGE.test(pkg)) throw new Error(`"${pkg}" is not a valid package name.`);
      if (tool) {
        const status = (await detectClisCached()).find((c) => c.id === tool.id);
        if (status?.found)
          return { filed: false, installed: true, message: `${tool.name} is already installed (${status.version ?? 'version unknown'}).` };
      }
      const row = cliInstallRequests.file({
        cliId: tool?.id ?? pkg,
        cliName: tool?.name ?? pkg,
        channel: tool ? undefined : channel,
        package: tool ? undefined : pkg,
        agentId: asker.id,
        agentName: asker.name,
        reason,
      });
      const url = cliRequestUrl();
      return {
        filed: true,
        id: row.id,
        url,
        message: `Ask the user to approve installing ${row.cliName} at ${url}. Hypergate will run the install and show them the log; call clis_list afterwards to confirm.`,
      };
    },
  },
];

/**
 * A one-line summary of how a resolved server would run, for a person deciding
 * whether to approve it. The launch command is the honest answer here: a name
 * and a version say what it claims to be, the command says what will execute.
 */
const runSummary = (entry: RegistryEntry): string => {
  if (entry.runtime === 'remote') return `connect to ${entry.url} (${entry.transport ?? 'http'})`;
  if (entry.runtime === 'docker') return `docker image ${entry.image}`;
  return [entry.command, ...(entry.args ?? [])].join(' ');
};

/** The setup context for this machine: what is on PATH and what is in the vault. */
const machineSetupContext = async (): Promise<{ installedCommands: string[]; storedCredentials: { envVar: string; id: string }[]; catalog: RegistryEntry[] }> => ({
  installedCommands: (await detectClisCached()).filter((c) => c.found).map((c) => c.command),
  storedCredentials: vault
    .list()
    .filter((c) => c.envVar)
    .map((c) => ({ envVar: c.envVar as string, id: c.id })),
  // What the curated catalog knows a server needs, from the merged list.
  catalog: await curatedCatalog.get(),
});

/**
 * The gateway's own MCP-server tools: any caller may resolve a name and see
 * what adding it would take; only an *agent* may file a request, and only the
 * user, in the manager, approves one. Same shape as the CLI and credential
 * tools, and for the same reason — the master token's owner is the user, who
 * already has the Add flow and does not need a queue to talk to themselves
 * through.
 */
const serverBuiltins = (
  asker?: { id: string; name: string },
  allowed: (id: string) => boolean = () => true,
  policy?: import('@hypergate/shared').ToolPolicy,
): GatewayBuiltinTool[] => [
  {
    name: 'connectors_search',
    ...directoryTool,
    call: (args) => {
      // Never start a server for discovery. Use only the supervisor's last listing, with the
      // same allow-list and tool hints as the gateway, including for custom private servers.
      const visible = args.live === true ? supervisor.ids().filter(allowed).flatMap((id) => {
        const status = supervisor.status(id);
        if (status?.state !== 'ready') return [];
        return (status.toolDetails ?? []).filter(t => toolAllowed(policy, id, t.name, t.annotations).ok && appRule(asker?.id)(id, t.annotations) !== 'off')
          .map(t => `${id}${NS}${t.name}`);
      }) : [];
      return searchConnectors(args, visible);
    },
  },
  {
    name: 'server_resolve',
    description:
      'Resolve an MCP server name from the official registry to exactly what would run, pinned to a version, plus what setting it up would take on this machine (runtimes, credentials, sign-ins) and which of those are already satisfied. Read-only: it adds nothing. Use a fully-qualified name like "com.microsoft/azure" — an inexact name comes back with its candidates instead of a guess.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Registry name, ideally fully qualified (e.g. "com.microsoft/azure")' },
        prerelease: { type: 'boolean', description: 'Allow a prerelease version. Off by default: the registry\'s own "latest" is often a beta.' },
      },
      required: ['name'],
    },
    call: async (args) => {
      const name = typeof args.name === 'string' ? args.name.trim() : '';
      if (!name) throw new Error('Name the server to resolve.');
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 30_000);
      try {
        const resolved = await resolveServer(name, { signal: ctrl.signal, allowPrerelease: args.prerelease === true });
        if (!resolved.ok) {
          return resolved.reason === 'ambiguous'
            ? { resolved: false, reason: 'ambiguous', candidates: resolved.candidates, message: `"${name}" matches ${resolved.candidates.length} servers. Pick one and resolve it by its full name.` }
            : { resolved: false, reason: 'not_found', message: `No server in the registry is called "${name}".` };
        }
        const entry = { ...resolved.entry, advice: adviceForServer(resolved.entry) };
        const configured = servers.find(srv => srv.id === entry.id && allowed(srv.id));
        const signedInServer = configured?.runtime === 'remote' && configured.url && configured.url === entry.url &&
          usesOAuth(configured) && !needsAuth(configured) ? { id: configured.id, url: configured.url } : undefined;
        const plan = planSetup(entry, { ...await machineSetupContext(), signedInServer });
        return {
          resolved: true,
          name: resolved.name,
          version: resolved.version,
          runs: runSummary(entry),
          alreadyConfigured: Boolean(configured),
          advice: entry.advice,
          ready: plan.ready,
          steps: plan.steps.map((step) => ({ kind: step.kind, title: step.title, satisfied: step.satisfied, command: step.command, envVar: step.envVar, url: step.url })),
        };
      } finally {
        clearTimeout(timer);
      }
    },
  },
  {
    name: 'server_install_request',
    description:
      'Ask the user to add an MCP server through Hypergate. Pass a registry name and a short reason. Returns a URL to give the user; approving adds the server, starts it, and walks them through anything it still needs (a missing CLI, a credential, a sign-in). Filing adds nothing by itself; call server_resolve again after approval to confirm.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Registry name, ideally fully qualified (e.g. "com.microsoft/azure")' },
        reason: { type: 'string', description: 'One short line on why the server is needed. Shown to the user.' },
        prerelease: { type: 'boolean', description: 'Allow a prerelease version. Off by default.' },
      },
      required: ['name'],
    },
    call: async (args) => {
      if (!asker) throw new Error('Only a connected agent can request a server. You hold the master token: add it from the manager.');
      const name = typeof args.name === 'string' ? args.name.trim() : '';
      if (!name) throw new Error('Name the server to request.');
      const reason = typeof args.reason === 'string' ? args.reason.slice(0, 200) : undefined;
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 30_000);
      let resolved;
      try {
        resolved = await resolveServer(name, { signal: ctrl.signal, allowPrerelease: args.prerelease === true });
      } finally {
        clearTimeout(timer);
      }
      // Resolve before filing: a request the user cannot act on is worse than
      // an error, and an ambiguous name is a question for the agent, not a
      // decision to hand the user.
      if (!resolved.ok) {
        if (resolved.reason === 'ambiguous')
          throw new Error(`"${name}" matches ${resolved.candidates.length} servers (${resolved.candidates.slice(0, 5).join(', ')}). Request one by its full name.`);
        throw new Error(`No server in the registry is called "${name}". Use server_resolve to check the name first.`);
      }
      const entry = { ...resolved.entry, advice: adviceForServer(resolved.entry) };
      if (servers.some((srv) => srv.id === entry.id))
        return { filed: false, alreadyConfigured: true, message: `${entry.name} is already set up on this machine.` };
      if (entry.runnable === false)
        throw new Error(`${entry.name} cannot be run by Hypergate: ${entry.note ?? 'no installable package or endpoint.'}`);

      const plan = planSetup(entry, await machineSetupContext());
      const row = serverInstallRequests.file({
        query: name,
        serverName: resolved.name,
        entry,
        version: resolved.version,
        summary: runSummary(entry),
        outstanding: plan.outstanding.map((step) => step.title),
        agentId: asker.id,
        agentName: asker.name,
        reason,
      });
      const url = serverRequestUrl();
      return {
        filed: true,
        id: row.id,
        url,
        runs: row.summary,
        version: row.version,
        stillNeeded: row.outstanding,
        message: `Ask the user to approve adding ${row.displayName} at ${url}. Hypergate will add and start it${row.outstanding.length ? `, then walk them through: ${row.outstanding.join('; ')}` : ''}. Call server_resolve afterwards to confirm.`,
      };
    },
  },
];

/** The identity the stored grant states about itself. No network, always cheap. */
const accountFromGrant = (cfg: ManagedServerConfig): ServerAccount | undefined => {
  if (cfg.runtime !== 'remote' || cfg.auth === 'none') return undefined;
  const tokens = makeProvider(cfg).tokens();
  if (!tokens?.access_token) return undefined;
  const memo = accountMemo.get(cfg.id);
  if (memo?.token === tokens.access_token) return memo.account;
  const account = accountFromTokens(tokens) ?? cachedAccount(cfg.id);
  accountMemo.set(cfg.id, { token: tokens.access_token, account });
  return account;
};

const fetchJsonOr = async (url: string, signal: AbortSignal, token?: string): Promise<unknown | undefined> => {
  try {
    const res = await fetch(url, {
      signal,
      headers: {
        'User-Agent': 'hypergate',
        Accept: 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    });
    if (!res.ok) return undefined;
    return (await res.json()) as unknown;
  } catch {
    return undefined;
  }
};

/**
 * Ask the provider who this grant belongs to, once.
 *
 * The chain is the MCP/OAuth one: the resource server's RFC 9728 document names
 * its authorization server, whose metadata names a `userinfo` endpoint, which
 * the access token can read. Every hop is optional and every failure is silent —
 * a server with no identity endpoint is a normal server, not a broken one.
 *
 * The token only ever goes to the issuer's own origin (enforced in
 * `userinfoEndpoint`), because the metadata that named the endpoint was fetched
 * without authentication.
 */
const probeAccount = async (cfg: ManagedServerConfig): Promise<ServerAccount | undefined> => {
  const provider = makeProvider(cfg);
  const token = provider.tokens()?.access_token;
  if (!token || !cfg.url) return undefined;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 6000);
  try {
    const resource = new URL(cfg.url);
    // The issuer as the grant itself names it beats discovery when present.
    const fromIss = (() => {
      const iss = decodeJwtClaims(token)?.iss;
      return typeof iss === 'string' ? iss : undefined;
    })();
    const prm = await fetchJsonOr(new URL('/.well-known/oauth-protected-resource', resource.origin).toString(), ctrl.signal);
    const issuers = [fromIss, ...authorizationServersOf(prm), resource.origin].filter(
      (v): v is string => typeof v === 'string' && v.length > 0,
    );

    for (const issuer of [...new Set(issuers)]) {
      let origin: string;
      try {
        origin = new URL(issuer).origin;
      } catch {
        continue;
      }
      for (const wellKnown of ['/.well-known/openid-configuration', '/.well-known/oauth-authorization-server']) {
        const metadata = await fetchJsonOr(new URL(wellKnown, origin).toString(), ctrl.signal);
        const endpoint = userinfoEndpoint(metadata, origin);
        if (!endpoint) continue;
        const account = accountFromUserinfo(await fetchJsonOr(endpoint, ctrl.signal, token));
        if (account) return account;
      }
    }
    return undefined;
  } finally {
    clearTimeout(timer);
  }
};

/**
 * Decorate the supervisor's statuses with the account behind each remote server.
 *
 * Synchronous by design: `/api/servers` is polled every couple of seconds, and
 * must never wait on a provider. A server whose grant says nothing gets one
 * background probe, and the answer shows up on the next poll.
 */
const withAccounts = (list: ServerStatus[]): ServerStatus[] =>
  list.map((s) => {
    const cfg = servers.find((c) => c.id === s.id);
    if (!cfg || cfg.runtime !== 'remote' || cfg.auth === 'none') return s;
    const effective = { ...s, auth: usesOAuth(cfg) ? 'oauth' : cfg.auth };
    const signedIn = makeProvider(cfg).hasTokens();
    const signedInBefore = signedIn || !!secretStore(cfg.id).load(K_SIGNED_IN_BEFORE) || !!cachedAccount(cfg.id);
    if (!signedIn) return { ...effective, signedInBefore };
    const account = accountFromGrant(cfg);
    if (account) return { ...effective, signedIn, signedInBefore, account };
    // Nothing free to show. Ask the provider once, in the background.
    if (!accountProbed.has(cfg.id)) {
      accountProbed.add(cfg.id);
      void probeAccount(cfg)
        .then((found) => {
          if (!found) return;
          cacheAccount(cfg.id, found);
          // The memo already recorded "nothing found" for this token; drop it,
          // or the answer we just fetched would never be read back.
          accountMemo.delete(cfg.id);
        })
        .catch(() => {
          /* an unidentifiable account is not an error */
        });
    }
    return { ...effective, signedIn, signedInBefore };
  });

/**
 * Fill in the last log line for a server whose in-memory ring is empty.
 *
 * The supervisor's ring starts empty on every boot, but the durable rows do
 * not, so without this the collapsed rows would go blank after a restart and
 * fill back in one server at a time as each said something. One indexed
 * `LIMIT 1` per server per poll, and only for the servers that need it.
 */
const withLastLog = (list: ServerStatus[]): ServerStatus[] =>
  list.map((s) => (s.lastLog || !store ? s : { ...s, lastLog: store.logs(s.id, 1)[0]?.line }));

// Set to a debounced store writer in HTTP mode; stays a no-op in stdio mode so a
// transient `--stdio` spawn never clobbers the resident daemon's aggregates.
let persistAnalytics: () => void = () => {};
const supervisor = new Supervisor({
  onUsage: (e) => {
    // Queue the raw call for durable history (O(1)); the SQLite write is batched
    // into the debounced flush so the gateway's hot path never touches the disk.
    store?.appendEvent(e);
    persistAnalytics();
  },
  onLog: (serverId, line) => {
    store?.appendLog(serverId, line);
    persistAnalytics();
  },
  // The supervisor connects remote servers with this provider (attaches + refreshes
  // the bearer token); the interactive login is driven by the daemon's OAuth routes.
  authProviderFor: (cfg) => (cfg.runtime === 'remote' && usesOAuth(cfg) ? makeProvider(cfg) : undefined),
  // Keep bearer credentials in the daemon's keychain/file store; core only sees
  // the short-lived header needed to connect and never persists or logs it.
  authHeadersFor: (cfg) => {
    if (cfg.runtime !== 'remote' || cfg.auth !== 'token' || usesOAuth(cfg)) return undefined;
    const token = storedBearerToken(cfg);
    return token ? { Authorization: `Bearer ${token}` } : undefined;
  },
  // Enforces per-server resource limits by spawning through `hypergate
  // sandbox-exec`. Undefined when the shell is not installed, in which case a
  // limited server starts unsandboxed and says so in its logs.
  launcher: shell.shellBin(),
  // Resolve a config's credentialRefs (ENV_VAR → credential id) from the vault
  // at spawn time, so servers.json holds references and rolling a credential
  // re-keys the server on its next (re)start. A ref whose credential is gone
  // simply resolves to nothing; the server starts without it and fails with the
  // provider's own error, which names the missing var better than we could.
  secretsFor: (cfg) => {
    const out: Record<string, string> = {};
    for (const [envName, credId] of Object.entries(cfg.credentialRefs ?? {})) {
      if (!isValidEnvVar(envName)) continue;
      const value = vault.value(credId);
      if (value === undefined) continue;
      out[envName] = value;
      vault.touch(credId);
    }
    return out;
  },
});
let servers = loadConfig();

// ── ambient credentials, watch and alerts ──────────────────────────────────
// The sweep finds logins tools keep outside the vault, the watcher notices new
// ones (and new CLIs) appearing, and alerts tell the person and, when a webhook
// is configured, their team. See ambient-service.ts; index.ts only wires it.
// HYPERGATE_AMBIENT_HOME points the sweep at a scratch home (smoke tests), and
// then reads no inherited environment either, so a test never sees real keys.
const AMBIENT_HOME = process.env.HYPERGATE_AMBIENT_HOME;
const ambient = createAmbientService({
  dataDir: DATA_DIR,
  home: AMBIENT_HOME ?? homedir(),
  platform: process.platform,
  env: AMBIENT_HOME ? {} : process.env,
  vault,
  catalog: KNOWN_CLIS.map((c) => ({ id: c.id, name: c.name, command: c.command })),
  resolve: (command) => resolveOnPath(command),
  npmPrefix: async () => {
    const npm = resolveOnPath('npm');
    if (!npm) return undefined;
    try {
      const viaCmd = WIN && /\.(cmd|bat)$/i.test(npm);
      const { stdout } = viaCmd
        ? await pexecFile(process.env.ComSpec ?? 'cmd.exe', ['/c', npm, 'prefix', '-g'], { timeout: 8000, windowsHide: true })
        : await pexecFile(npm, ['prefix', '-g'], { timeout: 8000, windowsHide: true });
      return stdout.trim() || undefined;
    } catch {
      return undefined;
    }
  },
  run: async (cmd) => {
    // Vendor commands (`gh auth token`, `gh auth logout`) by resolved path,
    // never through a shell. stdout can be a token: it is returned, not logged.
    const file = resolveOnPath(cmd.file);
    if (!file) return { ok: false, stdout: '' };
    try {
      const { stdout } = await pexecFile(file, cmd.args, { timeout: 20_000, windowsHide: true, maxBuffer: 1_000_000 });
      return { ok: true, stdout };
    } catch {
      return { ok: false, stdout: '' };
    }
  },
  notify: (title, body) => shell.notify(title, body),
  keychain: {
    available: () => useKeychain(),
    get: (k) => shell.secretGet(k),
    set: (k, v) => shell.secretSet(k, v),
    delete: (k) => shell.secretDelete(k),
  },
  settings: () => loadSettings(),
  post: async (url, body) => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    return res.ok;
  },
  origin: { host: hostname(), user: userInfo().username, platform: process.platform, version: VERSION },
  rolled: async (credentialId) => {
    for (const cfg of servers) {
      if (!Object.values(cfg.credentialRefs ?? {}).includes(credentialId)) continue;
      if (supervisor.status(cfg.id)?.state === 'ready') await supervisor.restart(cfg);
    }
  },
  record: (tool, ok, error) =>
    supervisor.record({
      at: new Date().toISOString(),
      serverId: BUILTIN_NS,
      server: 'Hypergate',
      tool,
      client: 'manager UI',
      ok,
      ms: 0,
      bytesIn: 0,
      bytesOut: 0,
      ...(error ? { error } : {}),
    }),
  log: (line) => process.stderr.write(`${line}\n`),
  intervalMs: Number(process.env.HYPERGATE_WATCH_INTERVAL_MS ?? 30_000),
  windowMs: Number(process.env.HYPERGATE_ALERT_WINDOW_MS ?? 5_000),
});
const statusFor = (cfg: ManagedServerConfig): ServerStatus | undefined => {
  const status = supervisor.status(cfg.id);
  if (!status || cfg.runtime !== 'remote') return status;
  return { ...status, auth: usesOAuth(cfg) ? 'oauth' : cfg.auth };
};

const startEnabled = async (): Promise<void> => {
  for (const s of servers) {
    // A server the user stopped stays in the roster, just not running: `list()`
    // is what /api/servers serves, so skipping it entirely made a stopped server
    // disappear from the UI on the next boot while still living in servers.json.
    if (!s.enabled) {
      supervisor.register(s);
      continue;
    }
    // Don't attempt a token-less remote connect — just surface it as authorizing.
    if (needsAuth(s)) {
      const error = s.auth === 'token' && !usesOAuth(s) ? `Paste a ${s.name} access token to connect.` : undefined;
      supervisor.markAuthorizing(s, error);
    }
    else await supervisor.start(s);
  }
};

/**
 * Drive the MCP OAuth flow for a remote server. Returns `{ authorized }` when
 * tokens already exist (or were just minted), otherwise `{ authUrl }` — the
 * browser URL the user must open to sign in. `authorizationCode` completes the
 * exchange on the callback.
 */
const runOAuth = async (
  cfg: ManagedServerConfig,
  authorizationCode?: string,
): Promise<{ authorized: boolean; authUrl?: string; error?: string }> => {
  const provider = makeProvider(cfg);
  try {
    if (authorizationCode) {
      const done = await auth(provider, { serverUrl: cfg.url ?? '', authorizationCode });
      if (done !== 'AUTHORIZED') return { authorized: false, error: 'token exchange did not complete' };
      provider.clearFlowState();
      return { authorized: true };
    }
    // Fresh authorize: clear any stale PKCE/state so we always start clean.
    provider.clearFlowState();
    const result = await auth(provider, { serverUrl: cfg.url ?? '' });
    if (result === 'AUTHORIZED') return { authorized: true };
    return { authorized: false, authUrl: provider.lastAuthorizationUrl() };
  } catch (e) {
    let msg = e instanceof Error ? e.message : String(e);
    // The common gotcha: the provider needs a pre-registered app (id [+ secret]).
    // Answer with what the user can do about it, in the app, rather than with the
    // env vars a packager would use.
    if (/dynamic client registration/i.test(msg) && !resolvedClientId(cfg))
      msg = `${cfg.name} doesn't register apps automatically, so browser sign-in needs a one-time OAuth app. Set one up in Hypergate (it takes a couple of minutes and uses the callback ${OAUTH_REDIRECT}), or connect with a token instead.`;
    return { authorized: false, error: msg };
  }
};

/**
 * Ask the provider again, for a different set of scopes, without touching the
 * working sign-in: the old tokens stay until new ones arrive from the browser.
 * (`auth()` would see tokens and return at once, which is why this builds the
 * authorization request itself and lets the usual callback finish it.)
 */
const beginConsent = async (cfg: ManagedServerConfig): Promise<{ authUrl?: string; error?: string }> => {
  const provider = makeProvider(cfg);
  const clientInformation = provider.clientInformation();
  if (!clientInformation) return { error: `${profileOf(cfg)?.notConfigured ?? 'No OAuth app is set up for this server.'}` };
  try {
    provider.clearFlowState();
    const info = await discoverOAuthServerInfo(cfg.url ?? '');
    const { authorizationUrl, codeVerifier } = await startAuthorization(info.authorizationServerUrl, {
      metadata: info.authorizationServerMetadata,
      clientInformation,
      redirectUrl: provider.redirectUrl,
      scope: provider.clientMetadata.scope,
      state: provider.state(),
    });
    provider.saveCodeVerifier(codeVerifier);
    provider.redirectToAuthorization(authorizationUrl);
    return { authUrl: provider.lastAuthorizationUrl() };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
};

/**
 * Persist a validated server and get it running (or waiting for a sign-in).
 *
 * The shared tail of every path that adds a server: the browser's Add flow
 * and an approved agent request differ entirely in what they trust and how
 * they validate, and not at all in what they then do. Keeping the effect in
 * one place is what stops an approved request from quietly skipping the
 * OAuth kick-off the Add dialog performs.
 */
const commitServer = async (cfg: ManagedServerConfig): Promise<ServerStatus> => {
  const isRemote = cfg.runtime === 'remote';
  servers.push(cfg);
  saveConfig(servers);

  // Remote + OAuth: kick off the browser flow. If tokens already exist
  // (re-add), connect straight away; otherwise return the sign-in URL.
  if (isRemote && usesOAuth(cfg)) {
    const result = await runOAuth(cfg);
    if (result.authorized) {
      syncSigninCredential(cfg);
      await supervisor.start(cfg);
      return statusFor(cfg) as ServerStatus;
    }
    supervisor.markAuthorizing(cfg);
    signIns.set(cfg.id, 'waiting');
    return { ...statusFor(cfg), authUrl: result.authUrl, error: result.error } as ServerStatus;
  }

  if (isRemote && cfg.auth === 'token' && !storedBearerToken(cfg)) {
    return supervisor.markAuthorizing(cfg, `Paste a ${cfg.name} access token to connect.`);
  }
  if (cfg.enabled) await supervisor.start(cfg);
  return (statusFor(cfg) ?? { id: cfg.id, state: 'stopped' }) as ServerStatus;
};

/** Progress of the sign-ins under way, read by the connecting page. */
const signIns = new SignIns();
const openTarget = new OpenTarget();

/** Second half of a browser sign-in: trade the code for a grant, then connect. */
const finishSignIn = async (cfg: ManagedServerConfig, code: string): Promise<void> => {
  const result = await runOAuth(cfg, code);
  if (!result.authorized) {
    signIns.set(cfg.id, 'failed', result.error ?? 'The sign-in did not finish.');
    return;
  }
  // A fresh grant may be a different person; the old label must not stick.
  forgetAccount(cfg.id);
  signinTokens.forget(cfg.id);
  secretStore(cfg.id).save(K_SIGNED_IN_BEFORE, '1');
  const live = servers.find((s) => s.id === cfg.id);
  if (!live) return;
  // A re-consent for a permission has finished: what was asked for is now in force.
  const asked = pendingPermissions(live.id);
  if (asked) {
    live.permissions = asked;
    secretStore(live.id).remove(K_PENDING_PERMISSIONS);
  }
  syncSigninCredential(live);
  live.enabled = true;
  saveConfig(servers);
  // `start` marks the server as starting before it first waits, so the page
  // never sees a gap between the sign-in and the connection.
  const started = supervisor.start(live);
  signIns.set(live.id, 'signed-in');
  await started;
};

/** Find the managed remote server whose live OAuth flow used this CSRF `state`. */
const serverForState = (state: string): ManagedServerConfig | undefined =>
  servers.find((s) => s.runtime === 'remote' && secretStore(s.id).load('state') === state);

/**
 * Is a resident daemon already serving on our port?
 *
 * Deliberately cheap and deliberately quiet: one `/health` GET on a short leash,
 * and any failure at all means "no daemon", because the only thing riding on the
 * answer is whether a stdio spawn proxies or runs its own servers.
 */
const residentDaemon = async (): Promise<boolean> => {
  try {
    const res = await fetch(`http://localhost:${PORT}/health`, { signal: AbortSignal.timeout(1500) });
    if (!res.ok) return false;
    const body = (await res.json()) as { ok?: boolean };
    return body.ok === true;
  } catch {
    return false;
  }
};

/**
 * The credential a stdio spawn presents to the resident gateway.
 *
 * `HYPERGATE_TOKEN` when the shell launched us, else — if the spawn declared a
 * name via `HYPERGATE_STDIO_AGENT` — a scoped agent token fetched from the
 * daemon, else the master token from the keychain.
 *
 * The middle case is what a packaged bundle uses (the .mcpb runs `--stdio` with
 * `HYPERGATE_STDIO_AGENT=claude-desktop`). It matters because the alternative is
 * the master token: an agent shows up in the manager under its own name, reaches
 * only the servers it's allowed, and can be revoked on its own. It is created on
 * first use, which is the same bargain the connect button makes.
 *
 * Only when the spawn asks for it, though: a bare `hypergated --stdio` keeps the
 * master token it has always used, rather than quietly minting an identity
 * nobody asked for.
 */
const stdioToken = async (): Promise<string> => {
  if (process.env.HYPERGATE_TOKEN) return process.env.HYPERGATE_TOKEN;
  const key = process.env.HYPERGATE_STDIO_AGENT?.trim();
  if (key) {
    try {
      const res = await fetch(`http://localhost:${PORT}/api/clients/resolve`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ key, create: true }),
        signal: AbortSignal.timeout(3000),
      });
      if (res.ok) {
        const agent = (await res.json()) as { token?: string };
        if (agent.token) return agent.token;
      }
    } catch {
      /* fall through to the master token */
    }
  }
  return loadToken();
};

/**
 * The stdio gateway, attached to the daemon that is already running.
 *
 * Returns false when there is nothing to attach to, so the caller can fall back
 * to being a standalone gateway.
 */
const startStdioProxy = async (): Promise<boolean> => {
  if (process.env.HYPERGATE_STDIO_PROXY === '0') return false;
  if (!(await residentDaemon())) return false;
  try {
    const token = await stdioToken();
    const transport = new StreamableHTTPClientTransport(new URL(`http://localhost:${PORT}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    });
    const upstream = new Client({ name: 'hypergate-stdio-proxy', version: VERSION }, { capabilities: {} });
    await upstream.connect(transport);
    // Everything that can fail, and everything worth logging, happens *before*
    // stdio starts serving. Connecting the transport first meant the proxy could
    // answer a client's `tools/list` while the round-trip below was still in
    // flight, so a harness that acted on the first response and exited could
    // race the line that says which daemon we attached to. Whoever gets an
    // answer has now certainly seen it.
    const { tools } = await upstream.listTools();
    process.stderr.write(`hypergated gateway (stdio → resident daemon on ${PORT}) up — ${tools.length} tool(s)\n`);
    const proxy = createProxy(upstream, gatewayIdentity(VERSION));
    await proxy.connect(new StdioServerTransport());
    return true;
  } catch (e) {
    // A daemon that answered /health but refused the gateway is worth saying out
    // loud: the usual cause is a token mismatch, and silently starting a second
    // fleet instead would hide it behind tools that mysteriously work.
    process.stderr.write(`hypergated: could not attach to the daemon on ${PORT} (${e instanceof Error ? e.message : e}); starting a private gateway instead\n`);
    return false;
  }
};

// ── stdio gateway mode (the single aggregated endpoint for harnesses) ──────
//
// Two shapes, decided at spawn time: proxy to the resident daemon when there is
// one (so every harness on the machine shares one fleet of servers), else start
// the enabled servers here and be the gateway (so `hypergated --stdio` still
// works on a machine where nothing else is running).
//
// Boot is sequenced with promises rather than top-level `await` throughout this
// file. Not style: a CommonJS module cannot express top-level await, and the
// standalone build (Node SEA, see scripts/build-standalone.mjs) requires its
// entry point to be CommonJS. The ordering guarantees are identical.
if (STDIO_MODE) {
  void startStdioProxy().then(async (proxied) => {
    if (proxied) return;
    await startEnabled();
    const gateway = createGateway(
      supervisor,
      gatewayIdentity(VERSION),
      // A local stdio spawn is the user's own process: master-equivalent scope.
      {
        caller: 'stdio (local)',
        rules: gatewayRules(),
        builtins: [...credentialBuiltins('*'), ...cliBuiltins()],
        instructions: gatewayInstructions({ lockdown: lockdownOn() }),
        guard: secretGuard,
      },
    );
    await gateway.connect(new StdioServerTransport());
    // stdout is the MCP channel now; logs must go to stderr only.
    process.stderr.write(`hypergated gateway (stdio) up — ${supervisor.ids().length} server(s)\n`);
  });
} else {
  // ── HTTP: management API + web UI + streamable-HTTP MCP gateway ──────────
  // Restore analytics before serving so the first response already reflects
  // history. The tail matches the supervisor's in-memory event ring (EVENT_CAP);
  // everything older stays queryable via /api/usage/events.
  const EVENT_TAIL = 2000;
  supervisor.hydrate(store ? store.loadSnapshot(EVENT_TAIL) : loadLegacyAnalytics());

  /** Persist queued events/logs + the rolled-up aggregates. Cheap and idempotent. */
  const flushStore = (): void => {
    try {
      if (store) {
        store.flush(supervisor.snapshot());
        return;
      }
      mkdirSync(DATA_DIR, { recursive: true });
      writeFileSync(ANALYTICS_PATH, JSON.stringify(supervisor.snapshot()));
    } catch {
      /* best-effort; analytics are non-critical */
    }
  };
  persistAnalytics = debounce(flushStore, 2000);

  /**
   * The audit log for the last `hours`, plus enough before it to tell a new
   * caller or a first destructive call from a familiar one. Flushes first so a
   * call made a second ago is already in it.
   */
  const auditEvents = (hours: number): UsageEvent[] => {
    flushStore();
    const since = new Date(Date.now() - Math.max(hours, 24 * 7) * 3_600_000).toISOString();
    if (store) return store.events({ since, limit: 5000 });
    return supervisor.snapshot().events.filter((e) => e.at >= since);
  };
  const insightsFor = (hours: number): InsightsResponse => {
    const events = auditEvents(hours);
    const cutoff = Date.now() - hours * 3_600_000;
    const recent = events.filter((e) => Date.parse(e.at) >= cutoff);
    return {
      windowHours: hours,
      insights: computeInsights(events, { windowHours: hours }),
      blocked: recent.filter((e) => e.blocked).length,
      destructive: recent.filter((e) => e.destructive && !e.blocked).length,
    };
  };

  /**
   * `hypergate__audit_review`: the audit log, condensed for the agent the user
   * already runs. Hypergate decides what is worth reading (fixed rules); the
   * agent reads it and explains it. No model is called by the daemon.
   */
  const auditBuiltins = (): GatewayBuiltinTool[] => [
    {
      name: 'audit_review',
      title: 'Review the audit log',
      description:
        "Summarise what every agent and person did through this Hypergate gateway: calls per caller, tools that can change things, calls Hypergate blocked (a vault key in the arguments, or a tool the caller is not allowed), and rule-based insights. Call it when the user asks what their agents have been doing or whether anything looks wrong, then tell them what matters in a few sentences, most important first. Say plainly when nothing stands out.",
      inputSchema: {
        type: 'object',
        properties: { hours: { type: 'number', description: 'How far back to look, in hours (default 24, max 168).' } },
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
      call: (args) => {
        const hours = Math.min(168, Math.max(1, Number(args.hours) || 24));
        const cutoff = Date.now() - hours * 3_600_000;
        const events = auditEvents(hours).filter((e) => Date.parse(e.at) >= cutoff);
        const callers = new Map<string, { calls: number; errors: number; blocked: number; destructive: number; servers: Set<string> }>();
        for (const e of events) {
          const c = callers.get(e.client) ?? { calls: 0, errors: 0, blocked: 0, destructive: 0, servers: new Set<string>() };
          c.calls++;
          if (!e.ok && !e.blocked) c.errors++;
          if (e.blocked) c.blocked++;
          if (e.destructive && !e.blocked) c.destructive++;
          c.servers.add(e.serverId);
          callers.set(e.client, c);
        }
        const brief = (e: UsageEvent) => ({ at: e.at, caller: e.client, tool: `${e.serverId}__${e.tool}`, ...(e.error ? { reason: e.error } : {}) });
        return {
          window: `last ${hours}h`,
          totals: {
            calls: events.length,
            errors: events.filter((e) => !e.ok && !e.blocked).length,
            blocked: events.filter((e) => e.blocked).length,
            destructive: events.filter((e) => e.destructive && !e.blocked).length,
          },
          insights: insightsFor(hours).insights.map(({ severity, title, detail, count }) => ({ severity, title, detail, count })),
          callers: [...callers.entries()].map(([name, c]) => ({ name, calls: c.calls, errors: c.errors, blocked: c.blocked, destructive: c.destructive, servers: [...c.servers] })),
          blockedCalls: events.filter((e) => e.blocked).slice(0, 20).map(brief),
          destructiveCalls: events.filter((e) => e.destructive && !e.blocked).slice(0, 20).map(brief),
          note: 'Destructive means the server did not declare the tool read-only; it is the server’s own claim. Blocked calls never reached a server.',
        };
      },
    },
  ];

  // Age off old rows on boot, then once a day for a long-running daemon.
  store?.prune();
  const pruneTimer = setInterval(() => store?.prune(), 24 * 60 * 60 * 1000);
  pruneTimer.unref();

  for (const sig of ['SIGINT', 'SIGTERM', 'beforeExit'] as const) {
    process.once(sig, () => {
      flushStore();
      store?.close();
      if (sig !== 'beforeExit') process.exit(0);
    });
  }

  // Connected agents (scoped gateway tokens). Bumping lastUsed is debounced.
  let clients = loadClients();
  agentRoster = () => clients;
  credentialRequests.restore((agentId, credentialId) => {
    const agent = clients.find((c) => c.id === agentId);
    const credential = vault.get(credentialId);
    if (!agent || !credential || isCredentialAllowed(agent.credentials, credentialId)) return undefined;
    return { agentName: agent.name, credentialName: credential.name };
  }, (agentId, key) => {
    const agent = clients.find((c) => c.id === agentId);
    if (!agent) return undefined;
    try {
      // Checked again, not trusted: the file could predate a rule. A custom
      // name was never saved, so the variable stands in for it.
      return { agentName: agent.name, ...parseNewKeyAsk(key.service ? { service: key.service } : { name: key.envVar, envVar: key.envVar }) };
    } catch {
      return undefined;
    }
  });
  const persistClients = debounce(() => saveClients(clients), 1500);
  // Update migration: an agent saved under one of Nekko Agent's earlier names
  // (Kotrain, Agent Nekko, ...) becomes "Nekko Agent", so the app, which now
  // connects as `nekko-agent`, finds its own token and permissions again.
  if (!STDIO_MODE) {
    const renamed = migrateLegacyAgentNames(clients);
    if (renamed.length) {
      saveClients(clients);
      process.stderr.write(`[migrate] agent ${renamed.join(', ')} is now "Nekko Agent" (saved under an earlier name)
`);
    }
  }

  // Agent instruction files (see instructions.ts). The key a harness's block
  // names is the stable stem of the agent connected *as* that harness, so the
  // `hypergate run --agent` line keeps resolving after the agent is re-created;
  // with no such agent, the harness id, which `--agent` resolves once one is
  // connected under that name.
  const agentInstructions = new AgentInstructions(homedir(), join(DATA_DIR, 'instructions-backup'));
  const instructionsAgentKey = (h: InstructionsHarness): string => {
    const byTarget = clients.find((c) => c.target && h.targets.includes(c.target));
    const byName = matchAgents(clients, h.id);
    const agent = byTarget ?? (byName.length === 1 ? byName[0] : undefined);
    return agent ? agent.id.replace(/-[0-9a-f]{4}$/, '') : h.id;
  };

  // Repair PATH before anything reads it.
  //
  // Started by launchd (the macOS login item) or a desktop session, this process
  // inherits a stub `PATH` with no Homebrew, nvm, cargo or bun on it, and the
  // same value answers three questions: which CLIs exist, which install route
  // can run, and what every stdio server we spawn inherits (core's `baseEnv`
  // copies it). On one Mac that meant 1 of 23 CLIs detected and no `npx` for
  // any managed server. See login-path.ts. Costs nothing when the daemon was
  // started from a terminal, because then there is nothing to repair.
  const pathRepaired = resolveUserPath()
    .then(({ path, source }) => {
      if (source === 'inherited') return;
      process.env.PATH = path;
      // Anything already answered was answered against the stub.
      cliMemo = undefined;
      launcherMemo = undefined;
      process.stderr.write(
        `[boot] PATH looked like an OS stub; repaired from ${source} (${path.split(delimiter).filter(Boolean).length} entries)\n`,
      );
    })
    .catch(() => {
      /* never block boot on this: a stub PATH still runs, just knowing less */
    });

  // Start managed servers in the background while the human-facing supervisor
  // becomes available immediately. The UI must show servers transitioning to
  // running instead of withholding itself until every server is ready. Servers
  // wait for the PATH repair, since a stdio child that cannot find `npx` fails
  // to start at all and would only be retried by hand.
  let bootComplete = false;
  // A sign-in made before its row existed (or with the row deleted by hand) gets it back.
  for (const cfg of servers) {
    try {
      syncSigninCredential(cfg);
    } catch {
      /* a broken grant must not stop the daemon booting */
    }
  }
  const booted = pathRepaired
    .then(() => startEnabled())
    .then(() => {
      bootComplete = true;
    })
    .catch((error) => {
      bootComplete = true;
      process.stderr.write(`[boot] managed server startup failed: ${error instanceof Error ? error.message : String(error)}\n`);
    });
  const TOKEN = process.env.HYPERGATE_TOKEN ?? loadToken();
  const json = (res: ServerResponse, status: number, body: unknown): void => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const readBody = (req: IncomingMessage): Promise<string> =>
    new Promise((resolve) => {
      let data = '';
      req.on('data', (c) => {
        data += c;
        if (data.length > 4_000_000) req.destroy();
      });
      req.on('end', () => resolve(data));
    });
  const bearer = (req: IncomingMessage): string => {
    const h = req.headers.authorization ?? '';
    return h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  };
  const tokenEq = (a: string, b: string): boolean =>
    a.length > 0 && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

  // Resolve the caller's scope from the bearer token alone (no body needed, so an
  // unauthorized request still 401s before we parse). Master token = full access;
  // a named agent token = that agent's per-server allow-list.
  type Scope = { kind: 'master' } | { kind: 'agent'; agent: AgentClient };
  const authScope = (req: IncomingMessage): Scope | null => {
    if (process.env.HYPERGATE_NO_AUTH === '1') return { kind: 'master' };
    const got = bearer(req);
    if (!got) return null;
    if (tokenEq(got, TOKEN)) return { kind: 'master' };
    const agent = clients.find((c) => tokenEq(got, c.token));
    return agent ? { kind: 'agent', agent } : null;
  };
  // Best-effort caller identity for analytics. The gateway is stateless (a fresh
  // instance per request), so we can't correlate by session; instead we capture
  // the MCP handshake's clientInfo on `initialize` and attribute the tool calls
  // that follow to that client. Falls back to an X-Client-Name header or the
  // User-Agent. All local; nothing leaves the machine.
  let lastClient: { name: string; at: number } | undefined;
  const shortUa = (ua: string): string => {
    const first = ua.split(/[\s/]/)[0]?.trim();
    return first ? first : 'http client';
  };
  const callerFor = (req: IncomingMessage, body: unknown): string => {
    const b = body as { method?: string; params?: { clientInfo?: { name?: string; version?: string } } } | undefined;
    if (b?.method === 'initialize') {
      const ci = b.params?.clientInfo;
      const name = ci?.name ? `${ci.name}${ci.version ? ` ${ci.version}` : ''}` : undefined;
      if (name) lastClient = { name, at: Date.now() };
    }
    if (lastClient && Date.now() - lastClient.at < 10 * 60_000) return lastClient.name;
    const hdr = req.headers['x-client-name'];
    if (typeof hdr === 'string' && hdr.trim()) return hdr.trim();
    return shortUa(req.headers['user-agent'] ?? '');
  };

  const gatewayInfo = (): GatewayInfo => {
    const url = `http://localhost:${PORT}/mcp`;
    return {
      url,
      token: TOKEN,
      stdioCommand: 'hypergated --stdio',
      clientSnippet: {
        mcpServers: { 'hypergate': { type: 'http', url, headers: { Authorization: `Bearer ${TOKEN}` } } },
      },
      stdioSnippet: { mcpServers: { 'hypergate': { command: 'hypergated', args: ['--stdio'] } } },
      uiUrl: `http://localhost:${PORT}/`,
    };
  };

  // An agent + its ready-to-paste connect snippet (scoped to the agent's token).
  const agentInfo = (a: AgentClient): AgentClientInfo => {
    const url = `http://localhost:${PORT}/mcp`;
    return {
      ...a,
      url,
      connectCommand: formatCommand(
        'claude',
        connectArgv('claude-code', { url, token: a.token })!.add,
        defaultShellFor(process.platform),
      ),
      clientSnippet: {
        mcpServers: { [ENTRY_NAME]: { type: 'http', url, headers: { Authorization: `Bearer ${a.token}` } } },
      },
    };
  };

  /**
   * The command a client can run to fetch this agent's headers, when running it
   * here actually works.
   *
   * Two conditions, both necessary. `hypergate` has to be on PATH, because the
   * client will resolve the same bare word later. And it has to *answer*: an
   * older shell binary on PATH has no `mcp-headers` subcommand, and writing a
   * config that calls it would leave the client unable to connect at all —
   * strictly worse than the token it would otherwise have stored. So we run it
   * once, for real, and only hand it out if headers come back.
   *
   * Memoised per daemon run (the answer is about the binary, not the agent),
   * with a short TTL so installing the CLI mid-session is noticed.
   */
  let helperMemo: { at: number; ok: boolean } | undefined;
  const HELPER_TTL = 60_000;
  const helperCommandFor = (a: AgentClient): string => `hypergate mcp-headers ${a.id}`;
  const headersHelperFor = async (a: AgentClient): Promise<string | undefined> => {
    const file = resolveOnPath('hypergate');
    if (!file) return undefined;
    if (!helperMemo || Date.now() - helperMemo.at > HELPER_TTL) {
      let ok = false;
      try {
        const opts = { timeout: 5000, windowsHide: true, maxBuffer: 100_000 } as const;
        const low = file.toLowerCase();
        const viaCmd = WIN && (low.endsWith('.cmd') || low.endsWith('.bat'));
        const { stdout } = viaCmd
          ? await pexecFile(process.env.ComSpec ?? 'cmd.exe', ['/c', file, 'mcp-headers', a.id], opts)
          : await pexecFile(file, ['mcp-headers', a.id], opts);
        const parsed = JSON.parse(stdout) as Record<string, unknown>;
        ok = typeof parsed?.Authorization === 'string' && parsed.Authorization.startsWith('Bearer ');
      } catch {
        ok = false;
      }
      helperMemo = { at: Date.now(), ok };
    }
    return helperMemo.ok ? helperCommandFor(a) : undefined;
  };

  /** Everything the UI needs to connect one agent to any client we know about. */
  const agentConnectInfo = async (a: AgentClient): Promise<AgentConnectInfo> => {
    const url = `http://localhost:${PORT}/mcp`;
    const ctx = { url, token: a.token, headersHelper: await headersHelperFor(a) };
    return {
      agentId: a.id,
      entryName: ENTRY_NAME,
      url,
      // Echoed so the UI knows which of the targets below is *this* agent's,
      // and can show that one alone instead of a strip of every other client.
      target: a.target,
      platform: process.platform,
      defaultShell: defaultShellFor(process.platform),
      shells: shellsFor(process.platform),
      targets: (await connectTargetsCached()).filter((t) => t.method !== 'guide').map((t) => agentConnectTarget(t, ctx)),
    };
  };

  /** Normalize a servers allow-list from a request body to `'*' | string[]`. */
  const normServers = (v: unknown): '*' | string[] =>
    v === '*' ? '*' : Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];

  // Built web UI. Three layouts to find it in, tried in order:
  //   1. `HYPERGATE_UI_DIR`, which the npm package's wrapper sets explicitly.
  //   2. `web/` beside the running executable — the installed layout, where the
  //      daemon is a single compiled binary and `import.meta.url` points inside
  //      it rather than at anything on disk.
  //   3. `apps/web/dist` relative to this module, which is the repo.
  const HERE = dirname(fileURLToPath(import.meta.url));
  const REPO_UI = resolve(HERE, '../../web/dist');
  const UI_CANDIDATES = [
    process.env.HYPERGATE_UI_DIR,
    resolve(dirname(process.execPath), 'web'),
    REPO_UI,
  ].filter((p): p is string => Boolean(p));
  const UI_DIR = resolve(UI_CANDIDATES.find((p) => existsSync(join(p, 'index.html'))) ?? REPO_UI);
  const MIME: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript',
    '.css': 'text/css',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.ico': 'image/x-icon',
    '.json': 'application/json',
    '.woff2': 'font/woff2',
    // License notices shipped beside bundled assets (fonts/*-OFL.txt,
    // marks/NEKKO-TRADEMARKS.md), linked from licenses.html. Without these they
    // fall through to the SPA.
    '.txt': 'text/plain; charset=utf-8',
    '.md': 'text/plain; charset=utf-8',
  };
  const serveUi = (res: ServerResponse, pathname: string): void => {
    const rel = pathname === '/' ? 'index.html' : pathname.slice(1);
    const file = resolve(UI_DIR, rel);
    if (file.startsWith(UI_DIR) && existsSync(file) && extname(file) in MIME) {
      res.writeHead(200, { 'Content-Type': MIME[extname(file)] });
      res.end(readFileSync(file));
      return;
    }
    if (existsSync(join(UI_DIR, 'index.html'))) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(readFileSync(join(UI_DIR, 'index.html')));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end(`hypergated ${VERSION} — build the web UI (npm run build) to serve it here.\n`);
  };

  /**
   * One handler for both listeners. `via` says which one a request came in on:
   * `local` is the loopback listener (UI, API, gateway), `team` is the opt-in
   * team listener, which serves the gateway alone and only to person tokens.
   */
  const handle = async (req: IncomingMessage, res: ServerResponse, via: 'local' | 'team'): Promise<unknown> => {
    if (via === 'team') {
      const p = new URL(req.url ?? '/', 'http://team').pathname;
      if (p !== '/mcp') return json(res, 404, { error: 'not_found' });
      // The bearer token is the gate here, not the Host header: a teammate's
      // client legitimately names this machine by its LAN or tailnet address.
      // Only a person token gets through; the master and agent tokens, which
      // can reach the vault, installs and management, never work off-machine.
      if (req.method !== 'OPTIONS') {
        const scope = authScope(req);
        if (!scope || scope.kind !== 'agent' || scope.agent.kind !== 'person') {
          res.setHeader('Access-Control-Allow-Origin', '*');
          return json(res, 401, { error: 'unauthorized', hint: 'the team address accepts person tokens only' });
        }
      }
    } else if (!isAllowedHost(req.headers.host)) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'invalid_host' }));
    }
    const url = new URL(req.url ?? '/', `http://localhost:${PORT}`);
    const { pathname } = url;
    if (req.method === 'OPTIONS') {
      if (pathname === '/mcp') {
        res.writeHead(204, {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET,POST,PATCH,DELETE',
          'Access-Control-Allow-Headers': 'Content-Type, Authorization, mcp-session-id, mcp-protocol-version',
        });
      } else {
        res.writeHead(204);
      }
      return res.end();
    }
    if (pathname.startsWith('/api/') && !['GET', 'HEAD'].includes(req.method ?? '') && !isAllowedMutationRequest(req.headers)) {
      return json(res, 403, { error: 'cross_origin' });
    }

    // ── the aggregated MCP endpoint (streamable HTTP, stateless) ──────────
    if (pathname === '/mcp') {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, mcp-session-id, mcp-protocol-version');
      const scope = authScope(req);
      if (!scope) return json(res, 401, { error: 'unauthorized' });
      if (req.method !== 'POST') return json(res, 405, { error: 'method_not_allowed' });
      try {
        await booted;
        const body = JSON.parse(await readBody(req));
        let caller: string;
        let allowServer: ((id: string) => boolean) | undefined;
        let credScope: '*' | string[] | undefined;
        // Who to file an access request as. Agent-scoped callers only: a master
        // caller is never refused, so it has nothing to request.
        let asker: { id: string; name: string } | undefined;
        let builtins: GatewayBuiltinTool[];
        if (scope.kind === 'agent') {
          caller = scope.agent.name;
          const allow = scope.agent.servers;
          allowServer = (id) => allow === '*' || allow.includes(id);
          // Credentials are deny-by-default: an agent with no allow-list gets none.
          credScope = scope.agent.credentials;
          asker = { id: scope.agent.id, name: scope.agent.name };
          scope.agent.lastUsed = new Date().toISOString();
          persistClients();
          builtins =
            scope.agent.kind === 'person' || scope.agent.kind === 'remote'
              ? // A teammate (or a cloud-reached app) gets the servers they were given and nothing that
                // reaches into this machine: no vault, no installs, no audit log.
                []
              : [
                  ...credentialBuiltins(credScope, asker),
                  ...cliBuiltins(asker),
                  ...serverBuiltins(asker, allowServer, scope.agent.tools),
                  // The audit log describes every other caller's activity, so it
                  // is for agents trusted with everything, not a scoped one.
                  ...(allow === '*' && !scope.agent.tools ? auditBuiltins() : []),
                ];
        } else {
          caller = callerFor(req, body);
          credScope = '*';
          builtins = [...credentialBuiltins(credScope), ...cliBuiltins(), ...serverBuiltins(), ...auditBuiltins()];
        }
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
        const connection = new AbortController();
        res.once('close', () => connection.abort());
        const gateway = createGateway(
          supervisor,
          gatewayIdentity(VERSION),
          {
            caller,
            agentId: asker?.id,
            allowServer,
            rules: gatewayRules(scope.kind === 'agent' ? scope.agent : undefined, connection.signal),
            builtins,
            instructions: gatewayInstructions({ lockdown: lockdownOn() }),
            toolPolicy: scope.kind === 'agent' ? scope.agent.tools : undefined,
            guard: secretGuard,
          },
        );
        res.on('close', () => {
          void transport.close();
          void gateway.close();
        });
        await gateway.connect(transport);
        await transport.handleRequest(req, res, body);
      } catch (e) {
        if (!res.headersSent) json(res, 400, { error: e instanceof Error ? e.message : 'bad_request' });
      }
      return;
    }

    // ── OAuth callback: the provider redirects the browser back here ──────────
    if (pathname === '/oauth/callback') {
      const code = url.searchParams.get('code');
      const state = url.searchParams.get('state');
      const oauthErr = url.searchParams.get('error');
      const cfg = state ? serverForState(state) : undefined;
      // The page is the manager's own, so this only says which sign-in to show.
      // Redirecting also takes the code out of the address bar and the history.
      const show = (id = ''): void => {
        res.writeHead(302, { Location: `/?signin=${encodeURIComponent(id)}`, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
        res.end();
      };
      if (!cfg) return show();
      if (oauthErr) {
        if (oauthErr === 'access_denied') signIns.set(cfg.id, 'denied');
        else signIns.set(cfg.id, 'failed', url.searchParams.get('error_description') ?? oauthErr);
        return show(cfg.id);
      }
      if (!code) {
        signIns.set(cfg.id, 'failed', 'The sign-in page sent no authorization code.');
        return show(cfg.id);
      }
      // Answer first and finish behind it, so the page can show each step.
      signIns.set(cfg.id, 'signing-in');
      void finishSignIn(cfg, code).catch((e) => signIns.set(cfg.id, 'failed', e instanceof Error ? e.message : String(e)));
      return show(cfg.id);
    }

    if (pathname === '/health')
      return json(res, 200, {
        ok: true,
        service: 'hypergated',
        version: VERSION,
        servers: supervisor.list().length,
        bootComplete,
      });
    // The curated catalog: Vaizer's list merged over the bundled snapshot,
    // fetched the first time it's asked for (never on boot) and cached 6h. The
    // header says which copy answered, for debugging a stale catalog.
    // The manager gets the same public snapshot as agents. Never include private tools here.
    if (pathname === '/api/connectors' && req.method === 'GET') {
      try {
        const query = url.searchParams.get('q') ?? '';
        const offset = Number(url.searchParams.get('offset') ?? 0);
        return json(res, 200, searchConnectors({ query, offset }));
      } catch {
        return json(res, 400, { error: 'Use a service or action up to 120 characters and a valid page.' });
      }
    }
    if (pathname === '/api/registry') {
      const entries = await curatedCatalog.get();
      res.setHeader('X-Hypergate-Catalog', curatedCatalog.source);
      return json(res, 200, withAdvice(entries));
    }

    // Search the official MCP Registry. The one deliberate outbound call, and only
    // on an explicit user search — never on boot. Soft-fails to [] so the UI degrades.
    if (pathname === '/api/registry/search' && req.method === 'GET') {
      const q = url.searchParams.get('q') ?? '';
      const limit = Math.min(50, Math.max(1, Number(url.searchParams.get('limit')) || 20));
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 8000);
      try {
        return json(res, 200, withAdvice(await searchRegistry(q, { limit, signal: ctrl.signal }), q));
      } catch (e) {
        process.stderr.write(`[registry] search failed: ${e instanceof Error ? e.message : String(e)}\n`);
        return json(res, 200, []);
      } finally {
        clearTimeout(timer);
      }
    }
    // Resolve one name to one pinned, ready-to-add server, plus everything
    // standing between it and running. Two outbound calls (the name lookup and
    // that server's version history), on an explicit request only. This is what
    // lets an agent or the CLI say "set up com.microsoft/azure" and get back a
    // concrete plan instead of a catalog page.
    if (pathname === '/api/registry/resolve' && req.method === 'GET') {
      const q = url.searchParams.get('q') ?? '';
      if (!q.trim()) return json(res, 400, { error: 'q required' });
      const allowPrerelease = url.searchParams.get('prerelease') === '1';
      const ctrl = new AbortController();
      // Longer than the 8s the catalog search gets, because this is a different
      // kind of request: it is an explicit "set this one up", not a keystroke,
      // and failing it is worse than making it wait. The registry's `?search=`
      // was measured between 0.9s and 24s for the *same* query, and the fallback
      // path spends one of those before it even asks for the version history.
      const timer = setTimeout(() => ctrl.abort(), 30_000);
      try {
        const resolved = await resolveServer(q, { signal: ctrl.signal, allowPrerelease });
        if (!resolved.ok) return json(res, 404, resolved);
        // What this machine already has, so the plan only asks for what is missing.
        const installedCommands = (await detectClisCached()).filter((c) => c.found).map((c) => c.command);
        const storedCredentials = vault
          .list()
          .filter((c) => c.envVar)
          .map((c) => ({ envVar: c.envVar as string, id: c.id }));
        const entry = { ...resolved.entry, advice: adviceForServer(resolved.entry) };
        const catalog = await curatedCatalog.get();
        return json(res, 200, { ...resolved, entry, plan: planSetup(entry, { installedCommands, storedCredentials, catalog }) });
      } catch (e) {
        process.stderr.write(`[registry] resolve failed: ${e instanceof Error ? e.message : String(e)}\n`);
        return json(res, 502, { error: 'resolve_failed' });
      } finally {
        clearTimeout(timer);
      }
    }

    // Popularity scores for ordering the catalog (recommended set first, then by
    // this). Lazy + cached: served from disk while fresh (24h), otherwise fetched
    // now (npm + GitHub, 8s budget) and cached. Only ever hit when the UI opens
    // the catalog — never on boot. Soft-fails to stale cache or {}.
    if (pathname === '/api/registry/popularity' && req.method === 'GET') {
      const cached = loadPopularityCache();
      const fresh = cached && Date.now() - cached.fetchedAt < POPULARITY_TTL && Object.keys(cached.scores).length > 0;
      if (fresh) return json(res, 200, cached!.scores);
      try {
        const scores = await computePopularity();
        if (Object.keys(scores).length > 0) {
          savePopularityCache({ fetchedAt: Date.now(), scores });
          return json(res, 200, scores);
        }
        return json(res, 200, cached?.scores ?? {}); // nothing fetched → stale beats empty
      } catch {
        return json(res, 200, cached?.scores ?? {});
      }
    }

    // CLIs section: which command-line tools are installed (local, no network).
    if (pathname === '/api/clis' && req.method === 'GET') {
      const clis = await detectClisCached();
      return json(res, 200, await withCliUpgradePlans(withCliUpdates(clis)));
    }
    // The curated CLI catalog with install routes for this platform. Local too:
    // the rows are built in, only `/api/clis/search` reaches out.
    if (pathname === '/api/clis/catalog' && req.method === 'GET') return json(res, 200, await cliCatalog());
    // Look up an installable CLI. The second deliberate outbound search (after the
    // MCP registry), on the same terms: only when the user types, bounded, and
    // soft-failing to the curated matches so the section still answers offline.
    if (pathname === '/api/clis/search' && req.method === 'GET') {
      const q = (url.searchParams.get('q') ?? '').trim();
      if (!q) return json(res, 200, []);
      const limit = Math.min(20, Math.max(1, Number(url.searchParams.get('limit')) || 6));
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 8000);
      try {
        return json(res, 200, await searchClis(q, limit, ctrl.signal));
      } catch (e) {
        process.stderr.write(`[clis] search failed: ${e instanceof Error ? e.message : String(e)}\n`);
        const curated = await Promise.all(
          KNOWN_CLIS.filter((tool) => matchesCli(tool, q)).map((tool) => annotateCli(cliCatalogEntry(tool, process.platform))),
        );
        return json(res, 200, curated);
      } finally {
        clearTimeout(timer);
      }
    }
    // Ad-hoc "is <name> available?" search. Name is validated to a safe charset
    // and only used for a PATH filename lookup — never passed to a shell.
    if (pathname === '/api/clis/check' && req.method === 'GET') {
      const name = (url.searchParams.get('name') ?? '').trim();
      if (!/^[a-zA-Z0-9._-]{1,64}$/.test(name)) return json(res, 400, { error: 'invalid command name' });
      const path = resolveOnPath(name);
      const result: CliCheckResult = path
        ? { command: name, found: true, path, version: await probeVersion(path, ['--version']) }
        : { command: name, found: false };
      return json(res, 200, result);
    }
    // Which package managers this machine has, so the UI can offer real choices
    // (an install picker showing brew on a machine without brew is a dead end).
    if (pathname === '/api/clis/managers' && req.method === 'GET') {
      const launchers = await availableLaunchers();
      const managers: CliManagerInfo[] = CLI_MANAGERS.filter(
        (m) => !m.platforms || m.platforms.includes(process.platform),
      ).map((m) => ({ id: m.id, label: m.label, command: m.command, found: launchers.has(m.command) }));
      return json(res, 200, managers);
    }
    // CLI lifecycle jobs: install / uninstall / repair / upgrade / reauth, run by the
    // daemon with output captured for the UI. Reads are open like the rest of
    // /api/clis; starting or killing one is master-only, like the updater.
    if (pathname === '/api/clis/jobs' && req.method === 'GET') return json(res, 200, cliJobs.list());
    if (pathname === '/api/clis/jobs' && req.method === 'POST') {
      if (authScope(req)?.kind !== 'master') return json(res, 401, { error: 'unauthorized' });
      let body: StartCliJobRequest;
      try {
        body = JSON.parse(await readBody(req)) as StartCliJobRequest;
      } catch {
        return json(res, 400, { error: 'invalid JSON' });
      }
      const derived = await deriveCliJob(body);
      if ('error' in derived) return json(res, derived.status, { error: derived.error });
      try {
        return json(res, 202, cliJobs.start(derived));
      } catch (e) {
        return json(res, 409, { error: e instanceof Error ? e.message : String(e) });
      }
    }
    const cliJobM = /^\/api\/clis\/jobs\/([^/]+)$/.exec(pathname);
    if (cliJobM && req.method === 'GET') {
      const job = cliJobs.get(decodeURIComponent(cliJobM[1]));
      return job ? json(res, 200, job) : json(res, 404, { error: 'no such job' });
    }
    const cliJobKillM = /^\/api\/clis\/jobs\/([^/]+)\/kill$/.exec(pathname);
    if (cliJobKillM && req.method === 'POST') {
      if (authScope(req)?.kind !== 'master') return json(res, 401, { error: 'unauthorized' });
      const stopped = cliJobs.kill(decodeURIComponent(cliJobKillM[1]));
      return stopped ? json(res, 200, { stopped: true }) : json(res, 404, { error: 'no running job by that id' });
    }
    // Agent install requests. Reading is open (it names tools, not secrets);
    // answering is master-only, and approving is what actually runs the install.
    if (pathname === '/api/cli-requests' && req.method === 'GET')
      return json(res, 200, { requests: cliInstallRequests.list() });
    const cliReqM = /^\/api\/cli-requests\/([^/]+)\/(approve|deny)$/.exec(pathname);
    if (cliReqM && req.method === 'POST') {
      if (authScope(req)?.kind !== 'master') return json(res, 401, { error: 'unauthorized' });
      const request = cliInstallRequests.get(decodeURIComponent(cliReqM[1]));
      if (!request) return json(res, 404, { error: 'no such request (it may have expired)' });
      if (cliReqM[2] === 'deny') {
        cliInstallRequests.resolve(request.id);
        return json(res, 200, { request, approved: false });
      }
      const derived = await deriveCliJob({
        action: 'install',
        cliId: request.channel ? undefined : request.cliId,
        channel: request.channel,
        package: request.package,
      });
      if ('error' in derived) return json(res, derived.status, { error: derived.error });
      try {
        const job = cliJobs.start(derived);
        // Resolved only once the job actually started, so a 409 (another job
        // running) leaves the request answerable rather than silently eaten.
        cliInstallRequests.resolve(request.id);
        const setup = request.channel ? undefined : knownCli(request.cliId)?.auth;
        return json(res, 202, { request, approved: true, job, setup });
      } catch (e) {
        return json(res, 409, { error: e instanceof Error ? e.message : String(e) });
      }
    }

    // Agent server requests. Reading is open (it names servers, not secrets);
    // answering is master-only, and approving is what actually adds the server.
    if (pathname === '/api/server-requests' && req.method === 'GET')
      return json(res, 200, { requests: serverInstallRequests.list() });
    const srvReqM = /^\/api\/server-requests\/([^/]+)\/(approve|deny)$/.exec(pathname);
    if (srvReqM && req.method === 'POST') {
      if (authScope(req)?.kind !== 'master') return json(res, 401, { error: 'unauthorized' });
      const request = serverInstallRequests.get(decodeURIComponent(srvReqM[1]));
      if (!request) return json(res, 404, { error: 'no such request (it may have expired)' });
      if (srvReqM[2] === 'deny') {
        serverInstallRequests.resolve(request.id);
        return json(res, 200, { request, approved: false });
      }
      // The server may have been added by hand between the ask and the answer.
      if (servers.some((srv) => srv.id === request.entry.id)) {
        serverInstallRequests.resolve(request.id);
        return json(res, 200, { request, approved: true, alreadyConfigured: true });
      }
      if (request.entry.id === BUILTIN_NS) return json(res, 400, { error: `"${BUILTIN_NS}" is a reserved id` });
      try {
        // Adds exactly the entry the user was shown, not a fresh resolve: the
        // point of storing it was that the approval means *this* version.
        signIns.askedBy(request.entry.id, request.agentName);
        const status = await commitServer(serverConfigFromEntry(request.entry));
        // Resolved only once the add succeeded, so a failure leaves the request
        // answerable rather than silently eaten.
        serverInstallRequests.resolve(request.id);
        return json(res, 200, { request, approved: true, status, plan: planSetup(request.entry, await machineSetupContext()) });
      } catch (e) {
        return json(res, 500, { error: e instanceof Error ? e.message : String(e) });
      }
    }

    if (pathname === '/api/gateway') return json(res, 200, gatewayInfo());
    if (pathname === '/api/analytics') {
      const summary = supervisor.analytics();
      if (!store) return json(res, 200, summary);
      // The in-memory series can only see the last EVENT_TAIL calls; the store
      // buckets in SQL, so the 24h chart stays correct however busy the gateway
      // is. Flush first, or calls still sitting in the debounced write queue
      // would be missing from the chart for up to two seconds.
      flushStore();
      return json(res, 200, { ...summary, series: store.hourlySeries(24) });
    }

    // ── durable usage history (the user's own audit trail; never leaves the box) ──
    // Filterable itemised feed backing "management of MCP usage": which tool, by
    // which client, when, how long, how much data, and whether it failed.
    if (pathname === '/api/usage/events' && req.method === 'GET') {
      if (!store) return json(res, 200, []);
      flushStore(); // include calls still sitting in the write queue
      return json(
        res,
        200,
        store.events({
          limit: Number(url.searchParams.get('limit')) || 100,
          serverId: url.searchParams.get('server') ?? undefined,
          client: url.searchParams.get('client') ?? undefined,
          agentId: url.searchParams.get('agent') ?? undefined,
          since: url.searchParams.get('since') ?? undefined,
        }),
      );
    }

    // Local review only. The daemon never contacts Cloud, enrolls a machine or executes a received command.
    if (pathname === '/api/cloud-setup') {
      res.setHeader('Cache-Control','no-store');
      if (authScope(req)?.kind !== 'master') return json(res, 401, {error:'unauthorized'});
      if (req.method === 'GET') return json(res,200,projectSetup(loadSettings(),servers,curatedCatalog.entries()));
      if (req.method === 'POST') {
        let b: unknown;
        try { b=JSON.parse(await readBody(req)); } catch { return json(res,400,{error:'invalid_json'}); }
        if (!fields(b,['reviewed','desired']) || !isSetup(b.reviewed) || !isSetup(b.desired)) return json(res,400,{error:'invalid_setup'});
        const cur=loadSettings(), local=projectSetup(cur,servers,curatedCatalog.entries());
        if (JSON.stringify(b.reviewed)!==JSON.stringify(local)) return json(res,409,{error:'local_setup_changed'});
        const wanted=new Map(b.desired.servers.map(s=>[s.catalogId,s.enabled]));
        const installed=new Set(local.servers.map(s=>s.catalogId));
        const next=servers.map(s=>installed.has(s.id) && wanted.has(s.id) ? {...s,enabled:wanted.get(s.id)!} : s);
        // Two files: if the second write fails, put the first back so apply is all-or-nothing.
        try { saveConfig(next); } catch { return json(res,500,{error:'apply_failed'}); }
        try { saveSettings({...cur,startMinimized:b.desired.startMinimized,closeAction:b.desired.closeAction}); }
        catch { try { saveConfig(servers); } catch { /* config keeps the new flags; reported below */ } return json(res,500,{error:'apply_failed'}); }
        servers=next;
        return json(res,200,projectSetup(loadSettings(),servers,curatedCatalog.entries()));
      }
      return json(res,405,{error:'method_not_allowed'});
    }

    // ── desktop/service settings (autostart, start-minimized, close button) ──
    if (pathname === '/api/settings' && req.method === 'GET') return json(res, 200, settingsInfo());
    if (pathname === '/api/settings' && req.method === 'PATCH') {
      try {
        const b = JSON.parse(await readBody(req)) as UpdateSettingsRequest;
        const cur = loadSettings();
        if (typeof b.startMinimized === 'boolean') cur.startMinimized = b.startMinimized;
        if (b.closeAction === 'ask' || b.closeAction === 'tray' || b.closeAction === 'quit') cur.closeAction = b.closeAction;
        // Skipping is per version, and `null` un-skips: the Settings page can
        // always hand back a version the topbar was told to stop offering.
        if (b.skippedUpdate === null) delete cur.skippedUpdate;
        else if (typeof b.skippedUpdate === 'string' && /^[\w.+-]{1,64}$/.test(b.skippedUpdate)) cur.skippedUpdate = b.skippedUpdate;
        if (typeof b.agentsSeeAllCredentialNames === 'boolean')
          cur.agentsSeeAllCredentialNames = b.agentsSeeAllCredentialNames;
        if (typeof b.instructionsPromptDismissed === 'boolean')
          cur.instructionsPromptDismissed = b.instructionsPromptDismissed;
        if (typeof b.checkToolUpdates === 'boolean') cur.checkToolUpdates = b.checkToolUpdates;
        try {
          ambient.applySettings(b, cur, authScope(req)?.kind === 'master');
        } catch (e) {
          const status = (e as { status?: number }).status ?? 400;
          return json(res, status, { error: e instanceof Error ? e.message : 'invalid' });
        }
        if (typeof b.runOnStartup === 'boolean') {
          // Let the OS error surface: "could not write the Run key" is a far
          // better answer than a toggle that silently springs back.
          autostart.set(b.runOnStartup);
          cur.runOnStartup = b.runOnStartup;
        }
        saveSettings(cur);
        return json(res, 200, settingsInfo());
      } catch (e) {
        return json(res, 400, { error: e instanceof Error ? e.message : 'invalid_json' });
      }
    }

    // ── updates ──────────────────────────────────────────────────────────────
    // GET is free and offline: it reports the cached answer plus what an update
    // would take on this install. The check is the only part that reaches out,
    // and only when asked (the UI asks on open and every six hours).
    if (pathname === '/api/update' && req.method === 'GET') return json(res, 200, updateInfo());
    if (pathname === '/api/update/check' && req.method === 'POST') {
      const cached = loadUpdateCache();
      const force = url.searchParams.get('force') === '1';
      // Pressing the button means "tell me": a version skipped earlier is being
      // asked about again, so the skip is spent.
      if (force) {
        const s = loadSettings();
        if (s.skippedUpdate) {
          delete s.skippedUpdate;
          saveSettings(s);
        }
      }
      const fresh = cached && !cached.error && Date.now() - new Date(cached.checkedAt).getTime() < UPDATE_CHECK_INTERVAL_MS;
      if (fresh && !force) return json(res, 200, updateInfo(cached));
      const result = await fetchLatest();
      // Keep a version we already knew if this attempt failed to find one.
      if (result.error && cached?.latest) result.latest = cached.latest;
      saveUpdateCache(result);
      return json(res, 200, updateInfo(result));
    }
    // How far along a download or install is. Free, offline, and polled while a
    // job runs, so it stays a plain read of in-memory state.
    if (pathname === '/api/update/progress' && req.method === 'GET') return json(res, 200, updater.progress());
    // The outcome of the update that brought this daemon up, reported exactly
    // once: without it, a successful update looks identical to a crash-restart.
    if (pathname === '/api/update/result' && req.method === 'GET')
      return json(res, 200, updater.takeLastResult() ?? { ok: false, version: '', finishedAt: '', error: 'none' });

    // Download without installing. The daemon can do this itself and stay up:
    // nothing it is running from is touched until the install, which is why
    // "download only" is a real option and not just a delayed apply.
    if (pathname === '/api/update/download' && req.method === 'POST') {
      if (authScope(req)?.kind !== 'master') return json(res, 401, { error: 'unauthorized' });
      const info = updateInfo();
      if (!info.updateAvailable || !info.latest) return json(res, 409, { ok: false, error: 'no update available' });
      // Downloading a package this install could never be replaced with would
      // be busywork, so the same guard that stops the install stops the fetch.
      if (!info.canApply) return json(res, 400, { ok: false, error: info.note ?? 'this install cannot be updated in place' });
      const assets = updateAssets(info.latest);
      if (assets.length === 0)
        return json(res, 400, { ok: false, error: 'the release does not carry an installable package for this platform' });
      // Fire and forget: the caller watches /api/update/progress. A rejection
      // is recorded in that state, so nothing is swallowed.
      void updater.download(info.latest, assets).catch(() => {});
      return json(res, 202, { ok: true, version: info.latest, total: info.downloadSize });
    }

    // Apply it: same guards as /api/shutdown, since this stops the daemon (and
    // the tray) so their files can be replaced. The download happens here (we
    // can report it); the install belongs to the shell, which outlives both the
    // daemon and the tray and puts them back afterwards.
    if (pathname === '/api/update/apply' && req.method === 'POST') {
      if (authScope(req)?.kind !== 'master') return json(res, 401, { error: 'unauthorized' });
      const info = updateInfo();
      if (!info.updateAvailable || !info.latest) return json(res, 409, { ok: false, error: 'no update available' } as ApplyUpdateResponse);
      if (!info.canApply)
        return json(res, 400, { ok: false, error: info.note ?? 'this install cannot be updated in place' } as ApplyUpdateResponse);
      if (!shell.hasShell())
        return json(res, 500, {
          ok: false,
          error: 'the hypergate shell binary is not available to run the update',
        } as ApplyUpdateResponse);

      const assets = updateAssets(info.latest);
      const version = info.latest;
      // Answer now, work after. A download can take a minute, and the caller
      // watching /api/update/progress learns more than a held-open request
      // would tell it. Nothing staged and nothing to fetch is not an error:
      // the shell falls back to a registry install.
      const go = async (): Promise<void> => {
        if (info.staged !== version && assets.length > 0) await updater.download(version, assets);
        // From here the daemon is on borrowed time: the shell stops it so its
        // files can be replaced.
        updater.installing(version);
        if (!shell.startUpdate((error) => updater.failed(version, error))) {
          throw new Error('the hypergate shell binary would not start');
        }
      };
      void go().catch((e: unknown) => {
        // A download failure already sits in the progress state; a shell that
        // refused to start does not, and an install that never begins must not
        // leave the UI spinning on "installing".
        updater.failed(version, e instanceof Error ? e.message : 'the update could not be started');
      });
      return json(res, 202, { ok: true, command: info.command } as ApplyUpdateResponse);
    }

    // ── tool update checks (CLIs and MCP servers) ────────────────────────────
    // GET returns the cached state without touching the network; POST runs a
    // check if the cache is older than 24h (or force=1 is set). Same pattern
    // as /api/update and /api/registry/popularity.
    if (pathname === '/api/tool-updates' && req.method === 'GET') {
      return json(res, 200, await toolUpdatesInfo());
    }
    if (pathname === '/api/tool-updates/check' && req.method === 'POST') {
      const force = url.searchParams.get('force') === '1';
      const cache = await runToolUpdatesCheck(force);
      return json(res, 200, await toolUpdatesInfo(cache));
    }

    // ── stop the daemon (the manager UI's Stop button) ───────────────────────
    // Two guards, because this is the one route whose whole job is destructive:
    //   • same-origin (see selfOrigin), so no web page the user happens to visit
    //     can reach in and kill the gateway;
    //   • the MASTER gateway token, because an agent's scoped token can call tools, not
    //     take the runtime down.
    // Everything is stopped in `shutdown()` after the response is flushed, so the
    // UI learns it worked instead of seeing a dropped connection.
    if (pathname === '/api/shutdown' && req.method === 'POST') {
      if (authScope(req)?.kind !== 'master') return json(res, 401, { error: 'unauthorized' });
      const body: ShutdownResponse = { ok: true, servers: supervisor.ids().length };
      res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' });
      return res.end(JSON.stringify(body), () => shutdown('requested from the manager UI'));
    }

    // ── connected agents (scoped gateway tokens) ─────────────────────────────
    // ── ambient credentials, watch and alerts (ambient-service.ts) ─────────
    {
      const reply = await ambient.route(req.method ?? 'GET', pathname, {
        master: authScope(req)?.kind === 'master',
        body: () => readBody(req),
      });
      if (reply) return json(res, reply.status, reply.body);
    }

    // ── the credential vault ──────────────────────────────────────────────
    // Reads return metadata + masked hints only. Mutations need the master
    // token on top of the global same-origin guard (the /api/shutdown and
    // /api/oauth/app precedent): creating, rolling, deleting, or granting a
    // key must not be reachable by any local page that guesses the shape.
    const credentialInfo = (r: ReturnType<CredentialVault['list']>[number]): CredentialInfo => ({
      ...r,
      defaultPrograms: defaultProgramsOf(r),
      storage: vault.storage(),
      usedBy: {
        servers: servers.filter((s) => Object.values(s.credentialRefs ?? {}).includes(r.id)).map((s) => s.id),
        agents: clients.filter((c) => isCredentialAllowed(c.credentials, r.id)).map((c) => c.id),
      },
    });

    if (pathname === '/api/app-rules' || pathname === '/api/approvals') {
      if (authScope(req)?.kind !== 'master') return json(res, 401, { error: 'unauthorized' });
      const review = pathname === '/api/approvals';
      res.setHeader('Cache-Control', 'no-store');
      if (req.method === 'GET') return json(res, 200, review ? { approvals: approvals.list() } : { rules: loadSettings().appRules ?? {} });
      if (req.method !== 'POST') return json(res, 405, { error: 'method' });
      try {
        const b = JSON.parse(await readBody(req)) as SetAppRuleRequest & { id: string; approve: boolean };
        if (review) {
          const item = approvals.list().find(a => a.id === b.id);
          if (!item || typeof b.approve !== 'boolean') return json(res, 400, { error: 'invalid_request' });
          if (b.approve && lockdownOn() && !(await shell.authorize('allow one call to ' + shell.consentSafeName(item.what))).authorized)
            return json(res, 403, { error: 'Confirmation required' });
          if (!approvals.answer(item.id, b.approve)) return json(res, 409, { error: 'expired' });
          return json(res, 200, { approvals: approvals.list() });
        }
        const { appId, agentId, kind, rule } = b;
        const agent = agentId === undefined ? undefined : clients.find(c => c.id === agentId && c.kind !== 'person');
        if ((agentId !== undefined && !agent) || !servers.some(s => appIdForServer(s) === appId))
          return json(res, 400, { error: 'invalid_scope' });
        const previous = loadSettings().appRules?.[appId] ?? {};
        const next = changeRule(previous, b);
        if (!next) return json(res, 400, { error: 'invalid_rule' });
        // Removing a limit can widen future access even if masked by today's parent.
        const target = agent ? `${appId} for ${agent.name} (${agent.id})` : `${appId} for all agents`;
        const prior = agent ? previous.agents?.[agent.id] : previous;
        if (APP_RULES.indexOf(rule === 'inherit' ? 'allow' : rule) > APP_RULES.indexOf(ruleOf(prior, kind)) && lockdownOn() &&
            !(await shell.authorize(`${rule} ${kind} for ${shell.consentSafeName(target)}`)).authorized)
          return json(res, 403, { error: 'Confirmation required' });
        const settings = loadSettings();
        const rules = settings.appRules ??= {};
        if (JSON.stringify(rules[appId] ?? {}) !== JSON.stringify(previous) || (agent && !clients.includes(agent)))
          return json(res, 409, { error: 'Rule changed' });
        rules[appId] = next;
        saveSettings(settings);
        for (const a of approvals.list()) {
          if (a.appId === appId && a.kind === kind && (!agent || a.agentId === agent.id)) approvals.answer(a.id, false);
        }
        return json(res, 200, { rules });
      } catch { return json(res, 400, { error: 'Could not apply decision' }); }
    }

    if (pathname === '/api/credentials' && req.method === 'GET') return json(res, 200, vault.list().map(credentialInfo));

    // The guides: where each service's credential comes from, plus whether one
    // is already stored. Static data joined with the vault — never a fetch.
    if (pathname === '/api/credentials/guides' && req.method === 'GET') {
      const guides: CredentialGuideInfo[] = CREDENTIAL_GUIDES.map((g) => ({
        ...g,
        storedId: vault.forService(g.service)?.id,
      }));
      return json(res, 200, guides);
    }

    if (pathname === '/api/credentials' && req.method === 'POST') {
      if (authScope(req)?.kind !== 'master') return json(res, 401, { error: 'unauthorized' });
      try {
        const body = JSON.parse(await readBody(req)) as CreateCredentialRequest;
        if (lockdownOn()) {
          const gate = await requirePresence(
            `add the credential "${shell.consentSafeName(String(body.name ?? ''))}" to the vault`,
            'credential_create',
            'manager UI',
          );
          if (!gate.ok) return json(res, gate.status, gate.body);
        }
        const meta = vault.create(body);
        return json(res, 200, credentialInfo(meta));
      } catch (e) {
        return json(res, 400, { error: e instanceof Error ? e.message : 'invalid_json' });
      }
    }

    // Resolve credentials into env — the `hypergate run` door. Master reaches
    // everything (optionally narrowed to one agent's scope for attribution);
    // an agent token reaches exactly its allow-list. Recorded like a gateway
    // call so analytics shows CLI fetches beside agent fetches.
    if (pathname === '/api/credentials/resolve' && req.method === 'POST') {
      const scope = authScope(req);
      if (!scope) return json(res, 401, { error: 'unauthorized' });
      try {
        const body = JSON.parse((await readBody(req)) || '{}') as ResolveCredentialsRequest;
        let credScope: '*' | string[] | undefined;
        let caller: string;
        let runner = scope.kind === 'agent' ? scope.agent : undefined;
        if (scope.kind === 'master') {
          if (body.agent) {
            const found = matchAgents(clients, body.agent);
            if (found.length !== 1) return json(res, found.length ? 409 : 404, { error: found.length ? 'ambiguous_agent' : 'unknown_agent' });
            runner = found[0];
            credScope = found[0].credentials;
            caller = found[0].name;
          } else {
            credScope = '*';
            caller = 'hypergate run';
          }
        } else {
          if (body.agent) return json(res, 403, { error: 'only the master token may resolve as another agent' });
          credScope = scope.agent.credentials;
          caller = scope.agent.name;
        }
        const permittedIds = vault.ids().filter((id) => credScope === '*' || isCredentialAllowed(credScope, id));
        const explicit = Array.isArray(body.ids) && body.ids.length > 0;
        // An explicit `--with` wins over any profile; otherwise the profile
        // (named, or from the folder's rule) drops other accounts' keys.
        let active: ActiveProfile | undefined;
        if (typeof body.profile === 'string' && body.profile) {
          const name = normaliseProfileName(body.profile);
          if (!name) return json(res, 400, { error: 'profile must be a short lowercase name like nekko-labs' });
          active = { profile: name, via: '--profile' };
        } else {
          active = matchProfile(loadSettings().profileRules ?? [], {
            cwd: typeof body.cwd === 'string' ? body.cwd : undefined,
            remote: typeof body.remote === 'string' ? body.remote : undefined,
            home: homedir(),
          });
        }
        // A browser sign-in is only ever injected when asked for by id: a bare
        // `hypergate run` hands over keys, not a Google session.
        const allowedIds = explicit
          ? permittedIds
          : permittedIds.filter((id) => !vault.get(id)?.signin && inProfile(vault.get(id)?.profile, active?.profile));
        let wanted = allowedIds;
        if (explicit) {
          // Missing and not-granted are different next steps. An agent token
          // is told which only when it could already see the id in
          // credentials_list (the opacity switch); the master caller, which
          // is what `hypergate run` is, may always be told.
          const canDistinguish = scope.kind === 'master' || loadSettings().agentsSeeAllCredentialNames !== false;
          const refusals = body.ids!.filter((id) => !allowedIds.includes(id)).map((id) =>
            refusalForMissing({ id, rowName: vault.get(id)?.name, exists: !!vault.get(id), distinguish: canDistinguish, hint: setupHint(id) }),
          );
          // Something that is not set up outranks something that is not allowed:
          // it is the one nobody can fix by granting.
          const refusal = refusals.find((r) => r.code === 'not_set_up') ?? refusals[0];
          if (refusal) return json(res, refusal.code === 'not_set_up' ? 404 : 403, refusal);
          wanted = body.ids!;
          // Signed out (or never finished connecting) is "not set up", whatever
          // the grants say: nobody can fix it by allowing it.
          for (const id of wanted) {
            const row = vault.get(id);
            if (row?.signin && !signinIsLive(row)) return json(res, 404, signedOutRefusal(row));
          }
          // `hypergate run --check`: the answer to "would this be allowed?",
          // with no value read, no program bound and nothing audited as a fetch.
          if (body.check === true) return json(res, 200, { ok: true, ids: wanted });
        }
        // Lockdown or not: a run that would save a login (or a global git
        // credential helper) leaves a copy outside the vault after it ends.
        if (typeof body.program === 'string' && body.program.trim()) {
          const name = programName(body.program.trim());
          const args = Array.isArray(body.args) ? body.args.filter((a): a is string => typeof a === 'string') : [];
          const what = loginWriterFor(name, args);
          if (what) {
            const error = loginWriterRefusal(name, what);
            recordLockdownRefusal('credential_env', caller, error);
            return json(res, 403, { error, code: 'login_writer' });
          }
        }
        if (lockdownOn()) {
          // Grants decided *which* keys this caller may have; lockdown decides
          // which *program* may have them, and whether a person must say so.
          const args = Array.isArray(body.args) ? body.args.filter((a): a is string => typeof a === 'string') : [];
          const candidates = allowedIds.flatMap((id) => {
            const row = vault.get(id);
            return row ? [{ id, programs: row.programs, defaultPrograms: defaultProgramsOf(row) }] : [];
          });
          const verdict = checkLockdownRun({
            program: typeof body.program === 'string' ? body.program : undefined,
            args,
            requestedIds: Array.isArray(body.ids) && body.ids.length ? body.ids : undefined,
            candidates,
          });
          if (!verdict.ok) {
            recordLockdownRefusal(KEY_RUN, caller, verdict.error);
            return json(res, verdict.status, { error: verdict.error, code: verdict.code });
          }
          const pathError = programPathError(String(body.program), verdict.program, resolveOnPath);
          if (pathError) {
            recordLockdownRefusal(KEY_RUN, caller, pathError);
            return json(res, 403, { error: pathError, code: 'program_mismatch' });
          }
          wanted = verdict.ids;
          // The bare master token is public on this machine (see ./lockdown.ts),
          // so resolving with it alone is not proof of anything. An agent's
          // scope (its own token, or master naming an agent) stays within that
          // agent's grants and needs no prompt; "every key, as master" does.
          if (scope.kind === 'master' && !body.agent && wanted.length) {
            const names = wanted.map((id) => shell.consentSafeName(vault.get(id)?.name ?? id));
            const gate = await requirePresence(
              runReason(shell.consentSafeName(verdict.program), names),
              KEY_RUN,
              caller,
            );
            if (!gate.ok) return json(res, gate.status, gate.body);
          }
        }
        // An npm sign-in session goes only to npm, only for what a release
        // needs, and only while it lasts. With anything else (`npm token
        // create`, a shell, node) it could be turned into a long-lived token.
        {
          const runArgs = Array.isArray(body.args) ? body.args.filter((a): a is string => typeof a === 'string') : [];
          const sessions = wanted.filter((id) => isNpmSession(vault.get(id)));
          const why = !sessions.length
            ? undefined
            : !isNpmProgram(typeof body.program === 'string' ? body.program : undefined)
              ? 'an npm sign-in is only handed to npm itself'
              : !npmSessionCommandAllowed(runArgs)
                ? `an npm sign-in is for publish, stage, trust, whoami, view, pack and dist-tag, not "npm ${npmSubcommand(runArgs) ?? ''}"`
                : sessions.some((id) => !sessionLive(vault.get(id)))
                  ? 'the npm sign-in has expired; ask for a new one (hypergate login npm, or the login_request tool)'
                  : undefined;
          if (why) {
            if (explicit && sessions.some((id) => body.ids!.includes(id))) return json(res, 403, { error: why, code: 'npm_session' });
            wanted = wanted.filter((id) => !sessions.includes(id));
          }
        }
        // Two keys for one variable used to mean the later one silently won,
        // which is how the wrong GitHub account ends up behind a 401.
        const collisions = envCollisions(
          wanted.flatMap((id) => {
            const row = vault.get(id);
            return row ? [{ id, vars: Object.keys(credentialEnv(row, 'x')) }] : [];
          }),
        );
        if (collisions.length)
          return json(res, 409, { error: collisionMessage(collisions, active), code: 'ambiguous_env', collisions });
        if (runner && wanted.length) {
          const program = typeof body.program === 'string' ? shell.consentSafeName(body.program.split(/[\\/]/).pop()!) : 'a command';
          if (!await approveKeys(runner, wanted, 'use keys with ' + program)) {
            recordLockdownRefusal('credential_env', caller, 'Key handoff not approved');
            return json(res, 403, { error: 'Key handoff not approved. OS confirmation is required for Ask each time.' });
          }
        }
        const { env, used } = vault.envFor(wanted);
        for (const id of wanted) {
          const row = vault.get(id);
          if (!row?.signin) continue;
          const minted = await mintSigninToken(row);
          if (!minted.ok) {
            if (minted.reason === 'signed_out') return json(res, 404, signedOutRefusal(row));
            return json(res, 502, { error: `${row.name}: ${minted.detail}. Try again in a moment.`, code: 'signin_unavailable', id });
          }
          env[minted.envVar] = minted.token;
          used.push(id);
          vault.touch(id);
        }
        if (used.some((id) => isNpmSession(vault.get(id)))) {
          // npm reads its token from a config file, not NPM_TOKEN: point it at
          // one that names ${NPM_TOKEN}, and keep package scripts from running
          // while the session is in the environment.
          env.NPM_CONFIG_USERCONFIG = npmSessionConfigPath();
          env.npm_config_ignore_scripts = 'true';
        }
        if (used.length) {
          supervisor.record({
            at: new Date().toISOString(),
            serverId: BUILTIN_NS,
            server: 'Hypergate',
            tool: KEY_RUN,
            client: caller,
            agentId: runner?.id,
            keyIds: used,
            ok: true,
            ms: 0,
            bytesIn: 0,
            bytesOut: 0,
          });
        }
        return json(res, 200, { env, used, ...(active ? { profile: active } : {}) });
      } catch {
        return json(res, 400, { error: 'invalid_json' });
      }
    }

    // ── credential lockdown ────────────────────────────────────────────────
    // On is one call with the master token: it only ever narrows what agents
    // get. Off widens it again, so under lockdown it needs a person, otherwise
    // the first thing a determined agent does is switch it off.
    if (pathname === '/api/lockdown' && req.method === 'GET') return json(res, 200, lockdownStatus());
    if (pathname === '/api/lockdown' && req.method === 'POST') {
      if (authScope(req)?.kind !== 'master') return json(res, 401, { error: 'unauthorized' });
      try {
        const body = JSON.parse((await readBody(req)) || '{}') as SetLockdownRequest;
        if (typeof body.enabled !== 'boolean') return json(res, 400, { error: 'enabled must be true or false' });
        const cur = loadSettings();
        let consent: SetLockdownResponse['consent'] = 'not-needed';
        if (!body.enabled && cur.credentialLockdown === true) {
          const gate = await requirePresence('turn off credential lockdown', 'lockdown_off', 'manager UI');
          if (!gate.ok) return json(res, gate.status, gate.body);
          consent = gate.consent;
        }
        cur.credentialLockdown = body.enabled;
        saveSettings(cur);
        const out: SetLockdownResponse = { ok: true, consent, ...lockdownStatus() };
        return json(res, 200, out);
      } catch {
        return json(res, 400, { error: 'invalid_json' });
      }
    }

    // Bind a credential to the programs `hypergate run` may inject it into.
    // Binding is how a key reaches a program under lockdown, so changing it
    // there needs a person, like a grant does.
    const credProgramsM = /^\/api\/credentials\/([^/]+)\/programs$/.exec(pathname);
    if (credProgramsM && req.method === 'POST') {
      if (authScope(req)?.kind !== 'master') return json(res, 401, { error: 'unauthorized' });
      const id = decodeURIComponent(credProgramsM[1]);
      const existing = vault.get(id);
      if (!existing) return json(res, 404, { error: 'not_found' });
      try {
        const body = JSON.parse((await readBody(req)) || '{}') as SetCredentialProgramsRequest;
        if (body.programs !== null && !Array.isArray(body.programs))
          return json(res, 400, { error: 'programs must be a list of program names, or null' });
        const programs = body.programs === null ? undefined : normalisePrograms(body.programs);
        if (lockdownOn()) {
          const label = programs === undefined ? 'its default programs' : programs.length ? programs.join(', ') : 'no programs';
          const gate = await requirePresence(
            `bind the credential "${shell.consentSafeName(existing.name)}" to ${shell.consentSafeName(label, 80)}`,
            'credential_programs',
            'manager UI',
          );
          if (!gate.ok) return json(res, gate.status, gate.body);
        }
        const meta = vault.setPrograms(id, programs);
        if (!meta) return json(res, 404, { error: 'not_found' });
        return json(res, 200, credentialInfo(meta));
      } catch {
        return json(res, 400, { error: 'invalid_json' });
      }
    }

    // Profiles: which account's credentials a folder gets. Labels and rules
    // only choose among keys a caller is already granted, so neither widens
    // access and neither needs a person under lockdown.
    if (pathname === '/api/profiles' && req.method === 'GET') {
      const rules = loadSettings().profileRules ?? [];
      const cwd = url.searchParams.get('cwd') ?? undefined;
      const remote = url.searchParams.get('remote') ?? undefined;
      const names = new Set([...vault.list().flatMap((r) => (r.profile ? [r.profile] : [])), ...rules.map((r) => r.profile)]);
      const info: ProfilesInfo = {
        rules,
        profiles: [...names].sort(),
        active: cwd || remote ? matchProfile(rules, { cwd, remote, home: homedir() }) : undefined,
      };
      return json(res, 200, info);
    }
    if (pathname === '/api/profiles/rules' && req.method === 'POST') {
      if (authScope(req)?.kind !== 'master') return json(res, 401, { error: 'unauthorized' });
      try {
        const body = JSON.parse((await readBody(req)) || '{}') as SetProfileRuleRequest;
        const pattern = typeof body.pattern === 'string' ? body.pattern.trim() : '';
        if (!pattern || pattern.length > 512) return json(res, 400, { error: 'pattern must be a path or a git remote like github.com/acme' });
        const profile = body.profile === null ? null : normaliseProfileName(String(body.profile ?? ''));
        if (profile === undefined) return json(res, 400, { error: 'profile must be a short lowercase name like nekko-labs' });
        const cur = loadSettings();
        cur.profileRules = setProfileRule(cur.profileRules ?? [], pattern, profile);
        saveSettings(cur);
        return json(res, 200, { rules: cur.profileRules });
      } catch {
        return json(res, 400, { error: 'invalid_json' });
      }
    }
    const credProfileM = /^\/api\/credentials\/([^/]+)\/profile$/.exec(pathname);
    if (credProfileM && req.method === 'POST') {
      if (authScope(req)?.kind !== 'master') return json(res, 401, { error: 'unauthorized' });
      try {
        const body = JSON.parse((await readBody(req)) || '{}') as SetCredentialProfileRequest;
        const profile = body.profile === null ? undefined : normaliseProfileName(String(body.profile ?? ''));
        if (body.profile !== null && profile === undefined)
          return json(res, 400, { error: 'profile must be a short lowercase name like nekko-labs, or null' });
        const meta = vault.setProfile(decodeURIComponent(credProfileM[1]), profile);
        if (!meta) return json(res, 404, { error: 'not_found' });
        return json(res, 200, credentialInfo(meta));
      } catch {
        return json(res, 400, { error: 'invalid_json' });
      }
    }

    // ── sign-ins agents ask for ─────────────────────────────────────────────
    // Reads are open like the other request lists (they name no secret).
    // Filing takes an agent token (or master naming the agent); starting a
    // sign-in is the person's act, in the manager, with the master token.
    if (pathname === '/api/login-requests' && req.method === 'GET') {
      const out: LoginRequestsResponse = { requests: loginRequests.list() };
      return json(res, 200, out);
    }
    if (pathname === '/api/login-requests' && req.method === 'POST') {
      const scope = authScope(req);
      if (!scope) return json(res, 401, { error: 'unauthorized' });
      let body: FileLoginRequest;
      try {
        body = JSON.parse((await readBody(req)) || '{}') as FileLoginRequest;
      } catch {
        return json(res, 400, { error: 'invalid_json' });
      }
      let asker: { id: string; name: string; credentials: '*' | string[] | undefined };
      if (scope.kind === 'master') {
        if (!body.agent) return json(res, 400, { error: 'name the agent that needs the sign-in (--agent)' });
        const found = matchAgents(clients, body.agent);
        if (found.length !== 1) return json(res, found.length ? 409 : 404, { error: found.length ? 'ambiguous_agent' : 'unknown_agent' });
        asker = { id: found[0].id, name: found[0].name, credentials: found[0].credentials };
      } else {
        if (body.agent) return json(res, 403, { error: 'only the master token may ask as another agent' });
        asker = { id: scope.agent.id, name: scope.agent.name, credentials: scope.agent.credentials };
      }
      try {
        return json(res, 200, await fileLogin(body.service, asker, asker.credentials, typeof body.reason === 'string' ? body.reason : undefined, body.profile));
      } catch (e) {
        return json(res, 400, { error: e instanceof Error ? e.message : 'could not file the sign-in request' });
      }
    }
    const loginReqM = /^\/api\/login-requests\/([^/]+)\/(start|dismiss)$/.exec(pathname);
    if (loginReqM && req.method === 'POST') {
      if (authScope(req)?.kind !== 'master') return json(res, 401, { error: 'unauthorized' });
      const request = loginRequests.get(decodeURIComponent(loginReqM[1]));
      if (!request) return json(res, 404, { error: 'not_found' });
      if (loginReqM[2] === 'dismiss') {
        loginRequests.resolve(request.id);
        raisedAt.delete(request.id);
        return json(res, 200, { ok: true });
      }
      const flow = request.service === 'npm' ? npmLogin : githubLogin;
      if (flow.busy()) return json(res, 409, { error: `a ${request.serviceName} sign-in is already in progress` });
      const agent = clients.find((c) => c.id === request.agentId);
      if (!agent) {
        loginRequests.resolve(request.id);
        return json(res, 404, { error: 'the agent that asked no longer exists' });
      }
      // The sign-in will be handed to this agent, so ask the OS for a person
      // first, naming both: the same bar as approving a credential request.
      const verdict = await confirmations.run(request.service, () =>
        shell.authorize(shell.grantReason(agent.name, `${request.serviceName} sign-in`)));
      if (!verdict) return json(res, 409, { error: `Check the pending ${request.serviceName} security prompt.` });
      if (!loginRequests.get(request.id) || flow.busy()) return json(res, 409, { error: `Sign-in request is no longer available.` });
      if (!verdict.authorized && verdict.reason !== 'unavailable') {
        return json(res, 403, { error: 'the grant was not confirmed', consent: verdict.reason === 'error' ? 'error' : 'denied', detail: verdict.detail });
      }
      const asking = new Set<string>();
      for (const r of loginRequests.list()) if (r.service === request.service && r.profile === request.profile) asking.add(r.agentId);
      loginGrants.set(request.service, asking);
      try {
        // Agent setup creates a separate credential. Never roll a different account.
        if (request.service === 'github') githubLoginTarget = { profile: request.profile };
        return json(res, 200, request.service === 'npm' ? npmLogin.start() : githubLogin.start());
      } catch (e) {
        loginGrants.delete(request.service);
        return json(res, 409, { error: e instanceof Error ? e.message : 'could not start the sign-in' });
      }
    }

    // Sign in to npm from the Credentials page (no agent asked). Same rules as
    // the GitHub route: master only, and under lockdown a person must confirm.
    if (pathname === '/api/npm/login') {
      if (authScope(req)?.kind !== 'master') return json(res, 401, { error: 'unauthorized' });
      if (req.method === 'GET') return json(res, 200, npmLogin.snapshot());
      if (req.method === 'DELETE') {
        loginGrants.delete('npm');
        return json(res, 200, npmLogin.cancel());
      }
      if (req.method === 'POST') {
        if (npmLogin.busy()) return json(res, 409, { error: 'an npm sign-in is already in progress', status: npmLogin.snapshot() });
        if (lockdownOn()) {
          const gate = await requirePresence('sign in to npm and add the session to the vault', 'npm_login', 'manager UI');
          if (!gate.ok) return json(res, gate.status, gate.body);
        }
        try {
          return json(res, 200, npmLogin.start());
        } catch (e) {
          return json(res, 409, { error: e instanceof Error ? e.message : 'could not start the sign-in' });
        }
      }
      return json(res, 405, { error: 'method not allowed' });
    }

    // Sign in with GitHub through the person's own gh (github-login.ts).
    // Master only, like every vault mutation; the status never carries the
    // token, only the one-time code GitHub shows and where it was stored.
    if (pathname === '/api/github/login') {
      if (authScope(req)?.kind !== 'master') return json(res, 401, { error: 'unauthorized' });
      if (req.method === 'GET') return json(res, 200, githubLogin.snapshot());
      if (req.method === 'DELETE') {
        loginGrants.delete('github');
        return json(res, 200, githubLogin.cancel());
      }
      if (req.method === 'POST') {
        let body: StartGithubLoginRequest;
        try {
          body = JSON.parse((await readBody(req)) || '{}') as StartGithubLoginRequest;
        } catch {
          return json(res, 400, { error: 'invalid_json' });
        }
        if (githubLogin.busy()) return json(res, 409, { error: 'a GitHub sign-in is already in progress', status: githubLogin.snapshot() });
        let into: string | undefined;
        if (body.into) {
          const named = vault.get(String(body.into));
          if (!named) return json(res, 404, { error: `no credential named ${String(body.into)}` });
          into = named.id;
        } else if (!body.asNew) {
          into = vault.forService('github')?.id;
        }
        if (lockdownOn()) {
          const target = into ? vault.get(into) : undefined;
          const gate = await requirePresence(
            target
              ? `sign in to GitHub and replace the value of the credential "${shell.consentSafeName(target.name)}"`
              : 'sign in to GitHub and add the token to the vault',
            'github_login',
            'manager UI',
          );
          if (!gate.ok) return json(res, gate.status, gate.body);
        }
        if (githubLogin.busy()) return json(res, 409, { error: 'a GitHub sign-in is already in progress' });
        loginGrants.delete('github');
        githubLoginTarget = { into };
        try {
          return json(res, 200, githubLogin.start());
        } catch (e) {
          return json(res, 409, { error: e instanceof Error ? e.message : 'could not start the sign-in' });
        }
      }
      return json(res, 405, { error: 'method not allowed' });
    }

    const credRollM = /^\/api\/credentials\/([^/]+)\/roll$/.exec(pathname);
    if (credRollM && req.method === 'POST') {
      if (authScope(req)?.kind !== 'master') return json(res, 401, { error: 'unauthorized' });
      try {
        const body = JSON.parse(await readBody(req)) as RollCredentialRequest;
        const rollId = decodeURIComponent(credRollM[1]);
        if (lockdownOn()) {
          const existing = vault.get(rollId);
          if (!existing) return json(res, 404, { error: 'not_found' });
          const gate = await requirePresence(
            `replace the value of the credential "${shell.consentSafeName(existing.name)}"`,
            'credential_roll',
            'manager UI',
          );
          if (!gate.ok) return json(res, gate.status, gate.body);
        }
        const meta = vault.roll(rollId, body.value);
        if (!meta) return json(res, 404, { error: 'not_found' });
        // A roll should be complete in one step: every running server that
        // references this credential restarts onto the new value now.
        const restarted = await restartCredentialUsers(meta.id);
        return json(res, 200, { ...credentialInfo(meta), restarted });
      } catch (e) {
        return json(res, 400, { error: e instanceof Error ? e.message : 'invalid_json' });
      }
    }

    const credM = /^\/api\/credentials\/([^/]+)$/.exec(pathname);
    if (credM && req.method === 'DELETE') {
      if (authScope(req)?.kind !== 'master') return json(res, 401, { error: 'unauthorized' });
      const id = decodeURIComponent(credM[1]);
      // A browser sign-in is ended where it was made: deleting its row here would
      // leave the sign-in itself behind, still connected.
      if (vault.get(id)?.signin) return json(res, 400, { error: 'This is a browser sign-in. Disconnect it under Servers.', code: 'signin' });
      if (lockdownOn()) {
        const existing = vault.get(id);
        if (!existing) return json(res, 404, { error: 'not_found' });
        const gate = await requirePresence(
          `delete the credential "${shell.consentSafeName(existing.name)}"`,
          'credential_delete',
          'manager UI',
        );
        if (!gate.ok) return json(res, gate.status, gate.body);
      }
      // Delete means deleted (the v0.16.1 rule): see removeCredential.
      const pruned = removeCredential(id);
      if (!pruned) return json(res, 404, { error: 'not_found' });
      const out: DeleteCredentialResponse = { ok: true, servers: pruned.servers, agents: pruned.agents };
      return json(res, 200, out);
    }

    // ── pending access requests ─────────────────────────────────────────────
    // What an agent's refusal turns into. Reads are unauthenticated like the
    // rest of the management GETs (localhost, and a request names no secret);
    // answering one is a grant, so it needs the master token like every other
    // vault mutation.
    if (pathname === '/api/credential-requests' && req.method === 'GET') {
      const out: CredentialRequestsResponse = newKeys.list();
      return json(res, 200, out);
    }

    // The person's answer to "an agent needs a key you have not stored". The
    // value arrives here, from the manager's own form, and goes to the vault;
    // the variable and the guide come from the request, not from this body.
    const newKeyM = /^\/api\/credential-requests\/new\/([^/]+)\/(save|dismiss)$/.exec(pathname);
    if (newKeyM && req.method === 'POST') {
      if (authScope(req)?.kind !== 'master') return json(res, 401, { error: 'unauthorized' });
      const id = decodeURIComponent(newKeyM[1]);
      if (newKeyM[2] === 'dismiss') {
        if (!newKeys.dismiss(id)) return json(res, 404, { error: 'not_found' });
        raisedAt.delete(id);
        return json(res, 200, { ok: true });
      }
      let body: Partial<SaveNewKeyRequest>;
      try {
        body = JSON.parse(await readBody(req)) as Partial<SaveNewKeyRequest>;
      } catch {
        // Not the parser's message: it quotes the text it failed on.
        return json(res, 400, { error: 'invalid_json' });
      }
      const result = await newKeys.save(id, body ?? {});
      if (result.status === 200) raisedAt.delete(id);
      return json(res, result.status, result.body);
    }

    const credReqM = /^\/api\/credential-requests\/([^/]+)\/(approve|deny)$/.exec(pathname);
    if (credReqM && req.method === 'POST') {
      if (authScope(req)?.kind !== 'master') return json(res, 401, { error: 'unauthorized' });
      const request = credentialRequests.get(decodeURIComponent(credReqM[1]));
      if (!request) return json(res, 404, { error: 'not_found' });
      const approve = credReqM[2] === 'approve';
      let granted = false;
      let consent: ResolveCredentialRequestResponse['consent'];
      if (approve) {
        const agent = clients.find((c) => c.id === request.agentId);
        const row = vault.get(request.credentialId);
        // The agent or the credential can disappear between asking and
        // answering. Resolve the request either way: it is stale, and leaving
        // it pending would offer a decision that cannot be carried out.
        if (agent && row) {
          // Handing a key to an agent is the one grant made on someone else's
          // behalf, so it asks the OS to prove a person is at the keyboard, and
          // the prompt names the agent: "grant Claude Code access to the
          // credential X" is a decision someone can actually make, where
          // "something wants a key" is not.
          const verdict = await shell.authorize(shell.grantReason(agent.name, row.name));
          // Unavailable is not refusal. A Mac with no Touch ID, a Linux box with
          // no polkit, or a shell binary older than `authorize` cannot answer,
          // and failing closed there would mean no agent could ever be granted a
          // credential on that machine. The bar falls back to what it was before
          // this prompt existed (master token + same-origin), and the response
          // says so rather than implying a person approved.
          if (!verdict.authorized && verdict.reason !== 'unavailable') {
            supervisor.record({
              at: new Date().toISOString(),
              serverId: BUILTIN_NS,
              server: 'Hypergate',
              tool: 'credential_grant',
              client: agent.name,
              ok: false,
              ms: 0,
              bytesIn: 0,
              bytesOut: 0,
              error: `grant refused at the OS prompt (${verdict.reason ?? 'denied'})`,
            });
            const denied: ResolveCredentialRequestResponse = {
              ok: false,
              granted: false,
              consent: verdict.reason === 'error' ? 'error' : 'denied',
              detail: verdict.detail,
            };
            return json(res, 403, denied);
          }
          consent = verdict.authorized ? 'approved' : 'unavailable';
          // The same arithmetic the per-agent switch uses. Approving is not a
          // second kind of permission, it is the ordinary grant.
          agent.credentials = setCredentialAllowed(agent.credentials, request.credentialId, true, vault.ids());
          saveClients(clients);
          granted = true;
        }
      }
      credentialRequests.resolve(request.id);
      const out: ResolveCredentialRequestResponse = { ok: true, granted, consent };
      return json(res, 200, out);
    }

    // ── reveal: the fourth door ─────────────────────────────────────────────
    // The only door that hands a value back to the *person* rather than to a
    // process, and the only one that requires proof of who is at the keyboard:
    // master token, same-origin (the global guard above), and a live OS consent
    // prompt. `hypergate authorize` is what makes the last one real: the daemon
    // cannot approve on the user's behalf, it can only ask the OS and be told.
    const credRevealM = /^\/api\/credentials\/([^/]+)\/reveal$/.exec(pathname);
    if (credRevealM && req.method === 'POST') {
      if (authScope(req)?.kind !== 'master') return json(res, 401, { error: 'unauthorized' });
      const id = decodeURIComponent(credRevealM[1]);
      const row = vault.get(id);
      if (!row) return json(res, 404, { error: 'not_found' });
      const verdict = await shell.authorize(shell.revealReason(row.name));
      if (!verdict.authorized) {
        const out: RevealCredentialResponse = {
          ok: false,
          authorized: false,
          reason: verdict.reason,
          detail: verdict.detail,
        };
        // A refusal is recorded too: "someone tried and was denied" is the more
        // interesting half of an audit trail.
        supervisor.record({
          at: new Date().toISOString(),
          serverId: BUILTIN_NS,
          server: 'Hypergate',
          tool: 'credential_reveal',
          client: 'manager UI',
          ok: false,
          ms: 0,
          bytesIn: 0,
          bytesOut: 0,
          error: verdict.reason,
        });
        return json(res, verdict.reason === 'unavailable' ? 501 : 403, out);
      }
      const value = vault.value(id);
      if (value === undefined) return json(res, 404, { error: 'no_value' });
      supervisor.record({
        at: new Date().toISOString(),
        serverId: BUILTIN_NS,
        server: 'Hypergate',
        tool: 'credential_reveal',
        client: 'manager UI',
        ok: true,
        ms: 0,
        bytesIn: 0,
        bytesOut: 0,
      });
      const out: RevealCredentialResponse = { ok: true, authorized: true, value };
      return json(res, 200, out);
    }

    // Enable or disable ONE credential for ONE agent — the mirror of the
    // per-server flip below, with the opposite default (absent scope = none).
    const credPermM = /^\/api\/clients\/([^/]+)\/credentials\/([^/]+)$/.exec(pathname);
    if (credPermM && req.method === 'POST') {
      if (authScope(req)?.kind !== 'master') return json(res, 401, { error: 'unauthorized' });
      const agent = clients.find((c) => c.id === credPermM[1]);
      if (!agent) return json(res, 404, { error: 'not_found' });
      const credId = decodeURIComponent(credPermM[2]);
      try {
        const b = JSON.parse(await readBody(req)) as SetAgentCredentialRequest;
        if (typeof b.allowed !== 'boolean') return json(res, 400, { error: 'allowed must be true or false' });
        // Granting needs a credential that exists; revoking never does, so a
        // stale grant to a deleted credential is always clearable.
        if (b.allowed && !vault.get(credId)) return json(res, 404, { error: 'unknown_credential' });
        // Under lockdown a grant needs a person, the same prompt approving a
        // request shows. Revoking never does: taking access away is always safe.
        if (b.askEachTime !== undefined && typeof b.askEachTime !== 'boolean') return json(res, 400, { error: 'invalid_mode' });
        const asked = agent.askCredentials?.includes(credId);
        if (b.allowed && lockdownOn() && (!isCredentialAllowed(agent.credentials, credId) || (asked && b.askEachTime === false))) {
          const gate = await requirePresence(
            shell.grantReason(agent.name, vault.get(credId)?.name ?? credId),
            'credential_grant',
            agent.name,
          );
          if (!gate.ok) return json(res, gate.status, gate.body);
        }
        const asks = new Set(agent.askCredentials);
        if (b.allowed && b.askEachTime) asks.add(credId);
        else if (!b.allowed || b.askEachTime === false) asks.delete(credId);
        agent.askCredentials = [...asks];
        agent.credentials = setCredentialAllowed(agent.credentials, credId, b.allowed, vault.ids());
        saveClients(clients);
        if (b.allowed) {
          const pending = credentialRequests.list().find((r) => r.agentId === agent.id && r.credentialId === credId);
          if (pending) credentialRequests.resolve(pending.id);
        }
        return json(res, 200, agentInfo(agent));
      } catch {
        return json(res, 400, { error: 'invalid_json' });
      }
    }

    if (pathname === '/api/clients' && req.method === 'GET') return json(res, 200, clients.map(agentInfo));
    if (pathname === '/api/clients' && req.method === 'POST') {
      try {
        const b = JSON.parse(await readBody(req)) as { name?: string; servers?: unknown; target?: unknown; kind?: unknown };
        const person = b.kind === 'person';
        // A known harness names itself; only a custom agent needs a name typed.
        const picked = !person && typeof b.target === 'string' ? connectTarget(b.target) : undefined;
        const name = ((b.name ?? '') || (picked?.name ?? '')).trim();
        if (!name) return json(res, 400, { error: 'name required' });
        const agent: AgentClient = {
          id: `${agentSlug(name)}-${randomBytes(2).toString('hex')}`,
          name,
          token: randomBytes(24).toString('hex'),
          servers: normServers(b.servers),
          createdAt: new Date().toISOString(),
          // Only a target we actually know: the UI shows an official agent's
          // name as unchangeable, so an unrecognised id must not confer that.
          ...(picked ? { target: picked.id } : {}),
          ...(person ? { kind: 'person' as const } : {}),
        };
        clients.push(agent);
        saveClients(clients);
        return json(res, 200, agentInfo(agent));
      } catch {
        return json(res, 400, { error: 'invalid_json' });
      }
    }
    /**
     * Find one agent from a key that may have outlived its exact id, and
     * optionally create it. This is what `hypergate mcp-headers` calls, which is
     * in turn what a client's headers helper runs at every connection.
     *
     * `create` exists for configuration nobody edits per machine — the Claude
     * Code plugin ships one line naming a key, and the agent it refers to is
     * made here on first use, scoped like the quick-connect button's.
     */
    if (pathname === '/api/clients/resolve' && req.method === 'POST') {
      try {
        const b = JSON.parse(await readBody(req)) as { key?: unknown; create?: unknown };
        const key = typeof b.key === 'string' ? b.key.trim() : '';
        if (!key) return json(res, 400, { error: 'key required' });
        const found = matchAgents(clients, key);
        if (found.length === 1) return json(res, 200, agentInfo(found[0]));
        // Two agents by the same name is the user's to resolve: picking one
        // would hand out a credential on a coin flip.
        if (found.length > 1) return json(res, 409, { error: 'ambiguous', ids: found.map((a) => a.id) });
        if (b.create !== true) return json(res, 404, { error: 'not_found' });
        const picked = connectTarget(agentSlug(key));
        const name = picked?.name ?? agentNameFromKey(key);
        const agent: AgentClient = {
          id: `${agentSlug(name)}-${randomBytes(2).toString('hex')}`,
          name,
          token: randomBytes(24).toString('hex'),
          servers: '*',
          createdAt: new Date().toISOString(),
          ...(picked ? { target: picked.id } : {}),
        };
        clients.push(agent);
        saveClients(clients);
        // `created` so the caller can say a credential was just minted rather
        // than found — the CLI prints that, since silence would be the wrong
        // amount of noise for handing out a new token.
        return json(res, 200, { ...agentInfo(agent), created: true });
      } catch {
        return json(res, 400, { error: 'invalid_json' });
      }
    }
    // Which harnesses this machine has, before any agent exists (the empty-state
    // quick-connect asks for this).
    if (pathname === '/api/connect/targets' && req.method === 'GET') {
      const info: ConnectTargetsInfo = {
        platform: process.platform,
        defaultShell: defaultShellFor(process.platform),
        shells: shellsFor(process.platform),
        targets: await connectTargetsCached(),
      };
      return json(res, 200, info);
    }

    // ── agent instruction files ─────────────────────────────────────────────
    // A Hypergate block in each harness's global instruction file. Reading the
    // status is free; writing changes a file the user owns, so it needs the
    // master token (plus the global same-origin guard) like every other
    // mutation of something that is not Hypergate's.
    if (pathname === '/api/instructions' && req.method === 'GET') {
      // The CLI forwards its own CLAUDE_CONFIG_DIR / CODEX_HOME here exactly as
      // it does for install and remove, so status reads the same files a write
      // would change. Only the known keys are honoured (instructions.ts).
      const homes: Record<string, string> = {};
      for (const k of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME']) {
        const v = url.searchParams.get(k);
        if (v) homes[k] = v;
      }
      const out: InstructionsStatusResponse = agentInstructions.status(instructionsAgentKey, homes);
      return json(res, 200, out);
    }
    const instrM = /^\/api\/instructions\/([a-z0-9-]+)$/.exec(pathname);
    if (instrM && (req.method === 'POST' || req.method === 'DELETE')) {
      if (authScope(req)?.kind !== 'master') return json(res, 401, { error: 'unauthorized' });
      try {
        const raw = await readBody(req);
        const body = (raw ? JSON.parse(raw) : {}) as InstructionsWriteRequest;
        const homes = body.homes && typeof body.homes === 'object' ? body.homes : undefined;
        const results =
          req.method === 'POST'
            ? agentInstructions.install(instrM[1], instructionsAgentKey, homes)
            : agentInstructions.remove(instrM[1], homes);
        const out: InstructionsWriteResponse = { ok: results.every((r) => !r.error), results };
        return json(res, 200, out);
      } catch (e) {
        return json(res, 400, { error: e instanceof Error ? e.message : 'invalid_json' });
      }
    }

    // ── connecting an agent to a harness ─────────────────────────────────────
    const connectM = /^\/api\/clients\/([^/]+)\/connect$/.exec(pathname);
    if (connectM) {
      const agent = clients.find((c) => c.id === connectM[1]);
      if (!agent) return json(res, 404, { error: 'not_found' });
      // GET: the commands + snippets for every client, scoped to this agent.
      if (req.method === 'GET') return json(res, 200, await agentConnectInfo(agent));
      if (req.method !== 'POST') return json(res, 405, { error: 'method_not_allowed' });
      // POST: run the client's own `mcp add` for the user. The target id only
      // selects a row in the built-in table — the argv is ours, and is spawned
      // without a shell, so nothing from the request reaches a command line.
      try {
        const b = JSON.parse(await readBody(req)) as { target?: string };
        const target = connectTarget(b.target ?? '');
        if (!target || target.method !== 'cli' || !target.command)
          return json(res, 400, { error: 'unknown or non-runnable target' });
        const argv = connectArgv(target.id, {
          url: `http://localhost:${PORT}/mcp`,
          token: agent.token,
          headersHelper: await headersHelperFor(agent),
        });
        if (!argv) return json(res, 400, { error: 'unknown target' });
        const file = resolveOnPath(target.command);
        const command = formatCommand(target.command, argv.add, defaultShellFor(process.platform));
        if (!file) {
          const miss: ConnectResult = {
            ok: false, target: target.id, command, output: '',
            error: `${target.command} isn't on this machine's PATH.`,
          };
          return json(res, 200, miss);
        }
        // Clear a previous `hypergate` entry first so re-connecting (after a
        // token change, say) succeeds instead of erroring on a duplicate name.
        if (argv.reset) await runClientCli(file, argv.reset);
        const run = await runClientCli(file, argv.add);
        const result: ConnectResult = {
          ok: run.ok,
          target: target.id,
          command,
          output: run.output.slice(0, 4000),
          error: run.ok ? undefined : `${target.name} rejected the command.`,
        };
        return json(res, 200, result);
      } catch (e) {
        return json(res, 400, { error: e instanceof Error ? e.message : 'invalid_json' });
      }
    }

    // Enable or disable ONE server for ONE agent: the per-agent toggles in the
    // UI (both on the agent row and under a server's "Agents" panel).
    //
    // Deliberately not a whole-allow-list PATCH: turning a server off for an
    // agent scoped to `'*'` means writing out the servers that exist *now* minus
    // that one, and only the daemon knows the full roster. A UI computing that
    // from a stale list would silently revoke a server it hadn't heard of yet.
    const permM = /^\/api\/clients\/([^/]+)\/servers\/([^/]+)$/.exec(pathname);
    if (permM && req.method === 'POST') {
      const agent = clients.find((c) => c.id === permM[1]);
      if (!agent) return json(res, 404, { error: 'not_found' });
      const serverId = decodeURIComponent(permM[2]);
      try {
        const b = JSON.parse(await readBody(req)) as SetAgentServerRequest;
        if (typeof b.allowed !== 'boolean') return json(res, 400, { error: 'allowed must be true or false' });
        // Granting access needs a server that exists; revoking never does, because an
        // agent listing a server that was since removed must still be clearable.
        if (b.allowed && !servers.some((s) => s.id === serverId)) return json(res, 404, { error: 'unknown_server' });
        // Mutating the live object is the point: the gateway reads the agent's
        // scope per request, so the next tools/list already reflects this.
        agent.servers = setServerAllowed(
          agent.servers,
          serverId,
          b.allowed,
          servers.map((s) => s.id),
        );
        saveClients(clients);
        return json(res, 200, agentInfo(agent));
      } catch {
        return json(res, 400, { error: 'invalid_json' });
      }
    }

    // Tool-level permissions for one agent or person: read-only mode, or one
    // tool on or off. Same shape of reasoning as the server flip above: the
    // daemon applies the change to the live record, so the next request sees it.
    const toolsM = /^\/api\/clients\/([^/]+)\/tools$/.exec(pathname);
    if (toolsM && req.method === 'POST') {
      const agent = clients.find((c) => c.id === toolsM[1]);
      if (!agent) return json(res, 404, { error: 'not_found' });
      try {
        const b = JSON.parse(await readBody(req)) as SetAgentToolsRequest;
        const hasReadOnly = typeof b.readOnly === 'boolean';
        const hasTool = typeof b.tool === 'string' && typeof b.allowed === 'boolean';
        if (!hasReadOnly && !hasTool) return json(res, 400, { error: 'send readOnly, or tool + allowed' });
        if (hasTool && !/^[^_]+(?:_[^_]+)*__.+$/.test(b.tool!)) return json(res, 400, { error: 'tool must be "<server>__<tool>"' });
        agent.tools = updatePolicy(agent.tools, { readOnly: b.readOnly, tool: b.tool, allowed: b.allowed });
        if (!agent.tools) delete agent.tools;
        saveClients(clients);
        return json(res, 200, agentInfo(agent));
      } catch {
        return json(res, 400, { error: 'invalid_json' });
      }
    }

    if (pathname === '/api/insights' && req.method === 'GET') {
      const hours = Math.min(168, Math.max(1, Number(url.searchParams.get('hours')) || 24));
      return json(res, 200, insightsFor(hours));
    }

    const agentTokenM = /^\/api\/clients\/([^/]+)\/token$/.exec(pathname);
    if (agentTokenM && req.method === 'POST') {
      const agent = clients.find((c) => c.id === agentTokenM[1]);
      if (!agent) return json(res, 404, { error: 'not_found' });
      agent.token = randomBytes(24).toString('hex');
      saveClients(clients);
      return json(res, 200, agentInfo(agent));
    }

    const clientM = /^\/api\/clients\/([^/]+)$/.exec(pathname);
    if (clientM && req.method === 'PATCH') {
      const agent = clients.find((c) => c.id === clientM[1]);
      if (!agent) return json(res, 404, { error: 'not_found' });
      try {
        const b = JSON.parse(await readBody(req)) as { name?: string; servers?: unknown };
        // An agent created from the catalog is that product: its name is the
        // product's name, and renaming it would leave a "Cursor" row that is
        // Cursor's token but says something else. Permissions stay editable.
        if (typeof b.name === 'string' && b.name.trim()) {
          if (agent.target) return json(res, 409, { error: 'an official agent cannot be renamed' });
          agent.name = b.name.trim();
        }
        if (b.servers !== undefined) agent.servers = normServers(b.servers);
        saveClients(clients);
        return json(res, 200, agentInfo(agent));
      } catch {
        return json(res, 400, { error: 'invalid_json' });
      }
    }
    if (clientM && req.method === 'DELETE') {
      const gone = clients.find((c) => c.id === clientM[1]);
      // Tell the cloud too, or the app would just be re-created on its next call.
      // Kept in cloud.json until it goes out, so a bridge that is off or reconnecting still sends it.
      if (gone?.kind === 'remote' && gone.remoteApp) queueRevoke(gone.remoteApp);
      clients = clients.filter((c) => c.id !== clientM[1]);
      saveClients(clients);
      // Its pending requests go with it: approving one would grant access to an
      // agent whose token was just revoked.
      credentialRequests.forgetAgent(clientM[1]);
      cliInstallRequests.forgetAgent(clientM[1]);
      serverInstallRequests.forgetAgent(clientM[1]);
      return json(res, 200, { ok: true });
    }

    if (pathname === '/api/servers' && req.method === 'GET') {
      const servers = withLastLog(withAccounts(supervisor.list()));
      return json(res, 200, withServerUpdates(servers));
    }

    // add a server (custom config, or a registry entry merged with overrides)
    if (pathname === '/api/servers' && req.method === 'POST') {
      try {
        const body = JSON.parse(await readBody(req)) as ManagedServerConfig & { token?: unknown };
        const { token, ...cfg } = body;
        cfg.runtime = cfg.runtime === 'docker' ? 'docker' : cfg.runtime === 'remote' ? 'remote' : 'process';
        const isRemote = cfg.runtime === 'remote';
        // Remote needs a url; a process server needs a command; a docker server
        // needs an image (its entrypoint runs when no command is given).
        if (!cfg.id || !cfg.name || (isRemote ? !cfg.url : !cfg.command && !cfg.image))
          return json(res, 400, { error: isRemote ? 'id, name, and url required' : 'id, name, and a command or image required' });
        // `hypergate` is the gateway's own builtin namespace (hypergate__*): a
        // server with that id could shadow or be shadowed by the vault tools.
        if (cfg.id === BUILTIN_NS) return json(res, 400, { error: `"${BUILTIN_NS}" is a reserved id` });
        if (servers.some((s) => s.id === cfg.id)) return json(res, 409, { error: 'id_exists' });
        if (cfg.credentialRefs !== undefined) {
          if (typeof cfg.credentialRefs !== 'object' || Array.isArray(cfg.credentialRefs)) {
            return json(res, 400, { error: 'credentialRefs must map ENV_VAR to a credential id' });
          }
          for (const [envName, credId] of Object.entries(cfg.credentialRefs)) {
            if (!isValidEnvVar(envName)) return json(res, 400, { error: `credentialRefs key "${envName}" is not a valid env var name` });
            if (typeof credId !== 'string' || !vault.get(credId)) return json(res, 400, { error: `unknown credential "${String(credId)}"` });
          }
        }
        cfg.enabled = cfg.enabled ?? true;
        if (isRemote) {
          cfg.command = cfg.command ?? '';
          cfg.transport = cfg.transport === 'sse' ? 'sse' : 'http';
          cfg.auth = cfg.auth === 'none' || cfg.auth === 'token' ? cfg.auth : 'oauth';
          if (cfg.auth === 'token' && token !== undefined) {
            if (typeof token !== 'string' || !token.trim()) return json(res, 400, { error: 'token must be a non-empty string' });
            secretStore(cfg.id).save(TOKEN_KEY, token.trim());
          }
        }
        return json(res, 200, await commitServer(cfg));
      } catch {
        return json(res, 400, { error: 'invalid_json' });
      }
    }

    // Server logs. Durable rows survive restarts, so they're preferred; the
    // in-memory ring is the fallback when the store is unavailable. Flushing
    // first means the queue can't hide log lines from the last couple of seconds.
    const logsM = /^\/api\/servers\/([^/]+)\/logs$/.exec(pathname);
    if (logsM && req.method === 'GET') {
      const id = logsM[1];
      const limit = Math.min(10_000, Math.max(1, Number(url.searchParams.get('limit')) || 500));
      if (store) {
        flushStore();
        const rows = store.logs(id, limit);
        if (rows.length) return json(res, 200, { logs: rows.map((l) => l.line), entries: rows });
      }
      return json(res, 200, { logs: supervisor.logs(id) });
    }

    // Remove: everything this server was, gone. Stop it, forget its OAuth
    // grant, drop the config row, and take it out of the agent allow-lists it
    // appears in — so nothing is left pointing at an id that no longer exists,
    // and re-adding it starts from a clean sign-in rather than resurrecting
    // somebody's old grant.
    const rmM = /^\/api\/servers\/([^/]+)$/.exec(pathname);
    if (rmM && req.method === 'DELETE') {
      const id = rmM[1];
      await supervisor.remove(id);
      deleteOAuth(id);
      signIns.forget(id);
      signinTokens.forget(id);
      const signinRow = vault.forSignin(id);
      if (signinRow) removeCredential(signinRow.id);
      servers = servers.filter((s) => s.id !== id);
      saveConfig(servers);
      // `'*'` needs no pruning: it means "every server there is", and this one
      // no longer is one.
      let scopesChanged = false;
      for (const agent of clients) {
        if (agent.servers === '*' || !agent.servers.includes(id)) continue;
        agent.servers = agent.servers.filter((s) => s !== id);
        scopesChanged = true;
      }
      if (scopesChanged) saveClients(clients);
      return json(res, 200, { ok: true });
    }

    // (re)start the OAuth login for a remote server — returns { authUrl } to open,
    // or the ready status if tokens already existed and the server connected.
    const authM = /^\/api\/servers\/([^/]+)\/authorize$/.exec(pathname);
    if (authM && req.method === 'POST') {
      const cfg = servers.find((s) => s.id === authM[1]);
      if (!cfg) return json(res, 404, { error: 'not_found' });
      if (cfg.runtime !== 'remote') return json(res, 400, { error: 'not a remote server' });
      if (cfg.auth === 'token' && !packagerClientId(cfg))
        return json(res, 200, supervisor.markAuthorizing(cfg, `Paste a ${cfg.name} access token to connect.`));
      // A token entry that got here is on the client-id escape hatch, and stays
      // a token entry. The hatch is only what a packager set (config or env): an
      // app the *user* registered must never convert a connection they explicitly
      // chose to authenticate with a pasted token.
      if (cfg.auth !== 'token') cfg.auth = cfg.auth === 'none' ? 'none' : 'oauth';
      const result = await runOAuth(cfg);
      if (result.authorized) {
        syncSigninCredential(cfg);
        cfg.enabled = true;
        saveConfig(servers);
        signIns.set(cfg.id, 'signed-in');
        await supervisor.start(cfg);
        return json(res, 200, statusFor(cfg));
      }
      supervisor.markAuthorizing(cfg);
      signIns.set(cfg.id, 'waiting');
      return json(res, 200, { ...statusFor(cfg), authUrl: result.authUrl, error: result.error } as ServerStatus);
    }

    // ── the connecting page: how a sign-in is going, and the way back here ────
    const signInM = /^\/api\/servers\/([^/]+)\/signin$/.exec(pathname);
    if (signInM && req.method === 'GET') {
      const cfg = servers.find((s) => s.id === signInM[1]);
      const status = cfg && statusFor(cfg);
      if (!cfg || !status) return json(res, 404, { error: 'not_found' });
      const [full] = withAccounts([status]);
      const known = knownAppForServer(full);
      const progress: SignInProgress = {
        serverId: cfg.id,
        appId: known?.id ?? `server:${cfg.id}`,
        name: known?.name ?? cfg.name,
        ...signIns.phase(full),
        ready: full.state === 'ready',
        host: hostOf(cfg.url),
        account: full.account?.label,
        tools: full.tools.length,
        agents: clients
          .filter((a) => a.kind !== 'person' && (a.servers === '*' || a.servers.includes(cfg.id)))
          .map((a) => ({ id: a.id, name: a.name, target: a.target })),
        askedBy: signIns.askedBy(cfg.id),
      };
      return json(res, 200, progress);
    }
    // The browser tab asks for the window; the window then asks what to show.
    if (pathname === '/api/open' && req.method === 'POST') {
      try {
        const { serverId } = JSON.parse(await readBody(req)) as { serverId?: unknown };
        if (typeof serverId === 'string' && servers.some((s) => s.id === serverId)) openTarget.set(serverId);
      } catch {
        return json(res, 400, { error: 'invalid_json' });
      }
      return json(res, 200, { opened: await raiseManager({ port: PORT, shellBin: shell.shellBin }) } satisfies OpenManagerResponse);
    }
    if (pathname === '/api/open' && req.method === 'GET') return json(res, 200, { serverId: openTarget.take() });

    // ── optional permissions of a sign-in (Gmail: drafts and sending) ─────────
    // Off until the person turns one on. Turning it on, or off, asks the provider
    // again for exactly the new set; the answer is whatever the provider grants,
    // so the switch never claims more than Google said yes to.
    const signinPermM = /^\/api\/servers\/([^/]+)\/permissions$/.exec(pathname);
    if (signinPermM) {
      const cfg = servers.find((s) => s.id === signinPermM[1]);
      const profile = cfg ? profileOf(cfg) : undefined;
      if (!cfg || !profile) return json(res, 404, { error: 'not_found' });
      const info = (): ServerPermissionsInfo => {
        const pending = pendingPermissions(cfg.id);
        const granted = permissionsInScope(profile, makeProvider(cfg).tokens()?.scope);
        return {
          serverId: cfg.id,
          provider: profile.name,
          base: profile.baseDescription,
          permissions: profile.permissions.map((p) => ({
            id: p.id,
            label: p.label,
            description: p.description,
            enabled: granted.includes(p.id),
            ...(pending && pending.includes(p.id) !== granted.includes(p.id) ? { pending: true } : {}),
          })),
        };
      };
      if (req.method === 'GET') return json(res, 200, info());
      if (req.method === 'POST') {
        if (authScope(req)?.kind !== 'master') return json(res, 401, { error: 'unauthorized' });
        try {
          const body = JSON.parse(await readBody(req)) as { id?: unknown; enabled?: unknown };
          const perm = profile.permissions.find((p) => p.id === body.id);
          if (!perm || typeof body.enabled !== 'boolean') return json(res, 400, { error: 'unknown permission' });
          const current = new Set(pendingPermissions(cfg.id) ?? permissionsInScope(profile, makeProvider(cfg).tokens()?.scope));
          if (body.enabled) current.add(perm.id);
          else current.delete(perm.id);
          secretStore(cfg.id).save(K_PENDING_PERMISSIONS, JSON.stringify([...current]));
          const started = await beginConsent(cfg);
          if (!started.authUrl) {
            secretStore(cfg.id).remove(K_PENDING_PERMISSIONS);
            return json(res, 502, { error: started.error ?? 'could not start the sign-in' });
          }
          return json(res, 200, { ...info(), authUrl: started.authUrl });
        } catch {
          return json(res, 400, { error: 'invalid_json' });
        }
      }
    }

    // ── the one-time OAuth app, for providers that don't register one for you ──
    // Read: is an app configured for this provider, where did it come from, and
    // what redirect URI does this daemon actually use (the provider's form wants
    // it character-for-character, and the port is not always 7777).
    //
    // The id names a *catalog* entry, not a managed server, because the setup
    // happens before the server is added: it is the thing that makes adding it
    // work. Only ids we ship an entry for are answerable, so this can't be used
    // to fish around the keychain.
    const oauthAppM = /^\/api\/oauth\/app\/([A-Za-z0-9._-]{1,64})$/.exec(pathname);
    if (oauthAppM) {
      const id = oauthAppM[1];
      const entry = registryEntry(id, await curatedCatalog.get());
      if (!entry) return json(res, 404, { error: 'unknown_provider' });
      const cfg = servers.find((s) => s.id === id) ?? ({ id, name: entry.name } as ManagedServerConfig);
      const requirement = registryConnections(entry).find((connection) => connection.oauthApp)?.oauthApp ?? entry.oauthApp;

      if (req.method === 'GET') {
        const clientId = resolvedClientId(cfg);
        const info: OAuthAppInfo = {
          serverId: id,
          configured: !!clientId,
          source: clientIdSource(cfg),
          clientIdHint: clientId ? maskCredential(clientId) : undefined,
          hasSecret: !!resolvedClientSecret(cfg),
          redirectUri: OAUTH_REDIRECT,
          storage: useKeychain() ? 'keychain' : 'file',
          requirement,
          // Plainly, when this build has no client of its own for the provider.
          ...(!clientId && oauthProviderFor(entry.url) ? { notConfigured: oauthProviderFor(entry.url)!.notConfigured } : {}),
        };
        return json(res, 200, info);
      }
      // Writing one is guarded exactly like /api/shutdown, and for the same
      // reason: management mutations are intentionally local, so the centralized
      // request guard above is the CSRF barrier. A bearer token alone is not a
      // browser CSRF defense because `/api/gateway` is readable by local callers.
      if (req.method === 'POST' || req.method === 'DELETE') {
        if (authScope(req)?.kind !== 'master') return json(res, 401, { error: 'unauthorized' });
      }
      if (req.method === 'POST') {
        try {
          const body = JSON.parse(await readBody(req)) as { clientId?: unknown; clientSecret?: unknown };
          const clientId = typeof body.clientId === 'string' ? body.clientId.trim() : '';
          const clientSecret = typeof body.clientSecret === 'string' ? body.clientSecret.trim() : '';
          if (!clientId) return json(res, 400, { error: 'clientId required' });
          if (requirement?.secretRequired && !clientSecret)
            return json(res, 400, { error: `${entry.name} requires a client secret as well as a client ID.` });
          const store = appStore(id);
          store.save(K_APP_CLIENT_ID, clientId);
          if (clientSecret) store.save(K_APP_CLIENT_SECRET, clientSecret);
          else store.remove(K_APP_CLIENT_SECRET);
          // A previous attempt can leave a dynamically-registered client and a
          // half-finished PKCE flow behind in the *grant*; both would outlive what
          // was just saved, so the next sign-in starts from the user's own app.
          // `'client'` is the SDK's own key for that registration (core/oauth.ts).
          secretStore(id).remove('client');
          makeProvider(cfg).clearFlowState();
          process.stderr.write(`[oauth] stored an OAuth app for ${id} (${useKeychain() ? 'keychain' : 'file'})\n`);
          return json(res, 200, { ok: true, configured: true });
        } catch {
          return json(res, 400, { error: 'invalid_json' });
        }
      }
      if (req.method === 'DELETE') {
        const store = appStore(id);
        store.remove(K_APP_CLIENT_ID);
        store.remove(K_APP_CLIENT_SECRET);
        // Clearing the app also drops any auto-registered client, so a later
        // sign-in cannot quietly fall back to a registration nobody remembers.
        secretStore(id).remove('client');
        return json(res, 200, { ok: true });
      }
    }

    // Set or replace a bearer credential without ever putting it in the server
    // config or response. A rejected token follows the same authorizing path as
    // OAuth so the UI can ask for a replacement instead of showing a crash.
    const tokenM = /^\/api\/servers\/([^/]+)\/token$/.exec(pathname);
    if (tokenM && req.method === 'POST') {
      const cfg = servers.find((s) => s.id === tokenM[1]);
      if (!cfg) return json(res, 404, { error: 'not_found' });
      if (cfg.runtime !== 'remote' || cfg.auth !== 'token') return json(res, 400, { error: 'not a token-auth remote server' });
      try {
        const body = JSON.parse(await readBody(req)) as { token?: unknown };
        if (typeof body.token !== 'string' || !body.token.trim()) return json(res, 400, { error: 'token must be a non-empty string' });
        secretStore(cfg.id).save(TOKEN_KEY, body.token.trim());
        cfg.enabled = true;
        saveConfig(servers);
        await supervisor.stop(cfg.id);
        await supervisor.start(cfg);
        return json(res, 200, statusFor(cfg));
      } catch {
        return json(res, 400, { error: 'invalid_json' });
      }
    }

    // Take a pinned server to the latest version the update check found: move the
    // pin in its args and restart it. If the new version does not come up, put the
    // old pin back so one click never leaves a working server broken.
    const upM = /^\/api\/servers\/([^/]+)\/update$/.exec(pathname);
    if (upM && req.method === 'POST') {
      const cfg = servers.find((s) => s.id === upM[1]);
      if (!cfg) return json(res, 404, { error: 'not_found' });
      const latest = loadToolUpdatesCache()?.items?.[`server:${cfg.id}`]?.latestVersion;
      if (!latest) return json(res, 409, { error: 'no_update_known' });
      const previous = cfg.args ?? [];
      const next = cfg.runtime === 'process' ? repinServerArgs(cfg.command, previous, latest) : undefined;
      if (!next) return json(res, 409, { error: 'not_pinned' });
      cfg.args = next;
      saveConfig(servers);
      if (!cfg.enabled) return json(res, 200, statusFor(cfg));
      const status = await supervisor.restart(cfg);
      if (status.state === 'errored') {
        cfg.args = previous;
        saveConfig(servers);
        await supervisor.restart(cfg);
        return json(res, 502, { error: `v${latest} did not start (${status.error ?? 'unknown error'}); kept the previous version` });
      }
      return json(res, 200, statusFor(cfg));
    }

    const m = /^\/api\/servers\/([^/]+)\/(start|stop|restart)$/.exec(pathname);
    if (m && req.method === 'POST') {
      const [, id, action] = m;
      const cfg = servers.find((s) => s.id === id);
      if (!cfg) return json(res, 404, { error: 'not_found' });
      cfg.enabled = action !== 'stop';
      saveConfig(servers);
      if (action === 'stop') await supervisor.stop(id);
      // A remote server that still needs sign-in can't be started by the generic
      // Start/Restart button — surface it as authorizing so the UI prompts login.
      else if (needsAuth(cfg)) supervisor.markAuthorizing(cfg);
      else if (action === 'restart') await supervisor.restart(cfg);
      else await supervisor.start(cfg);
      return json(res, 200, statusFor(cfg));
    }

    // ── team access: the opt-in second listener ─────────────────────────────
    if (pathname === '/api/team' && req.method === 'GET') return json(res, 200, teamInfo());
    if (pathname === '/api/team' && req.method === 'PUT') {
      // Opening a port to the network is the most consequential switch in the
      // app, so it takes the master token on top of the same-origin guard.
      if (authScope(req)?.kind !== 'master') return json(res, 401, { error: 'unauthorized' });
      try {
        const b = JSON.parse(await readBody(req)) as Partial<TeamSettings>;
        const next: TeamSettings = { ...team };
        if (typeof b.enabled === 'boolean') next.enabled = b.enabled;
        if (typeof b.host === 'string') next.host = b.host.trim();
        if (b.port !== undefined) {
          const port = Number(b.port);
          if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === PORT) {
            return json(res, 400, { error: `port must be 1024-65535 and not ${PORT}` });
          }
          next.port = port;
        }
        if (next.enabled && !next.host) return json(res, 400, { error: 'pick an address to listen on' });
        // Loopback would be pointless (the main listener already is), and a
        // wildcard would expose the gateway on every interface including ones
        // the user did not think about. Name one address.
        if (next.host && ['0.0.0.0', '::', '127.0.0.1', '::1', 'localhost'].includes(next.host)) {
          return json(res, 400, { error: 'choose a specific network address, not a wildcard or loopback' });
        }
        team = next;
        saveTeam(team);
        await applyTeam();
        return json(res, 200, teamInfo());
      } catch (e) {
        return json(res, 400, { error: e instanceof Error ? e.message : 'invalid_json' });
      }
    }

    // ── Nekko Cloud bridge: apps reach this gateway through the cloud ────────
    if (pathname === '/api/cloud-bridge' && req.method === 'GET') return json(res, 200, cloudInfo());
    if (pathname === '/api/cloud-bridge' && req.method === 'PUT') {
      if (authScope(req)?.kind !== 'master') return json(res, 401, { error: 'unauthorized' });
      try {
        const b = JSON.parse(await readBody(req)) as Partial<CloudBridgeSettings>;
        const next: CloudBridgeSettings = { ...cloud };
        if (typeof b.enabled === 'boolean') next.enabled = b.enabled;
        if (b.remoteDefault === 'all' || b.remoteDefault === 'none') next.remoteDefault = b.remoteDefault;
        if (next.enabled && !cloudToken) return json(res, 400, { error: 'sign in to Nekko Cloud first' });
        const toggled = next.enabled !== cloud.enabled;
        cloud = next;
        saveCloud(cloud);
        if (toggled) applyBridge();
        return json(res, 200, cloudInfo());
      } catch {
        return json(res, 400, { error: 'invalid_json' });
      }
    }
    if (pathname === '/api/cloud-bridge/session' && req.method === 'POST') {
      if (authScope(req)?.kind !== 'master') return json(res, 401, { error: 'unauthorized' });
      try {
        const b = JSON.parse(await readBody(req)) as { token?: unknown; email?: unknown };
        if (typeof b.token !== 'string' || !/^nk_[A-Za-z0-9_-]{43}$/.test(b.token)) return json(res, 400, { error: 'invalid token' });
        if (typeof b.email !== 'string' || !b.email.trim()) return json(res, 400, { error: 'email required' });
        saveCloudToken(b.token);
        cloud = { ...cloud, email: b.email.trim() };
        saveCloud(cloud);
        applyBridge();
        return json(res, 200, cloudInfo());
      } catch {
        return json(res, 400, { error: 'invalid_json' });
      }
    }
    if (pathname === '/api/cloud-bridge/session' && req.method === 'DELETE') {
      if (authScope(req)?.kind !== 'master') return json(res, 401, { error: 'unauthorized' });
      bridge?.close();
      bridge = undefined;
      if (cloudToken) {
        // Best effort: signing out here must work even when the cloud is unreachable.
        await fetch(`${CLOUD_API}/v1/auth/session`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${cloudToken}` },
          signal: AbortSignal.timeout(5000),
        }).catch(() => undefined);
      }
      deleteCloudToken();
      cloud = { ...withoutEmail(cloud), enabled: false };
      saveCloud(cloud);
      return json(res, 200, cloudInfo());
    }

    if (pathname.startsWith('/api/')) return json(res, 404, { error: 'not_found' });
    // Anything else is the web UI.
    return serveUi(res, pathname);
  };
  const server = createServer((req, res) => void handle(req, res, 'local'));

  // ── the team listener ─────────────────────────────────────────────────────
  // Off by default. When on, a second server on one address the user picked
  // serves only POST /mcp, and only to person tokens (see `handle`). Plain
  // HTTP: on a LAN a token can be sniffed, which is why the UI recommends a
  // Tailscale address, where the tunnel is encrypted.
  const TEAM_PATH = join(DATA_DIR, 'team.json');
  const loadTeam = (): TeamSettings => {
    try {
      const t = JSON.parse(readFileSync(TEAM_PATH, 'utf8')) as Partial<TeamSettings>;
      return { enabled: t.enabled === true, host: typeof t.host === 'string' ? t.host : '', port: Number(t.port) || PORT + 10 };
    } catch {
      return { enabled: false, host: '', port: PORT + 10 };
    }
  };
  const saveTeam = (t: TeamSettings): void => {
    mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(TEAM_PATH, JSON.stringify(t, null, 2));
  };
  let team = loadTeam();
  let teamServer: ReturnType<typeof createServer> | undefined;
  let teamError: string | undefined;
  const teamAddresses = (): TeamAddress[] => {
    const out: TeamAddress[] = [];
    for (const [iface, addrs] of Object.entries(networkInterfaces())) {
      for (const a of addrs ?? []) {
        if (a.internal || a.family !== 'IPv4') continue;
        const [o1, o2] = a.address.split('.').map(Number);
        // Tailscale hands out addresses from the CGNAT range 100.64.0.0/10.
        const tailscale = /tailscale/i.test(iface) || (o1 === 100 && o2! >= 64 && o2! <= 127);
        out.push({ address: a.address, iface, tailscale });
      }
    }
    return out.sort((a, b) => Number(b.tailscale) - Number(a.tailscale));
  };
  const teamInfo = (): TeamInfo => ({
    ...team,
    listening: Boolean(teamServer?.listening),
    ...(teamServer?.listening ? { url: `http://${team.host}:${team.port}/mcp` } : {}),
    ...(teamError ? { error: teamError } : {}),
    addresses: teamAddresses(),
  });
  const applyTeam = async (): Promise<void> => {
    if (teamServer) {
      const old = teamServer;
      teamServer = undefined;
      await new Promise<void>((r) => old.close(() => r()));
    }
    teamError = undefined;
    if (!team.enabled || !team.host) return;
    const srv = createServer((req, res) => void handle(req, res, 'team'));
    await new Promise<void>((resolveListen) => {
      srv.once('error', (e) => {
        teamError = e instanceof Error ? e.message : String(e);
        resolveListen();
      });
      srv.listen(team.port, team.host, () => {
        teamServer = srv;
        process.stdout.write(`hypergated team access on http://${team.host}:${team.port}/mcp (person tokens only)\n`);
        resolveListen();
      });
    });
  };

  // ── the Nekko Cloud bridge ────────────────────────────────────────────────
  // Off by default. When on and signed in, an outbound socket to the cloud
  // carries calls from apps; each is replayed against our own /mcp as that
  // app's remote agent, so every scope, guard and analytics check applies.
  const CLOUD_PATH = join(DATA_DIR, 'cloud.json');
  const CLOUD_TOKEN_PATH = join(DATA_DIR, 'cloud-token');
  const CLOUD_TOKEN_KEY = 'cloud-bridge-token';
  /** cloud.json: the settings, plus app keys deleted here whose revoke has not reached the cloud yet. */
  type CloudFile = CloudBridgeSettings & { pendingRevokes?: string[] };
  const loadCloud = (): CloudFile => {
    try {
      const c = JSON.parse(readFileSync(CLOUD_PATH, 'utf8')) as Partial<CloudFile>;
      const pending = Array.isArray(c.pendingRevokes) ? c.pendingRevokes.filter((k): k is string => typeof k === 'string') : [];
      return {
        enabled: c.enabled === true,
        ...(typeof c.email === 'string' ? { email: c.email } : {}),
        remoteDefault: c.remoteDefault === 'none' ? 'none' : 'all',
        ...(pending.length ? { pendingRevokes: pending } : {}),
      };
    } catch {
      return { enabled: false, remoteDefault: 'all' };
    }
  };
  const withoutEmail = ({ email: _email, ...rest }: CloudFile): CloudFile => rest;
  const saveCloud = (c: CloudFile): void => {
    mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(CLOUD_PATH, JSON.stringify(c, null, 2));
  };
  // Keychain when it is usable (and not opted out), else a 0600 file, as with the gateway token.
  const loadCloudToken = (): string | undefined => {
    if (useKeychain()) {
      const t = shell.secretGet(CLOUD_TOKEN_KEY)?.trim();
      if (t) return t;
    }
    try {
      return readFileSync(CLOUD_TOKEN_PATH, 'utf8').trim() || undefined;
    } catch {
      return undefined;
    }
  };
  const saveCloudToken = (t: string): void => {
    cloudToken = t;
    if (useKeychain() && shell.secretSet(CLOUD_TOKEN_KEY, t)) {
      rmSync(CLOUD_TOKEN_PATH, { force: true });
      return;
    }
    mkdirSync(DATA_DIR, { recursive: true });
    // Removed first: `mode` only applies when the file is created.
    rmSync(CLOUD_TOKEN_PATH, { force: true });
    writeFileSync(CLOUD_TOKEN_PATH, t, { mode: 0o600 });
  };
  const deleteCloudToken = (): void => {
    cloudToken = undefined;
    if (useKeychain()) shell.secretDelete(CLOUD_TOKEN_KEY);
    rmSync(CLOUD_TOKEN_PATH, { force: true });
  };
  let cloud = loadCloud();
  let cloudToken = loadCloudToken();
  let bridge: BridgeHandle | undefined;
  let bridgeState: BridgeState = 'off';
  let bridgeError: string | undefined;
  const machine = hostname().replace(/\.local$/, '');
  const cloudInfo = (): CloudBridgeInfo => ({
    enabled: cloud.enabled,
    ...(cloud.email ? { email: cloud.email } : {}),
    remoteDefault: cloud.remoteDefault,
    signedIn: Boolean(cloudToken),
    state: bridgeState,
    ...(bridgeError ? { error: bridgeError } : {}),
    endpoint: bridgeEndpoint(BRIDGE_URL),
    machine,
  });
  /** Send what is pending; whatever could not go out stays in cloud.json for the next hello. */
  const flushPendingRevokes = (): void => {
    const pending = cloud.pendingRevokes ?? [];
    if (!pending.length) return;
    const left = flushRevokes(pending, (key) => bridge?.revoke(key) ?? false);
    if (left.length === pending.length) return;
    const { pendingRevokes: _sent, ...rest } = cloud;
    cloud = left.length ? { ...rest, pendingRevokes: left } : rest;
    saveCloud(cloud);
  };
  const queueRevoke = (appKey: string): void => {
    if (!cloud.pendingRevokes?.includes(appKey)) {
      cloud = { ...cloud, pendingRevokes: [...(cloud.pendingRevokes ?? []), appKey] };
      saveCloud(cloud);
    }
    flushPendingRevokes();
  };
  /** Stop the bridge, then start it again if it should run. */
  const applyBridge = (): void => {
    bridge?.close();
    bridge = undefined;
    if (!cloud.enabled || !cloudToken) return;
    bridge = startBridge({
      url: BRIDGE_URL,
      token: cloudToken,
      machine,
      onStatus: (s) => {
        bridgeState = s.state;
        bridgeError = s.error;
        if (s.code === 4401) {
          // The cloud no longer takes this token: forget it, so the card offers sign-in again.
          bridge = undefined;
          deleteCloudToken();
          cloud = { ...withoutEmail(cloud), enabled: false };
          saveCloud(cloud);
          return;
        }
        if (s.email && s.email !== cloud.email) {
          cloud = { ...cloud, email: s.email };
          saveCloud(cloud);
        }
        // Right after hello, before any call on this socket is handled.
        if (s.state === 'connected') flushPendingRevokes();
      },
      onRevoked: (key) => {
        const gone = clients.filter((c) => c.kind === 'remote' && c.remoteApp === key);
        if (!gone.length) return;
        clients = clients.filter((c) => !gone.includes(c));
        persistClients();
        for (const a of gone) {
          credentialRequests.forgetAgent(a.id);
          cliInstallRequests.forgetAgent(a.id);
          serverInstallRequests.forgetAgent(a.id);
        }
      },
      onCall: async (f) => {
        const refused = refusedCall(f.app.key, cloud.pendingRevokes ?? [], process.env.HYPERGATE_NO_AUTH === '1');
        if (refused) return refused;
        const { agent, created } = agentForApp(
          clients,
          f.app,
          cloud.remoteDefault === 'all' ? '*' : [],
          { id: (name) => `${agentSlug(name)}-${randomBytes(2).toString('hex')}`, token: () => randomBytes(24).toString('hex') },
          new Date(),
        );
        if (created) persistClients();
        const res = await fetch(`http://127.0.0.1:${PORT}/mcp`, {
          method: 'POST',
          headers: {
            Authorization: 'Bearer ' + agent.token,
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
            ...(f.protocol ? { 'mcp-protocol-version': f.protocol } : {}),
          },
          body: f.body,
          // The cloud gives up after 120 s too.
          signal: AbortSignal.timeout(120_000),
        });
        return { status: res.status, body: await res.text() };
      },
    });
  };
  /**
   * Take the daemon down cleanly. Idempotent, because the response callback that
   * triggers it can fire alongside a signal handler.
   *
   * Order matters: stop listening first so nothing new arrives, then stop the
   * managed servers. Their child processes are ours, and exiting without closing
   * them leaks a process tree, which is the very thing `hypergate stop`'s
   * `taskkill /T` has to clean up when the daemon is killed from outside.
   */
  let shuttingDown = false;
  const shutdown = (reason: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    process.stdout.write(`hypergated stopping: ${reason}\n`);
    ambient.stop();
    server.close();
    teamServer?.close();
    bridge?.close();
    void supervisor
      .stopAll()
      .catch(() => {
        /* a server that was already gone must not block the exit */
      })
      .finally(() => {
        flushStore();
        store?.close();
        process.exit(0);
      });
  };

  server.listen(PORT, LISTEN_HOST, () => {
    if (process.env.HYPERGATE_NO_WATCH !== '1') ambient.start();
    void applyTeam();
    applyBridge();
    if (process.env.HYPERGATE_NO_AUTH === '1') {
      process.stderr.write(
        '!!! WARNING: HYPERGATE_NO_AUTH=1 disables authentication; this is intended for local tests only. !!!\n',
      );
    }
    process.stdout.write(`hypergated up — UI + API on http://localhost:${PORT} · MCP gateway at /mcp\n`);
    // Update migration: a login item left pointing at a moved or removed copy
    // (or at a test worker) is pointed back at this install. After listening,
    // so a slow reg.exe never delays the gateway coming up.
    if (!STDIO_MODE) setImmediate(() => {
      try {
        const fixed = autostart.repair();
        if (fixed) process.stderr.write(`[migrate] login item fixed (${fixed}); it now runs ${autostart.startupCommand() ?? 'this install'}\n`);
      } catch (e) {
        process.stderr.write(`[migrate] could not fix the login item: ${(e as Error).message}\n`);
      }
    });
  });
}
