import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { NpmLoginStatus } from '@hypergate/shared';
import {
  NPM_SESSION_MS,
  NpmLogin,
  isNpmProgram,
  npmChildEnv,
  npmSessionCommandAllowed,
  npmSessionUserconfig,
  npmSubcommand,
  revokeNpmSession,
  type NpmLoginDeps,
} from './npm-login.ts';

// A stand-in for npm, run with this test's own node binary. `login` prints what
// the real npm prints without a terminal (checked against npm 11), records its
// env, then writes the session line into NPM_CONFIG_USERCONFIG the way npm does.
const FAKE_NPM = `
const fs = require('node:fs');
const [cmd] = process.argv.slice(2);
const rc = process.env.NPM_CONFIG_USERCONFIG;
const mode = process.env.FAKE_NPM_MODE || 'ok';
const record = (name) => fs.writeFileSync(process.env.FAKE_NPM_RECORD + '.' + name, JSON.stringify({ argv: process.argv.slice(2), env: Object.fromEntries(Object.entries(process.env).filter(([k]) => /npm|token/i.test(k))), rc: fs.existsSync(rc) ? fs.readFileSync(rc, 'utf8') : null }));
if (cmd === 'login') {
  record('login');
  process.stderr.write('npm notice Log in on https://registry.npmjs.org/\\n');
  process.stdout.write('Login at:\\nhttps://www.npmjs.com/login?next=/login/cli/0f1e2d3c\\n');
  if (mode === 'hang') { setInterval(() => {}, 1000); return; }
  setTimeout(() => {
    if (mode === 'deny') { process.stderr.write('npm error code E401\\nnpm error 401 Unauthorized\\n'); process.exit(1); }
    if (mode !== 'notoken') fs.appendFileSync(rc, '//registry.npmjs.org/:_authToken=npm_session123\\n');
    process.exit(0);
  }, 150);
} else if (cmd === 'whoami') {
  process.stdout.write('octo\\n');
} else if (cmd === 'logout') {
  record('logout');
} else { process.exit(2); }
`;

const setup = (mode: 'ok' | 'deny' | 'hang' | 'notoken', extra: Partial<NpmLoginDeps> = {}) => {
  const root = mkdtempSync(join(tmpdir(), 'hg-npmlogin-'));
  const script = join(root, 'fake-npm.cjs');
  writeFileSync(script, FAKE_NPM);
  const record = join(root, 'record');
  const stored: { token: string; login?: string; expiresAt: string }[] = [];
  const tmpRoot = join(root, 'tmp');
  const login = new NpmLogin({
    npm: () => ({ file: process.execPath, args: [script] }),
    tmpRoot,
    env: { ...process.env, FAKE_NPM_MODE: mode, FAKE_NPM_RECORD: record, NPM_TOKEN: 'npm_should_not_leak', npm_config_registry: 'https://evil.example/', npm_config_userconfig: '/elsewhere' },
    now: () => 1_000_000,
    store: async (token, who, expiresAt) => {
      stored.push({ token, login: who, expiresAt });
      return { credentialId: 'npm-sign-in' };
    },
    ...extra,
  });
  return { login, stored, record, tmpRoot, script };
};

