import type {
  ServerStatus,
  RegistryEntry,
  GatewayInfo,
  ManagedServerConfig,
  AnalyticsSummary,
  AgentClientInfo,
  CreateAgentRequest,
  SettingsInfo,
  UpdateSettingsRequest,
  PopularityMap,
  CliStatus,
  CliCatalogEntry,
  CliCheckResult,
  CliInstallRequest,
  ServerInstallRequest,
  CliJob,
  CliManagerInfo,
  CliAuthHint,
  StartCliJobRequest,
  OAuthAppInfo,
  ServerPermissionsInfo,
  CreateCredentialRequest,
  CredentialGuideInfo,
  CredentialInfo,
  CredentialRequestsResponse,
  DeleteCredentialResponse,
  ResolveCredentialRequestResponse,
  RevealCredentialResponse,
  ConnectTargetsInfo,
  AgentConnectInfo,
  ConnectResult,
  ShutdownResponse,
  UpdateInfo,
  UpdateProgress,
  UpdateResult,
  ApplyUpdateResponse,
  InstructionsStatusResponse,
  InstructionsWriteResponse,
  ToolUpdatesInfo,
  SignInProgress,
  OpenManagerResponse,
} from '@hypergate/shared';
import type { SaveNewKeyRequest, SaveNewKeyResponse, GithubLoginStatus, LoginRequestsResponse, NpmLoginStatus, LockdownStatus, SetLockdownResponse, InsightsResponse, SetAgentToolsRequest, TeamInfo, TeamSettings, CloudBridgeInfo, CloudBridgeSettings } from '@hypergate/shared';

// Dev proxies /api → daemon; in a packaged build set VITE_DAEMON_URL.
const BASE = (import.meta.env.VITE_DAEMON_URL ?? '').replace(/\/$/, '');
const decision = (token: string, body?: unknown): RequestInit => ({
  method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + token, 'content-type': 'application/json' },
  body: JSON.stringify(body),
});
const j = async <T>(path: string, init?: RequestInit): Promise<T> => {
  const res = await fetch(`${BASE}${path}`, init);
  if (!res.ok) throw new Error(`${res.status}`);
  return res.json() as Promise<T>;
};

