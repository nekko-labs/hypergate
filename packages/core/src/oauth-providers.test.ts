import { describe, it, expect } from 'vitest';
import { auth } from '@modelcontextprotocol/sdk/client/auth.js';
import { MemoryOAuthStore, HypergateOAuthProvider } from './oauth.js';
import {
  GOOGLE_PROFILE,
  oauthProviderFor,
  scopeForPermissions,
  permissionsInScope,
  applyAuthorizationParams,
} from './oauth-providers.js';

const REDIRECT = 'http://localhost:7777/oauth/callback';
const READONLY = 'https://www.googleapis.com/auth/gmail.readonly';
const COMPOSE = 'https://www.googleapis.com/auth/gmail.compose';

describe('oauthProviderFor', () => {
  it('matches Google only by the exact https host', () => {
    expect(oauthProviderFor('https://gmailmcp.googleapis.com/mcp/v1')?.id).toBe('google');
    expect(oauthProviderFor('http://gmailmcp.googleapis.com/mcp/v1')).toBeUndefined();
    expect(oauthProviderFor('https://gmailmcp.googleapis.com.evil.example/mcp/v1')).toBeUndefined();
    expect(oauthProviderFor('https://evil.example/gmailmcp.googleapis.com')).toBeUndefined();
    expect(oauthProviderFor(undefined)).toBeUndefined();
    expect(oauthProviderFor('not a url')).toBeUndefined();
  });
  it('is the only provider that may hand a token to a command, and only as GOOGLE_ACCESS_TOKEN', () => {
    expect(GOOGLE_PROFILE.runToken?.envVar).toBe('GOOGLE_ACCESS_TOKEN');
    expect(GOOGLE_PROFILE.runToken?.tokenUrl).toBe('https://oauth2.googleapis.com/token');
    expect(oauthProviderFor('https://mcp.context7.com/mcp/oauth')).toBeUndefined();
  });
});

describe('scopes', () => {
  it('defaults to read-only and adds compose only when turned on', () => {
    expect(scopeForPermissions(GOOGLE_PROFILE, undefined)).toBe(READONLY);
    expect(scopeForPermissions(GOOGLE_PROFILE, [])).toBe(READONLY);
    expect(scopeForPermissions(GOOGLE_PROFILE, ['compose'])).toBe(`${READONLY} ${COMPOSE}`);
    expect(scopeForPermissions(GOOGLE_PROFILE, ['nonsense'])).toBe(READONLY);
  });
  it('reads which permissions a granted scope covers', () => {
    expect(permissionsInScope(GOOGLE_PROFILE, READONLY)).toEqual([]);
    expect(permissionsInScope(GOOGLE_PROFILE, `${READONLY} ${COMPOSE}`)).toEqual(['compose']);
    expect(permissionsInScope(GOOGLE_PROFILE, undefined)).toEqual([]);
  });
});

describe('applyAuthorizationParams', () => {
  it('pins the scope, sets params and removes nulls without touching the input', () => {
    const input = new URL('https://as.example/auth?scope=everything&resource=https%3A%2F%2Fr&x=1');
    const out = applyAuthorizationParams(input, { access_type: 'offline', resource: null }, 'a b');
    expect(out.searchParams.get('scope')).toBe('a b');
    expect(out.searchParams.get('access_type')).toBe('offline');
    expect(out.searchParams.has('resource')).toBe(false);
    expect(out.searchParams.get('x')).toBe('1');
    expect(input.searchParams.get('scope')).toBe('everything');
  });
});