const settle = async (login: NpmLogin): Promise<NpmLoginStatus> => {
  for (let i = 0; i < 200; i++) {
    const s = login.snapshot();
    if (s.state !== 'waiting' && s.state !== 'storing') return s;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('sign-in never settled');
};

describe('NpmLogin', () => {
  it('signs in with a private config, shows the npmjs.com link, and stores the session with its expiry', async () => {
    const { login, stored, record, tmpRoot } = setup('ok');
    login.start();
    for (let i = 0; i < 100 && !login.snapshot().verificationUrl; i++) await new Promise((r) => setTimeout(r, 20));
    expect(login.snapshot().verificationUrl).toBe('https://www.npmjs.com/login?next=/login/cli/0f1e2d3c');
    const done = await settle(login);
    expect(done).toMatchObject({ state: 'done', login: 'octo', credentialId: 'npm-sign-in', expiresAt: new Date(1_000_000 + NPM_SESSION_MS).toISOString() });
    expect(stored).toEqual([{ token: 'npm_session123', login: 'octo', expiresAt: new Date(1_000_000 + NPM_SESSION_MS).toISOString() }]);
    const seen = JSON.parse(readFileSync(record + '.login', 'utf8'));
    expect(seen.argv).toEqual(['login', '--auth-type=web', '--registry=https://registry.npmjs.org/']);
    // An inherited token, registry or config never reaches the login.
    expect(seen.env.NPM_TOKEN).toBeUndefined();
    expect(seen.env.npm_config_registry).toBeUndefined();
    expect(seen.env.npm_config_userconfig).toBeUndefined();
    expect(seen.env.NPM_CONFIG_USERCONFIG.startsWith(tmpRoot)).toBe(true);
    // The throwaway folder, and the session line in it, are gone.
    expect(existsSync(tmpRoot) ? readdirSync(tmpRoot) : []).toEqual([]);
  });

  it('reports a refused sign-in without storing anything', async () => {
    const { login, stored } = setup('deny');
    login.start();
    const done = await settle(login);
    expect(done.state).toBe('failed');
    expect(done.error).toMatch(/401/);
    expect(stored).toEqual([]);
  });

  it('fails when npm exits cleanly but leaves no session', async () => {
    const { login, stored } = setup('notoken');
    login.start();
    expect((await settle(login)).error).toMatch(/no session token/);
    expect(stored).toEqual([]);
  });

  it('cancels and times out, cleaning up', async () => {
    const a = setup('hang');
    a.login.start();
    expect(() => a.login.start()).toThrow(/already in progress/);
    expect(a.login.cancel().state).toBe('cancelled');
    const b = setup('hang', { timeoutMs: 100 });
    b.login.start();
    const s = await settle(b.login);
    expect(s).toMatchObject({ state: 'failed' });
    expect(s.error).toMatch(/timed out/);
    expect(existsSync(b.tmpRoot) ? readdirSync(b.tmpRoot) : []).toEqual([]);
  });

  it('says npm is missing', () => {
    const { login } = setup('ok', { npm: () => undefined });
    expect(() => login.start()).toThrow(/npm is not installed/);
  });

  it('revokes a session from a throwaway config holding only that token', async () => {
    const { record, script, tmpRoot } = setup('ok');
    const ok = await revokeNpmSession({ file: process.execPath, args: [script] }, tmpRoot, 'npm_old', { ...process.env, FAKE_NPM_RECORD: record });
    expect(ok).toBe(true);
    const seen = JSON.parse(readFileSync(record + '.logout', 'utf8'));
    expect(seen.argv[0]).toBe('logout');
    expect(seen.rc).toBe('//registry.npmjs.org/:_authToken=npm_old\n');
    expect(readdirSync(tmpRoot)).toEqual([]);
  });
});

describe('npm session policy', () => {
  it('hands the session only to npm, for release commands', () => {
    for (const p of ['/usr/bin/npm', 'C:\\Program Files\\nodejs\\npm.cmd', 'npm.exe', 'NPM.CMD']) expect(isNpmProgram(p)).toBe(true);
    for (const p of ['/usr/bin/node', 'npx', 'C:\\x\\npm-evil.cmd', 'bash', undefined]) expect(isNpmProgram(p)).toBe(false);
    for (const args of [['publish', '--tag', 'bootstrap'], ['stage', 'publish'], ['trust', 'github', 'x'], ['whoami'], ['view', 'x', 'version'], ['pack'], ['dist-tag', 'add', 'x@1', 'latest'], ['--json', 'whoami']])
      expect(npmSessionCommandAllowed(args)).toBe(true);
    for (const args of [['token', 'create'], ['owner', 'add', 'x'], ['access', 'grant'], ['profile', 'disable-2fa'], ['unpublish', 'x'], ['exec', 'x'], ['run', 'publish'], []])
      expect(npmSessionCommandAllowed(args)).toBe(false);
    expect(npmSubcommand(['--registry=x', 'publish'])).toBe('publish');
  });

  it('builds a run config with the person’s settings, no credentials, and a token reference', () => {
    const out = npmSessionUserconfig('registry=https://mirror.example/\n//registry.npmjs.org/:_authToken=npm_old\n_auth=abc\nemail=a@b.c\n@acme:registry=https://npm.acme/\n\n');
    expect(out).toContain('registry=https://mirror.example/');
    expect(out).toContain('@acme:registry=https://npm.acme/');
    expect(out).not.toContain('npm_old');
    expect(out).not.toContain('_auth=abc');
    expect(out).not.toContain('email=');
    expect(out.trimEnd().endsWith('//registry.npmjs.org/:_authToken=${NPM_TOKEN}')).toBe(true);
  });

  it('strips inherited npm settings and tokens from the env it runs npm with', () => {
    const env = npmChildEnv({ PATH: '/bin', NPM_TOKEN: 'x', NODE_AUTH_TOKEN: 'y', npm_config_registry: 'z', NPM_CONFIG_USERCONFIG: 'w' }, '/tmp/rc');
    expect(env).toMatchObject({ PATH: '/bin', NPM_CONFIG_USERCONFIG: '/tmp/rc' });
    expect(env.NPM_TOKEN).toBeUndefined();
    expect(env.NODE_AUTH_TOKEN).toBeUndefined();
    expect(env.npm_config_registry).toBeUndefined();
  });
});
