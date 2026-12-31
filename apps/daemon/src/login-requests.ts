import type { LoginRequest, LoginService } from '@hypergate/shared';

/**
 * Pending sign-in requests: an agent that needs a CLI signed in (npm, GitHub)
 * asks Hypergate instead of telling the person to run `npm login` in a
 * terminal, where the session would land in `~/.npmrc` for every process on
 * the machine to read.
 *
 * Same shape and reasoning as credential requests (requests.ts): memory, not a
 * file, because a request is only worth as much as the agent's retry window;
 * deduped per agent and service so a retry loop is one prompt, not twenty; and
 * filing grants nothing. Answering one is a sign-in the person does themselves,
 * in the manager, with the master token.
 */

/** The sign-ins Hypergate can run, by service, with the CLI each one drives. */
export const LOGIN_SERVICES: Readonly<Record<LoginService, { name: string; cliId: string; command: string }>> = {
  npm: { name: 'npm', cliId: 'npm', command: 'npm' },
  github: { name: 'GitHub', cliId: 'gh', command: 'gh' },
};

/** A service name an agent may ask for: `npm`, `github` (and `gh`, which people say). */
export const loginService = (input: unknown): LoginService | undefined => {
  const s = String(input ?? '').trim().toLowerCase();
  if (s === 'gh') return 'github';
  return s === 'npm' || s === 'github' ? s : undefined;
};

/** A local grant is not a live check of the provider's permissions. */
export function existingLogin(service: LoginService, agentId: string, credentialId: string) {
  const { name, command } = LOGIN_SERVICES[service];
  const guidance = service === 'github'
    ? 'GitHub repository access is not verified. For a 403 or 404, check the repository path, account and token permissions on GitHub.'
    : 'npm package permissions are not verified.';
  return {
    filed: false, allowed: true, credentialId, shown: 'none',
    message: `No sign-in request filed. Hypergate already allows this agent to use the saved ${name} credential. ${guidance} Run through Hypergate: hypergate run --agent ${agentId} --with ${credentialId} -- ${command} ...`,
  } as const;
}

const TTL_MS = 60 * 60 * 1000;
const MAX_PENDING = 50;

const keyOf = (agentId: string, service: LoginService, profile?: string): string => JSON.stringify([agentId, service, profile]);

export class LoginRequestStore {
  private rows = new Map<string, LoginRequest>();
  private seq = 0;
  private now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  private prune(): void {
    const cutoff = this.now() - TTL_MS;
    for (const [key, row] of this.rows) {
      if (Date.parse(row.askedAt) < cutoff) this.rows.delete(key);
    }
  }

  /**
   * Record that an agent needs a sign-in. A repeat bumps `attempts` and keeps
   * the first `askedAt`, so the prompt can say how long the agent has waited.
   * `fresh` is true only for a new row: the caller opens the manager for that,
   * not for every retry.
   */
  file(input: { service: LoginService; profile?: string; agentId: string; agentName: string; reason?: string }): { request: LoginRequest; fresh: boolean } {
    this.prune();
    const key = keyOf(input.agentId, input.service, input.profile);
    const existing = this.rows.get(key);
    if (existing) {
      existing.attempts += 1;
      if (input.reason?.trim()) existing.reason = input.reason.trim().slice(0, 200);
      return { request: { ...existing }, fresh: false };
    }
    if (this.rows.size >= MAX_PENDING) {
      const oldest = [...this.rows.entries()].sort((a, b) => Date.parse(a[1].askedAt) - Date.parse(b[1].askedAt))[0];
      if (oldest) this.rows.delete(oldest[0]);
    }
    this.seq += 1;
    const row: LoginRequest = {
      id: `login-${this.seq}`,
      service: input.service,
      profile: input.profile,
      serviceName: LOGIN_SERVICES[input.service].name + (input.profile ? ` (${input.profile})` : ''),
      agentId: input.agentId,
      agentName: input.agentName,
      reason: input.reason?.trim().slice(0, 200) || undefined,
      askedAt: new Date(this.now()).toISOString(),
      attempts: 1,
    };
    this.rows.set(key, row);
    return { request: { ...row }, fresh: true };
  }

  /** Pending requests, oldest first. */
  list(): LoginRequest[] {
    this.prune();
    return [...this.rows.values()].sort((a, b) => Date.parse(a.askedAt) - Date.parse(b.askedAt)).map((r) => ({ ...r }));
  }

  get(id: string): LoginRequest | undefined {
    this.prune();
    const row = [...this.rows.values()].find((r) => r.id === id);
    return row ? { ...row } : undefined;
  }

  /** Remove one request, however it was answered. */
  resolve(id: string): LoginRequest | undefined {
    this.prune();
    for (const [key, row] of this.rows) {
      if (row.id === id) {
        this.rows.delete(key);
        return { ...row };
      }
    }
    return undefined;
  }

  /** A sign-in only answers requests for the same account. */
  resolveService(service: LoginService, profile?: string): LoginRequest[] {
    this.prune();
    const done: LoginRequest[] = [];
    for (const [key, row] of this.rows) {
      if (row.service === service && row.profile === profile) {
        this.rows.delete(key);
        done.push({ ...row });
      }
    }
    return done;
  }
}

// The login flow is not busy yet while the OS is asking for consent.
export class LoginConfirmations {
  private pending = new Set<LoginService>();

  async run<T>(service: LoginService, authorize: () => Promise<T>): Promise<T | undefined> {
    if (this.pending.has(service)) return undefined;
    this.pending.add(service);
    try {
      return await authorize();
    } finally {
      this.pending.delete(service);
    }
  }
}
