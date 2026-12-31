import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { NpmLoginStatus } from '@hypergate/shared';

/**
 * Sign in to npm through the person's own `npm`, keeping the session in the
 * vault instead of `~/.npmrc`.
 *
 * npm wants publishing done from CI with trusted publishing, and a first
 * publish from a maintainer's interactive login with 2FA, never from a stored
 * token. `npm login` gives that login a two-hour session token, which npm
 * writes into the user config where every process on the machine, any agent
 * included, can read it and mint a long-lived token from it. Here:
 *
 * - npm runs with `NPM_CONFIG_USERCONFIG` pointed at a fresh 0700 folder, and
 *   with every inherited `npm_config_*` and token variable removed, so the
 *   session lands in that folder only and the person's real config is never
 *   touched;
 * - `--auth-type=web` prints the npmjs.com link and waits; the person signs in
 *   there with their own passkey or 2FA. Hypergate never sees a password;
 * - the token is read out of the folder, stored with its two-hour expiry, and
 *   the folder is deleted on every outcome;
 * - `hypergate run` hands it only to npm, only for the commands a release
 *   needs (`npmSessionCommandAllowed`), with lifecycle scripts off, and the
 *   daemon revokes it at the registry when it expires (`revokeNpmSession`).
 */

export const NPM_REGISTRY = 'https://registry.npmjs.org/';
/** npm login sessions last two hours (npm changelog, 2025-12-09). */
export const NPM_SESSION_MS = 2 * 60 * 60_000;
/** The person has this long to finish on npmjs.com. */
const TIMEOUT_MS = 10 * 60_000;
const URL_RE = /https:\/\/www\.npmjs\.com\/(?:login|auth)\S*/;
const TOKEN_RE = /^\/\/registry\.npmjs\.org\/:_authToken=(\S+)\s*$/m;

/**
 * What a session may be used for: publishing, staging, trusted-publisher
 * setup and looking things up. Not `token` (a session can mint a long-lived
 * token, which is exactly what keeping it in the vault prevents), `owner`,
 * `access`, `profile` (which can turn 2FA off), `unpublish` or `deprecate`.
 */
const SESSION_COMMANDS = new Set(['publish', 'stage', 'trust', 'whoami', 'view', 'v', 'info', 'show', 'pack', 'dist-tag', 'dist-tags']);

/** Env an inherited npm setting could use to point the login somewhere else, or reuse an old token. */
const STRIPPED_ENV = /^(npm_config_.*|NPM_TOKEN|NODE_AUTH_TOKEN)$/i;

/** The npm subcommand in an argv: the first word that is not a flag. */
export const npmSubcommand = (args: readonly string[]): string | undefined => args.find((a) => !a.startsWith('-'));

/** Whether a `hypergate run` of npm may have the session. */
export const npmSessionCommandAllowed = (args: readonly string[]): boolean => {
  const sub = npmSubcommand(args)?.toLowerCase();
  return sub !== undefined && SESSION_COMMANDS.has(sub);
};

/** Whether a program path is npm itself (`npm`, `npm.cmd`, `npm.exe`, `npm.ps1`). */
export const isNpmProgram = (path: string | undefined): boolean =>
  !!path && /^npm(?:\.(?:cmd|exe|ps1|bat))?$/i.test(basename(path.replace(/\\/g, '/')));

/**
 * The user config `hypergate run` points npm at while it holds the session:
 * the person's own settings (registry mirrors, proxies, scopes) minus any
 * credential line, plus a token line that names `${NPM_TOKEN}` rather than
 * holding a value. npm expands it from the environment, so the file on disk
 * never contains a secret.
 */
export const npmSessionUserconfig = (realNpmrc: string): string => {
  const kept = realNpmrc
    .split(/\r?\n/)
    .filter((line) => !/(_authToken|_auth|_password|username|email|certfile|keyfile)\s*=/i.test(line));
  while (kept.length && !kept[kept.length - 1].trim()) kept.pop();
  return [...kept, '# Written by Hypergate for `hypergate run`; the token comes from the vault at run time.', '//registry.npmjs.org/:_authToken=${NPM_TOKEN}', ''].join('\n');
};

export interface NpmCommand {
  file: string;
  args: string[];
}

/**
 * How to run npm: on Windows npm is a `.cmd` shim, which Node will not spawn
 * without a shell, so it goes through cmd.exe by name (the arguments are fixed
 * strings with no spaces or metacharacters).
 */
export const npmInvocation = (npm: NpmCommand, args: string[]): NpmCommand =>
  process.platform === 'win32' && /\.(cmd|bat)$/i.test(npm.file)
    ? { file: process.env.ComSpec ?? 'cmd.exe', args: ['/d', '/c', 'npm', ...args] }
    : { file: npm.file, args: [...npm.args, ...args] };

/** Kill a child and whatever it started (cmd.exe → node on Windows). */
const killTree = (child: ChildProcess | undefined): void => {
  if (!child?.pid) return;
  if (process.platform === 'win32') {
    execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
  } else {
    child.kill();
  }
};

export interface NpmLoginDeps {
  /** How to run npm. Undefined when it is not installed. */
  npm: () => NpmCommand | undefined;
  /** Parent of the throwaway config folders (the daemon passes `<data dir>/tmp`). */
  tmpRoot: string;
  store: (token: string, login: string | undefined, expiresAt: string) => Promise<{ credentialId: string }>;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
}

/** The env npm runs with: inherited npm settings and tokens removed, the config pointed at `rc`. */
export const npmChildEnv = (base: NodeJS.ProcessEnv, rc: string): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(base)) if (!STRIPPED_ENV.test(k)) env[k] = v;
  env.NPM_CONFIG_USERCONFIG = rc;
  env.npm_config_update_notifier = 'false';
  env.npm_config_fund = 'false';
  env.NO_COLOR = '1';
  return env;
};

