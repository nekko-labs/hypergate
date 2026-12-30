/**
 * The map: agents, through Hypergate, to apps.
 *
 * One question sorts everything Hypergate manages. Does it have an account?
 * Then it is an *app*, and an MCP server, a command and a stored key are ways
 * into it. Without an account it is a *tool* on this computer: a program (uv,
 * git) or an MCP server that signs in to nothing (Playwright, Fetch).
 *
 * Pure and browser-safe: the manager builds this from lists it already polls.
 */
import type { AgentClientInfo, CliStatus, CredentialInfo, ServerStatus, UsageEvent } from './index.js';

export type AppGroupId = 'build' | 'run' | 'data' | 'talk' | 'ai' | 'money' | 'other';

export const APP_GROUPS: { id: AppGroupId; label: string }[] = [
  { id: 'build', label: 'Build' },
  { id: 'run', label: 'Run' },
  { id: 'data', label: 'Data' },
  { id: 'talk', label: 'Write and talk' },
  { id: 'ai', label: 'AI and search' },
  { id: 'money', label: 'Money' },
  { id: 'other', label: 'Everything else' },
];

export interface KnownApp {
  id: string;
  name: string;
  group: AppGroupId;
  /** Catalog server ids that lead here; defaults to the app's own id. */
  servers?: string[];
  /** Hosts whose MCP endpoint is this app, for servers added by hand. */
  hosts?: string[];
  /** Credential guide services; defaults to the app's own id. */
  services?: string[];
  /** Commands (`CliTool.id`) that act on this account. */
  clis?: string[];
}

