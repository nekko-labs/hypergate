// Smoke test for signing in to a hosted MCP server in the browser: what the
// connecting page is told at each step, and the ways it can end.
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startFake } from './fake-oauth-mcp.mjs';
import { removeDir } from './smoke-lib.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 7931;
const BASE = `http://localhost:${PORT}`;
const DIR = mkdtempSync(join(tmpdir(), 'hypergate-connect-'));
const fake = await startFake(7932, { delay: 400 });
const daemon = spawn(process.execPath, ['--experimental-strip-types', join(ROOT, 'apps/daemon/src/index.ts')], {
  env: { ...process.env, HYPERGATE_DIR: DIR, PORT: String(PORT), HYPERGATE_NO_KEYCHAIN: '1', HYPERGATE_NO_AUTHORIZE: '1', HYPERGATE_NO_REMOTE_CATALOG: '1', HYPERGATE_NO_RAISE: '1', HYPERGATE_NO_NOTIFY: '1' },
  stdio: 'ignore',
});
const end = (code) => { daemon.kill(); fake.close(); setTimeout(() => { removeDir(DIR); process.exit(code); }, 300); };
const ok = (m) => console.log(`✓ ${m}`);
const check = (good, m) => { if (!good) throw new Error(m); ok(m); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const post = (path, body = {}) => fetch(BASE + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
const signin = () => fetch(`${BASE}/api/servers/posthog/signin`).then((r) => r.json());
const until = async (phase) => {
  const seen = [];
  for (let i = 0; i < 200; i += 1) {
    const s = await signin();
    if (seen.at(-1) !== s.phase) seen.push(s.phase);
    if (s.phase === phase) return { s, seen };
    await sleep(40);
  }
  throw new Error(`never reached ${phase}: ${seen}`);
};
/** What the browser does: the provider answers with a redirect to the callback. */
const browser = async (authUrl, answer = '') => {
  const back = (await fetch(authUrl + answer, { redirect: 'manual' })).headers.get('location');
  return (await fetch(back, { redirect: 'manual' })).headers.get('location');
};

try {
  for (let i = 0; i < 100; i += 1) { if (await fetch(`${BASE}/health`).then((r) => r.ok, () => false)) break; await sleep(100); }
  const added = await post('/api/servers', { id: 'posthog', name: 'PostHog', runtime: 'remote', command: '', url: `${fake.base}/mcp`, transport: 'http', auth: 'oauth' });
  check(!!added.authUrl, 'adding the server starts a sign-in');
  check((await signin()).phase === 'waiting', 'it waits for the browser');

  check(await browser(added.authUrl, '&answer=no') === '/?signin=posthog', 'a refusal returns to the connecting page');
  check((await signin()).phase === 'denied', 'and says it was not approved');

  const again = await post('/api/servers/posthog/authorize');
  const landed = await browser(again.authUrl);
  check(landed === '/?signin=posthog', 'approval returns without the code in the address');
  const { s, seen } = await until('connected');
  check(['signing-in', 'connecting', 'tools', 'connected'].every((p) => seen.includes(p)), `each step is reported: ${seen.join(', ')}`);
  check(s.tools === 3 && s.appId === 'posthog' && s.ready, 'the result names the app and its tools');
  check((await fetch(`${BASE}/oauth/callback?code=x&state=old`, { redirect: 'manual' })).headers.get('location') === '/?signin=', 'an old link is reported as expired');

  await post('/api/servers/posthog/stop');
  fake.state.down = true;
  await post('/api/servers/posthog/start');
  check((await signin()).phase === 'unreachable', 'a server that does not answer is not a failed sign-in');
  fake.state.down = false;
  await post('/api/servers/posthog/start');
  check((await signin()).phase === 'connected', 'trying again needs no second sign-in');

  check((await post('/api/open', { serverId: 'posthog' })).opened === 'none', 'open says when no window came forward');
  const first = await fetch(`${BASE}/api/open`).then((r) => r.json());
  const second = await fetch(`${BASE}/api/open`).then((r) => r.json());
  check(first.serverId === 'posthog' && !second.serverId, 'the window reads which app to show once');
  const cross = await fetch(`${BASE}/api/open`, { method: 'POST', headers: { origin: 'https://evil.test' }, body: '{}' });
  check(cross.status === 403, 'another site cannot raise the window');
  end(0);
} catch (e) {
  console.error(`✗ ${e instanceof Error ? e.message : e}`);
  end(1);
}
