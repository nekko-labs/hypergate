// Smoke test for the v0.4 features: analytics persistence, tool details,
// per-agent (per-server) permissions, and registry search.
// Boots the daemon on a scratch port/data-dir, exercises each, then restarts
// the daemon (same data-dir) to prove analytics survive a restart.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { shutdown, removeDir } from './smoke-lib.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 7878;
const BASE = `http://localhost:${PORT}`;
const DIR = mkdtempSync(join(tmpdir(), 'hypergate-feat-'));
const ECHO = join(ROOT, 'packages/core/src/fixtures/echo-server.mjs');

const ok = (m) => console.log(`✓ ${m}`);
let daemon;
const fail = (m) => {
  console.error(`✗ ${m}`);
  if (daemon) daemon.kill();
  removeDir(DIR);
  process.exit(1);
};

const boot = async () => {
  const d = spawn(process.execPath, ['--experimental-strip-types', join(ROOT, 'apps/daemon/src/index.ts')], {
    // HYPERGATE_NO_KEYCHAIN: a smoke daemon has no business writing scratch
    // secrets into the developer's real OS keychain; the file fallback keeps
    // everything inside the temp data dir it is about to delete.
    // HYPERGATE_NO_AUTHORIZE, for the same reason as NO_KEYCHAIN: on a dev Mac
    // the daemon finds the built shell binary and would raise a real Touch ID
    // prompt, then wait two minutes for an answer nobody is there to give.
    env: {
      ...process.env,
      HYPERGATE_DIR: DIR,
      PORT: String(PORT),
      HYPERGATE_NO_KEYCHAIN: '1',
      HYPERGATE_NO_AUTHORIZE: '1',
      // An agent asking for a missing key brings the app forward. Not from here.
      HYPERGATE_NO_RAISE: '1',
      HYPERGATE_NO_NOTIFY: '1',
      // The catalog answers from the bundled snapshot: no pull from vaizer.app.
      HYPERGATE_NO_REMOTE_CATALOG: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  d.stderr.on('data', (x) => process.stderr.write(x));
  let up = false;
  for (let i = 0; i < 60 && !up; i++) {
    up = await fetch(`${BASE}/health`).then((r) => r.ok).catch(() => false);
    if (!up) await new Promise((r) => setTimeout(r, 200));
  }
  if (!up) fail('daemon did not come up');
  return d;
};

const gwToken = async () => (await (await fetch(`${BASE}/api/gateway`)).json()).token;

// Hand-rolled MCP-over-fetch with a chosen bearer token.
let rpcId = 0;
const mcp = async (token, method, params, notify = false) => {
  const body = { jsonrpc: '2.0', method, params };
  if (!notify) body.id = ++rpcId;
  const res = await fetch(`${BASE}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  if (notify) return res;
  return { status: res.status, body: res.status === 200 ? await res.json() : await res.text() };
};
const session = async (token, name) => {
  await mcp(token, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name, version: '0' } });
  await mcp(token, 'notifications/initialized', undefined, true);
};

daemon = await boot();
ok('daemon up');
const master = await gwToken();

// Add the echo server.
const added = await (await fetch(`${BASE}/api/servers`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ id: 'echo', name: 'Echo', runtime: 'process', command: process.execPath, args: [ECHO], enabled: true }),
})).json();
if (added.state !== 'ready') fail(`echo not ready: ${JSON.stringify(added)}`);
ok('echo server added and ready');

// ── tool details ──────────────────────────────────────────────────────────
const servers = await (await fetch(`${BASE}/api/servers`)).json();
const echo = servers.find((s) => s.id === 'echo');
const echoTool = echo?.toolDetails?.find((t) => t.name === 'echo');
if (!echoTool || !echoTool.inputSchema) fail(`echo toolDetails missing schema: ${JSON.stringify(echo?.toolDetails)}`);
ok('server status exposes toolDetails with an input schema');

// ── analytics via the master token ──────────────────────────────────────────
await session(master, 'master-client');
const mc = await mcp(master, 'tools/call', { name: 'echo__echo', arguments: { text: 'nyaa' } });
if (mc.body?.result?.content?.[0]?.text !== 'nyaa') fail(`master call failed: ${JSON.stringify(mc.body)}`);
let analytics = await (await fetch(`${BASE}/api/analytics`)).json();
if (!(analytics.totalCalls >= 1)) fail(`no calls recorded: ${JSON.stringify(analytics.totals)}`);
ok(`analytics recorded a call (totalCalls=${analytics.totalCalls})`);

// ── durable usage history (SQLite store) ────────────────────────────────────
// The itemised feed behind "management of MCP usage". Unlike the old in-memory
// ring this is durable and filterable, so assert both the row and the filters.
const usage = await (await fetch(`${BASE}/api/usage/events?limit=50`)).json();
if (!Array.isArray(usage) || usage.length < 1) fail(`no durable usage events: ${JSON.stringify(usage)}`);
const echoCall = usage.find((e) => e.serverId === 'echo' && e.tool === 'echo');
if (!echoCall) fail(`durable feed missing the echo call: ${JSON.stringify(usage.slice(0, 3))}`);
for (const field of ['at', 'client', 'ms', 'bytesIn', 'bytesOut']) {
  if (echoCall[field] === undefined) fail(`durable usage event missing ${field}`);
}
if (echoCall.ok !== true) fail(`durable usage event should have ok=true: ${JSON.stringify(echoCall)}`);
ok(`durable usage history recorded the call (${usage.length} event(s), client="${echoCall.client}")`);

const filtered = await (await fetch(`${BASE}/api/usage/events?server=echo&limit=50`)).json();
const wrongServer = await (await fetch(`${BASE}/api/usage/events?server=nope&limit=50`)).json();
if (filtered.length < 1) fail('server filter dropped matching events');
if (wrongServer.length !== 0) fail(`server filter matched an unknown server: ${wrongServer.length}`);
ok('durable usage history filters by server');

if (!Array.isArray(analytics.series) || analytics.series.length !== 24) fail('analytics series is not 24 hourly buckets');
if (analytics.series.at(-1).calls < 1) fail('current hour bucket did not count the call');
ok('hourly series bucketed in SQL (current hour has the call)');

// Logs now come from the store, with timestamps, and survive a restart.
const logs = await (await fetch(`${BASE}/api/servers/echo/logs`)).json();
if (!Array.isArray(logs.logs)) fail(`logs endpoint shape changed: ${JSON.stringify(logs).slice(0, 120)}`);
ok(`logs endpoint returned ${logs.logs.length} line(s)${logs.entries ? ' (durable, timestamped)' : ' (in-memory fallback)'}`);

// Google sign-in needs an OAuth client this build may not carry: say so plainly.
const gmailApp = await (await fetch(`${BASE}/api/oauth/app/gmail`)).json();
if (gmailApp.configured !== false || !String(gmailApp.notConfigured).includes("Google sign-in isn't set up in this build") || !gmailApp.requirement?.registerUrl)
  fail(`Gmail without a client should say Google sign-in isn't set up in this build and offer the one-time setup: ${JSON.stringify(gmailApp)}`);
ok("Gmail without an OAuth client says \"Google sign-in isn't set up in this build\" and keeps the one-time setup");

// ── per-agent permissions ───────────────────────────────────────────────────
const blocked = await (await fetch(`${BASE}/api/clients`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ name: 'blocked-agent', servers: ['nonexistent'] }),
})).json();
if (!blocked.token) fail('agent creation returned no token');
await session(blocked.token, 'blocked-agent');
const blockedList = await mcp(blocked.token, 'tools/list', {});
if ((blockedList.body?.result?.tools ?? []).some((t) => t.name === 'echo__echo')) fail('scoped-out agent should not see echo');
ok('agent scoped away from echo does not see echo__echo');
const blockedCall = await mcp(blocked.token, 'tools/call', { name: 'echo__echo', arguments: { text: 'x' } });
const blockedErr = blockedCall.body?.error || blockedCall.body?.result?.isError;
if (!blockedErr) fail(`scoped-out agent call should be refused: ${JSON.stringify(blockedCall.body)}`);
ok('agent scoped away from echo is refused on tools/call');

const allowed = await (await fetch(`${BASE}/api/clients`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ name: 'echo-agent', servers: ['echo'] }),
})).json();
await session(allowed.token, 'echo-agent');
const allowedList = await mcp(allowed.token, 'tools/list', {});
if (!(allowedList.body?.result?.tools ?? []).some((t) => t.name === 'echo__echo')) fail('echo-scoped agent should see echo');
const allowedCall = await mcp(allowed.token, 'tools/call', { name: 'echo__echo', arguments: { text: 'meow' } });
if (allowedCall.body?.result?.content?.[0]?.text !== 'meow') fail(`echo-scoped agent call failed: ${JSON.stringify(allowedCall.body)}`);
ok('agent scoped to echo can list + call echo__echo');

