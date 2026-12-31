// Smoke test for "use a browser sign-in from a command": `hypergate run --with
// gmail` gets a fresh short-lived Google access token, never the refresh token,
// under the same grants, lockdown and audit as any key.
//
// No real Google here. A daemon on a scratch port and data dir is seeded with a
// Gmail server that already holds a (fake) sign-in, and its token endpoint is
// pointed at a loopback server that plays Google's. HYPERGATE_NO_KEYCHAIN keeps
// every secret in the scratch dir.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { shutdown, removeDir } from './smoke-lib.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 7921;
const FAKE_GOOGLE_PORT = 7922;
const BASE = `http://localhost:${PORT}`;
const DIR = mkdtempSync(join(tmpdir(), 'hypergate-signin-'));
const REFRESH = '1//smoke-refresh-token-0123456789';
const GRANTED = 'https://www.googleapis.com/auth/gmail.readonly';

const ok = (m) => console.log(`✓ ${m}`);
let daemon;
let fake;
const fail = (m) => {
  console.error(`✗ ${m}`);
  daemon?.kill();
  fake?.close();
  removeDir(DIR);
  process.exit(1);
};

// ── a stand-in for oauth2.googleapis.com/token ──────────────────────────────
let refreshes = 0;
const seenBodies = [];
fake = createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    seenBodies.push(body);
    res.setHeader('content-type', 'application/json');
    if (body.includes('dead')) {
      res.statusCode = 400;
      return res.end(JSON.stringify({ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }));
    }
    refreshes += 1;
    res.end(JSON.stringify({ access_token: `ya29.smoke-access-${refreshes}`, expires_in: 3599, scope: GRANTED, token_type: 'Bearer' }));
  });
});
await new Promise((r) => fake.listen(FAKE_GOOGLE_PORT, '127.0.0.1', r));

// ── seed: a Gmail server holding a sign-in, and the OAuth client it used ─────
mkdirSync(join(DIR, 'oauth'), { recursive: true });
writeFileSync(
  join(DIR, 'servers.json'),
  JSON.stringify([
    {
      id: 'gmail', name: 'Gmail', runtime: 'remote', command: '', url: 'https://gmailmcp.googleapis.com/mcp/v1',
      transport: 'http', auth: 'oauth', scope: GRANTED, enabled: false,
    },
    {
      id: 'gmail-work', name: 'Gmail (work)', runtime: 'remote', command: '', url: 'https://gmailmcp.googleapis.com/mcp/v1',
      transport: 'http', auth: 'oauth', scope: GRANTED, enabled: false,
    },
  ]),
);
writeFileSync(
  join(DIR, 'oauth', 'gmail.json'),
  JSON.stringify({ tokens: JSON.stringify({ access_token: 'ya29.stale', refresh_token: REFRESH, token_type: 'Bearer', scope: GRANTED }) }),
);
writeFileSync(
  join(DIR, 'oauth', 'gmail-work.json'),
  JSON.stringify({ tokens: JSON.stringify({ access_token: 'ya29.stale', refresh_token: '1//dead-token', token_type: 'Bearer', scope: GRANTED }) }),
);
writeFileSync(join(DIR, 'oauth', 'gmail-work.app.json'), JSON.stringify({ client_id: 'smoke-client.apps.googleusercontent.com', client_secret: 'smoke-client-secret' }));
writeFileSync(join(DIR, 'oauth', 'gmail.app.json'), JSON.stringify({ client_id: 'smoke-client.apps.googleusercontent.com', client_secret: 'smoke-client-secret' }));

