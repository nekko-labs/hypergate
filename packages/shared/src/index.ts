/**
 * Hypergate shared types & contracts.
 *
 * The core insight: every isolation mode reduces to "what command do we spawn
 * over stdio." Process = the server's own command; Docker = `docker run -i …`.
 * A RuntimeAdapter turns a ManagedServerConfig into a SpawnSpec; the supervisor
 * connects an MCP client to it; the gateway aggregates all of them.
 */

/**
 * How a server runs / is isolated. `process` + `docker` are local stdio children
 * (user-selectable isolation). `remote` connects to a hosted HTTP MCP endpoint
 * (no child process); its credential is supplied by the selected remote auth mode.
 */
export type RuntimeKind = 'process' | 'docker' | 'remote';

/** Transport for a `remote` server. Streamable HTTP (default) or legacy SSE. */
export type RemoteTransport = 'http' | 'sse';

/**
 * How a `remote` server authenticates. `token` is a bearer credential the user
 * pastes (e.g. a GitHub PAT), sent as `Authorization: Bearer`.
 */
export type RemoteAuth = 'oauth' | 'token' | 'none';

/** One way to connect to a catalog server that offers multiple configurations. */
export interface RegistryConnection {
  id: string;
  label: string;
  description?: string;
  runtime: RuntimeKind;
  command?: string;
  args?: string[];
  image?: string;
  url?: string;
  transport?: RemoteTransport;
  auth?: RemoteAuth;
  clientId?: string;
  scope?: string;
  tokenLabel?: string;
  tokenUrl?: string;
  requires?: string[];
  note?: string;
  /** Set when this connection's OAuth needs an app registered once (no dynamic registration). */
  oauthApp?: OAuthAppRequirement;
}

/**
 * Lifecycle state of a managed server. `authorizing` is remote-only: the server
 * is waiting for the user to finish the browser OAuth login before it can connect.
 */
export type ServerState = 'stopped' | 'starting' | 'ready' | 'errored' | 'authorizing';

/** A server Hypergate manages. Persisted in the daemon's config. */
export interface ManagedServerConfig {
  id: string;
  name: string;
  /** Isolation/connection runtime; defaults to the install's setup choice. */
  runtime: RuntimeKind;
  /**
   * The server's launch command (process runtime) or the in-container command
   * (docker). Not used by the `remote` runtime — leave empty and set `url`.
   */
  command: string;
  args?: string[];
  /** Non-secret env passed through (allow-listed). */
  env?: Record<string, string>;
  /** Secret env injected at launch only — never logged or returned by the API. */
  secrets?: Record<string, string>;
  /**
   * Env vars filled from the credential vault at launch: `ENV_VAR → credential id`.
   * The reference is what persists in `servers.json`; the value stays in the OS
   * keychain and is resolved by the daemon each time the server starts, so
   * rolling the credential re-keys the server on its next (re)start.
   */
  credentialRefs?: Record<string, string>;
  /** Working directory (process runtime). */
  cwd?: string;
  /** Container image (docker runtime). */
  image?: string;
  /** Remote HTTP MCP endpoint (remote runtime), e.g. `https://api.githubcopilot.com/mcp/`. */
  url?: string;
  /** Transport for a remote server; defaults to `http` (streamable HTTP). */
  transport?: RemoteTransport;
  /** How a remote server authenticates; defaults to `oauth` when a remote entry omits it. */
  auth?: RemoteAuth;
  /**
   * Pre-registered OAuth client id (public client + PKCE). Required for providers
   * that don't support dynamic client registration (e.g. GitHub); when set, the
   * OAuth flow skips registration and uses this id. Left empty for DCR providers.
   */
  clientId?: string;
  /**
   * Pre-registered OAuth client secret, for providers that require one at the token
   * endpoint even with PKCE (e.g. GitHub, which doesn't treat native apps as public
   * clients). Shipped baked-in for a shared app, so not truly confidential — PKCE +
   * the loopback callback secure the flow. Prefer supplying it via env, not config.
   */
  clientSecret?: string;
  /** Optional OAuth scope to request (space-delimited), when the provider needs it. */
  scope?: string;
  /**
   * Which of the provider's optional permissions are on (ids from its profile in
   * `@hypergate/core`'s `oauth-providers`, such as Gmail's `compose`). Off unless
   * the person turned one on. The scope asked for is derived from this.
   */
  permissions?: string[];
  /** Resource ceilings enforced by the OS (process runtime). */
  limits?: ResourceLimits;
  /** Whether the supervisor should run it. */
  enabled: boolean;
}

/**
 * OS-enforced resource ceilings for a process-runtime server.
 *
 * Applied by the `hypergate sandbox-exec` launcher, not by Node: these need
 * Windows Job Objects and POSIX `setrlimit`, which a Node parent cannot ask for.
 * When the launcher is unavailable the server still starts, unenforced, and the
 * daemon says so in its logs rather than pretending the limits are in force.
 */
export interface ResourceLimits {
  /** Memory ceiling in MB. Windows: Job Object `JobMemoryLimit`. POSIX: `RLIMIT_AS`. */
  memMb?: number;
  /** CPU ceiling as a percentage of the machine. Windows only (POSIX needs cgroups). */
  cpuPct?: number;
  /** Max open file descriptors. POSIX only (Windows has no per-process fd table). */
  nofile?: number;
}

/** What a RuntimeAdapter produces: the concrete stdio process to launch. */
export interface SpawnSpec {
  command: string;
  args: string[];
  env: Record<string, string>;
  cwd?: string;
}

/** A tool a server exposes, with the metadata the UI needs to detail it. */
export interface ToolInfo {
  /** Bare tool name (namespaced form is `${serverId}__${name}`). */
  name: string;
  /** Human description from the server's `tools/list`. */
  description?: string;
  /** JSON Schema for the tool's arguments (used to render its parameters). */
  inputSchema?: unknown;
  /**
   * The server's own behavioural hints, as declared in `tools/list`. Self-declared:
   * Hypergate passes them on and enforces read-only mode by them, but cannot
   * verify a server's claim that a tool only reads.
   */
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean; title?: string };
}

/**
 * Who a signed-in remote server is signed in *as*.
 *
 * A remote MCP server is reached with one account's grant, and which account
 * that is decides what the agent can see — so it belongs on the server row next
 * to the state, not buried in a token blob. Derived locally from the grant's own
 * claims (an `id_token`, or a JWT access token) and, only when those carry no
 * identity, from the provider's OpenID `userinfo` endpoint.
 *
 * Never includes the token itself.
 */
export interface ServerAccount {
  /** What to show: an email, a username, or (last resort) the subject id. */
  label: string;
  email?: string;
  /** Human display name, when the claims carry one. */
  name?: string;
  /** Stable account id (`sub`), when known. */
  subject?: string;
  /** Organisation / tenant / workspace the grant is scoped to, when named. */
  org?: string;
  /** Where the identity came from, so the UI can be honest about it. */
  source: 'id_token' | 'access_token' | 'userinfo';
}

/** Runtime status the API/UI shows. Never includes secrets. */
export interface ServerStatus {
  id: string;
  name: string;
  runtime: RuntimeKind;
  /** Effective remote authentication mode; omitted for local runtimes. */
  auth?: RemoteAuth;
  state: ServerState;
  /** Tool names exposed by this server (namespaced form is `${id}__${tool}`). */
  tools: string[];
  /**
   * Full tool metadata (name + description + input schema) for the UI's tool
   * inspector. Additive to `tools` (names) so existing consumers keep working.
   */
  toolDetails?: ToolInfo[];
  /** How far a start has got, while state === 'starting'. */
  step?: 'connecting' | 'tools';
  /** Last error message, if state === 'errored'. */
  error?: string;
  /**
   * The most recent line this server wrote, for the collapsed row.
   *
   * A running server's log is the one thing a list can't summarise with a pill:
   * "ready" and "ready but complaining every second" look identical. Carrying
   * the last line on the status the UI already polls means the list can show it
   * without a request per row. Absent for a server that has said nothing (a
   * remote one never does: it has no stderr).
   */
  lastLog?: string;
  startedAt?: string;
  restarts: number;
  /** Remote endpoint (remote runtime), surfaced for display. */
  url?: string;
  /**
   * Bare name of the program that launches it (`npx`, `uvx`, `docker`), so the
   * manager can say what has to be installed. Absent for remote servers.
   */
  program?: string;
  /**
   * Browser authorization URL to open when `state === 'authorizing'`. Present
   * only transiently, right after an OAuth flow is (re)started for this server.
   */
  authUrl?: string;
  /**
   * The account this server's stored grant belongs to (remote + OAuth only).
   * Absent when the server needs no login, isn't signed in, or the provider
   * gave us nothing to identify the account with.
   */
  account?: ServerAccount;
  /**
   * This server holds a live OAuth grant. Distinguishes "signed in, but the
   * provider won't say as whom" from "no sign-in involved at all", which
   * `account` alone cannot.
   */
  signedIn?: boolean;
  /** It has been signed in to before, so a new sign-in is a return and not a first visit. */
  signedInBefore?: boolean;
  /** Latest stable version available from the server's registry, when known. */
  latestVersion?: string;
  /**
   * True when `latestVersion` is strictly newer than the pinned version in the
   * server's command. Always false when no comparison is possible (not a pinned
   * npm/pypi command, or the last check failed / has never run).
   */
  updateAvailable?: boolean;
}

/**
 * Where a browser sign-in has got to. `failed` is the sign-in itself not
 * finishing; `unreachable` is a good sign-in to a server that does not answer.
 */
export type SignInPhase = 'waiting' | 'signing-in' | 'connecting' | 'tools' | 'connected' | 'denied' | 'failed' | 'unreachable';

/** `GET /api/servers/:id/signin`: what the full-screen connecting page shows. */
export interface SignInProgress {
  serverId: string;
  /** The app's id on the map, for its logo. */
  appId: string;
  name: string;
  phase: SignInPhase;
  error?: string;
  /** The server is running now, whatever became of this sign-in. */
  ready: boolean;
  host?: string;
  account?: string;
  tools: number;
  /** Agents allowed to use it. */
  agents: { id: string; name: string; target?: string }[];
  /** The agent whose request led here. */
  askedBy?: string;
}

/** `POST /api/open`: whether the manager window came forward. */
export interface OpenManagerResponse { opened: 'window' | 'started' | 'none' }