const findActions = async (token, live) => {
  const reply = await mcp(token, 'tools/call', { name: 'hypergate__connectors_search', arguments: { query: 'echo', live } });
  const result = JSON.parse(reply.body?.result?.content?.[0]?.text ?? 'null');
  if (!result || !Array.isArray(result.results)) fail('connector search did not return a page');
  return result.visibleActions;
};
if ((await findActions(blocked.token, true)).length) fail('connector search disclosed a denied server');
if ((await findActions(allowed.token, false)) !== undefined) fail('offline search included live tool names');
if (!(await findActions(allowed.token, true)).includes('echo__echo')) fail('permitted custom tool not found');
const changeEcho = async (enabled) => {
  const r = await fetch(`${BASE}/api/clients/${allowed.id}/tools`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tool: 'echo__echo', allowed: enabled }),
  });
  if (!r.ok) fail(`could not update tool policy: ${r.status}`);
};
await changeEcho(false);
if ((await findActions(allowed.token, true)).includes('echo__echo')) fail('connector search revealed a blocked tool');
await changeEcho(true);
ok('private connector discovery follows both server and tool permissions');

analytics = await (await fetch(`${BASE}/api/analytics`)).json();
if (!analytics.clients.some((c) => c.client === 'echo-agent')) fail(`analytics did not attribute the call to echo-agent: ${JSON.stringify(analytics.clients.map((c) => c.client))}`);
ok('analytics attributes calls to the named agent');

const rotated = await fetch(`${BASE}/api/clients/${allowed.id}/token`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
});
const rotatedAgent = await rotated.json();
if (rotated.status !== 200 || !rotatedAgent.token || rotatedAgent.token === allowed.token)
  fail(`agent token rotation failed: ${JSON.stringify(rotatedAgent)}`);
if (rotatedAgent.name !== allowed.name || JSON.stringify(rotatedAgent.servers) !== JSON.stringify(allowed.servers))
  fail(`agent token rotation changed scope or name: ${JSON.stringify(rotatedAgent)}`);
allowed.token = rotatedAgent.token;
ok('agent token rotation mints a new credential without changing scope');

// ── enable/disable one server for one agent (the per-agent toggle) ──────────
// The UI's switch is this endpoint, and what it changes must be visible through
// the gateway immediately, which is the whole point of the permission.
const setPerm = async (agentId, serverId, allowedFlag) => {
  const res = await fetch(`${BASE}/api/clients/${agentId}/servers/${encodeURIComponent(serverId)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ allowed: allowedFlag }),
  });
  return { status: res.status, body: res.status === 200 ? await res.json() : await res.text() };
};

const off = await setPerm(allowed.id, 'echo', false);
if (off.status !== 200 || (off.body.servers ?? []).includes('echo')) fail(`disabling echo for the agent failed: ${JSON.stringify(off)}`);
const offList = await mcp(allowed.token, 'tools/list', {});
if ((offList.body?.result?.tools ?? []).some((t) => t.name === 'echo__echo')) fail('a server disabled for an agent must vanish from its tools/list');
const offCall = await mcp(allowed.token, 'tools/call', { name: 'echo__echo', arguments: { text: 'x' } });
if (!(offCall.body?.error || offCall.body?.result?.isError)) fail(`a disabled server must refuse tools/call: ${JSON.stringify(offCall.body)}`);
ok('disabling a server for an agent takes effect on the live gateway');

const on = await setPerm(allowed.id, 'echo', true);
if (on.status !== 200 || !(on.body.servers ?? []).includes('echo')) fail(`re-enabling echo failed: ${JSON.stringify(on)}`);
const onCall = await mcp(allowed.token, 'tools/call', { name: 'echo__echo', arguments: { text: 'back' } });
if (onCall.body?.result?.content?.[0]?.text !== 'back') fail(`re-enabled server should answer: ${JSON.stringify(onCall.body)}`);
ok('re-enabling it restores the tool immediately');

// An "all servers" agent has no way to say "all but this one", so turning one
// off must materialise the wildcard into the explicit list it stood for.
const wild = await (await fetch(`${BASE}/api/clients`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ name: 'wildcard-agent', servers: '*' }),
})).json();
const pinned = await setPerm(wild.id, 'echo', false);
if (pinned.body.servers === '*' || (pinned.body.servers ?? []).includes('echo'))
  fail(`wildcard agent was not pinned to an explicit list: ${JSON.stringify(pinned.body.servers)}`);
await session(wild.token, 'wildcard-agent');
const wildList = await mcp(wild.token, 'tools/list', {});
if ((wildList.body?.result?.tools ?? []).some((t) => t.name === 'echo__echo')) fail('pinned wildcard agent should not see echo');
ok('disabling a server on an "all servers" agent pins it to the rest');

const bogus = await setPerm(allowed.id, 'no-such-server', true);
if (bogus.status !== 404) fail(`granting access to an unknown server should 404, got ${bogus.status}`);
const revokeBogus = await setPerm(allowed.id, 'no-such-server', false);
if (revokeBogus.status !== 200) fail(`revoking an unknown server should still work, got ${revokeBogus.status}`);
ok('granting an unknown server 404s; revoking one is always allowed');

// ── registry search (network; soft-asserted so it passes offline) ───────────
try {
  const results = await (await fetch(`${BASE}/api/registry/search?q=github`)).json();
  if (!Array.isArray(results)) fail('registry search did not return an array');
  ok(`registry search returned ${results.length} result(s)${results.length ? ` (e.g. ${results[0].name})` : ' — offline or empty'}`);
} catch (e) {
  ok(`registry search endpoint reachable (network result skipped: ${e instanceof Error ? e.message : e})`);
}

// ── trust advice on the catalog ─────────────────────────────────────────────
// Every row the UI can show has to carry a verdict, because the chip and the
// sentence under it are both derived from it: a row with no advice renders as an
// unlabelled result, which is the state this feature exists to remove.
const catalogEntries = await (await fetch(`${BASE}/api/registry`)).json();
const unjudged = catalogEntries.filter((e) => !e.advice?.kind || !e.advice?.message);
if (unjudged.length) fail(`${unjudged.length} curated entr(ies) carry no advice, e.g. ${unjudged[0].id}`);
const playwrightServer = catalogEntries.find((e) => e.id === 'playwright');
if (playwrightServer?.advice?.prefer?.kind !== 'cli')
  fail(`the Playwright server should point at the CLI, got ${JSON.stringify(playwrightServer?.advice?.prefer)}`);
ok(`every curated server carries a verdict (${catalogEntries.length} entries, Playwright names its CLI)`);

// ── the CLI catalog (local; the lookup itself is network and lives above) ────
const cliCatalog = await (await fetch(`${BASE}/api/clis/catalog`)).json();
const playwrightCli = cliCatalog.find((c) => c.id === 'playwright-cli');
if (!playwrightCli) fail('the CLI catalog is missing the official Playwright CLI');
if (playwrightCli.advice?.kind !== 'recommended') fail(`Playwright CLI should be recommended, got ${playwrightCli.advice?.kind}`);
if (!(playwrightCli.installs ?? []).some((i) => i.command.includes('@playwright/cli')))
  fail('the Playwright CLI row has no install command');
if (typeof playwrightCli.installed !== 'boolean') fail('a curated CLI row must answer whether it is installed');
const emptySearch = await (await fetch(`${BASE}/api/clis/search?q=`)).json();
if (!Array.isArray(emptySearch) || emptySearch.length !== 0) fail('an empty CLI query must not search anything');
ok(`CLI catalog serves ${cliCatalog.length} tools with verdicts and install routes; an empty query stays local`);

// ── CLI lifecycle: managers, enriched routes, jobs guards, agent requests ────
const cliManagers = await (await fetch(`${BASE}/api/clis/managers`)).json();
const npmManager = cliManagers.find((m) => m.id === 'npm');
if (!npmManager || typeof npmManager.found !== 'boolean') fail(`managers must include npm with a found flag: ${JSON.stringify(cliManagers)}`);
if (cliManagers.some((m) => m.id === 'winget') && process.platform !== 'win32') fail('winget offered off Windows');
const pwNpm = (playwrightCli.installs ?? []).find((i) => i.manager === 'npm');
if (pwNpm?.uninstall !== 'npm uninstall -g @playwright/cli') fail(`the npm route must carry its uninstall: ${JSON.stringify(playwrightCli.installs)}`);
if (!(playwrightCli.installs ?? []).some((i) => i.manager === 'pnpm' && i.command.startsWith('pnpm add -g')))
  fail('an npm route should be extended to a pnpm equivalent');
ok(`CLI managers detected (${cliManagers.filter((m) => m.found).length}/${cliManagers.length} present) and routes carry lifecycle commands`);

// Jobs: the guards, without installing anything real on this machine.
const noTokenJob = await fetch(`${BASE}/api/clis/jobs`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', origin: BASE },
  body: JSON.stringify({ action: 'install', cliId: 'playwright-cli' }),
});
if (noTokenJob.status !== 401) fail(`starting a job without the master token must 401, got ${noTokenJob.status}`);
const master0 = await gwToken();
const badAction = await fetch(`${BASE}/api/clis/jobs`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', origin: BASE, authorization: `Bearer ${master0}` },
  body: JSON.stringify({ action: 'format-disk', cliId: 'playwright-cli' }),
});
if (badAction.status !== 400) fail(`an unknown action must 400, got ${badAction.status}`);
const unknownTool = await fetch(`${BASE}/api/clis/jobs`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', origin: BASE, authorization: `Bearer ${master0}` },
  body: JSON.stringify({ action: 'install', cliId: 'no-such-tool' }),
});
if (unknownTool.status !== 404) fail(`an unknown tool must 404, got ${unknownTool.status}`);
const evilPackage = await fetch(`${BASE}/api/clis/jobs`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', origin: BASE, authorization: `Bearer ${master0}` },
  body: JSON.stringify({ action: 'install', channel: 'npm', package: 'x; rm -rf /' }),
});
if (evilPackage.status !== 400) fail(`a hostile package name must 400, got ${evilPackage.status}`);
if ((await (await fetch(`${BASE}/api/clis/jobs`)).json()).length !== 0) fail('no job should have started');
ok('CLI jobs are master-only and refuse unknown actions, unknown tools, and hostile package names');

// ── the one-time OAuth app (read + the guards) ───────────────────────────────
// Deliberately no *successful* POST here: a stored app goes into the real OS
// keychain under `oauth-app:github`, which a smoke run has no business writing to
// on somebody's machine. The write path is exercised by hand against an isolated
// daemon (see the epic in TASKS.md).
const ghApp = await (await fetch(`${BASE}/api/oauth/app/github`)).json();
if (ghApp.configured !== false) fail('a fresh data dir should report no configured GitHub OAuth app');
if (ghApp.redirectUri !== `${BASE}/oauth/callback`) fail(`the setup must offer this daemon's own redirect URI, got ${ghApp.redirectUri}`);
if (!ghApp.requirement?.registerUrl) fail('GitHub must declare where to register an OAuth app');
const unknownProvider = await fetch(`${BASE}/api/oauth/app/not-a-provider`);
if (unknownProvider.status !== 404) fail(`an unknown provider should 404, got ${unknownProvider.status}`);

// Which OAuth app the next sign-in goes to is not something a page the user
// happens to be visiting may decide, so writes carry the shutdown guards.
const appPost = (headers, body = { clientId: 'Ov23liSMOKE', clientSecret: 'smoke' }) =>
  fetch(`${BASE}/api/oauth/app/github`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
const appNoToken = await appPost({ origin: BASE });
if (appNoToken.status !== 401) fail(`storing an OAuth app without a token should 401, got ${appNoToken.status}`);
const appForeign = await appPost({ origin: 'https://evil.example', authorization: `Bearer ${master}` });
if (appForeign.status !== 403) fail(`a cross-origin page must not store an OAuth app, got ${appForeign.status}`);
const appDelete = await fetch(`${BASE}/api/oauth/app/github`, { method: 'DELETE', headers: { origin: 'https://evil.example' } });
if (appDelete.status !== 403) fail(`a cross-origin page must not clear an OAuth app, got ${appDelete.status}`);
const noSecret = await appPost({ origin: BASE, authorization: `Bearer ${master}` }, { clientId: 'Ov23liSMOKE' });
if (noSecret.status !== 400) fail(`GitHub requires a client secret; POST without one should 400, got ${noSecret.status}`);
ok('OAuth app setup reports this port’s callback, 404s an unknown provider, demands GitHub’s secret, and refuses no-token / cross-origin writes');

// ── agent instruction files (read + the guards; never writes the real home) ──
const instr = await (await fetch(`${BASE}/api/instructions`)).json();
const { INSTRUCTIONS_BLOCK_VERSION } = await import('@hypergate/core');
if (instr.blockVersion !== INSTRUCTIONS_BLOCK_VERSION || !Array.isArray(instr.harnesses) || !instr.harnesses.length)
  fail(`instructions status malformed: ${JSON.stringify(instr).slice(0, 200)}`);
if (!instr.harnesses.every((h) => typeof h.path === 'string' && h.source.startsWith('https://')))
  fail('every instructions harness must name its file and cite a vendor source');
const instrNoToken = await fetch(`${BASE}/api/instructions/all`, { method: 'POST' });
if (instrNoToken.status !== 401) fail(`installing instructions without the master token should 401, got ${instrNoToken.status}`);
const instrForeign = await fetch(`${BASE}/api/instructions/all`, {
  method: 'DELETE',
  headers: { authorization: `Bearer ${master}`, origin: 'https://evil.example' },
});
if (instrForeign.status !== 403) fail(`a cross-origin page must not remove instructions, got ${instrForeign.status}`);
ok(`instructions status lists ${instr.harnesses.length} harnesses; writes refuse no-token and cross-origin callers`);

// ── the credential vault ─────────────────────────────────────────────────────
// Store → gate → hand out → roll → delete, end to end. Values must reach
// exactly three places (a spawned server's env, an allowed agent's
// credential_env call, /api/credentials/resolve) and no API response else.
const credHeaders = { 'content-type': 'application/json', authorization: `Bearer ${master}` };

const credNoToken = await fetch(`${BASE}/api/credentials`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'X', value: 'y' }),
});
if (credNoToken.status !== 401) fail(`creating a credential without the master token should 401, got ${credNoToken.status}`);
const credForeign = await fetch(`${BASE}/api/credentials`, {
  method: 'POST', headers: { ...credHeaders, origin: 'https://evil.example' }, body: JSON.stringify({ name: 'X', value: 'y' }),
});
if (credForeign.status !== 403) fail(`a cross-origin page must not create a credential, got ${credForeign.status}`);
ok('credential writes refuse no-token and cross-origin callers');