export class NpmLogin {
  private status: NpmLoginStatus = { state: 'idle' };
  private child?: ChildProcess;
  private timer?: NodeJS.Timeout;
  private dir?: string;
  private output = '';
  private deps: NpmLoginDeps;

  constructor(deps: NpmLoginDeps) {
    this.deps = deps;
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  snapshot(): NpmLoginStatus {
    return { ...this.status };
  }

  busy(): boolean {
    return this.status.state === 'waiting' || this.status.state === 'storing';
  }

  /** Start a sign-in. Throws when one is running or npm is missing; the route maps those to 409. */
  start(): NpmLoginStatus {
    if (this.busy()) throw new Error('an npm sign-in is already in progress');
    const npm = this.deps.npm();
    if (!npm) throw new Error('npm is not installed; install Node.js, then sign in');

    mkdirSync(this.deps.tmpRoot, { recursive: true, mode: 0o700 });
    const dir = mkdtempSync(join(this.deps.tmpRoot, 'npm-login-'));
    this.dir = dir;
    const rc = join(dir, '.npmrc');
    writeFileSync(rc, '', { mode: 0o600 });
    const env = npmChildEnv(this.deps.env ?? process.env, rc);
    this.output = '';
    this.status = { state: 'waiting', startedAt: this.now() };

    const run = npmInvocation(npm, ['login', '--auth-type=web', `--registry=${NPM_REGISTRY}`]);
    // stdin stays open and is never written: npm waits on npmjs.com, not on a key.
    const child = spawn(run.file, run.args, { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.child = child;
    const onData = (chunk: Buffer): void => {
      this.output = (this.output + chunk.toString('utf8')).slice(-8192);
      if (this.status.state !== 'waiting') return;
      const url = URL_RE.exec(this.output)?.[0];
      if (url) this.status.verificationUrl = url;
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    child.on('error', (e) => this.fail(`could not run npm: ${e.message}`));
    child.on('close', (code) => {
      this.child = undefined;
      if (this.status.state !== 'waiting') return;
      if (code === 0) void this.collect(npm, env, rc);
      else this.fail(lastLine(this.output.replace(URL_RE, '')) ?? `npm login exited with code ${code}`);
    });
    this.timer = setTimeout(() => this.cancel('timed out: the sign-in was not finished on npmjs.com'), this.deps.timeoutMs ?? TIMEOUT_MS);
    this.timer.unref?.();
    return this.snapshot();
  }

  /** Stop a sign-in in progress. Nothing is stored. */
  cancel(reason?: string): NpmLoginStatus {
    if (this.status.state !== 'waiting') return this.snapshot();
    killTree(this.child);
    this.child = undefined;
    this.finish(reason ? { state: 'failed', error: reason } : { state: 'cancelled' });
    return this.snapshot();
  }

  private async collect(npm: NpmCommand, env: NodeJS.ProcessEnv, rc: string): Promise<void> {
    this.status.state = 'storing';
    try {
      const token = TOKEN_RE.exec(readFileSync(rc, 'utf8'))?.[1];
      if (!token) throw new Error('npm signed in but left no session token');
      const login = await new Promise<string | undefined>((resolve) => {
        const who = npmInvocation(npm, ['whoami', `--registry=${NPM_REGISTRY}`]);
        execFile(who.file, who.args, { env, windowsHide: true, timeout: 30_000 }, (err, stdout) =>
          resolve(err ? undefined : String(stdout).trim().split(/\r?\n/).pop() || undefined),
        );
      });
      const expiresAt = new Date(this.now() + NPM_SESSION_MS).toISOString();
      const stored = await this.deps.store(token, login, expiresAt);
      this.finish({ state: 'done', login, credentialId: stored.credentialId, expiresAt });
    } catch (e) {
      this.fail(e instanceof Error ? e.message : 'could not store the npm session');
    }
  }

  private fail(error: string): void {
    if (this.status.state === 'done' || this.status.state === 'failed' || this.status.state === 'cancelled') return;
    killTree(this.child);
    this.child = undefined;
    this.finish({ state: 'failed', error });
  }

  private finish(patch: Partial<NpmLoginStatus>): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    if (this.dir) {
      try {
        rmSync(this.dir, { recursive: true, force: true });
      } catch {
        /* best effort; the next start uses a fresh folder */
      }
    }
    this.dir = undefined;
    this.output = '';
    this.status = { ...this.status, ...patch, endedAt: this.now() };
  }
}

/**
 * End a session at the registry (`npm logout` revokes the token there), from
 * a throwaway config holding only that token. Best effort: an already-expired
 * session is fine to fail on.
 */
export const revokeNpmSession = async (npm: NpmCommand | undefined, tmpRoot: string, token: string, base: NodeJS.ProcessEnv = process.env): Promise<boolean> => {
  if (!npm) return false;
  mkdirSync(tmpRoot, { recursive: true, mode: 0o700 });
  const dir = mkdtempSync(join(tmpRoot, 'npm-logout-'));
  const rc = join(dir, '.npmrc');
  try {
    writeFileSync(rc, `//registry.npmjs.org/:_authToken=${token}\n`, { mode: 0o600 });
    const run = npmInvocation(npm, ['logout', `--registry=${NPM_REGISTRY}`]);
    return await new Promise<boolean>((resolve) =>
      execFile(run.file, run.args, { env: npmChildEnv(base, rc), windowsHide: true, timeout: 30_000 }, (err) => resolve(!err)),
    );
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  }
};

const lastLine = (text: string): string | undefined =>
  text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^npm notice/i.test(l) && l !== 'Login at:')
    .pop();