export const KNOWN_APPS: KnownApp[] = [
  { id: 'github', name: 'GitHub', group: 'build', hosts: ['githubcopilot.com', 'github.com'], clis: ['gh'] },
  { id: 'gitlab', name: 'GitLab', group: 'build', hosts: ['gitlab.com'] },
  { id: 'npm', name: 'npm', group: 'build', clis: ['npm'] },
  { id: 'linear', name: 'Linear', group: 'build', hosts: ['linear.app'] },
  { id: 'figma', name: 'Figma', group: 'build', servers: ['figma', 'figma-devmode'], hosts: ['figma.com'] },
  { id: 'atlassian', name: 'Jira and Confluence', group: 'build', hosts: ['atlassian.com'] },
  { id: 'dockerhub', name: 'Docker Hub', group: 'build', services: ['docker'] },
  { id: 'circleci', name: 'CircleCI', group: 'build' },
  { id: 'expo', name: 'Expo', group: 'build' },
  { id: 'snyk', name: 'Snyk', group: 'build' },
  { id: 'context7', name: 'Context7', group: 'build', hosts: ['context7.com'] },
  { id: 'floop', name: 'Floop', group: 'build' },
  { id: 'fly', name: 'Fly.io', group: 'run', clis: ['flyctl'] },
  { id: 'vercel', name: 'Vercel', group: 'run', hosts: ['vercel.com'], clis: ['vercel'] },
  { id: 'cloudflare', name: 'Cloudflare', group: 'run', clis: ['wrangler'] },
  { id: 'netlify', name: 'Netlify', group: 'run', hosts: ['netlify.com'] },
  { id: 'railway', name: 'Railway', group: 'run' },
  { id: 'render', name: 'Render', group: 'run', hosts: ['render.com'] },
  { id: 'digitalocean', name: 'DigitalOcean', group: 'run' },
  { id: 'aws', name: 'AWS', group: 'run', clis: ['aws'] },
  { id: 'azure', name: 'Azure', group: 'run', clis: ['az'] },
  { id: 'gcp', name: 'Google Cloud', group: 'run', servers: ['gcp-toolbox'], clis: ['gcloud'] },
  { id: 'terraform', name: 'Terraform', group: 'run' },
  { id: 'pulumi', name: 'Pulumi', group: 'run' },
  { id: 'sentry', name: 'Sentry', group: 'run', hosts: ['sentry.dev', 'sentry.io'] },
  { id: 'datadog', name: 'Datadog', group: 'run' },
  { id: 'honeycomb', name: 'Honeycomb', group: 'run' },
  { id: 'supabase', name: 'Supabase', group: 'data', hosts: ['supabase.com'], clis: ['supabase'] },
  { id: 'postgres', name: 'Postgres', group: 'data' },
  { id: 'neon', name: 'Neon', group: 'data', hosts: ['neon.tech'] },
  { id: 'planetscale', name: 'PlanetScale', group: 'data' },
  { id: 'upstash', name: 'Upstash', group: 'data' },
  { id: 'turso', name: 'Turso', group: 'data' },
  { id: 'posthog', name: 'PostHog', group: 'data', hosts: ['posthog.com'] },
  { id: 'algolia', name: 'Algolia', group: 'data' },
  { id: 'sanity', name: 'Sanity', group: 'data' },
  { id: 'gmail', name: 'Gmail', group: 'talk', hosts: ['gmailmcp.googleapis.com'] },
  { id: 'slack', name: 'Slack', group: 'talk', hosts: ['slack.com'] },
  { id: 'discord', name: 'Discord', group: 'talk' },
  { id: 'notion', name: 'Notion', group: 'talk', hosts: ['notion.com', 'notion.so'] },
  { id: 'resend', name: 'Resend', group: 'talk' },
  { id: 'sendgrid', name: 'SendGrid', group: 'talk' },
  { id: 'twilio', name: 'Twilio', group: 'talk' },
  { id: 'meta-ads', name: 'Meta Ads', group: 'talk' },
  { id: 'anthropic', name: 'Anthropic', group: 'ai', clis: ['claude'] },
  { id: 'openai', name: 'OpenAI', group: 'ai' },
  { id: 'gemini', name: 'Gemini', group: 'ai' },
  { id: 'groq', name: 'Groq', group: 'ai' },
  { id: 'mistral', name: 'Mistral', group: 'ai' },
  { id: 'cohere', name: 'Cohere', group: 'ai' },
  { id: 'huggingface', name: 'Hugging Face', group: 'ai', hosts: ['huggingface.co'] },
  { id: 'replicate', name: 'Replicate', group: 'ai' },
  { id: 'openrouter', name: 'OpenRouter', group: 'ai' },
  { id: 'deepseek', name: 'DeepSeek', group: 'ai' },
  { id: 'xai', name: 'xAI', group: 'ai' },
  { id: 'together', name: 'Together AI', group: 'ai' },
  { id: 'elevenlabs', name: 'ElevenLabs', group: 'ai' },
  { id: 'higgsfield', name: 'Higgsfield', group: 'ai' },
  { id: 'brave-search', name: 'Brave Search', group: 'ai' },
  { id: 'tavily', name: 'Tavily', group: 'ai' },
  { id: 'firecrawl', name: 'Firecrawl', group: 'ai' },
  { id: 'exa', name: 'Exa', group: 'ai' },
  { id: 'stripe', name: 'Stripe', group: 'money', hosts: ['stripe.com'] },
  { id: 'freee', name: 'freee', group: 'money', servers: ['freee', 'freee-sign'], hosts: ['freee.co.jp'] },
];

/** Launchers that come with something else: what has to be installed is the something else. */
const COMES_WITH: Record<string, string> = { npx: 'node', npm: 'node', uvx: 'uv', bunx: 'bun', python3: 'python', py: 'python' };

/** How recently a call has to have happened to count as working now. */
export const WORKING_NOW_MS = 90_000;

export interface AppNeed {
  /** `CliTool.id` of the program, or the bare command when no catalog row covers it. */
  toolId: string;
  name: string;
  /** Known to be absent, and the thing that needs it is not running. */
  missing: boolean;
}

export type AppWay =
  | { kind: 'mcp'; serverId: string; name: string; hosted: boolean; state: ServerStatus['state']; need?: AppNeed }
  | { kind: 'command'; cliId: string; command: string; found: boolean; version?: string; updateAvailable: boolean }
  | { kind: 'key'; credentialId: string; name: string; envVar?: string };

export type AppProblem = 'missing-tool' | 'sign-in' | 'error';

export interface MapApp {
  id: string;
  name: string;
  group: AppGroupId;
  ways: AppWay[];
  serverIds: string[];
  credentialIds: string[];
  /** One short line: "Signed in", "Key saved", "Needs uv". */
  status: string;
  /** Set when something stops the app working. */
  problem?: AppProblem;
  /** Whether anything about it is running; a stopped app is drawn quiet. */
  off: boolean;
  /** The account it is signed in as, when the provider says. */
  account?: string;
  needs: AppNeed[];
}