daemon = spawn(process.execPath, ['--experimental-strip-types', join(ROOT, 'apps/daemon/src/index.ts')], {
  env: {
    ...process.env,
    HYPERGATE_DIR: DIR,
    PORT: String(PORT),
    HYPERGATE_NO_KEYCHAIN: '1',
    HYPERGATE_NO_AUTHORIZE: '1',
    HYPERGATE_NO_REMOTE_CATALOG: '1',
    HYPERGATE_TEST_TOKEN_URL: `http://127.0.0.1:${FAKE_GOOGLE_PORT}/token`,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
daemon.stdout.on('data', (d) => (log += d));
daemon.stderr.on('data', (d) => (log += d));
for (let i = 0; i < 100; i += 1) {
  try {
    if ((await fetch(`${BASE}/health`)).ok) break;
  } catch {
    /* not up yet */
  }
  await new Promise((r) => setTimeout(r, 100));
}
const token = (await (await fetch(`${BASE}/api/gateway`)).json()).token;
const master = { 'content-type': 'application/json', authorization: `Bearer ${token}` };
const resolveAs = (body, bearer = token) =>
  fetch(`${BASE}/api/credentials/resolve`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${bearer}` }, body: JSON.stringify(body),
  });

// The sign-in is a credential row with no value.
const rows = await (await fetch(`${BASE}/api/credentials`)).json();
const row = rows.find((r) => r.id === 'gmail');
if (!row || row.envVar !== 'GOOGLE_ACCESS_TOKEN' || row.signin?.provider !== 'google') fail(`the sign-in should appear as a credential: ${JSON.stringify(rows)}`);
if (JSON.stringify(rows).includes(REFRESH) || JSON.stringify(rows).includes('ya29.')) fail('the credential list carries a token');
ok('a connected Gmail sign-in is a credential row (no value), env GOOGLE_ACCESS_TOKEN');

// An agent: no grant yet.
const agent = await (await fetch(`${BASE}/api/clients`, { method: 'POST', headers: master, body: JSON.stringify({ name: 'signin-agent' }) })).json();
const refused = await resolveAs({ ids: ['gmail'] }, agent.token);
const refusedBody = await refused.json();
if (refused.status !== 403 || refusedBody.code !== 'not_allowed') fail(`no grant should be not_allowed: ${refused.status} ${JSON.stringify(refusedBody)}`);
if (refreshes !== 0) fail('a refused request must not reach Google');
ok('without a grant: 403 not_allowed, and Google is never asked');

// --check never injects.
const check = await (await resolveAs({ agent: 'signin-agent', ids: ['gmail'], check: true })).text();
if (check.includes('ya29.') || check.includes('GOOGLE_ACCESS_TOKEN')) fail(`check leaked: ${check}`);
const grant = await fetch(`${BASE}/api/clients/${agent.id}/credentials/gmail`, { method: 'POST', headers: master, body: JSON.stringify({ allowed: true }) });
if (grant.status !== 200) fail(`granting the sign-in failed: ${grant.status}`);
const checkGranted = await (await resolveAs({ ids: ['gmail'], check: true }, agent.token)).text();
if (!JSON.parse(checkGranted).ok || checkGranted.includes('ya29.')) fail(`check for a granted sign-in: ${checkGranted}`);
if (refreshes !== 0) fail('check must not mint a token');
ok('--check answers without minting or returning a token');

// Granted: a fresh access token, never the refresh token.
const granted = await resolveAs({ ids: ['gmail'] }, agent.token);
const grantedText = await granted.text();
const grantedBody = JSON.parse(grantedText);
if (granted.status !== 200 || !String(grantedBody.env?.GOOGLE_ACCESS_TOKEN).startsWith('ya29.smoke-access-')) fail(`granted resolve: ${granted.status} ${grantedText}`);
if (grantedText.includes(REFRESH) || JSON.stringify(Object.keys(grantedBody.env)) !== '["GOOGLE_ACCESS_TOKEN"]') fail(`only the access token may be returned: ${grantedText}`);
if (!seenBodies[0].includes('grant_type=refresh_token') || !seenBodies[0].includes('client_id=smoke-client')) fail(`the refresh request: ${seenBodies[0]}`);
const again = await (await resolveAs({ ids: ['gmail'] }, agent.token)).json();
if (again.env.GOOGLE_ACCESS_TOKEN !== grantedBody.env.GOOGLE_ACCESS_TOKEN || refreshes !== 1) fail('a second run should reuse the unexpired token');
ok('a granted agent gets a fresh GOOGLE_ACCESS_TOKEN (refresh token stays in the daemon, token reused until near expiry)');

// A bare `hypergate run` (no --with) never carries the sign-in.
const bare = await (await resolveAs({ agent: 'signin-agent' })).json();
if (bare.env?.GOOGLE_ACCESS_TOKEN || (bare.used ?? []).includes('gmail')) fail(`a bare run must not inject the sign-in: ${JSON.stringify(bare.used)}`);
ok('a run with no --with never gets the Google token');

// The agent's own view never carries a value.
const mcpCall = async (name, args) => {
  await fetch(`${BASE}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${agent.token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'signin-agent', version: '0' } } }) });
  const r = await fetch(`${BASE}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${agent.token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args } }) });
  return r.text();
};
const envText = await mcpCall('hypergate__credential_env', { id: 'gmail' });
if (envText.includes('ya29.') || envText.includes(REFRESH) || !envText.includes('hypergate run')) fail(`credential_env must point at hypergate run, not return a value: ${envText}`);
ok('credential_env for a sign-in returns the run line, never a token');

// Lockdown applies: a program has to be bound.
await fetch(`${BASE}/api/lockdown`, { method: 'POST', headers: master, body: JSON.stringify({ enabled: true }) });
const writer = await resolveAs({ ids: ['gmail'], program: join(DIR, 'gh'), args: ['auth', 'login'] }, agent.token);
const denied = await writer.json();
if (writer.status !== 403 || denied.code !== 'login_writer' || 'env' in denied) fail('login writer must be refused without returning credentials');
ok('login writer refused at the resolve endpoint');
const locked = await resolveAs({ ids: ['gmail'], program: join(DIR, 'curl'), args: [] }, agent.token);
const lockedBody = await locked.json();
if (locked.status !== 403 || lockedBody.code !== 'not_bound' || JSON.stringify(lockedBody).includes('ya29.')) fail(`lockdown should refuse an unbound program: ${locked.status} ${JSON.stringify(lockedBody)}`);
const viaShell = await resolveAs({ ids: ['gmail'], program: join(DIR, 'sh'), args: ['-c', 'env'] }, agent.token);
if (viaShell.status !== 403) fail(`a shell must be refused under lockdown: ${viaShell.status}`);
ok('lockdown: an unbound program and a shell are refused for the Google token');
await fetch(`${BASE}/api/lockdown`, { method: 'POST', headers: master, body: JSON.stringify({ enabled: false }) });

// Audited like any fetch.
const usage = await (await fetch(`${BASE}/api/usage/events?limit=50`)).json();
if (!usage.some((e) => e.tool === 'credential_run' && e.client === 'signin-agent' && e.ok)) fail(`the Google token fetch is not in the audit trail: ${JSON.stringify(usage.slice(0, 3))}`);
if (usage.some((e) => e.tool === 'credential_value')) fail('a sign-in is never shown to an agent, so it must not be counted as shown');
ok('the fetch is recorded as a key used by a command');

// Signed out: Google says the grant is dead. Exit 78 territory: not set up.
const deadCheck = await resolveAs({ ids: ['gmail-work'], check: true });
if (deadCheck.status !== 200) fail(`before Google says no, a signed-in check passes: ${deadCheck.status}`);
const dead = await resolveAs({ ids: ['gmail-work'] });
const deadBody = await dead.json();
if (dead.status !== 404 || deadBody.code !== 'not_set_up' || deadBody.id !== 'gmail-work' || !deadBody.error.includes('signed out')) fail(`a revoked sign-in is not_set_up: ${dead.status} ${JSON.stringify(deadBody)}`);
if (JSON.stringify(deadBody).includes('1//dead') || JSON.stringify(deadBody).includes('ya29.')) fail('the signed-out refusal leaked a token');
const deadAgain = await resolveAs({ ids: ['gmail-work'], check: true });
if (deadAgain.status !== 404) fail(`once Google refuses, the sign-in reads as signed out: ${deadAgain.status}`);
ok('a sign-in Google no longer honours is "not set up" (404), and stays that way until the person signs in again');

// Never connected: no row, so not set up.
const never = await resolveAs({ ids: ['outlook'] });
const neverBody = await never.json();
if (never.status !== 404 || neverBody.code !== 'not_set_up') fail(`never connected should be not_set_up: ${JSON.stringify(neverBody)}`);
ok('a sign-in that was never made is "not set up" (404)');

// Permissions: read-only until the person turns one on.
const perms = await (await fetch(`${BASE}/api/servers/gmail/permissions`)).json();
const compose = perms.permissions?.find((p) => p.id === 'compose');
if (!compose || compose.enabled !== false || !/send/i.test(compose.description)) fail(`compose should be off and worded plainly: ${JSON.stringify(perms)}`);
ok('Gmail starts read-only: drafting and sending is a separate, off permission');

// No token in the daemon's own log.
if (log.includes('ya29.') || log.includes(REFRESH) || log.includes('smoke-client-secret')) fail('a token or secret reached the daemon log');
ok('no token or client secret in the daemon log');

daemon.kill();
fake.close();
await shutdown(daemon, DIR);
console.log('\nSign-in smoke: all green');
