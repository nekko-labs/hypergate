// Smoke test: an app reaches this Mac's gateway through Nekko Cloud, end to end.
//
// Starts both halves itself and tears them down:
//   - the Nekko Cloud API in local dev mode (in-memory Postgres, fake Supabase
//     Auth), built from the nekko-agent checkout (NEKKO_AGENT_DIR, default
//     ../nekko-agent), on API_PORT;
//   - an isolated daemon on HG_PORT with a scratch HYPERGATE_DIR and HOME, the
//     shell stubbed out (so no keychain or login item is touched) and the echo
//     fixture server, pointed at that API.
// Then: signs the bridge in as a @nekkolabs.com account, turns it on, and acts as
// an app (DCR → authorize → token with PKCE → initialize → tools/list via the
// cloud's /mcp). Last, turns the bridge off and expects the offline copy.
//
//   node scripts/smoke-bridge.mjs
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { shutdown } from './smoke-lib.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const API_DIR = join(process.env.NEKKO_AGENT_DIR ?? resolve(ROOT, '../nekko-agent'), 'apps/nekko-agent-api');
const API_PORT = Number(process.env.API_PORT ?? 4331);
const HG_PORT = Number(process.env.HG_PORT ?? 7790);
const API = `http://127.0.0.1:${API_PORT}`;
const HG = `http://127.0.0.1:${HG_PORT}`;
const CODE = '123456';
const EMAIL = 'smoke@nekkolabs.com';
const REDIRECT = 'http://localhost:9/cb';
const OFFLINE = "Your Mac's Hypergate is offline. Open Hypergate on your Mac and try again.";
const SHELL_STUB = '/usr/bin/false';

// Checked before anything is spawned: without the stub the daemon would use the real keychain.
if (!existsSync(SHELL_STUB)) {
  console.error(`✗ ${SHELL_STUB} is missing; it stands in for the shell so the real keychain is never touched`);
  process.exit(1);
}
const listening = (port) =>
  new Promise((r) => {
    const s = createConnection({ host: '127.0.0.1', port }, () => (s.destroy(), r(true)));
    s.on('error', () => r(false));
  });
for (const port of [API_PORT, HG_PORT]) {
  if (await listening(port)) {
    console.error(`✗ something already listens on ${port}; stop it or set API_PORT / HG_PORT`);
    process.exit(1);
  }
}

const DIR = mkdtempSync(join(tmpdir(), 'hypergate-smoke-bridge-'));
mkdirSync(join(DIR, 'home'));

let api;
let daemon;
let stopping;
// Idempotent: stops only the two children this script spawned, then removes DIR.
const teardown = () =>
  (stopping ??= (async () => {
    await shutdown(daemon, DIR);
    await shutdown(api, DIR);
  })());
const fail = async (msg) => {
  console.error(`✗ ${msg}`);
  await teardown();
  process.exit(1);
};
for (const event of ['uncaughtException', 'unhandledRejection', 'SIGINT', 'SIGTERM']) {
  process.on(event, (e) => void fail(e instanceof Error ? e.stack : String(e)));
}
const ok = (msg) => console.log(`ok  ${msg}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, tries = 50) => {
  for (let i = 0; i < tries; i++) {
    const v = await fn().catch(() => undefined);
    if (v) return v;
    await sleep(200);
  }
  return undefined;
};
const post = (url, body, headers = {}) =>
  fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
const form = (url, fields) =>
  fetch(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields), redirect: 'manual' });
const hidden = (html, name) => html.match(new RegExp(`name="${name}" value="([^"]+)"`))?.[1];

// ── the Cloud API ───────────────────────────────────────────────────────────
const build = spawnSync('npm', ['run', 'build'], { cwd: API_DIR, stdio: ['ignore', 'ignore', 'inherit'] });
if (build.status !== 0) await fail(`could not build the API in ${API_DIR}`);
api = spawn(process.execPath, ['dist/dev/local.js'], {
  cwd: API_DIR,
  env: { ...process.env, PORT: String(API_PORT), DEV_CODE: CODE },
  stdio: ['ignore', 'ignore', 'inherit'],
});
if (!(await waitFor(() => fetch(`${API}/v1/auth/config`).then((r) => r.ok)))) await fail('API did not come up');
ok(`cloud API up on ${API}`);