export interface MapTool {
  /** `cli:<id>` or `server:<id>`, so a program and a server may share a name. */
  id: string;
  kind: 'program' | 'server';
  /** The CLI id or server id behind it. */
  ref: string;
  /** What it is called on a pill: the command, or the server's id. */
  label: string;
  name: string;
  description: string;
  found: boolean;
  version?: string;
  updateAvailable: boolean;
  /** The app whose command this is, when it is one. */
  appId?: string;
  neededByApps: string[];
  neededByTools: string[];
  problem?: string;
}

export type MapPlaceId = 'computer' | 'cloud' | 'team';

export interface MapAgent {
  id: string;
  name: string;
  target?: string;
  place: MapPlaceId;
  appIds: string[];
  /** The app or tool server it has just been using. */
  usingApp?: string;
  usingTool?: string;
  lastUsed?: string;
}

export interface AppMap {
  apps: MapApp[];
  tools: MapTool[];
  agents: MapAgent[];
  places: { id: MapPlaceId; name: string; agentIds: string[] }[];
}

export interface AppMapInput {
  servers: ServerStatus[];
  agents: AgentClientInfo[];
  credentials: CredentialInfo[];
  /** Null while detection is still running: then nothing is called missing. */
  clis: CliStatus[] | null;
  recent?: UsageEvent[];
  now?: number;
}

const hostOf = (url: string | undefined): string => {
  try { return url ? new URL(url).hostname : ''; } catch { return ''; }
};
const onHost = (host: string, domain: string): boolean => host === domain || host.endsWith(`.${domain}`);

/** The known app a server leads to, by catalog id first and then by who hosts it. */
export function knownAppForServer(s: Pick<ServerStatus, 'id' | 'url'>): KnownApp | undefined {
  const byId = KNOWN_APPS.find((a) => (a.servers ?? [a.id]).includes(s.id));
  if (byId) return byId;
  const host = hostOf(s.url);
  return host ? KNOWN_APPS.find((a) => a.hosts?.some((h) => onHost(host, h))) : undefined;
}

const knownAppForService = (service: string | undefined): KnownApp | undefined =>
  service ? KNOWN_APPS.find((a) => (a.services ?? [a.id]).includes(service)) : undefined;

export const knownAppForCli = (cliId: string): KnownApp | undefined => KNOWN_APPS.find((a) => a.clis?.includes(cliId));

/**
 * The account rule. A documentation server on a known company's host still has
 * no account, so a hosted server counts only when it signs in or is known by id.
 */
export function serverHasAccount(s: ServerStatus, credentials: CredentialInfo[]): boolean {
  if (s.signedIn || s.auth === 'oauth' || s.auth === 'token') return true;
  if (credentials.some((c) => c.usedBy.servers.includes(s.id))) return true;
  return KNOWN_APPS.some((a) => (a.servers ?? [a.id]).includes(s.id));
}

const may = (allowed: '*' | string[] | undefined, id: string): boolean => allowed === '*' || !!allowed?.includes(id);

interface Draft { id: string; name: string; known?: KnownApp; servers: ServerStatus[]; credentials: CredentialInfo[] }