const SECRET_VALUE = 'smoke_fly_v1_0123456789abcdef';
const cred = await (await fetch(`${BASE}/api/credentials`, {
  method: 'POST', headers: credHeaders,
  body: JSON.stringify({ name: 'Smoke token', value: SECRET_VALUE, envVar: 'SMOKE_TOKEN' }),
})).json();
if (!cred.id || cred.envVar !== 'SMOKE_TOKEN') fail(`credential create failed: ${JSON.stringify(cred)}`);
const credList = await (await fetch(`${BASE}/api/credentials`)).json();
if (JSON.stringify(credList).includes(SECRET_VALUE)) fail('the credentials list leaked a value');
if (!credList.find((c) => c.id === cred.id)?.hint) fail('the credentials list carries no masked hint');
ok(`credential stored (${cred.id}), list is masked and valueless`);

// The guides: static, joined with what is stored, never a fetch.
const guides = await (await fetch(`${BASE}/api/credentials/guides`)).json();
if (!Array.isArray(guides) || !guides.find((g) => g.service === 'fly')?.createUrl) fail('credential guides missing the fly guide');
ok(`credential guides served (${guides.length} services)`);

// Spawn injection: a server whose config references the credential sees the
// value in its env; nothing was written into servers.json.
const ENVPROBE = join(ROOT, 'packages/core/src/fixtures/env-server.mjs');
const probeAdd = await (await fetch(`${BASE}/api/servers`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    id: 'envprobe', name: 'Env probe', runtime: 'process', command: process.execPath, args: [ENVPROBE],
    credentialRefs: { SMOKE_TOKEN: cred.id }, enabled: true,
  }),
})).json();
if (probeAdd.state !== 'ready') fail(`envprobe not ready: ${JSON.stringify(probeAdd)}`);
const probeEnv = await mcp(master, 'tools/call', { name: 'envprobe__env', arguments: { name: 'SMOKE_TOKEN' } });
// The probe echoes the value back, and the secret guard redacts any vault value
// from a tool result before the caller sees it. The redaction marker is still
// proof of injection: the guard only replaces an exact vault value, so seeing
// it means the child returned SECRET_VALUE verbatim.
const probeText = probeEnv.body?.result?.content?.[0]?.text;
if (probeText === SECRET_VALUE) fail('a vault value came back unredacted in a tool result');
if (probeText !== '[redacted by Hypergate]') fail(`credentialRefs did not reach the child env: ${JSON.stringify(probeEnv.body)}`);
const { readFileSync } = await import('node:fs');
if (readFileSync(join(DIR, 'servers.json'), 'utf8').includes(SECRET_VALUE)) fail('servers.json contains the secret value');
ok('a credentialRefs entry reaches the spawned server env; servers.json holds only the reference');

const reserved = await fetch(`${BASE}/api/servers`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ id: 'hypergate', name: 'Shadow', runtime: 'process', command: 'x', enabled: false }),
});
if (reserved.status !== 400) fail(`the reserved id "hypergate" should be refused, got ${reserved.status}`);
const badRef = await fetch(`${BASE}/api/servers`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ id: 'badref', name: 'Bad', runtime: 'process', command: 'x', credentialRefs: { SMOKE_TOKEN: 'no-such-cred' } }),
});
if (badRef.status !== 400) fail(`an unknown credential ref should be refused, got ${badRef.status}`);
ok('the hypergate id is reserved and a dangling credentialRef is refused at add time');

// Gating on the gateway: deny-by-default, then a one-flip grant.
//
// Since v1.9.0 an ungranted agent *sees* the credential (name and env var, so
// it can ask for it) but still cannot fetch it. The row must carry allowed:false
// and a request URL, and must not carry the hint, which is still four characters
// of a secret this caller was not granted.
const deniedList = await mcp(allowed.token, 'tools/call', { name: 'hypergate__credentials_list', arguments: {} });
const deniedRows = JSON.parse(deniedList.body?.result?.content?.[0]?.text ?? '[]');
const deniedRow = deniedRows.find((r) => r.id === cred.id);
if (!deniedRow) fail(`an ungranted agent should still see the credential name: ${JSON.stringify(deniedRows)}`);
if (deniedRow.allowed !== false) fail(`the row must say allowed:false, got ${JSON.stringify(deniedRow)}`);
if (!deniedRow.requestUrl?.includes(cred.id)) fail(`the row must carry a request URL: ${JSON.stringify(deniedRow)}`);
if (deniedRow.hint) fail('an ungranted row must not carry the masked hint');
if (JSON.stringify(deniedRows).includes(SECRET_VALUE)) fail('credentials_list leaked a value');
const deniedEnv = await mcp(allowed.token, 'tools/call', { name: 'hypergate__credential_env', arguments: { id: cred.id } });
if (!(deniedEnv.body?.error || deniedEnv.body?.result?.isError)) fail(`an ungranted agent must be refused credential_env: ${JSON.stringify(deniedEnv.body)}`);
if (JSON.stringify(deniedEnv.body).includes(SECRET_VALUE)) fail('a refusal leaked the value');
ok('credentials are deny-by-default on the gateway (named but unfetchable, refused fetch)');