// A master-token call that answers CloudBridgeInfo, throwing the daemon's error message.
const cloudBridgeCall = (token: string, method: string, path: string, body?: unknown) =>
  fetch(`${BASE}${path}`, {
    method,
    headers: { 'content-type': 'application/json', Authorization: `Bearer ${token}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }).then(async (r) => {
    const out = (await r.json().catch(() => ({}))) as CloudBridgeInfo & { error?: string };
    if (!r.ok) throw new Error(out.error ?? String(r.status));
    return out;
  });
export interface ConnectorResult {
  name: string;
  actions: string[];
  hypergate?: string;
  registry?: string;
  native?: string;
}
export interface ConnectorPage { results: ConnectorResult[]; total: number; nextOffset: number | null }

export const api = {
  connectors: (q: string, offset: number) => j<ConnectorPage>(`/api/connectors?${new URLSearchParams({ q, offset: String(offset) })}`),
  health: () => j<{ ok: boolean; version: string; servers: number }>('/health'),
  servers: () => j<ServerStatus[]>('/api/servers'),
  registry: () => j<RegistryEntry[]>('/api/registry'),
  gateway: () => j<GatewayInfo>('/api/gateway'),
  analytics: () => j<AnalyticsSummary>('/api/analytics'),
  agentEvents: (id: string, since: string) => j<import('@hypergate/shared').UsageEvent[]>(
    `/api/usage/events?${new URLSearchParams({ agent: id, since, limit: '5000' })}`,
  ),
  logs: (id: string) => j<{ logs: string[] }>(`/api/servers/${id}/logs`),
  add: (cfg: Partial<ManagedServerConfig> & { token?: string }) =>
    j<ServerStatus & { authUrl?: string }>('/api/servers', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(cfg) }),
  action: (id: string, action: 'start' | 'stop' | 'restart') => j<ServerStatus>(`/api/servers/${id}/${action}`, { method: 'POST' }),
  // Remote OAuth: (re)start the browser login. Returns { authUrl } to open.
  /** Move a pinned server to the latest version the update check found, and restart it. */
  updateServer: async (id: string): Promise<ServerStatus> => {
    const res = await fetch(`${BASE}/api/servers/${encodeURIComponent(id)}/update`, { method: 'POST' });
    const out = (await res.json().catch(() => ({}))) as ServerStatus & { error?: string };
    if (!res.ok) throw new Error(out.error ?? `the daemon answered ${res.status}`);
    return out;
  },
  signIn: (id: string) => j<SignInProgress>(`/api/servers/${encodeURIComponent(id)}/signin`),
  openManager: (serverId: string) => j<OpenManagerResponse>('/api/open', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ serverId }) }),
  openTarget: () => j<{ serverId?: string }>('/api/open'),
  authorize: (id: string) => j<ServerStatus>(`/api/servers/${id}/authorize`, { method: 'POST' }),
  // Remote bearer auth: the token is sent only in this request body and is never
  // returned by the daemon or included in ManagedServerConfig.
  setToken: (id: string, token: string) =>
    j<ServerStatus>(`/api/servers/${id}/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token }),
    }),
  // Remove is the whole eraser: the server, its OAuth grant, and its place in
  // every agent's allow-list. There is no separate sign-out.
  remove: (id: string) => j<{ ok: boolean }>(`/api/servers/${id}`, { method: 'DELETE' }),
  searchRegistry: (q: string) => j<RegistryEntry[]>(`/api/registry/search?q=${encodeURIComponent(q)}`),
  // Popularity scores for catalog ordering — fetched lazily when the catalog opens.
  popularity: () => j<PopularityMap>('/api/registry/popularity'),
  // CLIs section: detect installed command-line tools + ad-hoc availability check.
  clis: () => j<CliStatus[]>('/api/clis'),
  checkCli: (name: string) => j<CliCheckResult>(`/api/clis/check?name=${encodeURIComponent(name)}`),
  // Tools you could install: the curated catalog (local), and the same lookup
  // against npm + Homebrew that the MCP registry search is modelled on.
  cliCatalog: () => j<CliCatalogEntry[]>('/api/clis/catalog'),
  searchClis: (q: string) => j<CliCatalogEntry[]>(`/api/clis/search?q=${encodeURIComponent(q)}`),
  // CLI lifecycle: the package managers this machine has, the jobs the daemon
  // is running (install / uninstall / repair / reauth), and agents' pending
  // install requests. Starting, killing, or answering carries the master token,
  // like the updater — this is the daemon running commands on the machine.
  cliManagers: () => j<CliManagerInfo[]>('/api/clis/managers'),
  cliJobs: () => j<CliJob[]>('/api/clis/jobs'),
  cliJob: (id: string) => j<CliJob>(`/api/clis/jobs/${encodeURIComponent(id)}`),
  startCliJob: (body: StartCliJobRequest, token: string) =>
    j<CliJob>('/api/clis/jobs', {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    }),
  killCliJob: (id: string, token: string) =>
    j<{ stopped: boolean }>(`/api/clis/jobs/${encodeURIComponent(id)}/kill`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    }),
  serverRequests: () => j<{ requests: ServerInstallRequest[] }>('/api/server-requests'),
  answerServerRequest: (id: string, verdict: 'approve' | 'deny', token: string) =>
    j<{ request: ServerInstallRequest; approved: boolean; status?: ServerStatus; alreadyConfigured?: boolean }>(
      `/api/server-requests/${encodeURIComponent(id)}/${verdict}`,
      { method: 'POST', headers: { Authorization: `Bearer ${token}` } },
    ),
  cliRequests: () => j<{ requests: CliInstallRequest[] }>('/api/cli-requests'),
  answerCliRequest: (id: string, verdict: 'approve' | 'deny', token: string) =>
    j<{ request: CliInstallRequest; approved: boolean; job?: CliJob; setup?: CliAuthHint }>(
      `/api/cli-requests/${encodeURIComponent(id)}/${verdict}`,
      { method: 'POST', headers: { Authorization: `Bearer ${token}` } },
    ),
  // The credential vault. Reads are metadata + masked hints only; every
  // mutation carries the master token on top of the same-origin guard, because
  // creating, rolling, deleting, or granting a key must not be reachable by a
  // page that merely guesses the request shape. Values never come back.
  credentials: () => j<CredentialInfo[]>('/api/credentials'),
  credentialGuides: () => j<CredentialGuideInfo[]>('/api/credentials/guides'),
  addCredential: (body: CreateCredentialRequest, token: string) =>
    j<CredentialInfo>('/api/credentials', {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    }),
  rollCredential: (id: string, value: string, token: string) =>
    j<CredentialInfo & { restarted: string[] }>(`/api/credentials/${encodeURIComponent(id)}/roll`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ value }),
    }),
  setCredentialProfile: (id: string, profile: string | null, token: string) =>
    j<CredentialInfo>(`/api/credentials/${encodeURIComponent(id)}/profile`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ profile }),
    }),
  deleteCredential: (id: string, token: string) =>
    j<DeleteCredentialResponse>(`/api/credentials/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    }),
  rules: (token: string, update?: import('@hypergate/shared').SetAppRuleRequest) =>
    j<import('@hypergate/shared').AppRulesResponse>('/api/app-rules', decision(token, update)),
  approvals: (token: string, answer?: { id: string; approve: boolean }) =>
    j<import('@hypergate/shared').ApprovalsResponse>('/api/approvals', decision(token, answer)),
  setAgentCredential: (agentId: string, credentialId: string, allowed: boolean, token: string, askEachTime?: boolean) =>
    j<AgentClientInfo>(`/api/clients/${encodeURIComponent(agentId)}/credentials/${encodeURIComponent(credentialId)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ allowed, askEachTime }),
    }),
  // Credential lockdown. Turning it off asks the OS to confirm a person is
  // present, so like the reveal door a refusal is a result, not a transport
  // error: the body says whether the user said no or the prompt broke.
  lockdown: () => j<LockdownStatus>('/api/lockdown'),
  setLockdown: async (
    enabled: boolean,
    token: string,
  ): Promise<(SetLockdownResponse & { ok: true }) | { ok: false; error?: string; consent?: string; detail?: string }> => {
    const res = await fetch(`${BASE}/api/lockdown`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ enabled }),
    });
    try {
      const body = (await res.json()) as SetLockdownResponse & { error?: string };
      return res.ok
        ? { ...body, ok: true }
        : { ok: false, error: body.error, consent: body.consent, detail: (body as { detail?: string }).detail };
    } catch {
      return { ok: false, error: `HTTP ${res.status}` };
    }
  },
  // Pending access requests: what an agent's refusal turns into. Reading is a
  // plain GET (a request names no secret); answering one is a grant, so it
  // carries the master token like every other vault mutation.
  credentialRequests: () => j<CredentialRequestsResponse>('/api/credential-requests'),
  // Not routed through `j`, for the same reason the reveal door is not: since
  // approving asks the OS to confirm a person is present, a refusal at that
  // prompt is a *result* rather than a transport error, and the body carries
  // whether the user said no or the machine could not ask at all.
  resolveCredentialRequest: async (
    id: string,
    approve: boolean,
    token: string,
  ): Promise<ResolveCredentialRequestResponse> => {
    const res = await fetch(`${BASE}/api/credential-requests/${encodeURIComponent(id)}/${approve ? 'approve' : 'deny'}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    try {
      return (await res.json()) as ResolveCredentialRequestResponse;
    } catch {
      return { ok: false, granted: false, consent: 'error', detail: `HTTP ${res.status}` };
    }
  },
  /**
   * The reveal door. Deliberately not routed through `j`: a refusal is a
   * *result* here, not an error, and its body carries the difference between
   * "you were denied" and "this machine cannot ask" plus the detail explaining
   * why. Throwing away the body would leave the UI unable to say which.
   */
  revealCredential: async (id: string, token: string): Promise<RevealCredentialResponse> => {
    const res = await fetch(`${BASE}/api/credentials/${encodeURIComponent(id)}/reveal`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    try {
      return (await res.json()) as RevealCredentialResponse;
    } catch {
      return { ok: false, authorized: false, reason: 'error', detail: `HTTP ${res.status}` };
    }
  },
  // The one-time OAuth app for a provider that registers none itself (GitHub).
  // The daemon answers with the exact redirect URI to register and never returns
  // a whole credential back.
  oauthApp: (id: string) => j<OAuthAppInfo>(`/api/oauth/app/${encodeURIComponent(id)}`),
  // Writing one needs the master token and a same-origin request, like the
  // shutdown and update actions: it decides which OAuth app the next sign-in
  // goes to, so a page the user happens to be visiting must not be able to set it.
  saveOAuthApp: (id: string, clientId: string, clientSecret: string | undefined, token: string) =>
    j<{ ok: boolean; configured: boolean }>(`/api/oauth/app/${encodeURIComponent(id)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ clientId, clientSecret }),
    }),
  clearOAuthApp: (id: string, token: string) =>
    j<{ ok: boolean }>(`/api/oauth/app/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    }),
  // Optional permissions of a browser sign-in (Gmail: drafts and sending). Null
  // when the server has none.
  serverPermissions: (id: string) =>
    j<ServerPermissionsInfo>(`/api/servers/${encodeURIComponent(id)}/permissions`).catch(() => null),
  // Turning one on or off asks the provider again for the new set; the reply
  // carries the browser URL to approve it at. Master token, like saving an app.
  setServerPermission: (id: string, permission: string, enabled: boolean, token: string) =>
    j<ServerPermissionsInfo & { authUrl?: string }>(`/api/servers/${encodeURIComponent(id)}/permissions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ id: permission, enabled }),
    }),
  clients: () => j<AgentClientInfo[]>('/api/clients'),
  // `target` marks the agent as a known harness from the catalog: the daemon
  // takes its name from there and then refuses to rename it.
  addClient: (req: CreateAgentRequest) =>
    j<AgentClientInfo>('/api/clients', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(req) }),
  updateClient: (id: string, patch: { name?: string; servers?: '*' | string[] }) =>
    j<AgentClientInfo>(`/api/clients/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(patch) }),
  removeClient: (id: string) => j<{ ok: boolean }>(`/api/clients/${id}`, { method: 'DELETE' }),
  // Flip one server on/off for one agent. The daemon owns the arithmetic: it
  // knows every configured server, so it can expand an "all servers" agent into
  // the explicit list it implies before removing one.
  setAgentServer: (agentId: string, serverId: string, allowed: boolean) =>
    j<AgentClientInfo>(`/api/clients/${agentId}/servers/${encodeURIComponent(serverId)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ allowed }),
    }),
  // Tool-level permissions: read-only mode, or one namespaced tool on or off.
  setAgentTools: (agentId: string, req: SetAgentToolsRequest) =>
    j<AgentClientInfo>(`/api/clients/${agentId}/tools`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(req) }),
  insights: (hours = 24) => j<InsightsResponse>(`/api/insights?hours=${hours}`),
  team: () => j<TeamInfo>('/api/team'),
  // Opening a network port takes the master token.
  setTeam: (token: string, patch: Partial<TeamSettings>) =>
    fetch(`${BASE}/api/team`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(patch),
    }).then(async (r) => {
      const body = (await r.json().catch(() => ({}))) as TeamInfo & { error?: string };
      if (!r.ok) throw new Error(body.error ?? String(r.status));
      return body;
    }),
  // Nekko Cloud bridge. Every change takes the master token.
  cloudBridge: () => j<CloudBridgeInfo>('/api/cloud-bridge'),
  setCloudBridge: (token: string, patch: Partial<Pick<CloudBridgeSettings, 'enabled' | 'remoteDefault'>>) =>
    cloudBridgeCall(token, 'PUT', '/api/cloud-bridge', patch),
  cloudBridgeSignIn: (token: string, session: { token: string; email: string }) =>
    cloudBridgeCall(token, 'POST', '/api/cloud-bridge/session', session),
  cloudBridgeSignOut: (token: string) => cloudBridgeCall(token, 'DELETE', '/api/cloud-bridge/session'),
  // Connecting an agent to a harness: which clients this machine has, the
  // commands/snippets for one agent, and the one-click install itself.
  connectTargets: () => j<ConnectTargetsInfo>('/api/connect/targets'),
  connectInfo: (id: string) => j<AgentConnectInfo>(`/api/clients/${id}/connect`),
  connect: (id: string, target: string) =>
    j<ConnectResult>(`/api/clients/${id}/connect`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ target }) }),
  // Agent instruction files: a Hypergate block in each harness's global
  // instructions. Reading is free; writing touches the user's files, so it
  // carries the master token. `id` may be `all`.
  instructions: () => j<InstructionsStatusResponse>('/api/instructions'),
  installInstructions: (id: string, token: string) =>
    j<InstructionsWriteResponse>(`/api/instructions/${encodeURIComponent(id)}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    }),
  removeInstructions: (id: string, token: string) =>
    j<InstructionsWriteResponse>(`/api/instructions/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    }),
  settings: () => j<SettingsInfo>('/api/settings'),
  updateSettings: (patch: UpdateSettingsRequest) =>
    j<SettingsInfo>('/api/settings', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(patch) }),
  // Stop the daemon. Needs the master gateway token (an agent's scoped token
  // may call tools, not take the runtime down); the daemon answers first and
  // exits after the response is flushed, so a 200 here means it's going down.
  shutdown: (token: string) =>
    j<ShutdownResponse>('/api/shutdown', { method: 'POST', headers: { Authorization: `Bearer ${token}` } }),
  // Updates. `update()` is the cached answer and never touches the network;
  // `checkUpdate()` asks the daemon to look (it caches for six hours, so calling it
  // when the manager opens costs nothing), and `force` skips that cache.
  update: () => j<UpdateInfo>('/api/update'),
  checkUpdate: (force = false) => j<UpdateInfo>(`/api/update/check${force ? '?force=1' : ''}`, { method: 'POST' }),
  // Download without installing: the daemon fetches the packages and stays up,
  // which is what makes "download only" a real choice. Both this and
  // `applyUpdate` answer immediately; `updateProgress()` is where the story is.
  downloadUpdate: (token: string) =>
    j<{ ok: boolean; version?: string; total?: number }>('/api/update/download', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    }),
  applyUpdate: (token: string) =>
    j<ApplyUpdateResponse>('/api/update/apply', { method: 'POST', headers: { Authorization: `Bearer ${token}` } }),
  updateProgress: () => j<UpdateProgress>('/api/update/progress'),
  // Read once: the daemon clears it, so the version that just came up reports
  // the update that produced it exactly one time.
  updateResult: () => j<UpdateResult>('/api/update/result'),
  // Tool update awareness: CLIs and MCP servers.
  // `toolUpdates()` is the cached answer; `checkToolUpdates()` triggers a check
  // (cached for 24h, so calling on page load costs nothing after the first time).
  toolUpdates: () => j<ToolUpdatesInfo>('/api/tool-updates'),
  checkToolUpdates: (force = false) =>
    j<ToolUpdatesInfo>(`/api/tool-updates/check${force ? '?force=1' : ''}`, { method: 'POST' }),
};