/** A curated/known server users can add in one click. */
export interface RegistryEntry {
  id: string;
  name: string;
  description: string;
  /** Recommended runtime; the user can override. */
  runtime: RuntimeKind;
  command: string;
  args?: string[];
  image?: string;
  /** Remote HTTP MCP endpoint (remote runtime). */
  url?: string;
  /** Transport for a remote entry; defaults to `http`. */
  transport?: RemoteTransport;
  /** How a remote entry authenticates; `oauth` drives browser login, `token` prompts for a bearer credential. */
  auth?: RemoteAuth;
  /** Pre-registered OAuth client id, for providers without dynamic registration. */
  clientId?: string;
  /** Optional OAuth scope to request. */
  scope?: string;
  /** Label for the credential prompt when `auth` is `token`. */
  tokenLabel?: string;
  /** Where the user can create the credential when `auth` is `token`. */
  tokenUrl?: string;
  /** Names of env/secret keys the server needs (prompted on add). */
  requires?: string[];
  homepage?: string;
  /** Where this entry came from: the built-in curated list or a live registry search. */
  source?: 'curated' | 'registry';
  /** A caveat to surface in the UI (e.g. a remote-only entry that can't run locally yet). */
  note?: string;
  /** True when the entry can't be launched as a local stdio child (remote-only). */
  runnable?: boolean;
  /**
   * First-party / verified-publisher server. For curated entries this is hand-set
   * from vendor docs; for registry-search hits it's derived from a domain-verified
   * reverse-DNS namespace (see `publisher`). `false` on a curated entry marks it as
   * an explicitly community (not first-party) pick; `undefined` = unknown.
   */
  official?: boolean;
  /**
   * Made by Nekko Labs (Hypergate's own maker), shown as a "Nekko Labs" chip. Hand-set
   * on curated entries; derived on registry hits from the namespace (see
   * `isNekkoLabsNamespace`), so a new Nekko Labs listing is tagged without a code change.
   */
  nekkoLabs?: boolean;
  /** In Hypergate's recommended set — sorts first and gets a ★ marker. */
  recommended?: boolean;
  /**
   * The registry namespace this entry was published under (e.g. `app.linear`,
   * `io.github.someone`). A non-`io.github.*` / non-anonymous namespace is
   * domain-verified, which is what backs `official` for registry-search hits.
   */
  publisher?: string;
  /**
   * A registry search hit that matched the query only as a fragment of its
   * publisher's namespace (`freee` inside `com.freeelatech`), not in anything
   * the server says about itself. Search results rank these after every other
   * row. Set by `searchRegistry`; never on curated entries.
   */
  publisherOnlyMatch?: boolean;
  /**
   * Popularity signal used to order non-recommended entries: npm downloads/month
   * when the entry is an npm package, else GitHub stars. Filled in lazily by the
   * daemon's `/api/registry/popularity` when the catalog opens; absent until then.
   */
  popularity?: number;
  /**
   * This provider registers no OAuth clients for itself, so browser sign-in needs
   * an app registered once — by the packager (env / `clientId`) or by the user, in
   * the app. Its presence is what lets the UI offer that setup instead of failing.
   */
  oauthApp?: OAuthAppRequirement;
  /** Alternative connection configurations for this logical server. */
  connections?: RegistryConnection[];
  /**
   * Whether this is the approach the provider itself recommends, stated in one
   * sentence under the row. Computed by the daemon (see `@hypergate/core`'s
   * `adviceForServer`) so the same verdict backs the UI and the CLI.
   */
  advice?: Advice;
}

/**
 * A provider with no dynamic client registration: browser sign-in needs an OAuth
 * app registered once, either by whoever packaged Hypergate (env/catalog) or by
 * the user in the app. Present on an entry, it tells the UI it can offer that
 * setup instead of failing the add.
 */
export interface OAuthAppRequirement {
  /** The provider's "register a new OAuth app" page. */
  registerUrl: string;
  /** True when the provider also demands client authentication at the token endpoint (GitHub does, even with PKCE). */
  secretRequired?: boolean;
  /** Provider documentation for the registration, when it has a dedicated page. */
  docsUrl?: string;
  /** What to put in the app's name/description fields, when the provider is fussy. */
  hint?: string;
}

/** Whether a configured OAuth app exists for a provider, and where it came from. */
export interface OAuthAppInfo {
  serverId: string;
  configured: boolean;
  /** `config` = in servers.json, `env` = HYPERGATE_CLIENTID_*, `build` = put in this build by the release, `keychain` = set up in the app. */
  source?: 'config' | 'env' | 'build' | 'keychain';
  /** First and last few characters only — enough to recognise, never the whole id. */
  clientIdHint?: string;
  /** Whether a client secret is stored alongside it. */
  hasSecret?: boolean;
  /** The exact redirect URI this daemon will use, for pasting into the provider's form. */
  redirectUri: string;
  /** Where credentials would be stored if saved now. */
  storage: 'keychain' | 'file';
  requirement?: OAuthAppRequirement;
  /** Set for a provider whose own client this build would normally carry: said plainly when it does not. */
  notConfigured?: string;
}

/** One optional permission of a connected sign-in, and whether Google has been told yes. */
export interface ServerPermission {
  id: string;
  label: string;
  description: string;
  /** Granted now: what the provider says the sign-in covers. */
  enabled: boolean;
  /** Asked for and waiting on the browser. */
  pending?: boolean;
}

export interface ServerPermissionsInfo {
  serverId: string;
  provider: string;
  /** What a plain sign-in covers, in words. */
  base: string;
  permissions: ServerPermission[];
}

/**
 * "Is this the right thing to install?" — the one-sentence verdict shown directly
 * under a search result, and the whole point of the search being trustworthy:
 *
 * - `official` — published by the vendor it claims to be from. Go ahead.
 * - `recommended` — official *and* the approach that vendor points agents at.
 * - `verified` — we know who published it, but not that they are the service's
 *   own vendor (a domain-verified third-party wrapper).
 * - `superseded` — real, but the provider now recommends something else (`prefer`).
 * - `deprecated` — the maintainer has marked it deprecated, in their own words.
 * - `community` — a third-party implementation of someone else's service.
 * - `unverified` — nothing about the publisher could be established.
 */
export type AdviceKind = 'recommended' | 'official' | 'verified' | 'superseded' | 'deprecated' | 'community' | 'unverified';

/** What to use instead, when this result isn't the recommended path. */
export interface AdvicePreference {
  name: string;
  /** A curated catalog id, when the alternative is something Hypergate ships. */
  entryId?: string;
  /** Which catalog the alternative lives in. */
  kind?: 'mcp' | 'cli';
  /** A ready-to-run install command, for a CLI alternative. */
  install?: string;
  /** Docs for the alternative. */
  url?: string;
}

export interface Advice {
  kind: AdviceKind;
  /** One sentence, written for the person deciding whether to click Add. */
  message: string;
  prefer?: AdvicePreference;
}

const registryConnectionFields = [
  'runtime', 'command', 'args', 'image', 'url', 'transport', 'auth', 'clientId',
  'scope', 'tokenLabel', 'tokenUrl', 'requires', 'note', 'oauthApp',
] as const;

/** Return the available connection options, including a synthesized default. */
export function registryConnections(entry: RegistryEntry): RegistryConnection[] {
  if (entry.connections?.length) return entry.connections;
  const option = Object.fromEntries(
    registryConnectionFields
      .filter((field) => entry[field] !== undefined)
      .map((field) => [field, entry[field]]),
  ) as Omit<RegistryConnection, 'id' | 'label'>;
  return [{ id: 'default', label: 'Default', ...option }];
}

/** Resolve a connection choice into the existing RegistryEntry-shaped config. */
export function resolveRegistryConnection(entry: RegistryEntry, connectionId?: string): RegistryEntry {
  const options = registryConnections(entry);
  const connection = options.find((option) => option.id === connectionId) ?? options[0];
  if (!connection) return entry;
  const resolved = { ...entry };
  if (entry.connections?.length) {
    for (const field of registryConnectionFields) {
      delete (resolved as Record<string, unknown>)[field];
    }
  }
  for (const field of registryConnectionFields) {
    const value = field === 'command' && connection.command === undefined ? '' : connection[field];
    if (value !== undefined) {
      (resolved as Record<string, unknown>)[field] = value;
    }
  }
  delete resolved.connections;
  return resolved;
}

export function mergeCatalogSearch(curated: RegistryEntry[], searched: RegistryEntry[], query: string): RegistryEntry[] {
  const needle = query.trim().toLowerCase();
  const matchingCurated = needle
    ? curated.filter((entry) => [entry.name, entry.id, entry.description, entry.homepage].some((value) => value?.toLowerCase().includes(needle)))
    : [];
  const ids = new Set<string>();
  const urls = new Set<string>();
  return [...matchingCurated, ...searched].filter((entry) => {
    const url = entry.url?.toLowerCase().replace(/\/+$/, '');
    if (ids.has(entry.id) || (url && urls.has(url))) return false;
    ids.add(entry.id);
    if (url) urls.add(url);
    return true;
  });
}

/**
 * Popularity scores keyed by catalog entry id — npm monthly downloads when the
 * entry is an npm package, otherwise GitHub stars. Fetched lazily by the daemon
 * (npm + GitHub public APIs) only when the user opens the catalog, then cached;
 * never fetched on boot (see SPEC §1). Missing ids simply have no known score.
 */
export type PopularityMap = Record<string, number>;

/**
 * A command-line tool Hypergate knows about — usually a prerequisite for running
 * some MCP servers (e.g. `flyctl` for the Fly server, `uvx` for Python servers,
 * `docker` for the Docker runtime). The CLIs section detects which are present.
 */
export interface CliTool {
  id: string;
  /** Display name, e.g. "Docker" or "GitHub CLI". */
  name: string;
  /** The executable to look for on PATH, e.g. `docker`, `gh`, `uvx`. */
  command: string;
  description: string;
  /** Grouping for the UI: runtime · package · container · cloud · vcs · mcp · other. */
  category: string;
  homepage?: string;
  /** A short install hint (URL or one-line command). */
  install?: string;
  /** Args used to read the version; defaults to `['--version']`. */
  versionArgs?: string[];
  /** First-party tool from the vendor it says it's from (hand-set on curated entries, derived on looked-up ones). */
  official?: boolean;
  /** In Hypergate's recommended set for agent work — sorts first, gets a ★. */
  recommended?: boolean;
  /** Who publishes it: an npm scope/owner, a Homebrew tap, or a vendor name. */
  publisher?: string;
  /** How to sign in again, when the tool has an account to sign in to. */
  auth?: CliAuthHint;
}

/**
 * The vendor's own re-authentication command. `runnable` marks the ones that
 * complete with stdin closed and a browser available (they open the provider's
 * sign-in page and poll); everything else needs an interactive terminal, so the
 * UI offers copy instead of a run button.
 */
export interface CliAuthHint {
  command: string;
  /** Why it can't be run in-app, when it can't (shown beside the copy button). */
  note?: string;
  runnable?: boolean;
}

/** Which catalog an installable CLI was found in. */
export type CliChannel = 'curated' | 'npm' | 'brew';

