import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { GithubLoginStatus } from '@hypergate/shared';
import { GithubLogin, GITHUB_LOGIN_SCOPES, type GithubLoginDeps } from './github-login.ts';

// A stand-in for gh, run with this test's own node binary. `auth login` prints
// what the real gh prints without a terminal, records its argv and env, writes
// hosts.yml into GH_CONFIG_DIR the way --insecure-storage does, and exits per
// FAKE_GH_MODE. `auth token` reads the token back out of that folder.
const FAKE_GH = `
const fs = require('node:fs');
const path = require('node:path');
const [cmd, sub] = process.argv.slice(2);
const dir = process.env.GH_CONFIG_DIR;
const mode = process.env.FAKE_GH_MODE || 'ok';
if (cmd === 'auth' && sub === 'login') {
  fs.writeFileSync(process.env.FAKE_GH_RECORD, JSON.stringify({ argv: process.argv.slice(2), ghToken: process.env.GH_TOKEN ?? null, configDir: dir, hadConfig: fs.existsSync(path.join(dir, 'config.yml')) }));
  process.stderr.write('! One-time code (ABCD-1234) copied to clipboard\\n');
  process.stderr.write('Open this URL to continue in your web browser: https://github.com/login/device\\n');
  if (mode === 'hang') { setInterval(() => {}, 1000); return; }
  setTimeout(() => {
    if (mode === 'deny') { process.stderr.write('error: access_denied\\n'); process.exit(1); }
    fs.writeFileSync(path.join(dir, 'hosts.yml'), 'github.com:\\n    oauth_token: gho_faketoken123\\n    user: octo\\n    git_protocol: https\\n');
    process.stderr.write('✓ Logged in as octo\\n');
    process.exit(0);
  }, 150);
} else if (cmd === 'auth' && sub === 'token') {
  const m = /oauth_token: (\\S+)/.exec(fs.readFileSync(path.join(dir, 'hosts.yml'), 'utf8'));
  process.stdout.write(m[1] + '\\n');
} else { process.exit(2); }
`;

const setup = (mode: 'ok' | 'deny' | 'hang', extra: Partial<GithubLoginDeps> = {}) => {
  const root = mkdtempSync(join(tmpdir(), 'hg-ghlogin-'));
  const script = join(root, 'fake-gh.cjs');
  writeFileSync(script, FAKE_GH);
  const record = join(root, 'record.json');
  const realConfigDir = join(root, 'real-gh');
  mkdirSync(realConfigDir);
  writeFileSync(join(realConfigDir, 'config.yml'), 'telemetry: disabled\n');
  const stored: { token: string; login?: string }[] = [];
  const tmpRoot = join(root, 'tmp');
  const login = new GithubLogin({
    gh: () => ({ file: process.execPath, args: [script] }),
    tmpRoot,
    realConfigDir,
    env: { ...process.env, FAKE_GH_MODE: mode, FAKE_GH_RECORD: record, GH_TOKEN: 'ghp_should_not_leak' },
    store: async (token, who) => {
      stored.push({ token, login: who });
      return { credentialId: 'github-login', replaced: false, restarted: [] };
    },
    ...extra,
  });
  return { login, stored, tmpRoot, record };
};

const settled = (login: GithubLogin, timeoutMs = 10_000): Promise<GithubLoginStatus> =>
  new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = (): void => {
      const s = login.snapshot();
      if (!login.busy()) return resolve(s);
      if (Date.now() - started > timeoutMs) return reject(new Error('sign-in never settled'));
      setTimeout(tick, 20);
    };
    tick();
  });

const waitFor = async (cond: () => boolean, timeoutMs = 5000): Promise<void> => {
  const started = Date.now();
  while (!cond()) {
    if (Date.now() - started > timeoutMs) throw new Error('condition never held');
    await new Promise((r) => setTimeout(r, 20));
  }
};

const leftovers = (tmpRoot: string): string[] => (existsSync(tmpRoot) ? readdirSync(tmpRoot) : []);

describe('GithubLogin', () => {
  it('shows the one-time code, stores the token gh minted, and deletes the throwaway folder', async () => {
    const { login, stored, tmpRoot, record } = setup('ok');
    const first = login.start();
    expect(first.state).toBe('waiting');
    expect(first.scopes).toEqual([...GITHUB_LOGIN_SCOPES]);
    await waitFor(() => login.snapshot().code === 'ABCD-1234');
    expect(login.snapshot().verificationUrl).toBe('https://github.com/login/device');

    const done = await settled(login);
    expect(done.state).toBe('done');
    expect(done.login).toBe('octo');
    expect(done.credentialId).toBe('github-login');
    expect(done.code).toBeUndefined();
    expect(JSON.stringify(done)).not.toContain('gho_');
    expect(stored).toEqual([{ token: 'gho_faketoken123', login: 'octo' }]);
    expect(leftovers(tmpRoot)).toEqual([]);

    const seen = JSON.parse(readFileSync(record, 'utf8')) as { argv: string[]; ghToken: string | null; configDir: string; hadConfig: boolean };
    // Documented gh flags only; the token stays out of the keyring and does not expire under the vault.
    expect(seen.argv).toEqual(
      expect.arrayContaining(['--web', '--insecure-storage', '--expiring=false', '--skip-ssh-key', '--git-protocol', 'https', '--scopes', 'workflow']),
    );
    expect(seen.ghToken).toBeNull();
    expect(seen.configDir.startsWith(tmpRoot)).toBe(true);
    expect(seen.hadConfig).toBe(true);
  });

  it('stores nothing when GitHub refuses, and reports gh\'s own reason', async () => {
    const { login, stored, tmpRoot } = setup('deny');
    login.start();
    const done = await settled(login);
    expect(done.state).toBe('failed');
    expect(done.error).toContain('access_denied');
    expect(stored).toEqual([]);
    expect(leftovers(tmpRoot)).toEqual([]);
  });

  it('cancels a sign-in in progress and cleans up', async () => {
    const { login, stored, tmpRoot } = setup('hang');
    login.start();
    await waitFor(() => !!login.snapshot().code);
    expect(login.cancel().state).toBe('cancelled');
    expect(stored).toEqual([]);
    expect(leftovers(tmpRoot)).toEqual([]);
  });

  it('gives up when the code expires', async () => {
    const { login, stored, tmpRoot } = setup('hang', { timeoutMs: 300 });
    login.start();
    const done = await settled(login);
    expect(done.state).toBe('failed');
    expect(done.error).toMatch(/expired/);
    expect(stored).toEqual([]);
    expect(leftovers(tmpRoot)).toEqual([]);
  });

  it('runs one sign-in at a time', async () => {
    const { login } = setup('hang');
    login.start();
    expect(() => login.start()).toThrow(/already in progress/);
    login.cancel();
  });

  it('says so when gh is not installed', () => {
    const { login } = setup('ok', { gh: () => undefined });
    expect(() => login.start()).toThrow(/not installed/);
    expect(login.snapshot().state).toBe('idle');
  });

  it('reports a store failure without leaving the token behind', async () => {
    const { login, tmpRoot } = setup('ok', {
      store: async () => {
        throw new Error('vault is locked');
      },
    });
    login.start();
    const done = await settled(login);
    expect(done.state).toBe('failed');
    expect(done.error).toBe('vault is locked');
    expect(leftovers(tmpRoot)).toEqual([]);
  });
});