/**
 * Sign in with GitHub (the daemon drives the person's own gh). Master token
 * only; the status carries the one-time code, never the token. Errors keep the
 * daemon's message, since "gh is not installed" is the one people need to read.
 */
const ghLogin = async (method: 'GET' | 'POST' | 'DELETE', token: string): Promise<GithubLoginStatus> => {
  const res = await fetch(`${BASE}/api/github/login`, {
    method,
    headers: { 'content-type': 'application/json', Authorization: `Bearer ${token}` },
    body: method === 'POST' ? '{}' : undefined,
  });
  const body = (await res.json().catch(() => ({}))) as GithubLoginStatus & { error?: string };
  if (!res.ok) throw new Error(body.error ?? `${res.status}`);
  return body;
};

export const githubLoginApi = {
  status: (token: string) => ghLogin('GET', token),
  start: (token: string) => ghLogin('POST', token),
  cancel: (token: string) => ghLogin('DELETE', token),
};

/** A master-token call that throws the daemon's own error message. */
const masterCall = async <T>(method: string, path: string, token: string): Promise<T> => {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'content-type': 'application/json', Authorization: `Bearer ${token}` },
    body: method === 'POST' ? '{}' : undefined,
  });
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(body.error ?? `${res.status}`);
  return body;
};

/** Keys agents need that are not stored yet (new-key-desk.ts in the daemon). */
export const newKeyApi = {
  /** A refusal at the OS prompt is a result, not a transport error, so the body always comes back. */
  save: async (
    id: string,
    body: SaveNewKeyRequest,
    token: string,
  ): Promise<SaveNewKeyResponse | { ok: false; error: string; consent?: 'denied' | 'error' }> => {
    try {
      const res = await fetch(`${BASE}/api/credential-requests/new/${encodeURIComponent(id)}/save`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      });
      const out = await res.json();
      return res.ok ? out : { ok: false, error: out.error ?? 'Could not store the key.', consent: out.consent };
    } catch {
      return { ok: false, error: 'Could not reach Hypergate. Try again.' };
    }
  },
  dismiss: async (id: string, token: string): Promise<boolean> => {
    const res = await fetch(`${BASE}/api/credential-requests/new/${encodeURIComponent(id)}/dismiss`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    }).catch(() => undefined);
    // Already gone counts: there is nothing left to dismiss.
    return !!res && (res.ok || res.status === 404);
  },
};

/** Sign-ins agents asked for (login-requests.ts in the daemon). */
export const loginApi = {
  requests: () => j<LoginRequestsResponse>('/api/login-requests'),
  /** Asks the OS to confirm the grant to the agent, then starts the sign-in. */
  start: (id: string, token: string) =>
    masterCall<NpmLoginStatus & GithubLoginStatus>('POST', `/api/login-requests/${encodeURIComponent(id)}/start`, token),
  dismiss: (id: string, token: string) => masterCall<{ ok: true }>('POST', `/api/login-requests/${encodeURIComponent(id)}/dismiss`, token),
  npmStart: (token: string) => masterCall<NpmLoginStatus>('POST', '/api/npm/login', token),
  npmStatus: (token: string) => masterCall<NpmLoginStatus>('GET', '/api/npm/login', token),
  npmCancel: (token: string) => masterCall<NpmLoginStatus>('DELETE', '/api/npm/login', token),
};