/** One way to install a tool, ready to copy. `platforms` limits where it applies. */
export interface CliInstallOption {
  /** How it's obtained: `npm`, `Homebrew`, `winget`, `download`… */
  label: string;
  /** The exact command to run, or a URL when there is no command. */
  command: string;
  platforms?: string[];
  /** Canonical package-manager id (`npm`, `brew`, `winget`, …), or `script` for a vendor install script. */
  manager?: string;
  /**
   * How the daemon runs it: `argv` spawns a package manager shell-free, `script`
   * runs a curated vendor install script through a shell. Absent means Hypergate
   * will not run it at all (a download page). Set by `enrichCliInstalls`, never
   * by catalog data, so a route cannot claim its own way of being executed.
   */
  runner?: 'argv' | 'script';
  /** The executable this route needs on PATH: `brew`, `npm`, `curl`, `powershell`. */
  requires?: string;
  /** Whether `requires` was on PATH when the daemon assembled this result. */
  available?: boolean;
  /** The route's provenance or caveat, shown beside the selected command. */
  note?: string;
  /** The matching uninstall command, when the manager makes it mechanical. */
  uninstall?: string;
  /** The matching reinstall/repair command, when the manager has a better verb than install. */
  repair?: string;
  /** The matching update/upgrade command, never an install or repair. */
  upgrade?: string;
}

export interface CliUpgradePlan {
  manager?: string;
  label?: string;
  command?: string;
  /** Why this installed copy cannot be upgraded in-app. */
  reason?: string;
}

/**
 * A command-line tool you could install — the CLI equivalent of a catalog
 * entry. Curated ones ship with Hypergate; the rest come from a lookup against
 * the npm registry or Homebrew's formulae API when the user searches (see
 * SPEC §3.3, and `cli-search.ts` for why those two are the authoritative
 * sources). Never fetched on boot.
 */
export interface CliCatalogEntry extends CliTool {
  channel: CliChannel;
  /** The package/formula id in its channel (`@playwright/cli`, `jq`). */
  package?: string;
  /** Latest published version, when the channel states one. */
  latest?: string;
  /** Popularity in its own channel: npm downloads/month, or Homebrew 30-day installs. */
  popularity?: number;
  /** The maintainer's own deprecation notice, verbatim. */
  deprecated?: string;
  /** Install routes, best-first for the machine that asked. */
  installs?: CliInstallOption[];
  /** Whether the command was on PATH when this result was assembled. */
  installed?: boolean;
  /** Version found on PATH, when installed. */
  version?: string;
  /** Absolute path on PATH, when installed. */
  path?: string;
  advice?: Advice;
}

/** Detection result for a known CLI: is it on PATH, where, and what version. */
export interface CliStatus extends CliTool {
  found: boolean;
  /** Parsed version string when found (best-effort). */
  version?: string;
  /** Absolute path the command resolved to on PATH, when found. */
  path?: string;
  /** Latest stable version available from the tool's registry, when known. */
  latestVersion?: string;
  /**
   * True when `latestVersion` is strictly newer than the installed `version`.
   * Always false when no comparison is possible (not installed, no known source,
   * or the last check failed or has never run).
   */
  updateAvailable?: boolean;
  upgrade?: CliUpgradePlan;
}

/** Result of an ad-hoc "is this command available?" search (any command name). */
export interface CliCheckResult {
  command: string;
  found: boolean;
  path?: string;
  version?: string;
}

/** A package manager this machine could install CLIs with. */
export interface CliManagerInfo {
  /** Canonical id: `npm`, `pnpm`, `yarn`, `bun`, `brew`, `winget`, `scoop`, `choco`, `pipx`, `cargo`, `uv`. */
  id: string;
  /** Display label: `npm`, `Homebrew`, `winget`, … */
  label: string;
  /** The executable probed on PATH. */
  command: string;
  found: boolean;
}

/** What a CLI job is doing to the tool. */
export type CliJobAction = 'install' | 'uninstall' | 'repair' | 'upgrade' | 'reauth';

export type CliJobStatus = 'running' | 'succeeded' | 'failed' | 'killed';

/**
 * One command the daemon is running (or ran) against a CLI on the user's
 * behalf: an install, uninstall, repair, or re-authentication. The command is
 * always derived server-side from catalog data and validated against the
 * curated-launcher grammar; it is never taken from the request. Output is
 * captured line by line so the UI can show a live log.
 */
export interface CliJob {
  id: string;
  /** Catalog id when curated, else the package/formula name. */
  cliId: string;
  /** Display name of the tool the job is about. */
  name: string;
  action: CliJobAction;
  /** The exact command being run, for display. */
  command: string;
  status: CliJobStatus;
  /** Captured stdout+stderr, line-buffered, capped (oldest dropped). */
  lines: string[];
  exitCode?: number;
  /** Why it failed, when the failure wasn't the command's own exit code. */
  error?: string;
  startedAt: number;
  endedAt?: number;
}

/**
 * Sign in with GitHub: one OAuth login for the user's own account, so a single
 * token reaches every org and repo the account can already see, instead of a
 * fine-grained token per org. The daemon drives the user's installed `gh`
 * (GitHub's own CLI and OAuth app) against a throwaway config folder, then
 * keeps the token in the vault and nowhere else.
 *
 * - `waiting`: GitHub is showing `code` at `verificationUrl`; the person enters it there.
 * - `storing`: the sign-in finished; the token is moving into the vault.
 * - `done`: stored as `credentialId` (`replaced` when an existing GitHub credential took the new value).
 * - `failed` / `cancelled`: nothing was stored and the throwaway folder is gone.
 */
export type GithubLoginState = 'idle' | 'waiting' | 'storing' | 'done' | 'failed' | 'cancelled';

export interface GithubLoginStatus {
  state: GithubLoginState;
  /** The one-time code to enter on GitHub. Not a secret: it only works with the person's own approval. */
  code?: string;
  verificationUrl?: string;
  /** The GitHub account that signed in. */
  login?: string;
  /** OAuth scopes the token was requested with. */
  scopes: string[];
  credentialId?: string;
  /** True when an existing credential's value was replaced (its grants and references survive). */
  replaced?: boolean;
  /** Servers restarted onto the new token. */
  restarted?: string[];
  error?: string;
  startedAt?: number;
  endedAt?: number;
}

/** Body of `POST /api/github/login`. */
export interface StartGithubLoginRequest {
  /** Replace this credential's value. Default: the stored GitHub credential, if there is one. */
  into?: string;
  /** Always store as a new credential, even when a GitHub one exists. */
  asNew?: boolean;
}

/**
 * A CLI sign-in Hypergate runs itself, so the session lands in the vault and
 * never in the tool's own config (`~/.npmrc`, gh's hosts.yml).
 */
export type LoginService = 'github' | 'npm';

/** Progress of an npm sign-in (`npm login --auth-type=web`) the daemon is driving. */
export interface NpmLoginStatus {
  state: GithubLoginState;
  /** Where the person approves the sign-in (npmjs.com). Not a secret: it needs their own passkey. */
  verificationUrl?: string;
  /** The npm account that signed in. */
  login?: string;
  credentialId?: string;
  /** When npm ends the session (npm login sessions last two hours). */
  expiresAt?: string;
  error?: string;
  startedAt?: number;
  endedAt?: number;
}

/**
 * An agent asking the person to sign a CLI in through Hypergate. Filing one
 * opens the manager, which shows it as a prompt; it grants nothing by itself.
 */
export interface LoginRequest {
  id: string;
  service: LoginService;
  profile?: string;
  /** Service name with the requested account label, if any. */
  serviceName: string;
  agentId: string;
  agentName: string;
  /** One short line from the agent on what the sign-in is for. */
  reason?: string;
  askedAt: string;
  /** Times the same agent asked for the same sign-in while this was pending. */
  attempts: number;
}

/** `GET /api/login-requests`. */
export interface LoginRequestsResponse {
  requests: LoginRequest[];
}

/** Body of `POST /api/login-requests`: an agent (or `hypergate login`) asking for a sign-in. */
export interface FileLoginRequest {
  service: string;
  profile?: string;
  reason?: string;
  /** With the master token: which agent is asking. An agent token always asks as itself. */
  agent?: string;
}

/** What filing a sign-in request did. */
export interface FileLoginResponse {
  /** A request is waiting in Hypergate. */
  filed: boolean;
  /** The agent can already use a signed-in credential for this service; run the command. */
  allowed: boolean;
  credentialId?: string;
  /** Where the person answers it. */
  url?: string;
  /** How the prompt reached the person: the app window, a notification, or nothing (open the URL). */
  shown: 'window' | 'notification' | 'none';
  message: string;
}

/** Body of `POST /api/clis/jobs`: what to do, never how (the command is derived server-side). */
export interface StartCliJobRequest {
  action: CliJobAction;
  /** Curated catalog id, when the tool is curated. */
  cliId?: string;
  /** Channel + package for looked-up tools (npm package or Homebrew formula). */
  channel?: CliChannel;
  package?: string;
  /** Preferred package manager (an id from `/api/clis/managers`); defaults to the first available route. */
  manager?: string;
}

/**
 * An agent's pending request to install a CLI, filed through the gateway's
 * `hypergate__cli_install_request` tool. Approving it starts the install job;
 * agents never run installs directly.
 */
export interface CliInstallRequest {
  id: string;
  agentId: string;
  agentName: string;
  /** Curated id, or the package/formula name for npm/brew requests. */
  cliId: string;
  cliName: string;
  channel?: CliChannel;
  package?: string;
  reason?: string;
  /** When the agent first asked (retries dedupe into one row and bump attempts). */
  askedAt: string;
  attempts: number;
}

/**
 * An agent's request that the user add an MCP server.
 *
 * The server half of `CliInstallRequest`, and deliberately the same shape: an
 * agent may resolve and ask, only the user approves, and approving is what
 * actually adds the server. It carries the *resolved* server rather than the
 * name the agent typed, so what the user approves is exactly what gets added —
 * a pinned version and a launch command, not a name that could resolve
 * differently a second time.
 */
export interface ServerInstallRequest {
  id: string;
  agentId: string;
  agentName: string;
  /** What the agent asked for, verbatim. */
  query: string;
  /** The canonical registry name it resolved to (`com.microsoft/azure`). */
  serverName: string;
  /** The catalog id it would be added under. */
  serverId: string;
  /** Display name. */
  displayName: string;
  /** The version pinned when the request was filed. */
  version?: string;
  /** How it would run, in one line the user can read before approving. */
  summary: string;
  /** The resolved server, so approving adds exactly what was shown. */
  entry: RegistryEntry;
  /** What the user will still have to do afterwards, from the setup plan. */
  outstanding: string[];
  reason?: string;
  /** When the agent first asked (retries dedupe into one row and bump attempts). */
  askedAt: string;
  attempts: number;
}