// ── the daemon ──────────────────────────────────────────────────────────────
daemon = spawn(process.execPath, ['--experimental-strip-types', join(ROOT, 'apps/daemon/src/index.ts')], {
  env: {
    ...process.env,
    HOME: join(DIR, 'home'),
    HYPERGATE_DIR: DIR,
    HYPERGATE_PORT: String(HG_PORT),
    HYPERGATE_CLOUD_API: API,
    HYPERGATE_BRIDGE_URL: `ws://127.0.0.1:${API_PORT}/v1/hypergate/bridge`,
    // A shell that fails every call: no keychain reads or writes (the gateway
    // and cloud tokens fall back to files in DIR), no login item, no prompts.
    HYPERGATE_SHELL_BIN: SHELL_STUB,
    HYPERGATE_NO_KEYCHAIN: '1',
    HYPERGATE_NO_AUTHORIZE: '1',
    HYPERGATE_NO_NOTIFY: '1',
    HYPERGATE_NO_WATCH: '1',
  },
  stdio: ['ignore', 'ignore', 'inherit'],
});
if (!(await waitFor(() => fetch(`${HG}/health`).then((r) => r.ok)))) await fail('daemon did not come up');
const MASTER = { authorization: `Bearer ${readFileSync(join(DIR, 'gateway-token'), 'utf8').trim()}` };
ok(`isolated daemon up on ${HG}`);

const added = await (
  await post(
    `${HG}/api/servers`,
    {
      id: 'echo',
      name: 'Echo',
      runtime: 'process',
      command: process.execPath,
      args: [join(ROOT, 'packages/core/src/fixtures/echo-server.mjs')],
      enabled: true,
    },
    MASTER,
  )
).json();
if (added.state !== 'ready') await fail(`echo server not ready: ${JSON.stringify(added)}`);
ok('echo server added');

// ── sign the bridge in (what the Settings card does) and turn it on ─────────
const { supabaseUrl } = await (await fetch(`${API}/v1/auth/config`)).json();
if (!(await post(`${supabaseUrl}/auth/v1/otp`, { email: EMAIL })).ok) await fail('otp refused');
const verified = await (await post(`${supabaseUrl}/auth/v1/verify`, { email: EMAIL, token: CODE, type: 'email' })).json();
const session = await post(`${API}/v1/auth/session`, { accessToken: verified.access_token, label: 'Hypergate smoke', purpose: 'hypergate-bridge' });
const { token: bridgeToken } = await session.json();
if (session.status !== 201 || !bridgeToken) await fail(`bridge token not issued: ${session.status}`);
ok('bridge token issued');

const signIn = await post(`${HG}/api/cloud-bridge/session`, { token: bridgeToken, email: EMAIL }, MASTER);
if (!signIn.ok) await fail(`daemon sign-in refused: ${signIn.status} ${await signIn.text()}`);
const on = await fetch(`${HG}/api/cloud-bridge`, { method: 'PUT', headers: { 'content-type': 'application/json', ...MASTER }, body: JSON.stringify({ enabled: true }) });
if (!on.ok) await fail(`bridge would not turn on: ${on.status} ${await on.text()}`);
const connected = await waitFor(() => fetch(`${HG}/api/cloud-bridge`).then((r) => r.json()).then((s) => s.state === 'connected' && s));
if (!connected) await fail(`bridge never connected: ${JSON.stringify(await (await fetch(`${HG}/api/cloud-bridge`)).json())}`);
ok(`bridge connected as ${connected.email}`);

// ── an app connects: DCR, authorize, token ──────────────────────────────────
const reg = await post(`${API}/oauth/register`, { client_name: 'Smoke', redirect_uris: [REDIRECT] });
const { client_id } = await reg.json();
if (reg.status !== 201 || !client_id) await fail(`DCR failed: ${reg.status}`);
ok('DCR');