// The refusal above must have filed a request, so the user has something to act
// on rather than a dead end.
const filedAfterRefusal = await (await fetch(`${BASE}/api/credential-requests`)).json();
const refusalReq = filedAfterRefusal.requests?.find((r) => r.credentialId === cred.id && r.agentId === allowed.id);
if (!refusalReq) fail(`a refused credential_env should file a request: ${JSON.stringify(filedAfterRefusal)}`);
if (JSON.stringify(filedAfterRefusal).includes(SECRET_VALUE)) fail('the request list leaked a value');
ok(`a refused fetch files an access request (${refusalReq.id})`);

// credential_request: explicit, carries a reason, and deduped onto the row the
// refusal already created rather than piling up.
const askedAgain = await mcp(allowed.token, 'tools/call', {
  name: 'hypergate__credential_request',
  arguments: { id: cred.id, reason: 'smoke test needs the token' },
});
const askedPayload = JSON.parse(askedAgain.body?.result?.content?.[0]?.text ?? '{}');
if (!askedPayload.filed || !askedPayload.url?.includes(cred.id)) fail(`credential_request should file and return a URL: ${JSON.stringify(askedAgain.body)}`);
const afterAsk = await (await fetch(`${BASE}/api/credential-requests`)).json();
const deduped = afterAsk.requests.filter((r) => r.credentialId === cred.id && r.agentId === allowed.id);
if (deduped.length !== 1) fail(`asking twice must dedupe to one request, got ${deduped.length}`);
if (deduped[0].attempts < 2) fail(`the deduped request should count attempts, got ${deduped[0].attempts}`);
if (deduped[0].reason !== 'smoke test needs the token') fail(`the later reason should stick: ${JSON.stringify(deduped[0])}`);
ok('credential_request files once, counts attempts, and keeps the supplied reason');

// A key the vault does not have: the agent names it, the person supplies it.
const NEW_VALUE = 'smoke-new-key-value-1234567890';
const askNewKey = async (args) => {
  const r = await mcp(allowed.token, 'tools/call', { name: 'hypergate__credential_request', arguments: args });
  return { error: !!(r.body?.error || r.body?.result?.isError), text: JSON.stringify(r.body), data: (() => { try { return JSON.parse(r.body?.result?.content?.[0]?.text ?? '{}'); } catch { return {}; } })() };
};
const unknownId = await askNewKey({ id: 'no-such-key' });
if (!unknownId.error || !unknownId.text.includes('envVar')) fail(`an unknown id should name the other forms: ${unknownId.text}`);
if (!(await askNewKey({ name: 'x', envVar: 'LD_PRELOAD' })).error) fail('LD_PRELOAD must be refused as a key name');
// Sign-in first: a Google ask is steered to the browser sign-in, and files no key form.
const gmailAsk = await askNewKey({ name: 'Gmail app password', envVar: 'GMAIL_APP_PASSWORD', reason: 'smoke: send a report' });
if (gmailAsk.error || gmailAsk.data.filed !== false || gmailAsk.data.signIn?.target !== 'gmail' || !gmailAsk.data.message.includes('--with gmail'))
  fail(`a Gmail key ask should steer to the sign-in: ${gmailAsk.text}`);
if ((await (await fetch(`${BASE}/api/credential-requests`)).json()).newKeys.length !== 0) fail('a sign-in-covered ask must not file a key form');
const gmailMissing = await fetch(`${BASE}/api/credentials/resolve`, { method: 'POST', headers: credHeaders, body: JSON.stringify({ ids: ['gmail-app-password'] }) });
const gmailMissingBody = await gmailMissing.json();
if (gmailMissing.status !== 404 || gmailMissingBody.code !== 'not_set_up' || !gmailMissingBody.error.includes('browser sign-in'))
  fail(`the motivating refusal should lead to connecting Google: ${gmailMissing.status} ${JSON.stringify(gmailMissingBody)}`);
ok('Google asks lead to the browser sign-in, not a key form, and the missing-key refusal says how to connect Google');
const newAsk = await askNewKey({ service: 'stripe', reason: 'smoke: read test invoices' });
if (!newAsk.data.filed || newAsk.data.allowed || !newAsk.data.url?.includes('#new-key/')) fail(`a missing key should file a request: ${newAsk.text}`);
const waiting = (await (await fetch(`${BASE}/api/credential-requests`)).json()).newKeys;
if (waiting?.length !== 1 || waiting[0].envVar !== 'STRIPE_SECRET_KEY') fail(`the new-key request should be listed: ${JSON.stringify(waiting)}`);
const saveUrl = `${BASE}/api/credential-requests/new/${waiting[0].id}/save`;
const saveBody = JSON.stringify({ value: NEW_VALUE, allow: true });
const jsonHeaders = { 'content-type': 'application/json' };
if ((await fetch(saveUrl, { method: 'POST', headers: jsonHeaders, body: saveBody })).status !== 401) fail('saving a key needs the master token');
if ((await fetch(saveUrl, { method: 'POST', headers: { ...jsonHeaders, authorization: `Bearer ${allowed.token}` }, body: saveBody })).status !== 401) fail('an agent token must not save a key');
if ((await fetch(saveUrl, { method: 'POST', headers: { ...jsonHeaders, authorization: `Bearer ${master}`, origin: 'https://evil.example' }, body: saveBody })).status !== 403) fail('a cross-origin page must not save a key');
const saved = await (await fetch(saveUrl, { method: 'POST', headers: { ...jsonHeaders, authorization: `Bearer ${master}` }, body: saveBody })).json();
if (!saved.ok || !saved.granted || JSON.stringify(saved).includes(NEW_VALUE)) fail(`save should store and grant, without echoing the value: ${JSON.stringify(saved)}`);
const askedAfterSave = await askNewKey({ service: 'stripe' });
if (!askedAfterSave.data.allowed || askedAfterSave.data.id !== saved.credentialId) fail(`the agent should be told it can use the key: ${askedAfterSave.text}`);
const injected = await (await fetch(`${BASE}/api/credentials/resolve`, {
  method: 'POST', headers: { ...jsonHeaders, authorization: `Bearer ${allowed.token}` }, body: JSON.stringify({ ids: [saved.credentialId] }),
})).json();
if (injected.env?.STRIPE_SECRET_KEY !== NEW_VALUE) fail('hypergate run should get the new key with no other step');
for (const path of ['/api/credential-requests', '/api/usage/events?limit=200', '/api/analytics', '/api/credentials'])
  if ((await (await fetch(`${BASE}${path}`)).text()).includes(NEW_VALUE)) fail(`${path} carries the pasted value`);
await fetch(`${BASE}/api/credentials/${saved.credentialId}`, { method: 'DELETE', headers: { authorization: `Bearer ${master}` } });
ok('a missing key is requested by an agent, pasted by a person, and usable at once');

// ── the CLI tools, from an agent's side ──────────────────────────────────────
// clis_list answers with what is installed; cli_install_request files a request
// only a human can approve. The whole loop runs against a fake npm package so
// the smoke never actually installs software on this machine.
const agentClis = await mcp(allowed.token, 'tools/call', { name: 'hypergate__clis_list', arguments: {} });
const agentCliRows = JSON.parse(agentClis.body?.result?.content?.[0]?.text ?? '{}');
const nodeRow = agentCliRows.clis?.find((c) => c.id === 'node');
if (!nodeRow || typeof nodeRow.installed !== 'boolean') fail(`clis_list should report node with an installed flag: ${JSON.stringify(agentCliRows).slice(0, 300)}`);
const cliAsk = await mcp(allowed.token, 'tools/call', {
  name: 'hypergate__cli_install_request',
  arguments: { channel: 'npm', package: 'left-pad', reason: 'smoke test wants a tool' },
});
const cliAskPayload = JSON.parse(cliAsk.body?.result?.content?.[0]?.text ?? '{}');
if (!cliAskPayload.filed || !cliAskPayload.url) fail(`cli_install_request should file and return a URL: ${JSON.stringify(cliAsk.body)}`);
const cliAskAgain = await mcp(allowed.token, 'tools/call', {
  name: 'hypergate__cli_install_request',
  arguments: { channel: 'npm', package: 'left-pad' },
});
if (!(cliAskAgain.body?.result)) fail('re-asking for the same tool should still answer');
const cliReqList = await (await fetch(`${BASE}/api/cli-requests`)).json();
const cliReqRows = cliReqList.requests?.filter((r) => r.cliId === 'left-pad' && r.agentId === allowed.id) ?? [];
if (cliReqRows.length !== 1) fail(`asking twice must dedupe to one install request, got ${cliReqRows.length}`);
if (cliReqRows[0].attempts < 2) fail(`the deduped install request should count attempts, got ${cliReqRows[0].attempts}`);
if (cliReqRows[0].reason !== 'smoke test wants a tool') fail(`the reason should survive a bare retry: ${JSON.stringify(cliReqRows[0])}`);
const masterAsk = await mcp(master, 'tools/call', { name: 'hypergate__cli_install_request', arguments: { channel: 'npm', package: 'left-pad' } });
if (!(masterAsk.body?.error || masterAsk.body?.result?.isError)) fail('the master caller should be pointed at the manager, not the request queue');
const agentDeny = await fetch(`${BASE}/api/cli-requests/${cliReqRows[0].id}/deny`, {
  method: 'POST',
  headers: { origin: BASE, authorization: `Bearer ${allowed.token}` },
});
if (agentDeny.status !== 401) fail(`an agent token must not answer install requests, got ${agentDeny.status}`);
const denyRes = await fetch(`${BASE}/api/cli-requests/${cliReqRows[0].id}/deny`, {
  method: 'POST',
  headers: { origin: BASE, authorization: `Bearer ${master}` },
});
const denyBody = await denyRes.json();
if (denyRes.status !== 200 || denyBody.approved !== false) fail(`deny should resolve the request: ${denyRes.status} ${JSON.stringify(denyBody)}`);
if (((await (await fetch(`${BASE}/api/cli-requests`)).json()).requests ?? []).some((r) => r.id === cliReqRows[0].id))
  fail('a denied request should leave the queue');