/**
 * The credential vault: named secret values (API keys, access tokens) for the
 * CLIs and MCP servers Hypergate manages. Values live in the OS keychain (file
 * fallback mirrors the OAuth grants); everything here is metadata and **never
 * contains the value**.
 *
 * A value leaves the daemon through exactly four doors. Three hand it to a
 * machine: launch-time env for a managed server (`credentialRefs`), the
 * gateway's `hypergate__credential_env` tool for an agent that was granted it,
 * and `hypergate run`, which injects it into a child process's env. The fourth
 * hands it back to the person: `POST /api/credentials/:id/reveal`, which needs
 * the master token, a same-origin request, *and* a live OS consent prompt
 * (Touch ID, Windows Hello, polkit), and is recorded every time.
 *
 * v1.7.0 shipped with three doors and "there is no reveal endpoint" written
 * into the spec. The rule it was protecting was never "a value must not be
 * readable by its owner" (the owner can read the keychain entry directly with
 * the OS's own tools); it was "a value must not be readable by something that
 * merely reached the API". The fourth door keeps that: it is the only door
 * that requires proof of the *person*, not just the token.
 */
export type CredentialKind = 'api-key' | 'token' | 'other';

/** One stored credential, as metadata. The value itself is never in here. */
export interface CredentialMeta {
  id: string;
  /** Display name, e.g. "Fly.io API token". */
  name: string;
  kind: CredentialKind;
  /** Guide service this was created from (`fly`, `github`, …), when it was. */
  service?: string;
  /** Env var this credential is injected as (`FLY_API_TOKEN`), when it maps to one. */
  envVar?: string;
  createdAt: string;
  /** Last time the value was replaced (rolled). */
  rotatedAt?: string;
  /** Last time the value was handed out (spawn, gateway fetch, or `hypergate run`). */
  lastUsedAt?: string;
  /** Masked recognition hint (`fly_v1…9k2c`) — enough to recognise, never to use. */
  hint?: string;
  note?: string;
  /**
   * When a sign-in session stored by Hypergate ends (npm sessions last two
   * hours). Past it, the credential is no longer handed out and is removed.
   */
  expiresAt?: string;
  /**
   * Set when this row is not a stored key but a browser sign-in held by a
   * managed OAuth server (Gmail). It has no value in the vault: `hypergate run`
   * mints a short-lived access token from the sign-in when the row is used.
   */
  signin?: { serverId: string; provider: string };
}

/** A credential plus where it is stored and what currently depends on it. */
export interface CredentialInfo extends CredentialMeta {
  storage: 'keychain' | 'file';
  usedBy: {
    /** Managed server ids whose `credentialRefs` point at this credential. */
    servers: string[];
    /** Agent ids allowed to fetch this credential. */
    agents: string[];
  };
}

/**
 * Where a guide sits in the add flow. Purely presentational: it groups the
 * catalog so an unsearched panel shows eight headings instead of fifty rows.
 */
export type CredentialCategory =
  | 'ai'
  | 'cloud'
  | 'data'
  | 'dev'
  | 'search'
  | 'comms'
  | 'money'
  | 'observability';

/** Display order and label for each category. */
export const CREDENTIAL_CATEGORIES: { id: CredentialCategory; label: string }[] = [
  { id: 'ai', label: 'AI and models' },
  { id: 'dev', label: 'Developer tools' },
  { id: 'cloud', label: 'Cloud and hosting' },
  { id: 'data', label: 'Databases' },
  { id: 'search', label: 'Search and scraping' },
  { id: 'comms', label: 'Messaging and email' },
  { id: 'money', label: 'Payments' },
  { id: 'observability', label: 'Analytics and monitoring' },
];

/**
 * How to obtain one service's credential, the guidance half of the vault.
 * Curated in `@hypergate/core` under the catalog's trust rules: every URL and
 * command comes from the vendor's own docs, and a guide only exists when there
 * is a real first-party page or command to point at.
 */
export interface CredentialGuide {
  /** Stable service id (`github`, `fly`, `vercel`, …). */
  service: string;
  /** What the credential is called, e.g. "GitHub personal access token". */
  name: string;
  kind: CredentialKind;
  /** Which group this guide is listed under. */
  category: CredentialCategory;
  /** Canonical env var the value is injected as. */
  envVar: string;
  /** Other env var names tools read the same value from (injected alongside). */
  aliases?: string[];
  /** The provider's create-a-token page. */
  createUrl?: string;
  /** A terminal command that creates or prints a token, when the vendor ships one. */
  createCommand?: string;
  /** Where existing tokens are listed/revoked — where a roll starts. */
  manageUrl?: string;
  docsUrl?: string;
  /** Curated CLI ids (see `KNOWN_CLIS`) this credential authenticates. */
  clis?: string[];
  /** Curated catalog server ids this credential can supply (via `requires`). */
  servers?: string[];
  note?: string;
}

/** A guide plus whether a credential for it is already stored. */
export interface CredentialGuideInfo extends CredentialGuide {
  /** Id of the stored credential created from this guide, when one exists. */
  storedId?: string;
}

/**
 * One row of `hypergate__credentials_list`, as an agent sees it.
 *
 * The interesting field is `allowed`. v1.7.0 filtered unpermitted credentials
 * out entirely, which is airtight and useless: an agent cannot ask for a key
 * whose existence is hidden from it, so every refusal became "ask the human to
 * go find something". A row with `allowed: false` carries the name and env var
 * and nothing else (no `hint`, never a value), which is enough to request it by
 * id and not enough to use it. `agentsSeeAllCredentialNames: false` restores
 * the old behaviour for anyone who would rather an agent not learn the
 * inventory at all.
 */
export interface AgentCredentialListing {
  id: string;
  name: string;
  kind: CredentialKind;
  service?: string;
  envVar?: string;
  /** Whether this caller may fetch it right now. */
  allowed: boolean;
  /** Last rolled, so an agent can tell a stale failure from a fresh key. */
  rotatedAt?: string;
  /** Where to send the user to approve access. Present only when not allowed. */
  requestUrl?: string;
}

/**
 * Every string a guide can be found by. This is what makes the search feel
 * like it knows what you meant: the same Fly row answers to "fly", "flyctl",
 * and "FLY_API_TOKEN", because a user arrives from three directions (the
 * product they use, the command that failed, and the variable an error named).
 */
const guideHaystack = (g: CredentialGuide): string =>
  [g.name, g.service, g.envVar, ...(g.aliases ?? []), ...(g.clis ?? []), ...(g.servers ?? []), g.category]
    .join(' ')
    .toLowerCase();

/**
 * Search the credential guides. Empty query returns everything, in catalog
 * order.
 *
 * Lives here rather than in `@hypergate/core` because both sides need it and
 * only one of them can have it: the add panel ranks guides the daemon already
 * served it, in the browser, which does not bundle core. The catalog *data*
 * stays in core; this is pure logic over whatever list it is handed.
 *
 * Scored rather than merely filtered, because substring matching alone puts
 * "GitHub" third for the query "git". The ranking is: an exact service or env
 * var match, then a prefix match on the name or service, then an env var
 * substring, then a word-boundary hit anywhere in the searchable text, then a
 * bare substring. Ties keep catalog order, which is deliberate rather than
 * alphabetical (the providers most people want are listed first in each
 * category).
 *
 * Every whitespace-separated term must match something, so "fly token" narrows
 * rather than widening to everything that mentions either word.
 */