export function buildAppMap(input: AppMapInput): AppMap {
  const { servers, agents, credentials, clis, recent = [], now = Date.now() } = input;

  const drafts = new Map<string, Draft>();
  const draft = (id: string, name: string, known?: KnownApp): Draft => {
    let d = drafts.get(id);
    if (!d) drafts.set(id, (d = { id, name, known, servers: [], credentials: [] }));
    return d;
  };
  const appOfServer = new Map<string, string>();
  const toolServers: ServerStatus[] = [];
  for (const s of servers) {
    if (!serverHasAccount(s, credentials)) { toolServers.push(s); continue; }
    const known = knownAppForServer(s);
    const d = known ? draft(known.id, known.name, known) : draft(`server:${s.id}`, s.name);
    d.servers.push(s);
    appOfServer.set(s.id, d.id);
  }
  for (const c of credentials) {
    const viaServer = [c.signin?.serverId, ...c.usedBy.servers].map((id) => id && appOfServer.get(id)).find(Boolean);
    const known = knownAppForService(c.service);
    const d = known ? draft(known.id, known.name, known)
      : viaServer ? drafts.get(viaServer)!
        : draft(`key:${c.service ?? c.id}`, c.name);
    d.credentials.push(c);
  }

  const cliById = new Map((clis ?? []).map((c) => [c.id, c]));
  const needOf = (s: ServerStatus): AppNeed | undefined => {
    if (!s.program) return undefined;
    const toolId = COMES_WITH[s.program] ?? s.program;
    const cli = cliById.get(toolId) ?? (clis ?? []).find((c) => c.command === toolId);
    return {
      toolId: cli?.id ?? toolId,
      name: cli?.command ?? toolId,
      missing: !!cli && !cli.found && s.state !== 'ready' && s.state !== 'starting',
    };
  };

  const apps: MapApp[] = [...drafts.values()].map((d) => {
    const ways: AppWay[] = d.servers.map((s) => ({
      kind: 'mcp', serverId: s.id, name: s.name, hosted: s.runtime === 'remote', state: s.state, need: needOf(s),
    }));
    const commands = (d.known?.clis ?? []).map((id) => cliById.get(id)).filter((c): c is CliStatus => !!c?.found);
    for (const c of commands) {
      ways.push({ kind: 'command', cliId: c.id, command: c.command, found: c.found, version: c.version, updateAvailable: !!c.updateAvailable });
    }
    const keys = d.credentials.filter((c) => !c.signin);
    // A key nothing else here would use is a way in of its own.
    if (!commands.length) {
      for (const c of keys) if (!c.usedBy.servers.length) ways.push({ kind: 'key', credentialId: c.id, name: c.name, envVar: c.envVar });
    }
    const needs: AppNeed[] = [];
    for (const w of ways) if (w.kind === 'mcp' && w.need && !needs.some((n) => n.toolId === w.need!.toolId)) needs.push(w.need);

    const missing = needs.find((n) => n.missing);
    const signIn = d.servers.find((s) => s.state === 'authorizing');
    const expired = keys.length > 0 && keys.every((c) => c.expiresAt && Date.parse(c.expiresAt) <= now);
    const errored = d.servers.find((s) => s.state === 'errored');
    const problem: AppProblem | undefined = missing ? 'missing-tool' : signIn || expired ? 'sign-in' : errored ? 'error' : undefined;
    const signedIn = d.servers.some((s) => s.signedIn) || d.credentials.some((c) => c.signin);
    const off = !problem && d.servers.length > 0 && !keys.length && d.servers.every((s) => s.state === 'stopped');
    const status = missing ? `Needs ${missing.name}`
      : signIn?.auth === 'token' ? 'Add its key'
        : signIn || expired ? 'Sign in again'
          : errored ? 'Not working'
            : off ? 'Off'
              : d.servers.length && d.servers.every((s) => s.state === 'starting') ? 'Starting'
                : signedIn ? 'Signed in'
                  : keys.length ? 'Key saved'
                    : d.servers.some((s) => s.auth === 'token' || s.auth === 'oauth') ? 'Signed in' : 'Uses your own sign-in';
    const account = d.servers.find((s) => s.account)?.account;
    return {
      id: d.id, name: d.name, group: d.known?.group ?? 'other', ways, needs, status, problem, off,
      serverIds: d.servers.map((s) => s.id), credentialIds: d.credentials.map((c) => c.id),
      account: account?.label,
    };
  });
  const order = APP_GROUPS.map((g) => g.id);
  apps.sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group) || a.name.localeCompare(b.name));

  const toolNeeds = new Map(toolServers.map((s) => [s.id, needOf(s)]));
  const programs: MapTool[] = (clis ?? [])
    // A launcher is not a second thing to look after, and an agent's own command is the agent.
    .filter((c) => !(COMES_WITH[c.id] && !knownAppForCli(c.id)) && !(c.category === 'mcp' && !knownAppForCli(c.id)))
    .map((c): MapTool => {
      const neededByApps = apps.filter((a) => a.needs.some((n) => n.toolId === c.id)).map((a) => a.id);
      const neededByTools = toolServers.filter((s) => toolNeeds.get(s.id)?.toolId === c.id).map((s) => `server:${s.id}`);
      const missing = apps.some((a) => a.needs.some((n) => n.toolId === c.id && n.missing))
        || toolServers.some((s) => { const n = toolNeeds.get(s.id); return n?.toolId === c.id && n.missing; });
      return {
        id: `cli:${c.id}`, kind: 'program', ref: c.id, label: c.command, name: c.name, description: c.description,
        found: c.found, version: c.version, updateAvailable: !!c.updateAvailable,
        appId: knownAppForCli(c.id)?.id, neededByApps, neededByTools,
        problem: missing ? 'Missing' : undefined,
      };
    })
    .filter((t) => t.found || t.problem);
  const serverTools: MapTool[] = toolServers.map((s) => {
    const n = toolNeeds.get(s.id);
    return {
      id: `server:${s.id}`, kind: 'server', ref: s.id, label: s.id, name: s.name,
      description: s.runtime === 'remote' ? 'A hosted MCP server that needs no account' : 'An MCP server that needs no account',
      found: true, version: undefined, updateAvailable: !!s.updateAvailable, neededByApps: [], neededByTools: [],
      problem: n?.missing ? `Needs ${n.name}` : s.state === 'errored' ? 'Not working' : undefined,
    };
  });
  const weight = (t: MapTool): number => (t.problem ? 0 : t.neededByApps.length + t.neededByTools.length ? 1 : t.kind === 'server' ? 2 : 3);
  const tools = [...programs, ...serverTools].sort((a, b) => weight(a) - weight(b));

  const mapped: MapAgent[] = agents.map((a) => {
    const appIds = apps
      .filter((x) => x.serverIds.some((id) => may(a.servers, id)) || x.credentialIds.some((id) => may(a.credentials, id)))
      .map((x) => x.id);
    const last = recent.find((e) => e.client === a.name && !e.blocked && now - Date.parse(e.at) < WORKING_NOW_MS);
    return {
      id: a.id, name: a.name, target: a.target,
      place: a.kind === 'person' ? 'team' : a.kind === 'remote' ? 'cloud' : 'computer',
      appIds, lastUsed: a.lastUsed,
      usingApp: last && appOfServer.get(last.serverId),
      usingTool: last && toolServers.some((s) => s.id === last.serverId) ? `server:${last.serverId}` : undefined,
    };
  });
  const PLACES: { id: MapPlaceId; name: string }[] = [
    { id: 'computer', name: 'This computer' }, { id: 'cloud', name: 'Through Nekko Cloud' }, { id: 'team', name: 'Team' },
  ];
  const places = PLACES
    .map((p) => ({ ...p, agentIds: mapped.filter((a) => a.place === p.id).map((a) => a.id) }))
    .filter((p) => p.id === 'computer' || p.agentIds.length > 0);
  return { apps, tools, agents: mapped, places };
}

