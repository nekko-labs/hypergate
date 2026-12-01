import { execFile, spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { GithubLoginStatus } from '@hypergate/shared';

/**
 * Sign in with GitHub through the user's own `gh`.
 *
 * Why `gh` and not our own OAuth client: the token gh mints belongs to
 * GitHub's "GitHub CLI" OAuth app, which most orgs already allow, so one
 * sign-in reaches every org the account can see. Hypergate never copies gh's
 * client id into its own code (that would present Hypergate as GitHub CLI to
 * the user and org admins); it runs the real, installed binary with documented
 * flags (`gh auth login --help`, `gh auth token --help`), exactly what a
 * person could type. A native device flow under Hypergate's own OAuth app is
 * the planned second path (TASKS.md).
 *
 * How the token stays in the vault only:
 * - gh runs with `GH_CONFIG_DIR` pointed at a fresh 0700 folder under the
 *   data dir and `--insecure-storage`, so the token lands in that folder's
 *   hosts.yml, never in the OS keyring or the person's real gh config;
 * - `--expiring=false`, because the vault keeps a copy and an 8-hour token
 *   that only gh knows how to refresh would go stale there;
 * - the value is read with `gh auth token`, handed to `store`, and the folder
 *   is deleted on every outcome (success, failure, cancel, timeout).
 * - stdin is closed, which keeps gh non-interactive: it skips the git
 *   credential-helper and SSH key prompts (cli/cli pkg/cmd/auth/shared/
 *   login_flow.go), so the person's git config is never touched.
 *
 * The output gh prints (code, URL, "Logged in as") never contains the token.
 */

/** gh always requests its minimum (`gh auth login --help`): repo, read:org, gist. */
const GH_MINIMUM_SCOPES = ['repo', 'read:org', 'gist'];
/** Added on top: without `workflow`, a push that touches .github/workflows is refused. */
const EXTRA_SCOPES = ['workflow'];
export const GITHUB_LOGIN_SCOPES: readonly string[] = [...GH_MINIMUM_SCOPES, ...EXTRA_SCOPES];

const HOST = 'github.com';
const DEVICE_URL = 'https://github.com/login/device';
/** GitHub's device codes expire after 15 minutes. */
const TIMEOUT_MS = 15 * 60_000;
const CODE_RE = /\b([A-Z0-9]{4}-[A-Z0-9]{4})\b/;
const URL_RE = /https:\/\/github\.com\/login\/device\S*/;
const LOGIN_RE = /Logged in as (\S+)/;

/** Env vars that make gh refuse to log in, or point it at the wrong place. */
const STRIPPED_ENV = ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN', 'GH_HOST', 'GH_CONFIG_DIR'];

export interface StoredLogin {
  credentialId: string;
  replaced: boolean;
  restarted: string[];
}

export interface GithubLoginDeps {
  /** How to run gh: an executable plus leading args (tests run a node script). Undefined when gh is not installed. */
  gh: () => { file: string; args: string[] } | undefined;
  /** Parent of the throwaway config folders (the daemon passes `<data dir>/tmp`). */
  tmpRoot: string;
  /** The person's real gh config folder, so their own gh settings (telemetry opt-out, etc.) still apply. */
  realConfigDir?: string;
  store: (token: string, login: string | undefined) => Promise<StoredLogin>;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
}

export class GithubLogin {
  private status: GithubLoginStatus = { state: 'idle', scopes: [...GITHUB_LOGIN_SCOPES] };
  private child?: ReturnType<typeof spawn>;
  private timer?: NodeJS.Timeout;
  private dir?: string;
  private output = '';
  private deps: GithubLoginDeps;

  constructor(deps: GithubLoginDeps) {
    this.deps = deps;
  }

  snapshot(): GithubLoginStatus {
    return { ...this.status, scopes: [...this.status.scopes], restarted: this.status.restarted && [...this.status.restarted] };
  }

  busy(): boolean {
    return this.status.state === 'waiting' || this.status.state === 'storing';
  }

  /** Start a sign-in. Throws when one is already running, or gh is missing; the route maps those to 409. */
  start(): GithubLoginStatus {
    if (this.busy()) throw new Error('a GitHub sign-in is already in progress');
    const gh = this.deps.gh();
    if (!gh) throw new Error('GitHub CLI (gh) is not installed; install it from Hypergate\'s CLIs page, then sign in');

    mkdirSync(this.deps.tmpRoot, { recursive: true, mode: 0o700 });
    const dir = mkdtempSync(join(this.deps.tmpRoot, 'gh-login-'));
    this.dir = dir;
    if (this.deps.realConfigDir) {
      try {
        copyFileSync(join(this.deps.realConfigDir, 'config.yml'), join(dir, 'config.yml'));
      } catch {
        /* no config of their own: gh's defaults */
      }
    }
    const env = this.childEnv(dir);
    this.output = '';
    this.status = { state: 'waiting', scopes: [...GITHUB_LOGIN_SCOPES], verificationUrl: DEVICE_URL, startedAt: Date.now() };

    const args = [
      ...gh.args,
      'auth',
      'login',
      '--web',
      '--hostname',
      HOST,
      '--git-protocol',
      'https',
      '--insecure-storage',
      '--expiring=false',
      '--skip-ssh-key',
      '--scopes',
      EXTRA_SCOPES.join(','),
    ];
    const child = spawn(gh.file, args, { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    this.child = child;
    const onData = (chunk: Buffer): void => {
      // Bounded: gh says a few lines, but never trust a child to stay quiet.
      this.output = (this.output + chunk.toString('utf8')).slice(-8192);
      if (this.status.state !== 'waiting') return;
      const code = CODE_RE.exec(this.output)?.[1];
      if (code) this.status.code = code;
      const url = URL_RE.exec(this.output)?.[0];
      if (url) this.status.verificationUrl = url;
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    child.on('error', (e) => this.fail(`could not run gh: ${e.message}`));
    child.on('close', (code) => {
      this.child = undefined;
      if (this.status.state !== 'waiting') return;
      if (code === 0) void this.collect(gh, env);
      else this.fail(lastLine(this.output) ?? `gh auth login exited with code ${code}`);
    });
    this.timer = setTimeout(() => this.cancel('timed out: the one-time code expired before it was entered'), this.deps.timeoutMs ?? TIMEOUT_MS);
    this.timer.unref?.();
    return this.snapshot();
  }

  /** Stop a sign-in in progress. Nothing is stored. */
  cancel(reason?: string): GithubLoginStatus {
    if (this.status.state !== 'waiting') return this.snapshot();
    this.child?.kill();
    this.child = undefined;
    this.finish(reason ? { state: 'failed', error: reason } : { state: 'cancelled' });
    return this.snapshot();
  }

  private async collect(gh: { file: string; args: string[] }, env: NodeJS.ProcessEnv): Promise<void> {
    this.status.state = 'storing';
    const login = LOGIN_RE.exec(this.output)?.[1] ?? this.hostsUser();
    try {
      const token = await new Promise<string>((resolve, reject) => {
        execFile(
          gh.file,
          [...gh.args, 'auth', 'token', '--hostname', HOST],
          { env, windowsHide: true, timeout: 30_000 },
          (err, stdout) => (err ? reject(new Error('gh auth token failed after sign-in')) : resolve(String(stdout).trim())),
        );
      });
      if (!token) throw new Error('gh signed in but returned no token');
      const stored = await this.deps.store(token, login);
      this.finish({ state: 'done', login, ...stored });
    } catch (e) {
      this.fail(e instanceof Error ? e.message : 'could not store the GitHub token');
    }
  }

  /** Fallback for the account name: hosts.yml's `user:` line (the file is about to be deleted). */
  private hostsUser(): string | undefined {
    if (!this.dir) return undefined;
    try {
      return /^\s+user:\s*(\S+)/m.exec(readFileSync(join(this.dir, 'hosts.yml'), 'utf8'))?.[1];
    } catch {
      return undefined;
    }
  }

  private childEnv(dir: string): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...(this.deps.env ?? process.env) };
    for (const k of STRIPPED_ENV) delete env[k];
    env.GH_CONFIG_DIR = dir;
    env.GH_NO_UPDATE_NOTIFIER = '1';
    env.NO_COLOR = '1';
    return env;
  }

  private fail(error: string): void {
    if (this.status.state === 'done' || this.status.state === 'failed' || this.status.state === 'cancelled') return;
    this.child?.kill();
    this.child = undefined;
    this.finish({ state: 'failed', error });
  }

  private finish(patch: Partial<GithubLoginStatus>): void {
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
    this.status = { ...this.status, ...patch, endedAt: Date.now() };
    if (patch.state !== 'waiting') delete this.status.code;
  }
}

const lastLine = (text: string): string | undefined =>
  text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .pop();