// The SDK's own flow against a fake Google: the protected-resource document lists
// every Gmail scope, including full access, and the SDK would ask for all of them.
describe('Google sign-in URL (SDK flow, fake Google)', () => {
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  const fetchFn = async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith('https://gmailmcp.googleapis.com/.well-known/oauth-protected-resource'))
      return json({
        resource: 'https://gmailmcp.googleapis.com/mcp/v1',
        authorization_servers: ['https://accounts.google.com/'],
        scopes_supported: ['https://mail.google.com/', COMPOSE, READONLY, 'https://www.googleapis.com/auth/gmail.messages.delete'],
      });
    if (url.startsWith('https://accounts.google.com/.well-known/'))
      return json({
        issuer: 'https://accounts.google.com',
        authorization_endpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
        token_endpoint: 'https://oauth2.googleapis.com/token',
        response_types_supported: ['code'],
        code_challenge_methods_supported: ['plain', 'S256'],
        token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic'],
      });
    return new Response('nf', { status: 404 });
  };
  const open = async (enabled?: string[]) => {
    let opened: URL | undefined;
    const p = new HypergateOAuthProvider(new MemoryOAuthStore(), {
      redirectUrl: REDIRECT,
      clientId: 'client-123.apps.googleusercontent.com',
      clientSecret: 'not-a-real-secret',
      scope: scopeForPermissions(GOOGLE_PROFILE, enabled),
      authorizationParams: GOOGLE_PROFILE.authorizationParams,
      omitResource: GOOGLE_PROFILE.omitResource,
      onRedirect: (u) => (opened = u),
    });
    expect(await auth(p, { serverUrl: 'https://gmailmcp.googleapis.com/mcp/v1', fetchFn })).toBe('REDIRECT');
    return opened!;
  };

  it('asks for read-only, offline, with consent, and no resource', async () => {
    const u = await open();
    expect(u.origin + u.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(u.searchParams.get('scope')).toBe(READONLY);
    expect(u.searchParams.get('access_type')).toBe('offline');
    expect(u.searchParams.get('prompt')).toBe('consent');
    expect(u.searchParams.has('resource')).toBe(false);
    expect(u.searchParams.get('code_challenge_method')).toBe('S256');
    expect(u.searchParams.get('client_id')).toBe('client-123.apps.googleusercontent.com');
    expect(u.toString()).not.toContain('mail.google.com');
    expect(u.toString()).not.toContain('not-a-real-secret');
  });

  it('exchanges the code with the client secret and no resource, and keeps the refresh token', async () => {
    const store = new MemoryOAuthStore();
    const p = new HypergateOAuthProvider(store, {
      redirectUrl: REDIRECT,
      clientId: 'client-123.apps.googleusercontent.com',
      clientSecret: 'not-a-real-secret',
      scope: scopeForPermissions(GOOGLE_PROFILE, undefined),
      authorizationParams: GOOGLE_PROFILE.authorizationParams,
      omitResource: true,
      onRedirect: () => {},
    });
    await auth(p, { serverUrl: 'https://gmailmcp.googleapis.com/mcp/v1', fetchFn });
    let tokenBody = '';
    let tokenAuth = '';
    const exchangeFetch = async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url === 'https://oauth2.googleapis.com/token') {
        tokenBody = String(init?.body);
        tokenAuth = new Headers(init?.headers).get('authorization') ?? '';
        return json({ access_token: 'ya29.x', refresh_token: '1//refresh', expires_in: 3599, scope: READONLY, token_type: 'Bearer' });
      }
      return fetchFn(input);
    };
    expect(await auth(p, { serverUrl: 'https://gmailmcp.googleapis.com/mcp/v1', authorizationCode: 'code', fetchFn: exchangeFetch })).toBe('AUTHORIZED');
    // The secret rides in the body or as Basic auth, whichever the SDK picks from Google's list.
    expect(tokenBody.includes('client_secret=not-a-real-secret') || tokenAuth === `Basic ${btoa('client-123.apps.googleusercontent.com:not-a-real-secret')}`).toBe(true);
    expect(tokenBody).not.toContain('resource=');
    expect(p.tokens()?.refresh_token).toBe('1//refresh');
  });

  it('asks for exactly read-only plus compose when compose is on', async () => {
    const u = await open(['compose']);
    expect(u.searchParams.get('scope')).toBe(`${READONLY} ${COMPOSE}`);
  });
});