const verifier = randomBytes(32).toString('base64url');
const challenge = createHash('sha256').update(verifier).digest('base64url');
const q = new URLSearchParams({ response_type: 'code', client_id, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256', state: 'nyaa' });
const page1 = await (await fetch(`${API}/oauth/authorize?${q}`)).text();
const req = hidden(page1, 'req');
if (!req) await fail(`no req on the authorize page: ${page1.slice(0, 300)}`);
const page2 = await form(`${API}/oauth/authorize/email`, { req, email: EMAIL });
if (page2.status !== 200) await fail(`email step: ${page2.status} ${await page2.text()}`);
const page3 = await form(`${API}/oauth/authorize/code`, { req, email: EMAIL, code: CODE });
const consent = hidden(await page3.text(), 'consent');
if (page3.status !== 200 || !consent) await fail(`code step: ${page3.status}`);
const allow = await form(`${API}/oauth/authorize/consent`, { consent, decision: 'allow' });
const back = new URL(allow.headers.get('location') ?? 'about:blank');
const code = back.searchParams.get('code');
if (allow.status !== 302 || `${back.origin}${back.pathname}` !== REDIRECT || back.searchParams.get('state') !== 'nyaa' || !code) {
  await fail(`consent did not redirect back with a code: ${allow.status} ${back.origin}${back.pathname}`);
}
ok('authorize (email, code, Allow)');

const tokenRes = await form(`${API}/oauth/token`, { grant_type: 'authorization_code', client_id, code, code_verifier: verifier, redirect_uri: REDIRECT });
const { access_token } = await tokenRes.json();
if (tokenRes.status !== 200 || !access_token?.startsWith('hga_')) await fail(`token exchange: ${tokenRes.status}`);
ok('token with PKCE');

// ── MCP through the cloud ───────────────────────────────────────────────────
let rpcId = 0;
const mcp = async (method, params) => {
  const res = await post(`${API}/mcp`, { jsonrpc: '2.0', id: ++rpcId, method, params }, { authorization: `Bearer ${access_token}`, accept: 'application/json, text/event-stream' });
  return { status: res.status, body: await res.json().catch(() => null) };
};
const init = await mcp('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '0' } });
if (init.status !== 200 || !init.body?.result?.serverInfo) await fail(`initialize: ${JSON.stringify(init)}`);
ok('initialize');

const list = await mcp('tools/list', {});
const names = (list.body?.result?.tools ?? []).map((t) => t.name);
if (!names.length) await fail(`tools/list empty: ${JSON.stringify(list)}`);
if (!names.includes('echo__echo')) await fail(`echo__echo missing: ${names.join(', ')}`);
if (names.includes('hypergate__credential_env')) await fail('hypergate__credential_env reached a remote app');
ok(`tools/list (${names.length} tools, no hypergate__credential_env)`);

const clients = await (await fetch(`${HG}/api/clients`, { headers: MASTER })).json();
if (!clients.some((c) => c.name === 'Smoke (via Nekko Cloud)')) await fail(`no remote agent: ${clients.map((c) => c.name).join(', ')}`);
ok('remote agent "Smoke (via Nekko Cloud)" in /api/clients');

// ── bridge off: the app gets the offline copy ───────────────────────────────
const off = await fetch(`${HG}/api/cloud-bridge`, { method: 'PUT', headers: { 'content-type': 'application/json', ...MASTER }, body: JSON.stringify({ enabled: false }) });
if (!off.ok) await fail(`bridge would not turn off: ${off.status}`);
const offline = await waitFor(() => mcp('tools/list', {}).then((r) => r.body?.error?.message === OFFLINE && r));
if (!offline) await fail(`no offline copy: ${JSON.stringify(await mcp('tools/list', {}))}`);
ok('bridge off: tools/list gets the offline copy');

await teardown();
console.log('\nCloud bridge smoke: all green');
process.exit(0);