if ((await (await fetch(`${BASE}/api/clis/jobs`)).json()).length !== 0) fail('deny must not have started an install');
ok('agents can list CLIs and request installs; requests dedupe, only the user answers, deny runs nothing');

// Answering a request is a grant, so it needs the master token + same origin.
const answerNoToken = await fetch(`${BASE}/api/credential-requests/${deduped[0].id}/approve`, { method: 'POST' });
if (answerNoToken.status !== 401) fail(`approving without the master token should 401, got ${answerNoToken.status}`);
const answerForeign = await fetch(`${BASE}/api/credential-requests/${deduped[0].id}/approve`, {
  method: 'POST', headers: { ...credHeaders, origin: 'https://evil.example' },
});
if (answerForeign.status !== 403) fail(`a cross-origin page must not approve a request, got ${answerForeign.status}`);
ok('answering an access request refuses no-token and cross-origin callers');

// Deny clears the request and grants nothing.
const denied = await (await fetch(`${BASE}/api/credential-requests/${deduped[0].id}/deny`, {
  method: 'POST', headers: credHeaders,
})).json();
if (!denied.ok || denied.granted !== false) fail(`deny should resolve without granting: ${JSON.stringify(denied)}`);
const afterDeny = await (await fetch(`${BASE}/api/credential-requests`)).json();
if (afterDeny.requests.some((r) => r.id === deduped[0].id)) fail('a denied request should be gone from the list');
const stillDenied = await mcp(allowed.token, 'tools/call', { name: 'hypergate__credential_env', arguments: { id: cred.id } });
if (!(stillDenied.body?.error || stillDenied.body?.result?.isError)) fail('deny must not have granted access');
ok('deny clears the request and grants nothing');

// Approve flips the same grant the per-agent switch does.
const reAsked = await mcp(allowed.token, 'tools/call', { name: 'hypergate__credential_request', arguments: { id: cred.id } });
const reAskedId = (await (await fetch(`${BASE}/api/credential-requests`)).json())
  .requests.find((r) => r.credentialId === cred.id && r.agentId === allowed.id)?.id;
if (!reAskedId) fail(`re-asking should file a fresh request: ${JSON.stringify(reAsked.body)}`);
const approved = await (await fetch(`${BASE}/api/credential-requests/${reAskedId}/approve`, {
  method: 'POST', headers: credHeaders,
})).json();
if (!approved.ok || approved.granted !== true) fail(`approve should grant: ${JSON.stringify(approved)}`);
// Approving asks the OS to confirm a person is present. This daemon cannot ask,
// and "cannot ask" must not mean "cannot grant": otherwise no machine without
// Touch ID or polkit could ever hand an agent a credential. It says so in the
// response rather than implying somebody confirmed.
if (approved.consent !== 'unavailable')
  fail(`a grant with no prompt available should report consent unavailable: ${JSON.stringify(approved)}`);
const afterApprove = await mcp(allowed.token, 'tools/call', { name: 'hypergate__credential_env', arguments: { id: cred.id } });
if (JSON.parse(afterApprove.body?.result?.content?.[0]?.text ?? '{}').env?.SMOKE_TOKEN !== SECRET_VALUE)
  fail(`the agent should be able to fetch after approval: ${JSON.stringify(afterApprove.body)}`);
// Already granted: asking again must say so rather than filing a pointless request.
const askGranted = JSON.parse(
  (await mcp(allowed.token, 'tools/call', { name: 'hypergate__credential_request', arguments: { id: cred.id } }))
    .body?.result?.content?.[0]?.text ?? '{}',
);
if (askGranted.filed !== false || askGranted.allowed !== true) fail(`requesting an already-granted key should be a no-op: ${JSON.stringify(askGranted)}`);
ok('approve grants exactly that credential, and requesting a granted one files nothing');

// Revoke again so the rest of the script sees the pre-approval state.
await fetch(`${BASE}/api/clients/${allowed.id}/credentials/${cred.id}`, {
  method: 'POST', headers: credHeaders, body: JSON.stringify({ allowed: false }),
});

// The gateway tells a connecting agent that the vault exists. Without this an
// agent has to guess that a local keystore might hold the token it needs.
const initialized = await mcp(allowed.token, 'initialize', {
  protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '0' },
});
const instructions = initialized.body?.result?.instructions ?? '';
if (!instructions.includes('credentials_list') || !instructions.includes('credential_request'))
  fail(`initialize should carry instructions naming the credential tools: ${JSON.stringify(initialized.body?.result)}`);
if (!instructions.includes('clis_list') || !instructions.includes('cli_install_request'))
  fail('initialize should carry instructions naming the CLI tools');
ok('the gateway advertises the vault in its MCP instructions');

// The reveal door. This daemon runs with HYPERGATE_NO_AUTHORIZE, so consent is
// reported unavailable and the honest outcome is a refusal, never the value.
// It is not enough to assume no shell binary is present: on a dev machine
// `locate()` finds apps/shell/target/release/hypergate and would prompt.
const revealNoToken = await fetch(`${BASE}/api/credentials/${cred.id}/reveal`, { method: 'POST' });
if (revealNoToken.status !== 401) fail(`reveal without the master token should 401, got ${revealNoToken.status}`);
const revealForeign = await fetch(`${BASE}/api/credentials/${cred.id}/reveal`, {
  method: 'POST', headers: { ...credHeaders, origin: 'https://evil.example' },
});
if (revealForeign.status !== 403) fail(`a cross-origin page must not reveal a value, got ${revealForeign.status}`);
const revealUnknown = await fetch(`${BASE}/api/credentials/no-such-cred/reveal`, { method: 'POST', headers: credHeaders });
if (revealUnknown.status !== 404) fail(`revealing an unknown credential should 404, got ${revealUnknown.status}`);
const revealRes = await fetch(`${BASE}/api/credentials/${cred.id}/reveal`, { method: 'POST', headers: credHeaders });
const revealBody = await revealRes.json();
if (revealRes.status === 200) {
  // Only reachable where a real consent prompt said yes, which cannot happen
  // unattended. If it does, the value must at least be the right one.
  if (revealBody.value !== SECRET_VALUE) fail(`an authorized reveal returned the wrong value: ${JSON.stringify(revealBody)}`);
  ok('reveal returned the value after an OS consent prompt');
} else {
  if (revealBody.authorized !== false) fail(`an unauthorized reveal must say so: ${JSON.stringify(revealBody)}`);
  if (JSON.stringify(revealBody).includes(SECRET_VALUE)) fail('a refused reveal leaked the value');
  ok(`reveal fails closed without OS consent (${revealRes.status}, ${revealBody.reason})`);
}

const grant = await fetch(`${BASE}/api/clients/${allowed.id}/credentials/${cred.id}`, {
  method: 'POST', headers: credHeaders, body: JSON.stringify({ allowed: true }),
});
if (grant.status !== 200) fail(`granting the credential failed: ${grant.status}`);
const grantUnknown = await fetch(`${BASE}/api/clients/${allowed.id}/credentials/nope`, {
  method: 'POST', headers: credHeaders, body: JSON.stringify({ allowed: true }),
});
if (grantUnknown.status !== 404) fail(`granting an unknown credential should 404, got ${grantUnknown.status}`);
const grantedEnv = await mcp(allowed.token, 'tools/call', { name: 'hypergate__credential_env', arguments: { id: cred.id } });
const grantedPayload = JSON.parse(grantedEnv.body?.result?.content?.[0]?.text ?? '{}');
if (grantedPayload.env?.SMOKE_TOKEN !== SECRET_VALUE) fail(`a granted agent should receive the env: ${JSON.stringify(grantedEnv.body)}`);
ok('a one-flip grant lets the agent fetch the credential as env (and the fetch is recorded)');

