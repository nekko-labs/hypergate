/**
 * Providers whose browser sign-in needs more than the MCP SDK does on its own,
 * and, for some, whose sign-in Hypergate can turn into a short-lived access
 * token for a command (`hypergate run --with gmail`).
 *
 * This table is code, not catalog data, on purpose. The curated catalog is
 * pulled from a remote list; a flag in it must never be able to say "hand this
 * server's token to a program" or name the environment variable to hand it in.
 * A catalog entry only says "this server signs in with OAuth"; what Hypergate
 * does with the sign-in beyond that is decided here, by the server's host.
 */

/** A permission the person turns on separately from basic access. */
export interface OAuthPermission {
  id: string;
  /** Short label for the switch. */
  label: string;
  /** One or two plain sentences on what it lets an agent do. */
  description: string;
  /** The OAuth scope it adds. */
  scope: string;
}

export interface OAuthProviderProfile {
  id: 'google';
  /** What people call it. */
  name: string;
  /** Does this profile apply to a remote server at this MCP URL? Exact hosts only. */
  hosts: readonly string[];
  /** Least privilege: what a plain sign-in asks for. */
  baseScope: string;
  /** Plain-words description of the base access, for the sign-in screen. */
  baseDescription: string;
  /** Extra permissions, each a separate switch and a re-consent for just that. */
  permissions: readonly OAuthPermission[];
  /**
   * Parameters this provider needs on the authorization URL. A `null` removes a
   * parameter the SDK adds. Google only returns a refresh token for
   * `access_type=offline` with `prompt=consent`.
   */
  authorizationParams: Readonly<Record<string, string | null>>;
  /** True for a provider that does not implement RFC 8707 `resource` (Google). */
  omitResource: boolean;
  /** Present only for providers whose sign-in may be handed to a command as a token. */
  runToken?: {
    /** The one variable the access token is injected as. */
    envVar: string;
    /** The provider's token endpoint, used to mint a fresh access token from the refresh token. */
    tokenUrl: string;
    /** What the credential row is called. */
    credentialName: (serverName: string) => string;
  };
  /** Shown when this build has no OAuth client for the provider. */
  notConfigured: string;
}

export const GOOGLE_PROFILE: OAuthProviderProfile = {
  id: 'google',
  name: 'Google',
  hosts: ['gmailmcp.googleapis.com'],
  baseScope: 'https://www.googleapis.com/auth/gmail.readonly',
  baseDescription: 'Read and search your mail. It cannot send, draft, change or delete anything.',
  permissions: [
    {
      id: 'compose',
      label: 'Create drafts and send email',
      description:
        'Lets an agent write drafts and send mail from your account. Sending cannot be undone. Off unless you turn it on, and turning it on asks Google again.',
      scope: 'https://www.googleapis.com/auth/gmail.compose',
    },
  ],
  authorizationParams: { access_type: 'offline', prompt: 'consent' },
  omitResource: true,
  runToken: {
    envVar: 'GOOGLE_ACCESS_TOKEN',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    credentialName: (name) => `${name} sign-in`,
  },
  notConfigured: "Google sign-in isn't set up in this build.",
};

const PROFILES: readonly OAuthProviderProfile[] = [GOOGLE_PROFILE];

/** The profile for a remote server's MCP URL, or none. Matches the exact host over https. */
export const oauthProviderFor = (url: string | undefined): OAuthProviderProfile | undefined => {
  if (!url) return undefined;
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:') return undefined;
    return PROFILES.find((p) => p.hosts.includes(u.hostname));
  } catch {
    return undefined;
  }
};

/** The scope string for a profile with some permissions on. Unknown permission ids are ignored. */
export const scopeForPermissions = (profile: OAuthProviderProfile, enabled: readonly string[] | undefined): string => {
  const extra = profile.permissions.filter((p) => enabled?.includes(p.id)).map((p) => p.scope);
  return [profile.baseScope, ...extra].join(' ');
};

/** Which of a profile's permissions a granted scope string covers. */
export const permissionsInScope = (profile: OAuthProviderProfile, granted: string | undefined): string[] => {
  const have = new Set((granted ?? '').split(/\s+/).filter(Boolean));
  return profile.permissions.filter((p) => have.has(p.scope)).map((p) => p.id);
};

/**
 * The authorization URL a profile wants: the scope pinned to exactly what was
 * chosen (the SDK would otherwise ask for every scope the server lists, which for
 * Gmail includes deleting mail), plus the profile's parameters.
 */
export const applyAuthorizationParams = (
  url: URL,
  params: Readonly<Record<string, string | null>> | undefined,
  scope?: string,
): URL => {
  const out = new URL(url.toString());
  if (scope) out.searchParams.set('scope', scope);
  for (const [k, v] of Object.entries(params ?? {})) {
    if (v === null) out.searchParams.delete(k);
    else out.searchParams.set(k, v);
  }
  return out;
};