export function searchGuides<T extends CredentialGuide>(query: string, guides: readonly T[]): T[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [...guides];

  const scored: { g: T; score: number; order: number }[] = [];
  guides.forEach((g, order) => {
    const text = guideHaystack(g);
    const name = g.name.toLowerCase();
    const service = g.service.toLowerCase();
    const envVar = g.envVar.toLowerCase();
    let total = 0;
    for (const term of terms) {
      let best = 0;
      if (service === term || envVar === term) best = 100;
      else if (name.startsWith(term) || service.startsWith(term)) best = 60;
      else if (envVar.includes(term)) best = 45;
      else if (new RegExp(`\\b${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(text)) best = 30;
      else if (text.includes(term)) best = 10;
      // One unmatched term disqualifies the row: a two-word query is a
      // narrowing, not a union.
      if (best === 0) return;
      total += best;
    }
    scored.push({ g, score: total, order });
  });

  return scored.sort((a, b) => b.score - a.score || a.order - b.order).map((s) => s.g);
}

/** Env var shape a credential may declare: `FLY_API_TOKEN`, not `fly token`. */
export const isValidEnvVar = (name: string): boolean => /^[A-Z][A-Z0-9_]{0,63}$/.test(name);

/**
 * Does this env key look like a secret? Decides which values the add flow
 * vaults (a token, a key) versus keeps as plain env (a path, a region).
 * `DATABASE_URL` is named explicitly because connection strings embed
 * passwords without saying SECRET anywhere. Shared because the browser bundle
 * needs the same answer as the daemon without importing core.
 */
export const looksSecret = (envKey: string): boolean =>
  /(TOKEN|SECRET|KEY|PASS|CREDENTIAL|AUTH)/i.test(envKey) || envKey.toUpperCase() === 'DATABASE_URL';

/** Request body to create a credential (`POST /api/credentials`, master token). */
export interface CreateCredentialRequest {
  name: string;
  /** The secret. Sent only in this request; never returned by any API. */
  value: string;
  kind?: CredentialKind;
  service?: string;
  envVar?: string;
  note?: string;
}

/** Replace a credential's value in place (`POST /api/credentials/:id/roll`). */
export interface RollCredentialRequest {
  value: string;
}

/** What deleting a credential touched besides the credential itself. */
export interface DeleteCredentialResponse {
  ok: boolean;
  /** Server ids whose `credentialRefs` entries were pruned. */
  servers: string[];
  /** Agent ids whose credential allow-lists were pruned. */
  agents: string[];
}

/** Flip one credential for one agent (`POST /api/clients/:id/credentials/:credId`). */
export interface SetAgentCredentialRequest {
  askEachTime?: boolean;
  allowed: boolean;
}

/**
 * An agent asking for a credential it was not granted.
 *
 * Deny-by-default is the right default and a dead end on its own: the agent
 * hits a refusal, and the user never learns it happened. A request turns that
 * refusal into something the user can act on, without the agent ever being
 * able to grant itself anything: filing one is free, and only the master token
 * plus a same-origin request can approve it.
 */
export interface CredentialRequest {
  /** Request id, stable for the life of the request. */
  id: string;
  /** The credential being asked for. */
  credentialId: string;
  /** Display name of that credential, so the UI needs no second lookup. */
  credentialName: string;
  /** Agent client id that asked. */
  agentId: string;
  /** Display name of that agent. */
  agentName: string;
  /** Why the agent says it needs the key. Agent-supplied text, shown as-is. */
  reason?: string;
  /** First time this agent asked for this credential. */
  askedAt: string;
  /** How many times it has asked since. Dedupe means one row, not twenty. */
  attempts: number;
}

/**
 * An agent asking for a key the vault does not have yet.
 *
 * Filing one stores and grants nothing: the person pastes the value into the
 * manager's form, or dismisses it. `name` is the guide's name when `service`
 * is set and the agent's own words when it is not; `reason` is always the
 * agent's. Neither is ever a link.
 */
export interface NewKeyRequest {
  id: string;
  /** The guide that covers this key. Absent for a key the agent named itself. */
  service?: string;
  envVar: string;
  name: string;
  /** The account the agent asked for. */
  profile?: string;
  agentId: string;
  agentName: string;
  reason?: string;
  askedAt: string;
  attempts: number;
  /** When Hypergate last put the form in front of the person. Absent: it waits in the list. */
  shownAt?: string;
}

/** `POST /api/credential-requests/new/:id/save`. The variable and guide come from the request, never from this body. */
export interface SaveNewKeyRequest {
  value: string;
  /** Also grant the key to the agent that asked. */
  allow: boolean;
  /** For a key with no guide: what to call it, and which programs may use it. */
  name?: string;
  programs?: string[];
}

export interface SaveNewKeyResponse {
  ok: true;
  credentialId: string;
  granted: boolean;
  consent?: 'approved' | 'unavailable';
}

/** Pending requests, oldest first (`GET /api/credential-requests`). */
export interface CredentialRequestsResponse {
  requests: CredentialRequest[];
  /** Keys agents need that are not stored yet. */
  newKeys: NewKeyRequest[];
}

/** What approving or denying a request did. */
export interface ResolveCredentialRequestResponse {
  ok: boolean;
  /** True when the grant was actually flipped on (approve only). */
  granted: boolean;
  /**
   * What the OS consent prompt said, on approve.
   *
   * `approved` a person proved they were at the keyboard; `unavailable` this
   * machine cannot ask (no Touch ID, no polkit, or a shell binary predating
   * `authorize`) and the grant fell back to master token + same-origin, which
   * is worth showing rather than implying someone confirmed; `denied`/`error`
   * come with a 403 and no grant. Absent on deny, where nothing is handed out.
   */
  consent?: 'approved' | 'unavailable' | 'denied' | 'error';
  /** The OS's own explanation, when it gave one. */
  detail?: string;
}

/**
 * The reveal door (`POST /api/credentials/:id/reveal`).
 *
 * Guarded three ways: the master token, a same-origin request, and an OS
 * consent prompt the daemon cannot fake (it shells out to `hypergate
 * authorize`, which returns 0 only after Touch ID / Windows Hello / polkit
 * says the person at the keyboard agreed). `authorized: false` with a `reason`
 * is the honest answer where no such prompt exists, rather than handing the
 * value over on a weaker check.
 */
export interface RevealCredentialResponse {
  ok: boolean;
  /** The secret, present only when the OS consent prompt succeeded. */
  value?: string;
  /** Whether the consent prompt succeeded. */
  authorized: boolean;
  /** Why not, when it did not: `denied`, `unavailable`, or `error`. */
  reason?: 'denied' | 'unavailable' | 'error';
  /** Human-readable detail for `unavailable` (e.g. no polkit on this box). */
  detail?: string;
}

/** What the local OS can do about proving who is at the keyboard. */
export interface AuthorizeCapability {
  /** Whether a consent prompt is available at all. */
  available: boolean;
  /** Which one: `touch-id`, `windows-hello`, `polkit`, or `none`. */
  method: 'touch-id' | 'windows-hello' | 'polkit' | 'none';
  /** Why it is unavailable, when it is. */
  detail?: string;
}

/**
 * Resolve credential values into env (`POST /api/credentials/resolve`) — the
 * `hypergate run` door. The bearer token decides the scope: the master token
 * reaches every credential, an agent token only its allow-list. A master caller
 * may pass `agent` to resolve *as* that agent (same scope, attributed to it).
 */
export interface ResolveCredentialsRequest {
  /** Specific credential ids; absent = every allowed credential that has an env var. */
  ids?: string[];
  /** Master only: resolve under this agent's scope and attribute usage to it. */
  agent?: string;
  /**
   * Decide only: with `ids`, answer `{ ok: true, ids }` or the same refusal a
   * real resolve would give, and never read, return or audit a value. This is
   * what `hypergate run --check` sends.
   */
  check?: boolean;
}

export interface ResolveCredentialsResponse {
  /** Env vars to inject (canonical names plus guide aliases). */
  env: Record<string, string>;
  /** Ids of the credentials that supplied them. */
  used: string[];
}

/**
 * Usage analytics — a first-class perk of routing through Hypergate: local,
 * private visibility into *what* your agents actually call. Every gateway tool
 * call becomes a UsageEvent; the daemon aggregates them per server, per tool,
 * and per client. Nothing leaves the machine.
 */

/** One tool call routed through the gateway. Recorded, never leaves localhost. */
export interface UsageEvent {
  /** Authenticated identity, never inferred from a display name. */
  agentId?: string;
  /** IDs only, for successful vault handoffs. Never record values or arguments. */
  keyIds?: string[];
  /** ISO timestamp of the call. */
  at: string;
  /** Owning server id and display name (name captured at call time). */
  serverId: string;
  server: string;
  /** Bare tool name (the un-namespaced part of `${serverId}__${tool}`). */
  tool: string;
  /** Best-effort caller identity (from the MCP handshake's clientInfo). */
  client: string;
  /** Whether the call succeeded. */
  ok: boolean;
  /** Round-trip duration in milliseconds. */
  ms: number;
  /** Bytes of arguments sent to the server. */
  bytesIn: number;
  /** Bytes of result returned from the server. */
  bytesOut: number;
  /** Error message when `ok` is false. */
  error?: string;
  /**
   * Set when the gateway refused the call itself, before it reached the server:
   * `policy` = the caller's tool permissions do not allow it; `secret` = its
   * arguments carried the value of a vault credential.
   */
  blocked?: 'policy' | 'secret';
  /** The tool is not declared read-only by its server (MCP's default is destructive). */
  destructive?: boolean;
}

/** Per-tool rollup for a server. */
export interface ToolUsage {
  tool: string;
  calls: number;
  errors: number;
  avgMs: number;
}

/** Per-client rollup across all servers. */
export interface ClientUsage {
  client: string;
  calls: number;
  errors: number;
  bytesIn: number;
  bytesOut: number;
  lastUsed: string;
}

/** Per-server usage rollup. */
export interface ServerUsage {
  serverId: string;
  name: string;
  calls: number;
  errors: number;
  bytesIn: number;
  bytesOut: number;
  avgMs: number;
  lastUsed?: string;
  tools: ToolUsage[];
  /** Distinct client identities that have called this server. */
  clients: string[];
}

/** The analytics payload served at `/api/analytics`. */
export interface AnalyticsSummary {
  /** When usage tracking started (daemon start). */
  since: string;
  totalCalls: number;
  totalErrors: number;
  bytesIn: number;
  bytesOut: number;
  servers: ServerUsage[];
  clients: ClientUsage[];
  /** Most-recent-first, capped feed of individual calls. */
  recent: UsageEvent[];
  /** Hourly call-volume buckets for the last 24h (oldest → newest). */
  series: { t: string; calls: number }[];
}

/**
 * Serializable dump of the supervisor's analytics aggregates + event feed, so
 * usage survives a daemon restart. The daemon persists this to
 * `~/.hypergate/analytics.json` and re-hydrates it on boot. Maps/Sets are
 * flattened to arrays for JSON.
 */
export interface AnalyticsSnapshot {
  /** When usage tracking first started (preserved across restarts). */
  since: string;
  totals: { calls: number; errors: number; bytesIn: number; bytesOut: number };
  events: UsageEvent[];
  servers: {
    serverId: string;
    name: string;
    calls: number;
    errors: number;
    bytesIn: number;
    bytesOut: number;
    totalMs: number;
    lastUsed?: string;
    clients: string[];
    tools: { tool: string; calls: number; errors: number; totalMs: number }[];
  }[];
  clients: { client: string; calls: number; errors: number; bytesIn: number; bytesOut: number; lastUsed: string }[];
}

/**
 * A connected agent (MCP client) with its own gateway token and a per-server
 * allow-list. The master gateway token (see GatewayInfo) always has full
 * access; named agents are additional, scoped credentials so you can hand a
 * client a token that only reaches the servers it needs.
 */
export interface AgentClient {
  /** Granted credentials requiring OS consent on every handoff. */
  askCredentials?: string[];
  id: string;
  name: string;
  /** Bearer token this agent presents on the gateway. Localhost-only, like the master token. */
  token: string;
  /** Allowed servers: `'*'` = every server, or an allow-list of server ids. */
  servers: '*' | string[];
  /**
   * Vault credentials this agent may fetch: `'*'`, an allow-list of credential
   * ids, or absent. Absent means **none** — the opposite default from `servers`,
   * on purpose: a server grants capabilities, a credential *is* the key, so an
   * agent gets no keys until someone hands them over explicitly.
   */
  credentials?: '*' | string[];
  /**
   * Tool-level limits inside the allowed servers. Absent = every tool of every
   * allowed server. See {@link ToolPolicy}.
   */
  tools?: ToolPolicy;
  /**
   * `person` = a human teammate's token, the only kind the opt-in team listener
   * accepts (see {@link TeamSettings}). `remote` = an app reached through the
   * Nekko Cloud bridge, one agent per app (see `remoteApp`). Absent = an agent
   * on this machine.
   */
  kind?: 'agent' | 'person' | 'remote';
  /** For `kind: 'remote'`: the app's key (its origin), which the cloud reports. */
  remoteApp?: string;
  createdAt: string;
  /** Last time a call was attributed to this agent's token. */
  lastUsed?: string;
  /**
   * The known harness this agent *is* (a {@link ConnectTarget} id), when it was
   * created from the catalog rather than by hand.
   *
   * This is what makes an agent "official": its name is the product's name, so
   * it is not the user's to rename, and it has exactly one way to be connected
   * — the client's own. A custom agent has no target: the user named it, and
   * picks a client when they connect it.
   */
  target?: string;
}

/**
 * Per-tool permissions for one agent or person, inside its server allow-list.
 *
 * `readOnly` admits only tools whose server declares `readOnlyHint: true`. MCP
 * defaults that hint to false, so an unannotated tool is treated as able to
 * change things and is hidden in read-only mode. The hint is the server's own
 * claim; Hypergate enforces it but cannot verify it.
 */
export interface ToolPolicy {
  readOnly?: boolean;
  /** Namespaced `server__tool` names this caller may not list or call. */
  blocked?: string[];
}

/** `POST /api/clients/:id/tools`: flip read-only, or one tool. */
export interface SetAgentToolsRequest {
  readOnly?: boolean;
  /** Namespaced `server__tool`. */
  tool?: string;
  allowed?: boolean;
}

/** Request body to create an agent. */
export interface CreateAgentRequest {
  name: string;
  servers: '*' | string[];
  /** Known harness this agent is for (a {@link ConnectTarget} id), if any. */
  target?: string;
  /** `person` for a teammate reached over the team listener. */
  kind?: 'agent' | 'person';
}

/**
 * Something in the audit log worth a human's attention, derived by fixed rules
 * (see core's `computeInsights`). No model is involved: each one names the rule
 * that raised it, so it can be checked against the raw calls.
 */
export interface Insight {
  id: string;
  severity: 'high' | 'medium' | 'low';
  /** Which rule raised it. */
  rule: 'secret-blocked' | 'policy-probing' | 'first-destructive' | 'burst' | 'error-spike' | 'new-caller';
  title: string;
  detail: string;
  client?: string;
  serverId?: string;
  tool?: string;
  /** Most recent event that contributed. */
  at: string;
  count: number;
}

/** `GET /api/insights`. */
export interface InsightsResponse {
  windowHours: number;
  insights: Insight[];
  blocked: number;
  destructive: number;
}

/**
 * The opt-in team listener: a second HTTP listener on an address the user
 * picks that serves only the MCP gateway, and only to `person` tokens. The
 * management UI and API never leave loopback.
 */
export interface TeamSettings {
  enabled: boolean;
  /** Address to bind, e.g. a Tailscale `100.x.y.z` or a LAN address. */
  host: string;
  port: number;
}

/** One address the team listener could bind. */
export interface TeamAddress {
  address: string;
  /** Interface name, e.g. "Tailscale" or "Ethernet". */
  iface: string;
  tailscale: boolean;
}

/** `GET /api/team` / `PUT /api/team`. */
export interface TeamInfo extends TeamSettings {
  /** Whether the listener is actually up. */
  listening: boolean;
  /** `http://host:port/mcp` while listening. */
  url?: string;
  /** Last bind error, if the listener failed to start. */
  error?: string;
  addresses: TeamAddress[];
}

/** Request body to update an agent (partial). */
export interface UpdateAgentRequest {
  name?: string;
  servers?: '*' | string[];
  tools?: ToolPolicy;
}

/**
 * Request body to enable or disable one server for one agent
 * (`POST /api/clients/:id/servers/:serverId`).
 *
 * A single-server flip rather than a whole allow-list write: the daemon knows
 * every configured server, so it can turn a `'*'` scope into the explicit list
 * it implies before removing one, something a UI holding a stale server list
 * cannot do safely.
 */
export interface SetAgentServerRequest {
  allowed: boolean;
}

/** Rotate an existing agent's bearer token without changing its scope. */
export interface RotateAgentTokenResponse extends AgentClientInfo {}

/** An agent plus a ready-to-paste connect snippet (returned by the clients API). */
export interface AgentClientInfo extends AgentClient {
  /** The gateway URL this agent connects to. */
  url: string;
  /** A `claude mcp add` one-liner scoped to this agent's token. */
  connectCommand: string;
  /** A `.mcp.json` snippet using this agent's token. */
  clientSnippet: Record<string, unknown>;
}

/**
 * Connecting an agent harness to the gateway.
 *
 * Every connection is one scoped agent token pointed at one client, so this all
 * hangs off a connected agent rather than off the master token. A `cli` target
 * we can wire up ourselves — the daemon runs the client's own `mcp add` command,
 * shell-free, with an argv it built; a `config` target gets a snippet plus the
 * path of the file to paste it into. Either way the UI also shows the exact
 * command, quoted for the user's shell, so nothing is hidden behind the button.
 */

/** Shell whose quoting rules a copy-paste connect command should follow. */
export type ConnectShell = 'powershell' | 'cmd' | 'bash';

/**
 * How a client gets connected: run its CLI, paste a config snippet, add the
 * endpoint by hand in the client's own settings (`manual` — a cloud agent or an
 * app whose MCP list lives in a UI, not a file we can name), or hand the whole
 * job to the client itself over a URL scheme it registered (`deeplink`).
 *
 * `deeplink` is the best of the four when a client offers it: the app comes
 * forward, applies the entry to its own live state, and confirms with the
 * user. No file to write behind a running app's back, no CLI to have installed.
 */
export type ConnectMethod = 'cli' | 'config' | 'manual' | 'deeplink' | 'guide';

/** An agent picker entry. A `guide` points to another harness and is not a client. */
export interface ConnectTarget {
  id: string;
  name: string;
  method: ConnectMethod;
  /** The executable to look for on PATH (`cli` targets). */
  command?: string;
  /** One-line description shown under the client's name. */
  hint?: string;
  homepage?: string;
  /** How to install the CLI, shown when it isn't on PATH (`cli` targets). */
  install?: string;
  /** What this agent *is*, one line, for the "add an agent" picker. */
  blurb?: string;
  /** A caveat worth stating up front (e.g. a cloud agent that can't see localhost). */
  note?: string;
}

/** A target plus what this machine actually has. */
export interface ConnectTargetStatus extends ConnectTarget {
  /** `cli`: the command is on PATH. Otherwise true (nothing to detect). */
  found: boolean;
  /** Version of the detected CLI, best-effort. */
  version?: string;
  /** Where this client keeps its MCP config, resolved for this OS, when it is a file. */
  configPath?: string;
}

/** The detected clients on this machine, plus the shell to preselect. */
export interface ConnectTargetsInfo {
  platform: string;
  defaultShell: ConnectShell;
  shells: ConnectShell[];
  targets: ConnectTargetStatus[];
}

/** A target with the connect material filled in for one agent's token. */
export interface AgentConnectTarget extends ConnectTargetStatus {
  /** The argv the daemon runs on one click (`cli` targets). */
  argv?: string[];
  /** The same command quoted per shell, for users who'd rather run it themselves. */
  commands?: Record<ConnectShell, string>;
  /**
   * Config-file snippet to paste. Present for `config` targets, and also for a
   * `cli` target whose config format we know — so someone without the CLI
   * installed still has a way in rather than a dead end.
   */
  snippet?: string;
  /** The bearer token to paste into a `manual` client's settings form. */
  token?: string;
  /**
   * The URL that asks the client to connect itself (`deeplink` targets).
   *
   * It names this gateway and nothing else, with no token riding along. The
   * client reads what it needs back over loopback and asks its own user first,
   * which is what keeps a URL (something any program can open) from being an
   * instruction anyone can give.
   */
  deepLink?: string;
}

/** `GET /api/clients/:id/connect` — everything needed to connect one agent. */
export interface AgentConnectInfo extends ConnectTargetsInfo {
  agentId: string;
  /** The MCP entry name the client ends up with (constant, so re-connecting replaces it). */
  entryName: string;
  url: string;
  /** The agent's own harness, when it has one — the only target worth showing. */
  target?: string;
  targets: AgentConnectTarget[];
}

/** `POST /api/clients/:id/connect` — run a `cli` target's install for the user. */
export interface ConnectRequest {
  /** Id of the `cli` target to connect (see ConnectTarget.id). */
  target: string;
}

/** Outcome of a one-click connect. */
export interface ConnectResult {
  ok: boolean;
  target: string;
  /** The command that ran, as a display string. */
  command: string;
  /** Combined stdout/stderr from the client's CLI, trimmed. */
  output: string;
  /** Why it failed, when it did. */
  error?: string;
}

/**
 * What the manager window's close button does.
 *
 * `tray` keeps Hypergate resident (the window goes away, the gateway and every
 * managed server stay up); `quit` takes the whole thing down. `ask` is the
 * first-run state: the shell shows the choice in the window the first time it is
 * closed and records the answer here, because guessing wrong either kills a
 * user's running servers or leaves them running when they meant to stop.
 */
export type CloseAction = 'ask' | 'tray' | 'quit';

/**
 * Desktop/service preferences for the local daemon. Persisted in
 * `~/.hypergate/settings.json`. `runOnStartup` is backed by a real OS autostart
 * entry (Windows: an HKCU `…\Run` value; macOS: a LaunchAgent; Linux: an XDG
 * autostart entry); `startMinimized` is read by the tray launcher to decide
 * whether to open the manager UI on launch or just sit in the notification area.
 */
export interface DaemonSettings extends AlertSettings {
  /** Launch Hypergate automatically when the user signs in. */
  runOnStartup: boolean;
  /** Stay in the tray on launch instead of opening the manager UI. */
  startMinimized: boolean;
  /** What the manager window's close button does. Defaults to `ask` (first run). */
  closeAction: CloseAction;
  /**
   * A version the user pressed Skip on. It stays available in Settings and a
   * forced check clears it: skipping means "stop offering this one", not
   * "never update again".
   */
  skippedUpdate?: string;
  /**
   * Whether `hypergate__credentials_list` names credentials the caller may not
   * fetch (metadata only, never a value or a hint).
   *
   * On by default, because an agent that cannot see a key cannot ask for it,
   * and asking is the whole point of the request queue. Turn it off and the
   * list returns to v1.7.0 behaviour: granted credentials only, and an agent
   * can request a key only if it learned the id some other way (a server's
   * `requires`, a failing CLI, the user naming it).
   */
  agentsSeeAllCredentialNames?: boolean;
}

/** `/api/settings` payload: the settings plus what this platform can actually do. */
export interface SettingsInfo extends DaemonSettings, AlertSettingsInfo {
  /** Host platform, e.g. `win32` / `darwin` / `linux`. */
  platform: string;
  /** Whether OS autostart integration works on this platform. */
  startupSupported: boolean;
  /**
   * How the login item is (or would be) installed: `shell` = delegated to the
   * `hypergate` binary, `daemon` = written by the daemon itself, `none` = not
   * available here. Surfaced so the UI can say what it will actually launch.
   */
  startupVia: 'shell' | 'daemon' | 'none';
  /** The command the login item runs, when autostart is available. */
  startupCommand?: string;
  /**
   * Whether this machine can prove who is at the keyboard, and how. Decides
   * whether the UI offers Reveal at all: an OS with no consent prompt gets the
   * button disabled with the reason, not a reveal on a weaker check.
   */
  authorize?: AuthorizeCapability;
}

/** Request body to update settings (partial). */
export interface UpdateSettingsRequest extends UpdateAlertSettingsRequest {
  runOnStartup?: boolean;
  startMinimized?: boolean;
  closeAction?: CloseAction;
  /** A version to stop being offered, or `null` to start being offered it again. */
  skippedUpdate?: string | null;
  agentsSeeAllCredentialNames?: boolean;
}

/**
 * Updates.
 *
 * How this install got here decides what an update can do to it, so the channel
 * is detected rather than assumed. `npm` is a global npm install (the published
 * `hypergated` package plus its platform shell binary); `installer` is one of the
 * native packages (.exe / .dmg / .deb / .rpm / tarball); `repo` is a checkout
 * being run in place; `unknown` is anything we cannot place, where we tell the
 * user what we found instead of guessing at a command.
 */
export type InstallChannel = 'npm' | 'installer' | 'repo' | 'unknown';

/** What an update would take on this install (from `updatePlan`). */
export interface UpdatePlan {
  /** Can Hypergate apply the update itself, in one click? */
  canApply: boolean;
  /** The equivalent command, always shown so the button is never a black box. */
  command?: string;
  /** Why it can't be applied for you, when it can't. */
  note?: string;
}

/** How often an open Manager asks for updates, and the lifetime of the daemon cache. */
export const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

/**
 * How often the tool-update checker fires when the Manager is open, and the
 * per-item cache TTL. At most once per day: tool releases are infrequent and
 * a check per item costs one network round-trip each.
 */
export const TOOL_UPDATE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** One cached update result for a single CLI or server. Stored by key in `ToolUpdatesCache`. */
export interface ToolUpdateCacheItem {
  /** Latest stable version found by the last successful check. */
  latestVersion?: string;
  /** The version that was installed or pinned when the check ran. */
  currentVersion?: string;
  /** Whether an update was available at check time. */
  updateAvailable: boolean;
  /** ISO timestamp of the last check for this item. */
  checkedAt: string;
  /** Error from the last check, when it failed. */
  error?: string;
}

/**
 * Persisted to `~/.hypergate/tool-updates.json`.
 *
 * Keys are `cli:<id>` or `server:<id>`. The top-level `checkedAt` is the time
 * of the most recent full check run; individual `checkedAt` fields track when
 * each item was last looked up.
 */
export interface ToolUpdatesCache {
  /** When the last full batch check ran. */
  checkedAt?: string;
  items: Record<string, ToolUpdateCacheItem>;
}

/** `GET /api/tool-updates` response. */
export interface ToolUpdatesInfo {
  items: Record<string, ToolUpdateCacheItem>;
  /** When the last full batch check ran (ISO), if ever. */
  checkedAt?: string;
  /** Whether the check-for-tool-updates setting is on. */
  enabled: boolean;
}

/**
 * `GET /api/update` (cached, never fetches) and `POST /api/update/check` (fetches).
 *
 * `latest` is absent until a check has found a published release: with nothing
 * published yet that is the honest answer, not an error.
 */
export interface UpdateInfo extends UpdatePlan {
  /** The running daemon's version. */
  current: string;
  /** Newest published version, when a check has found one. */
  latest?: string;
  /** True only when `latest` is a genuinely newer version than `current`. */
  updateAvailable: boolean;
  /** When the last successful check happened (ISO), if ever. */
  checkedAt?: string;
  /** Where `latest` came from. */
  source?: 'npm' | 'github';
  /** Release notes for `latest`, when known. */
  releaseUrl?: string;
  /** Plain Markdown from the GitHub release matching `latest`. */
  releaseNotes?: string;
  channel: InstallChannel;
  /** Set when the last check could not reach a feed, so the UI can say why. */
  error?: string;
  /** A version already downloaded and sitting ready to install. */
  staged?: string;
  /** The version the user pressed Skip on (see `DaemonSettings.skippedUpdate`). */
  skipped?: string;
  /** Bytes the download will pull, when the feed says how big the payload is. */
  downloadSize?: number;
  /**
   * Whether the payload can be fetched here, i.e. the feed named the packages
   * to download. `canApply` says the channel *may* be replaced in place;
   * this says we know *what* to replace it with.
   */
  canDownload?: boolean;
}

/** `POST /api/update/apply`: the update was handed to the shell, which restarts Hypergate. */
export interface ApplyUpdateResponse {
  ok: boolean;
  /** The command the updater will run, echoed back for the UI's progress copy. */
  command?: string;
  error?: string;
}

/**
 * One file in an update payload. npm installs use the daemon package plus the
 * native shell build for this platform; a macOS app install uses its signed DMG.
 * Assets are resolved from an npm packument or a GitHub release.
 */
export interface UpdateAsset {
  /** File name it is stored under in the staging directory. */
  name: string;
  url: string;
  /** Bytes, when the feed says. */
  size?: number;
  /** npm's `dist.integrity` (`sha512-…`), checked after download when present. */
  integrity?: string;
  /** npm's `dist.shasum` (sha1 hex), the older integrity field. */
  shasum?: string;
  /** GitHub release SHA256SUMS entry, required for GitHub-sourced assets. */
  sha256?: string;
  /** Feed that supplied this asset; GitHub assets require sha256. */
  source?: 'npm' | 'github';
}

/**
 * How far along a download or install is.
 *
 * `downloading` is real: bytes received out of the payload size. `installing`
 * cannot be, because the install replaces the files the daemon is running from,
 * so the daemon is gone for the duration — the UI shows the phase and waits for
 * the new version to answer.
 */
export type UpdateStage = 'idle' | 'downloading' | 'staged' | 'installing' | 'error';

export interface UpdateProgress {
  stage: UpdateStage;
  /** The version being downloaded or installed. */
  version?: string;
  received: number;
  /** Total bytes, when every asset declared a size. */
  total?: number;
  /** 0..1, only when `total` is known. */
  fraction?: number;
  /** Which file is in flight, so a two-file download can say so. */
  file?: string;
  error?: string;
  startedAt?: string;
}

/**
 * What the last completed update did, written by the updater and read once by
 * the UI that comes back up. Without it a successful update is indistinguishable
 * from a crash-and-restart.
 */
export interface UpdateResult {
  ok: boolean;
  /** The version that was installed (or attempted). */
  version: string;
  finishedAt: string;
  error?: string;
}

/**
 * Answer to `POST /api/shutdown`: the daemon accepted the request and will exit
 * once this response is on the wire. `servers` is how many managed servers it
 * stops on the way out, so the UI can say what actually went down.
 */
export interface ShutdownResponse {
  ok: boolean;
  /** Managed servers the daemon is stopping before it exits. */
  servers: number;
}

/** Daemon management API (HTTP, localhost) — request/response contracts. */
export interface GatewayInfo {
  /** Streamable-HTTP MCP endpoint for URL-based clients. */
  url: string;
  /** stdio command a client can spawn for the aggregated gateway. */
  stdioCommand: string;
  /** Bearer token for the HTTP endpoint (when auth is on). */
  token?: string;
  /** A ready-to-paste `.mcp.json` snippet for the gateway (HTTP transport). */
  clientSnippet: Record<string, unknown>;
  /** A ready-to-paste `.mcp.json` snippet for the stdio gateway. */
  stdioSnippet?: Record<string, unknown>;
  /** The daemon's own web UI, served at the daemon root. */
  uiUrl?: string;
}

// ── credential lockdown ──
// Declaration merging keeps every lockdown field in this one block, so the
// interfaces above read as they did before the feature and merges stay clean.

export interface DaemonSettings {
  /**
   * Credential lockdown. When on, no agent ever receives a credential's value:
   * `credential_env` returns the `hypergate run` line instead, `hypergate run`
   * injects a key only into a program it is bound to (never a shell or
   * interpreter, never a token-printing subcommand), and anything that hands a
   * value to the bare master token or widens access needs a person at the
   * keyboard. Off by default; turning it off needs a person too.
   */
  credentialLockdown?: boolean;
}

export interface CredentialMeta {
  /**
   * Programs this credential may be injected into by `hypergate run` under
   * lockdown, as bare names (`gh`, `flyctl`). Absent means the guide's CLIs
   * (see `CredentialInfo.defaultPrograms`); an explicit list replaces them.
   */
  programs?: string[];
}

export interface CredentialInfo {
  /** The programs this credential gets when `programs` is unset (from its guide). */
  defaultPrograms: string[];
}

export interface ResolveCredentialsRequest {
  /**
   * The program `hypergate run` is about to start, as an absolute path. Required
   * under lockdown: the daemon checks it is the same file its own PATH resolves
   * that name to, and that the credentials are bound to it.
   */
  program?: string;
  /** The program's arguments, checked against the token-printing table. */
  args?: string[];
}

/** `GET /api/lockdown`. */
export interface LockdownStatus {
  enabled: boolean;
  /**
   * Whether this machine can ask for a person at the keyboard. Without it,
   * lockdown still withholds values from agents, but everything it would have
   * gated behind a prompt falls back to the master token alone, which any local
   * process can read; the UI says so rather than implying a lock.
   */
  presence: AuthorizeCapability;
}

/** `POST /api/lockdown` (master token; turning it off needs user presence). */
export interface SetLockdownRequest {
  enabled: boolean;
}

/**
 * What a presence-gated door said. `approved` a person confirmed; `unavailable`
 * this machine cannot ask and the master token was accepted alone; `not-needed`
 * the action needs no confirmation (turning lockdown on, revoking access).
 */
export type PresenceConsent = 'approved' | 'unavailable' | 'not-needed';

export interface SetLockdownResponse extends LockdownStatus {
  ok: boolean;
  consent: PresenceConsent;
}

/** `POST /api/credentials/:id/programs` (master token; presence under lockdown). */
export interface SetCredentialProgramsRequest {
  /** Bare program names; an empty list unbinds every program. `null` restores the guide default. */
  programs: string[] | null;
}

// ── agent instruction files ──
//
// A short, marker-delimited Hypergate block written (with consent) into each
// agent harness's *global* instruction file, so every session of every harness
// is told how credentials, CLIs and servers work on this machine, whether or
// not it ever connects to the gateway. MCP `instructions` only reach connected
// clients, and several harnesses ignore them.
//
// The settings fields below use interface merging so this feature's additions
// stay in this one block.

export interface DaemonSettings {
  /**
   * The user dismissed the one-time "tell your agents about Hypergate" offer.
   * The Agents section keeps offering it; only the banner goes away.
   */
  instructionsPromptDismissed?: boolean;
}

export interface UpdateSettingsRequest {
  instructionsPromptDismissed?: boolean;
}

/** One harness row in `GET /api/instructions`. */
export interface InstructionsHarnessInfo {
  /** Stable id (`claude-code`, `codex`, `gemini`, `opencode`, `devin-desktop`). */
  id: string;
  /** Display name. */
  name: string;
  /** Connect-catalog target ids this file serves (`CONNECT_TARGETS`). */
  targets: string[];
  /** Absolute path of the file Hypergate writes for this harness on this machine. */
  path: string;
  /** The harness looks installed here (its config directory exists). */
  detected: boolean;
  /** A Hypergate block is present in the file. */
  installed: boolean;
  /** Version of the installed block, when there is one. */
  version?: number;
  /** Installed and identical to what Hypergate would write now. */
  current: boolean;
  /** The agent key the block's `hypergate run --agent` line names. */
  agentKey: string;
  /** The vendor documentation the path was verified against. */
  source: string;
  /** Something the user should know about this file (a shared file, shadowing). */
  note?: string;
  /** A begin marker without an end marker: Hypergate will not touch the file. */
  damaged?: boolean;
}

/** A harness Hypergate deliberately does not write to, and why. */
export interface InstructionsSkippedHarness {
  name: string;
  reason: string;
}

/** `GET /api/instructions`. */
export interface InstructionsStatusResponse {
  /** The block version this daemon writes. */
  blockVersion: number;
  harnesses: InstructionsHarnessInfo[];
  skipped: InstructionsSkippedHarness[];
}

/**
 * Body of `POST /api/instructions/:harness` and `DELETE /api/instructions/:harness`.
 * `:harness` may be `all`: every detected harness on install, every installed
 * one on remove.
 */
export interface InstructionsWriteRequest {
  /**
   * Config homes as the caller's shell sees them (`CLAUDE_CONFIG_DIR`,
   * `CODEX_HOME`). A daemon started by the OS never inherits these, so the CLI
   * forwards its own. Only these keys are honoured, and only for an existing
   * directory inside the user's home.
   */
  homes?: Record<string, string>;
}

/** One file's outcome in an instructions write. */
export interface InstructionsWriteResult {
  id: string;
  path: string;
  /** The file changed (false when it already said exactly this). */
  changed: boolean;
  /** Where the original was copied before Hypergate first wrote to it. */
  backup?: string;
  /** Set when this harness could not be written. */
  error?: string;
}

export interface InstructionsWriteResponse {
  ok: boolean;
  results: InstructionsWriteResult[];
}

// ── ambient credentials, watch and alerts ──
//
// An "ambient" credential is a login a tool keeps for itself, outside the vault:
// a token in `~/.config/gh/hosts.yml`, an `OPENAI_API_KEY` exported from
// `~/.zshrc`, a key in Codex's `auth.json`. Each one is a key any process
// running as this user can read, which is exactly what credential lockdown is
// trying to end. The sweep finds them, the import moves one into the vault, and
// the watcher notices new ones appearing.

/** How an ambient credential is held where it was found. */
export type AmbientStorage = 'plaintext' | 'keyring' | 'environment';

/**
 * What moving a finding into the vault does at the source.
 *
 * - `edit`: Hypergate rewrites the file without the value (backup first).
 * - `delete-file`: the whole file is the credential, so it is removed (backup first).
 * - `vendor-logout`: the tool's own logout command, used only where the vendor
 *   documents that it removes the login locally without revoking the token.
 * - `manual`: Hypergate cannot remove it (an inherited environment variable,
 *   a two-part cloud credential); the finding says what to do instead.
 */
export type AmbientRemoval = 'edit' | 'delete-file' | 'vendor-logout' | 'manual';

/** One ambient credential, as the API shows it. Never carries a value. */
export interface AmbientFinding {
  /** Stable id: same tool, same place, same key gives the same id across scans. */
  id: string;
  /** The curated rule that found it (`gh-hosts`, `shell-rc`, `codex-auth`, ...). */
  rule: string;
  /** Who keeps it, for a person: "GitHub CLI", "Shell startup file". */
  tool: string;
  /** Credential-catalog guide service this maps to, when one exists. */
  service?: string;
  /** The env var the value is injected as once it is in the vault. */
  envVar?: string;
  /** Where it was found: an absolute path, or `environment`. */
  location: string;
  /** What inside that place: a host, a profile, a variable name. Never a value. */
  detail?: string;
  storage: AmbientStorage;
  /** Masked hint (first and last few characters), when a value was read. */
  hint?: string;
  /** Whether Hypergate can move this one into the vault for you. */
  importable: boolean;
  removal: AmbientRemoval;
  /** The vendor command `vendor-logout` runs, shown so it is not a surprise. */
  removeCommand?: string;
  /** For `manual` removals: what the person has to do. */
  manualStep?: string;
  /** What this detection does not prove. Shown beside the row. */
  caveat?: string;
}

export interface AmbientScanResponse {
  findings: AmbientFinding[];
  scannedAt: string;
}

/** `POST /api/ambient/:id/import`. */
export interface AmbientImportResult {
  ok: boolean;
  /** The vault credential the value now lives in. */
  credentialId?: string;
  /** `created` a new credential, `rolled` an existing one, or `unchanged` (same value). */
  vault?: 'created' | 'rolled' | 'unchanged';
  /** Whether the value is gone from the source. */
  removed: boolean;
  /** Where the pre-edit copy of the source went (0600, purged after seven days). */
  backup?: string;
  /** What is left for the person to do, when removal is manual or failed. */
  manualStep?: string;
  error?: string;
}

export type WatchEventKind = 'ambient-new' | 'ambient-changed' | 'ambient-imported' | 'cli-new';

/** Where a new CLI was noticed. */
export type CliWatchSource = 'catalog' | 'npm-global' | 'user-bin';

/** One thing the watcher noticed. Never carries a value or a masked hint. */
export interface WatchEvent {
  id: string;
  at: string;
  kind: WatchEventKind;
  /** Tool or CLI name, for a person. */
  tool: string;
  /** Path, `environment`, or the directory a CLI appeared in. */
  location: string;
  detail?: string;
  /** The ambient finding this is about, for the import button. */
  findingId?: string;
  /** For `cli-new`: how it was noticed. */
  source?: CliWatchSource;
  /** Set when auto-quarantine moved it into the vault. */
  quarantined?: boolean;
}

export interface WatchEventsResponse {
  events: WatchEvent[];
  /** When the watcher last looked. Absent before the first pass. */
  lastPassAt?: string;
}

/** Shape of the org alert webhook body. */
export type AlertWebhookFormat = 'slack' | 'json';

/** Persisted alert and watch preferences (part of DaemonSettings). */
export interface AlertSettings {
  /** Move a newly appeared ambient credential into the vault without asking. Default off. */
  autoQuarantine?: boolean;
  /** Body shape for the org webhook. Default `json`. */
  alertWebhookFormat?: AlertWebhookFormat;
}

/**
 * What `/api/settings` says about the webhook. The URL itself is a secret
 * (anyone holding a Slack webhook URL can post to that channel), so it lives in
 * the keychain and the API only ever returns a masked hint.
 */
export interface AlertSettingsInfo {
  alertWebhookConfigured?: boolean;
  alertWebhookHint?: string;
}

/** Alert fields of a settings PATCH. Changing the webhook needs the master token. */
export interface UpdateAlertSettingsRequest {
  autoQuarantine?: boolean;
  /** An http(s) URL to set, or `null` to remove it. */
  alertWebhookUrl?: string | null;
  alertWebhookFormat?: AlertWebhookFormat;
}

/** `POST /api/alerts/test`. */
export interface TestAlertResponse {
  ok: boolean;
  /** Whether the OS notification was shown (false when this machine cannot show one). */
  notified: boolean;
  /** Whether the webhook accepted it; absent when no webhook is configured. */
  webhook?: boolean;
  error?: string;
}

export * from './cloud-format.js';

/** One message on the Nekko Cloud bridge socket. */
export type BridgeFrame =
  | { t: 'auth'; token: string; machine: string }
  | { t: 'hello'; email: string }
  | { t: 'call'; id: string; app: { key: string; name: string }; protocol: string | null; body: string }
  | { t: 'result'; id: string; status: number; body: string }
  | { t: 'revoked'; app: { key: string } }
  | { t: 'revoke'; app: { key: string } }
  | { t: 'ping' };

export type BridgeState = 'off' | 'connecting' | 'connected' | 'error';

export interface CloudBridgeSettings {
  enabled: boolean;
  email?: string;
  remoteDefault: 'all' | 'none';
}

export interface CloudBridgeInfo extends CloudBridgeSettings {
  signedIn: boolean;
  state: BridgeState;
  error?: string;
  endpoint: string;
  machine: string;
}

// ── credential profiles ──
//
// Several accounts for one service (two GitHub tokens, both `GH_TOKEN`) are
// told apart by a profile: a label on the credential, picked per folder by a
// rule. Unlabelled credentials belong to every profile.

export interface CredentialMeta {
  /** The account this credential belongs to (`nekko-labs`, `personal`). Absent means every profile. */
  profile?: string;
}

/**
 * Picks a profile for a folder. `pattern` is a path prefix (`~/code/acme`) or
 * a git remote prefix (`github.com/nekko-labs`) matched against `origin`.
 */
export interface ProfileRule {
  pattern: string;
  profile: string;
}

export interface DaemonSettings {
  profileRules?: ProfileRule[];
  /** What agents may do in each app, by app id. See `app-rules.ts`. */
  appRules?: Record<string, import('./app-rules.js').AppRules>;
}

// ── Tool update awareness ─────────────────────────────────────────────────────
// Settings additions for the per-CLI and per-server update checker.

export interface DaemonSettings {
  /**
   * Whether to check for newer versions of installed CLIs and configured MCP
   * servers. When off, `GET /api/tool-updates` returns the last cached result
   * but `POST /api/tool-updates/check` is a no-op. On by default.
   */
  checkToolUpdates?: boolean;
}

export interface UpdateSettingsRequest {
  checkToolUpdates?: boolean;
}

/** Which profile applies to a folder, and the rule (or flag) that chose it. */
export interface ActiveProfile {
  profile: string;
  /** The rule's pattern, or `--profile` when it was named explicitly. */
  via: string;
}

/** `GET /api/profiles[?cwd=&remote=]`. */
export interface ProfilesInfo {
  rules: ProfileRule[];
  /** Every profile name in use, from credential labels and rules. */
  profiles: string[];
  /** The profile `cwd`/`remote` resolve to, when they were passed and a rule matched. */
  active?: ActiveProfile;
}

/** `POST /api/profiles/rules`: add or replace a rule; `profile: null` removes it. */
export interface SetProfileRuleRequest {
  pattern: string;
  profile: string | null;
}

export interface AgentCredentialListing {
  /** The account this credential belongs to; pick the one matching the repo you are in. */
  profile?: string;
}

export interface CreateCredentialRequest {
  /** Label the new credential with this profile. */
  profile?: string;
}

/** `POST /api/credentials/:id/profile`; `null` clears the label. */
export interface SetCredentialProfileRequest {
  profile: string | null;
}

export interface ResolveCredentialsRequest {
  /** Use this profile instead of the folder's rule. */
  profile?: string;
  /** The caller's working directory, matched against path rules. */
  cwd?: string;
  /** The folder's `origin` remote URL, matched against remote rules. */
  remote?: string;
}

/**
 * Why `POST /api/credentials/resolve` (and the gateway's `credential_env`) refused
 * a credential that was asked for by id.
 *
 * - `not_set_up`: nothing with that id exists on this machine. Somebody has to
 *   connect or add it.
 * - `not_allowed`: it exists, but this agent has no grant for it.
 *
 * The HTTP status stays 404 / 403 and `error` stays a plain sentence, so a caller
 * that only reads `error` keeps working.
 */
export type CredentialRefusalCode = 'not_set_up' | 'not_allowed';

export interface CredentialRefusal {
  error: string;
  code: CredentialRefusalCode;
  /** The id that was asked for, as written. */
  id: string;
  /** What to call it to a person: the stored name, a known service name, else the id. */
  name: string;
}

export interface ResolveCredentialsResponse {
  /** The profile that narrowed the credentials, when one applied. */
  profile?: ActiveProfile;
}
export * from './manager-updates.js';
export * from './app-map.js';
export * from './app-rules.js';