/** "MCP and gh": the ways into an app, in as few words as they take. */
export function waysText(app: Pick<MapApp, 'ways'>): string {
  const words = [...new Set(app.ways.map((w) => (w.kind === 'mcp' ? 'MCP' : w.kind === 'command' ? w.command : 'Key')))];
  return words.length < 3 ? words.join(' and ') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

export interface AddMatch { kind: 'server' | 'cli'; id: string }

/**
 * One order for the one Add search: what was typed comes first whichever list
 * it lives in, so "uv" finds the tool and "github" finds the app.
 */
export function rankAddResults(
  query: string,
  servers: { id: string; name: string }[],
  clis: { id: string; name: string; command: string }[],
): AddMatch[] {
  const q = query.trim().toLowerCase();
  const score = (names: string[]): number => {
    const n = names.map((x) => x.toLowerCase());
    return n.includes(q) ? 0 : n.some((x) => x.startsWith(q)) ? 1 : n.some((x) => x.includes(q)) ? 2 : 3;
  };
  return [
    ...servers.map((s, i) => ({ kind: 'server' as const, id: s.id, s: score([s.id, s.name]), i })),
    ...clis.map((c, i) => ({ kind: 'cli' as const, id: c.id, s: score([c.command, c.name, c.id]), i })),
  ]
    .sort((a, b) => a.s - b.s || (a.kind === b.kind ? a.i - b.i : a.s < 3 ? (a.kind === 'server' ? -1 : 1) : a.i - b.i))
    .map(({ kind, id }) => ({ kind, id }));
}
