import type { ActiveProfile, ProfileRule } from '@hypergate/shared';

/**
 * Credential profiles: several accounts for one service, told apart by a
 * label on each credential and picked per folder by a rule. Pure functions so
 * the daemon, the tests and any later caller agree on what a rule means.
 */

const PROFILE_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/;

/** A profile name is a short lowercase slug, so it reads the same in a flag, a chip and a rule. */
export function normaliseProfileName(name: string): string | undefined {
  const n = name.trim().toLowerCase();
  return PROFILE_NAME.test(n) ? n : undefined;
}

/** A rule pattern that names a folder rather than a git remote. */
export function isPathPattern(pattern: string): boolean {
  return /^(~|\/|\\|[A-Za-z]:[\\/])/.test(pattern.trim());
}

/** Forward slashes, no trailing slash, `~` expanded; case folded on Windows drive paths, where case never matters. */
export function normalisePath(path: string, home: string): string {
  let p = path.trim();
  if (p === '~' || p.startsWith('~/') || p.startsWith('~\\')) p = home + p.slice(1);
  p = p.replace(/\\/g, '/').replace(/\/+$/, '');
  return /^[A-Za-z]:\//.test(p) ? p.toLowerCase() : p;
}

/**
 * `git@github.com:Acme/app.git`, `https://user@github.com/acme/app` and
 * `ssh://git@github.com/acme/app.git` all become `github.com/acme/app`.
 * Lowercased: the hosts people use (GitHub, GitLab) treat owners case-insensitively.
 */
export function normaliseRemote(url: string): string {
  let u = url.trim().toLowerCase();
  u = u.replace(/^[a-z+]+:\/\//, '');
  u = u.replace(/^[^@/]+@/, '');
  u = u.replace(/^([^/:]+):\d+\//, '$1/'); // ssh://host:22/owner/repo
  u = u.replace(/^([^/:]+):/, '$1/'); // scp form: host:owner/repo
  return u.replace(/\.git$/, '').replace(/\/+$/, '');
}

const under = (value: string, prefix: string): boolean => value === prefix || value.startsWith(`${prefix}/`);

/**
 * The profile a folder resolves to. A path rule beats a remote rule (it names
 * this exact folder); within a kind the longest pattern wins.
 */
export function matchProfile(
  rules: readonly ProfileRule[],
  where: { cwd?: string; remote?: string; home: string },
): ActiveProfile | undefined {
  const cwd = where.cwd ? normalisePath(where.cwd, where.home) : undefined;
  const remote = where.remote ? normaliseRemote(where.remote) : undefined;
  let best: { rule: ProfileRule; score: number } | undefined;
  for (const rule of rules) {
    const path = isPathPattern(rule.pattern);
    const pattern = path ? normalisePath(rule.pattern, where.home) : normaliseRemote(rule.pattern);
    const hit = path ? cwd !== undefined && under(cwd, pattern) : remote !== undefined && under(remote, pattern);
    if (!hit) continue;
    const score = (path ? 1_000_000 : 0) + pattern.length;
    if (!best || score > best.score) best = { rule, score };
  }
  return best ? { profile: best.rule.profile, via: best.rule.pattern } : undefined;
}

/** Add or replace the rule for `pattern`; `profile: null` removes it. */
export function setProfileRule(rules: readonly ProfileRule[], pattern: string, profile: string | null): ProfileRule[] {
  const key = pattern.trim();
  const rest = rules.filter((r) => r.pattern !== key);
  return profile === null ? rest : [...rest, { pattern: key, profile }];
}

/** Credentials a profile may use: its own plus the unlabelled ones. No profile means all of them. */
export function inProfile(credentialProfile: string | undefined, active: string | undefined): boolean {
  return active === undefined || credentialProfile === undefined || credentialProfile === active;
}

/** Env vars more than one credential would set, with the ids that set them. */
export function envCollisions(supplied: readonly { id: string; vars: readonly string[] }[]): { envVar: string; ids: string[] }[] {
  const by = new Map<string, string[]>();
  for (const { id, vars } of supplied) for (const v of vars) by.set(v, [...(by.get(v) ?? []), id]);
  return [...by].filter(([, ids]) => ids.length > 1).map(([envVar, ids]) => ({ envVar, ids }));
}

/**
 * What `hypergate run` says when two credentials would set the same variable.
 * The variable name goes last: the CLI's log redactor blanks the word after
 * anything containing "token", and `GH_TOKEN would` must not read as a secret.
 */
export function collisionMessage(collisions: readonly { envVar: string; ids: string[] }[], active?: ActiveProfile): string {
  const first = collisions[0];
  const where = active ? ` in profile "${active.profile}"` : '';
  return (
    `More than one credential${where} (${first.ids.join(', ')}) would set the same variable, so Hypergate will not guess. ` +
    `Pick one with --with <id>, or label each with \`hypergate cred profile <id> <profile>\` and add a folder rule with ` +
    `\`hypergate profile rule <path-or-remote> <profile>\`. Variable: ${first.envVar}`
  );
}