// No real OS prompts in this sandbox. Ask must refuse both handoff paths.
const changeMode = (askEachTime) => fetch(`${BASE}/api/clients/${allowed.id}/credentials/${cred.id}`, {
  method: 'POST', headers: credHeaders, body: JSON.stringify({ allowed: true, askEachTime }),
});
if (!(await changeMode(true)).ok) fail('could not set Ask');
const askRun = await fetch(`${BASE}/api/credentials/resolve`, {
  method: 'POST', headers: credHeaders, body: JSON.stringify({ agent: 'echo-agent', ids: [cred.id] }),
});
const askEnv = await mcp(allowed.token, 'tools/call', { name: 'hypergate__credential_env', arguments: { id: cred.id } });
if (askRun.status !== 403 || !askEnv.body?.error || !(await changeMode(false)).ok) fail('Ask must refuse without OS confirmation');
ok('Ask each time refuses both command and direct handoffs without OS confirmation');

// The hypergate run door: master resolves everything; an agent's scope holds.
const resolveMaster = await (await fetch(`${BASE}/api/credentials/resolve`, {
  method: 'POST', headers: credHeaders, body: JSON.stringify({}),
})).json();
if (resolveMaster.env?.SMOKE_TOKEN !== SECRET_VALUE) fail(`master resolve missing the env: ${JSON.stringify(resolveMaster.used)}`);
const resolveDenied = await fetch(`${BASE}/api/credentials/resolve`, {
  method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${blocked.token}` },
  body: JSON.stringify({ ids: [cred.id] }),
});
if (resolveDenied.status !== 403) fail(`an ungranted agent's resolve should 403, got ${resolveDenied.status}`);
const resolveAs = await (await fetch(`${BASE}/api/credentials/resolve`, {
  method: 'POST', headers: credHeaders, body: JSON.stringify({ agent: 'echo-agent' }),
})).json();
if (resolveAs.env?.SMOKE_TOKEN !== SECRET_VALUE) fail(`master resolving as the granted agent should get the env: ${JSON.stringify(resolveAs)}`);
ok('resolve honours scope: master all, an ungranted agent 403, master-as-agent its allow-list');

const decision = (path, body, headers = credHeaders) => fetch(`${BASE}/api/${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
const setChange = rule => decision('app-rules', { appId: 'server:echo', kind: 'change', rule });
const tryChange = () => mcp(allowed.token, 'tools/call', { name: 'echo__echo', arguments: { text: 'review' } });
if (!(await setChange('off')).ok || !(await tryChange()).body?.error || (await findActions(allowed.token, true)).includes('echo__echo')) fail('Off failed');
if (!(await setChange('ask')).ok) fail('could not set Ask');
for (const mode of ['allow', 'deny', 'revoke']) {
  const call = tryChange();
  let item;
  for (let i = 0; !item && i < 50; i++) {
    await new Promise(r => setTimeout(r, 50));
    [item] = (await (await fetch(`${BASE}/api/approvals`, { headers: credHeaders })).json()).approvals;
  }
  if (item?.what !== 'echo__echo') fail('missing approval');
  const answer = { id: item.id, approve: mode !== 'deny' };
  if ((await decision('approvals', answer, { ...credHeaders, authorization: `Bearer ${allowed.token}` })).ok) fail('agent approved itself');
  if (mode === 'revoke') await setPerm(allowed.id, 'echo', false);
  if (!(await decision('approvals', answer)).ok || (await decision('approvals', answer)).ok) fail('decision not single-use');
  const result = await call;
  if (mode === 'allow' ? result.body?.result?.content?.[0]?.text !== 'review' : !result.body?.error) fail(`unexpected approval result: ${mode}`);
  if (mode === 'revoke') await setPerm(allowed.id, 'echo', true);
}
if (!(await setChange('allow')).ok) fail('reset app rules');
ok('Off, Ask, denial, one-time approval and mid-call revocation');

// Not set up and not allowed are different refusals with different next steps.
const refusedBody = await resolveDenied.json();
if (refusedBody.code !== 'not_allowed' || refusedBody.id !== cred.id || !refusedBody.error.includes(cred.id))
  fail(`an ungranted existing key should say not_allowed with its id: ${JSON.stringify(refusedBody)}`);
const resolveMissing = await fetch(`${BASE}/api/credentials/resolve`, {
  method: 'POST', headers: credHeaders, body: JSON.stringify({ agent: 'echo-agent', ids: ['gmail-app-password'] }),
});
const missingBody = await resolveMissing.json();
if (resolveMissing.status !== 404 || missingBody.code !== 'not_set_up' || missingBody.id !== 'gmail-app-password' || /not (permitted|allowed)/.test(missingBody.error))
  fail(`a key that does not exist should be 404 not_set_up, got ${resolveMissing.status} ${JSON.stringify(missingBody)}`);
const missingAgent = await (await fetch(`${BASE}/api/credentials/resolve`, {
  method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${blocked.token}` }, body: JSON.stringify({ ids: ['gmail-app-password'] }),
})).json();
if (missingAgent.code !== 'not_set_up') fail(`an agent that can list every id may be told a key is missing: ${JSON.stringify(missingAgent)}`);
const checkOk = await (await fetch(`${BASE}/api/credentials/resolve`, {
  method: 'POST', headers: credHeaders, body: JSON.stringify({ agent: 'echo-agent', ids: [cred.id], check: true }),
})).text();
if (checkOk.includes(SECRET_VALUE) || checkOk.includes('SMOKE_TOKEN') || !JSON.parse(checkOk).ok) fail(`--check must answer yes with no value: ${checkOk}`);
const checkNo = await fetch(`${BASE}/api/credentials/resolve`, {
  method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${blocked.token}` }, body: JSON.stringify({ ids: [cred.id], check: true }),
});
if (checkNo.status !== 403) fail(`--check on an ungranted key should be 403, got ${checkNo.status}`);
ok('resolve tells not_set_up (404) from not_allowed (403), and check answers without a value');

// ── credential profiles ─────────────────────────────────────────────────────
// Two accounts for one service share an env var. Without a profile the
// resolve refuses rather than letting the later key silently win; a folder
// rule (path or git remote) or an explicit --profile / --with picks one.
const mkCred = async (name, value, profile) => (await fetch(`${BASE}/api/credentials`, {
  method: 'POST', headers: credHeaders, body: JSON.stringify({ name, value, envVar: 'SMOKE_GH', profile }),
})).json();
const ghWork = await mkCred('Smoke GH work', 'smoke_gh_work_0123456789', 'work');
const ghHome = await mkCred('Smoke GH home', 'smoke_gh_home_0123456789');
if (ghWork.profile !== 'work') fail(`create should label the profile: ${JSON.stringify(ghWork)}`);
const resolveP = (body) => fetch(`${BASE}/api/credentials/resolve`, { method: 'POST', headers: credHeaders, body: JSON.stringify(body) });
const clash = await resolveP({});
const clashBody = await clash.json();
if (clash.status !== 409 || clashBody.code !== 'ambiguous_env' || !clashBody.error.includes('SMOKE_GH'))
  fail(`two keys for one var should 409 ambiguous_env, got ${clash.status} ${JSON.stringify(clashBody)}`);
if (JSON.stringify(clashBody).includes('smoke_gh_')) fail('the ambiguity error leaked a value');
const labelHome = await (await fetch(`${BASE}/api/credentials/${ghHome.id}/profile`, {
  method: 'POST', headers: credHeaders, body: JSON.stringify({ profile: 'Home' }),
})).json();
if (labelHome.profile !== 'home') fail(`labelling should normalise the profile: ${JSON.stringify(labelHome)}`);
const badLabel = await fetch(`${BASE}/api/credentials/${ghHome.id}/profile`, {
  method: 'POST', headers: credHeaders, body: JSON.stringify({ profile: 'not a slug' }),
});
if (badLabel.status !== 400) fail(`a bad profile name should 400, got ${badLabel.status}`);
const ruleNoToken = await fetch(`${BASE}/api/profiles/rules`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pattern: 'github.com/acme', profile: 'work' }),
});
if (ruleNoToken.status !== 401) fail(`adding a rule without the master token should 401, got ${ruleNoToken.status}`);
const addRule = (pattern, profile) => fetch(`${BASE}/api/profiles/rules`, {
  method: 'POST', headers: credHeaders, body: JSON.stringify({ pattern, profile }),
});
await addRule('github.com/acme', 'work');
await addRule(join(DIR, 'home-repo'), 'home');
const byRemote = await (await resolveP({ remote: 'git@github.com:acme/app.git', cwd: '/elsewhere' })).json();
if (byRemote.env?.SMOKE_GH !== 'smoke_gh_work_0123456789' || byRemote.profile?.profile !== 'work')
  fail(`a remote rule should pick the work key: ${JSON.stringify({ used: byRemote.used, profile: byRemote.profile })}`);
if (byRemote.env?.SMOKE_TOKEN !== SECRET_VALUE) fail('an unlabelled credential should still be injected under a profile');
const byPath = await (await resolveP({ remote: 'git@github.com:acme/app.git', cwd: join(DIR, 'home-repo', 'sub') })).json();
if (byPath.env?.SMOKE_GH !== 'smoke_gh_home_0123456789') fail(`a path rule should beat a remote rule: ${JSON.stringify(byPath.used)}`);
const byFlag = await (await resolveP({ profile: 'home', remote: 'git@github.com:acme/app.git' })).json();
if (byFlag.env?.SMOKE_GH !== 'smoke_gh_home_0123456789' || byFlag.profile?.via !== '--profile')
  fail(`--profile should override the folder: ${JSON.stringify(byFlag.profile)}`);
const byWith = await (await resolveP({ ids: [ghHome.id], remote: 'git@github.com:acme/app.git' })).json();
if (byWith.env?.SMOKE_GH !== 'smoke_gh_home_0123456789') fail('--with should override the profile');
const profiles = await (await fetch(`${BASE}/api/profiles?remote=${encodeURIComponent('https://github.com/acme/x')}`)).json();
if (!profiles.profiles.includes('work') || !profiles.profiles.includes('home') || profiles.active?.profile !== 'work')
  fail(`GET /api/profiles: ${JSON.stringify(profiles)}`);
await addRule('github.com/acme', null);
if ((await (await fetch(`${BASE}/api/profiles`)).json()).rules.some((r) => r.pattern === 'github.com/acme'))
  fail('a null profile should remove the rule');
for (const c of [ghWork, ghHome]) await fetch(`${BASE}/api/credentials/${c.id}`, { method: 'DELETE', headers: credHeaders });
ok('profiles: a shared env var refuses to guess; remote and path rules, --profile and --with each pick the right account');

// ── credential lockdown ─────────────────────────────────────────────────────
// This daemon runs with HYPERGATE_NO_AUTHORIZE, so every presence prompt
// reports `unavailable` and falls back to the master token: what is checked
// here is everything lockdown decides *without* a person.
const onPath = (name) => {
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', ''] : [''];
  for (const dir of (process.env.PATH ?? '').split(process.platform === 'win32' ? ';' : ':').filter(Boolean)) {
    for (const ext of exts) {
      const p = join(dir, name + ext);
      if (existsSync(p) && statSync(p).isFile()) return p;
    }
  }
  return undefined;
};
const lockdownOn = await (await fetch(`${BASE}/api/lockdown`, {
  method: 'POST', headers: credHeaders, body: JSON.stringify({ enabled: true }),
})).json();
if (!lockdownOn.enabled || lockdownOn.consent !== 'not-needed') fail(`turning lockdown on: ${JSON.stringify(lockdownOn)}`);
const settingsLocked = await (await fetch(`${BASE}/api/settings`)).json();
if (settingsLocked.credentialLockdown !== true) fail('settings should report credentialLockdown');
const patchOff = await fetch(`${BASE}/api/settings`, {
  method: 'PATCH', headers: credHeaders, body: JSON.stringify({ credentialLockdown: false }),
});
if (patchOff.status !== 200 || (await (await fetch(`${BASE}/api/lockdown`)).json()).enabled !== true)
  fail('PATCH /api/settings must not be a back door that turns lockdown off');
ok('lockdown turns on with the master token, and the settings PATCH cannot turn it off');

const lockedInit = await mcp(allowed.token, 'initialize', {
  protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'smoke-locked', version: '0' },
});
const lockedInstructions = lockedInit.body?.result?.instructions ?? '';
if (!lockedInstructions.includes('credential lockdown is on') || !lockedInstructions.includes('hypergate run'))
  fail(`locked instructions should switch to the run-only wording: ${lockedInstructions.slice(0, 200)}`);
const lockedEnv = await mcp(allowed.token, 'tools/call', { name: 'hypergate__credential_env', arguments: { id: cred.id } });
const lockedText = lockedEnv.body?.result?.content?.[0]?.text ?? '';
if (lockedText.includes(SECRET_VALUE)) fail('credential_env leaked a value under lockdown');
const lockedPayload = JSON.parse(lockedText || '{}');
if (lockedPayload.lockdown !== true || !String(lockedPayload.run).includes(`--with ${cred.id}`) || !lockedPayload.envVars?.includes('SMOKE_TOKEN'))
  fail(`credential_env under lockdown should return names and the run line: ${lockedText}`);
ok('under lockdown an agent is told how to run the command, never handed the value');

const resolveLocked = (body, token = master) =>
  fetch(`${BASE}/api/credentials/resolve`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
const noProgram = await resolveLocked({ agent: 'echo-agent' });
if (noProgram.status !== 400) fail(`a resolve without a program should 400 under lockdown, got ${noProgram.status}`);
const viaShell = await resolveLocked({ agent: 'echo-agent', program: join(DIR, 'sh'), args: ['-c', 'env'] });
if (viaShell.status !== 403 || (await viaShell.json()).code !== 'interpreter') fail('a shell must be refused under lockdown');
const printer = await resolveLocked({ agent: 'echo-agent', program: join(DIR, 'gh'), args: ['auth', 'token'] });
if (printer.status !== 403 || (await printer.json()).code !== 'token_printer') fail('gh auth token must be refused under lockdown');
const unbound = await resolveLocked({ agent: 'echo-agent', ids: [cred.id], program: join(DIR, 'curl') });
if (unbound.status !== 403 || (await unbound.json()).code !== 'not_bound') fail('an unbound program must be refused under lockdown');
ok('lockdown refuses a missing program, shells, token printers, and unbound programs');

const GIT = onPath('git');
if (GIT) {
  const bind = await (await fetch(`${BASE}/api/credentials/${cred.id}/programs`, {
    method: 'POST', headers: credHeaders, body: JSON.stringify({ programs: ['git'] }),
  })).json();
  if (JSON.stringify(bind.programs) !== '["git"]') fail(`binding programs: ${JSON.stringify(bind)}`);
  const viaGit = await (await resolveLocked({ agent: 'echo-agent', program: GIT, args: ['status'] })).json();
  if (viaGit.env?.SMOKE_TOKEN !== SECRET_VALUE) fail(`the bound program should receive the key: ${JSON.stringify(viaGit.used)}`);
  // A file merely *named* git is not git.
  writeFileSync(join(DIR, process.platform === 'win32' ? 'git.exe' : 'git'), '');
  const lookalike = await resolveLocked({ agent: 'echo-agent', program: join(DIR, process.platform === 'win32' ? 'git.exe' : 'git') });
  if (lookalike.status !== 403 || (await lookalike.json()).code !== 'program_mismatch') fail('a lookalike program must be refused');
  // Bare master needs a person; here the prompt is unavailable, so it falls back.
  const bareMaster = await (await resolveLocked({ program: GIT, args: ['status'] })).json();
  if (bareMaster.env?.SMOKE_TOKEN !== SECRET_VALUE) fail(`bare master with no prompt available should fall back: ${JSON.stringify(bareMaster)}`);
  await fetch(`${BASE}/api/credentials/${cred.id}/programs`, { method: 'POST', headers: credHeaders, body: JSON.stringify({ programs: null }) });
  ok('a bound program gets the key, and a lookalike with the same name does not');
} else {
  ok('git is not on PATH here; skipped the bound-program checks');
}

const lockdownOff = await (await fetch(`${BASE}/api/lockdown`, {
  method: 'POST', headers: credHeaders, body: JSON.stringify({ enabled: false }),
})).json();
if (lockdownOff.enabled !== false || lockdownOff.consent !== 'unavailable') fail(`turning lockdown off: ${JSON.stringify(lockdownOff)}`);
const unlockedEnv = await mcp(allowed.token, 'tools/call', { name: 'hypergate__credential_env', arguments: { id: cred.id } });
if (JSON.parse(unlockedEnv.body?.result?.content?.[0]?.text ?? '{}').env?.SMOKE_TOKEN !== SECRET_VALUE)
  fail('credential_env should hand out the value again once lockdown is off');
ok('turning lockdown off reports that no prompt could be shown, and restores the old behaviour');

// Roll: value replaced in place, the referencing server restarted onto it.
const ROLLED_VALUE = 'smoke_fly_v2_fedcba9876543210';
const rolledCred = await (await fetch(`${BASE}/api/credentials/${cred.id}/roll`, {
  method: 'POST', headers: credHeaders, body: JSON.stringify({ value: ROLLED_VALUE }),
})).json();
if (!rolledCred.rotatedAt || !(rolledCred.restarted ?? []).includes('envprobe')) fail(`roll should stamp rotatedAt and restart envprobe: ${JSON.stringify(rolledCred)}`);
const probeEnv2 = await mcp(master, 'tools/call', { name: 'envprobe__env', arguments: { name: 'SMOKE_TOKEN' } });
// Redacted means the child returned a value the vault holds now. After the roll
// that is only ROLLED_VALUE: a server still on the old value would get it back
// verbatim, because the guard no longer knows it.
if (probeEnv2.body?.result?.content?.[0]?.text !== '[redacted by Hypergate]') fail(`the restarted server should see the rolled value: ${JSON.stringify(probeEnv2.body)}`);
ok('rolling replaces the value and restarts the servers that reference it');

// Delete means deleted: value, grants, and server references all go.
const credDelete = await (await fetch(`${BASE}/api/credentials/${cred.id}`, {
  method: 'DELETE', headers: credHeaders,
})).json();
if (!credDelete.ok || !credDelete.servers.includes('envprobe') || !credDelete.agents.includes(allowed.id))
  fail(`delete should prune refs and grants: ${JSON.stringify(credDelete)}`);
const afterDelete = await (await fetch(`${BASE}/api/credentials`)).json();
if (afterDelete.some((c) => c.id === cred.id)) fail('the credential is still listed after delete');
const goneEnv = await mcp(allowed.token, 'tools/call', { name: 'hypergate__credential_env', arguments: { id: cred.id } });
if (!(goneEnv.body?.error || goneEnv.body?.result?.isError)) fail('a deleted credential must not be fetchable');
ok('delete removes the credential, every agent grant, and every server reference');

// Keep a credential around to prove the vault survives the restart below.
const keeper = await (await fetch(`${BASE}/api/credentials`, {
  method: 'POST', headers: credHeaders,
  body: JSON.stringify({ name: 'Keeper token', value: 'keeper_value_123456', envVar: 'KEEPER_TOKEN' }),
})).json();
if (!keeper.id) fail(`keeper credential create failed: ${JSON.stringify(keeper)}`);
await fetch(`${BASE}/api/servers/envprobe/stop`, { method: 'POST' });

// ── persistence across a restart ────────────────────────────────────────────
const before = analytics.totalCalls;
await new Promise((r) => setTimeout(r, 2300)); // let the debounced writer flush
daemon.kill();
await new Promise((r) => setTimeout(r, 600));
daemon = await boot();
const after = await (await fetch(`${BASE}/api/analytics`)).json();
if (!(after.totalCalls >= before)) fail(`analytics did not persist: before=${before} after=${after.totalCalls}`);
ok(`analytics persisted across restart (totalCalls ${before} → ${after.totalCalls})`);

// The itemised history must survive too — this is the part the old 2000-event
// in-memory ring could never guarantee. (The kill above is a hard terminate on
// Windows, so this also exercises SQLite's WAL recovery.)
const usageAfter = await (await fetch(`${BASE}/api/usage/events?limit=50`)).json();
if (!Array.isArray(usageAfter) || usageAfter.length < 1) fail('durable usage history did not survive the restart');
ok(`durable usage history survived the restart (${usageAfter.length} event(s))`);

// The vault survives too: metadata, the stored value, and resolvability.
const credsAfter = await (await fetch(`${BASE}/api/credentials`)).json();
if (!credsAfter.some((c) => c.id === keeper.id)) fail('the vault lost a credential across the restart');
const keeperResolved = await (await fetch(`${BASE}/api/credentials/resolve`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: `Bearer ${await gwToken()}` },
  body: JSON.stringify({ ids: [keeper.id] }),
})).json();
if (keeperResolved.env?.KEEPER_TOKEN !== 'keeper_value_123456') fail(`the stored value did not survive the restart: ${JSON.stringify(keeperResolved)}`);
ok('the credential vault survived the restart (metadata + value)');

// ── a stopped server survives a restart ─────────────────────────────────────
// Stopping a server persists `enabled: false`; it must still be in the roster
// after a boot (it used to vanish from /api/servers and so from the UI), and it
// must still be startable.
await (await fetch(`${BASE}/api/servers/echo/stop`, { method: 'POST' })).json();
await new Promise((r) => setTimeout(r, 300));
daemon.kill();
await new Promise((r) => setTimeout(r, 600));
daemon = await boot();
const roster = await (await fetch(`${BASE}/api/servers`)).json();
const seated = roster.find((s) => s.id === 'echo');
if (!seated) fail(`a stopped server vanished after the restart: ${JSON.stringify(roster.map((s) => s.id))}`);
if (seated.state !== 'stopped') fail(`a stopped server should come back stopped, got ${seated.state}`);
ok('a stopped server is still in the roster after a restart');
const restarted = await (await fetch(`${BASE}/api/servers/echo/start`, { method: 'POST' })).json();
if (restarted.state !== 'ready') fail(`could not start the stopped server again: ${JSON.stringify(restarted)}`);
ok('and can be started again from the UI');

// ── resolving an agent from a key, and the stdio proxy ─────────────────────
// The pair that keeps a connected client working: a key resolves to the agent
// that exists *now* (so a config outlives the id it was written against), and a
// stdio spawn attaches to this daemon instead of starting its own servers.
const resolve_ = (key, create) =>
  fetch(`${BASE}/api/clients/resolve`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key, create }),
  });

const byName = await (await resolve_('echo-agent')).json();
if (byName.token !== allowed.token) fail(`resolving by name found the wrong agent: ${JSON.stringify(byName.id)}`);
const byStaleId = await (await resolve_(`${allowed.id.replace(/-[0-9a-f]{4}$/, '')}-0000`)).json();
if (byStaleId.token !== allowed.token) fail(`a dead id should resolve to its replacement, got ${JSON.stringify(byStaleId)}`);
const missing = await resolve_('never-connected-anything');
if (missing.status !== 404) fail(`an unknown key should 404, got ${missing.status}`);
const created = await (await resolve_('desktop-probe', true)).json();
if (!created.token || created.created !== true) fail(`create should mint an agent: ${JSON.stringify(created)}`);
if (created.servers !== '*') fail(`a created agent should reach every server, got ${JSON.stringify(created.servers)}`);
const again = await (await resolve_('desktop-probe', true)).json();
if (again.id !== created.id) fail('create should reuse the agent it made, not stack duplicates');
ok('an agent resolves by name, by a dead id, and is created on demand exactly once');

const proxy = spawn(
  process.execPath,
  ['--experimental-strip-types', join(ROOT, 'apps/daemon/src/index.ts'), '--stdio'],
  {
    env: { ...process.env, HYPERGATE_DIR: DIR, PORT: String(PORT), HYPERGATE_STDIO_AGENT: 'desktop-probe', HYPERGATE_NO_REMOTE_CATALOG: '1' },
    stdio: ['pipe', 'pipe', 'pipe'],
  },
);
let proxyErr = '';
let proxyOut = '';
proxy.stderr.on('data', (x) => (proxyErr += x));
// Snapshot stderr in the data handler, the instant the answer arrives. Sampling
// it from a 100ms poll (or after killing the child) lets a stderr write that
// came *after* the answer still count, which is how the ordering below passed
// by luck: the two were about a millisecond apart, and a slow runner lost.
let errWhenAnswered = null;
proxy.stdout.on('data', (x) => {
  proxyOut += x;
  if (errWhenAnswered === null && proxyOut.includes('"id":2')) errWhenAnswered = proxyErr;
});
const rpc = (msg) => proxy.stdin.write(`${JSON.stringify(msg)}\n`);
rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'smoke', version: '0' } } });
rpc({ jsonrpc: '2.0', method: 'notifications/initialized' });
rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
const proxied = await Promise.race([
  new Promise((r) => {
    const tick = setInterval(() => {
      const line = proxyOut.split('\n').find((l) => l.includes('"id":2'));
      if (line) {
        clearInterval(tick);
        r(JSON.parse(line));
      }
    }, 100);
  }),
  new Promise((r) => setTimeout(() => r('timeout'), 20_000)),
]);
proxy.kill();
if (proxied === 'timeout') fail(`the stdio proxy never answered tools/list: ${proxyErr}`);
// The proxy must finish attaching, and say which daemon it attached to, *before*
// it serves anything: a harness that acts on the first response and exits should
// still have a complete account of what it connected to.
if (!/resident daemon/.test(errWhenAnswered ?? ''))
  fail(`--stdio answered before saying it had attached to the resident daemon: ${JSON.stringify(errWhenAnswered)}`);
const proxiedTools = proxied.result.tools.map((t) => t.name);
if (!proxiedTools.includes('echo__echo')) fail(`the proxy did not expose the daemon's tools: ${JSON.stringify(proxiedTools)}`);
ok(`--stdio proxied to the running daemon (${proxiedTools.length} tool(s)) instead of starting its own servers`);

// ── stopping the daemon from the API (the UI's Stop button) ─────────────────
// Guards first: the route is the one that ends everything, so an unauthenticated
// caller and a foreign web page must both be turned away before we use it.
const masterAfter = await gwToken();
const noToken = await fetch(`${BASE}/api/shutdown`, { method: 'POST' });
if (noToken.status !== 401) fail(`shutdown without a token should 401, got ${noToken.status}`);
const agentToken = await fetch(`${BASE}/api/shutdown`, {
  method: 'POST',
  headers: { authorization: `Bearer ${allowed.token}` },
});
if (agentToken.status !== 401) fail(`an agent token must not stop the daemon, got ${agentToken.status}`);
const foreign = await fetch(`${BASE}/api/shutdown`, {
  method: 'POST',
  headers: { authorization: `Bearer ${masterAfter}`, origin: 'https://evil.example' },
});
if (foreign.status !== 403) fail(`a cross-origin page must not stop the daemon, got ${foreign.status}`);
ok('shutdown refuses no token, an agent token, and a foreign origin');

const exited = new Promise((r) => daemon.once('exit', r));
const stopRes = await fetch(`${BASE}/api/shutdown`, {
  method: 'POST',
  headers: { authorization: `Bearer ${masterAfter}`, origin: BASE },
});
const stopBody = await stopRes.json();
if (stopRes.status !== 200 || stopBody.ok !== true) fail(`shutdown was not accepted: ${stopRes.status} ${JSON.stringify(stopBody)}`);
const code = await Promise.race([exited, new Promise((r) => setTimeout(() => r('timeout'), 10_000))]);
if (code === 'timeout') fail('the daemon did not exit after accepting the shutdown');
if (await fetch(`${BASE}/health`).then((r) => r.ok).catch(() => false)) fail('the daemon is still answering after shutdown');
ok(`daemon stopped itself on request (exit ${code}, ${stopBody.servers} managed server(s) taken down)`);

await shutdown(daemon, DIR);
console.log('\nFeature smoke: all green');
process.exit(0);
