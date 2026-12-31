/**
 * The order Hypergate offers a way in, everywhere something is asked for:
 * browser sign-in (OAuth) first, a CLI's or MCP server's own login second, a
 * pasted key almost never. This is the one place that decides, from what an
 * agent or a person named, whether a sign-in covers it.
 */

export type SignInKind = 'browser' | 'cli';

export interface SignInRoute {
  kind: SignInKind;
  /** Plain name of the thing being signed in to. */
  label: string;
  /** The managed server's id for a browser sign-in; the login service for a CLI one. */
  target: string;
  /**
   * What the sign-in stands in for. `commands`: Hypergate can hand a command the
   * credential it needs. `tools`: agents get the service's tools, but a command
   * that reads a key from its environment still needs that key.
   */
  covers: 'commands' | 'tools';
  /** One sentence with the one next step. */
  instruction: string;
}

/** A catalog server that signs in with OAuth, as much of it as is needed to match. */
export interface OAuthCatalogServer {
  id: string;
  name: string;
}

const words = (...parts: Array<string | undefined>): string[] =>
  parts
    .filter((p): p is string => !!p)
    .flatMap((p) => p.toLowerCase().split(/[^a-z0-9]+/))
    .filter(Boolean);

/** Words that may stand beside "google" when the Google account itself is meant, not a Gemini, Maps or Cloud key. */
const GOOGLE_ACCOUNT_WORDS = new Set(['google', 'account', 'workspace', 'oauth', 'login', 'signin', 'sign', 'in', 'access', 'token', 'app', 'password']);

/**
 * Does a sign-in cover what was named? `service`, `name`, `envVar` and `id` are
 * whatever the caller gave (an agent's words are untrusted but only compared).
 */
export function signInFor(
  named: { id?: string; service?: string; name?: string; envVar?: string },
  oauthServers: readonly OAuthCatalogServer[] = [],
): SignInRoute | undefined {
  const w = words(named.id, named.service, named.name, named.envVar);
  const has = (...xs: string[]) => xs.some((x) => w.includes(x));
  const googleAccount = has('google') && w.every((x) => GOOGLE_ACCOUNT_WORDS.has(x));
  if (has('gmail', 'gsuite') || googleAccount || (has('mail') && has('app') && has('password')))
    return {
      kind: 'browser',
      covers: 'commands',
      label: 'Gmail',
      target: 'gmail',
      instruction:
        'Google connects by browser sign-in, not a key or app password. Ask the person to connect Gmail in Hypergate (Servers, MCP servers, add Gmail), then run with `--with gmail` to get a short-lived GOOGLE_ACCESS_TOKEN.',
    };
  if (has('npm'))
    return { kind: 'cli', covers: 'commands', label: 'npm', target: 'npm', instruction: 'npm uses a sign-in, not a pasted token. Call login_request with service "npm".' };
  if (has('github', 'gh'))
    return { kind: 'cli', covers: 'commands', label: 'GitHub', target: 'github', instruction: 'GitHub uses a sign-in, not a pasted token. Call login_request with service "github".' };
  const server = oauthServers.find((s) => w.includes(s.id.toLowerCase()) || words(s.name).every((x) => w.includes(x)));
  if (server)
    return {
      kind: 'browser',
      covers: 'tools',
      label: server.name,
      target: server.id,
      instruction: `${server.name} connects by browser sign-in. Ask the person to connect it in Hypergate (Servers, MCP servers, add ${server.name}) to get its tools. A command that reads a key still needs the key.`,
    };
  return undefined;
}
