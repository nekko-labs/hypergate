import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { auth } from '@modelcontextprotocol/sdk/client/auth.js';
import {
  MemoryOAuthStore,
  HypergateOAuthProvider,
  HYPERGATE_CLIENT_METADATA_URL,
  HYPERGATE_CLIENT_METADATA_REDIRECTS,
  hypergateClientMetadataDocument,
} from './oauth.js';

const REDIRECT = 'http://localhost:7777/oauth/callback';

describe('HypergateOAuthProvider', () => {
  it('advertises the Hypergate identity as public-client metadata', () => {
    const p = new HypergateOAuthProvider(new MemoryOAuthStore(), { redirectUrl: REDIRECT });
    const meta = p.clientMetadata;
    expect(meta.redirect_uris).toEqual([REDIRECT]);
    expect(meta.client_name).toBe('Hypergate');
    expect(meta.client_uri).toBe('https://hypergate.app/');
    expect(meta.logo_uri).toBe('https://hypergate.app/icon-512.png');
    expect(meta.software_id).toBe('app.hypergate');
    expect(meta.token_endpoint_auth_method).toBe('none');
    expect(meta.grant_types).toContain('authorization_code');
    expect(meta.grant_types).toContain('refresh_token');
    expect(p.redirectUrl).toBe(REDIRECT);
  });

  it('persists client info, tokens, and the PKCE verifier through the store', () => {
    const store = new MemoryOAuthStore();
    const p = new HypergateOAuthProvider(store, { redirectUrl: REDIRECT });

    expect(p.clientInformation()).toBeUndefined();
    expect(p.tokens()).toBeUndefined();
    expect(p.hasTokens()).toBe(false);

    p.saveClientInformation({ client_id: 'abc', redirect_uris: [REDIRECT] });
    p.saveTokens({ access_token: 'tok', token_type: 'bearer' });
    p.saveCodeVerifier('verifier-123');

    // A fresh instance over the same store reads the persisted values (models the
    // callback arriving as a separate daemon request).
    const p2 = new HypergateOAuthProvider(store, { redirectUrl: REDIRECT });
    expect(p2.clientInformation()?.client_id).toBe('abc');
    expect(p2.tokens()?.access_token).toBe('tok');
    expect(p2.hasTokens()).toBe(true);
    expect(p2.codeVerifier()).toBe('verifier-123');
  });

  it('generates a stable state and captures the authorization URL + onRedirect', () => {
    const store = new MemoryOAuthStore();
    const seen: string[] = [];
    const p = new HypergateOAuthProvider(store, { redirectUrl: REDIRECT, onRedirect: (u) => seen.push(u.toString()) });

    const s1 = p.state();
    const s2 = p.state();
    expect(s1).toBe(s2); // stable within a flow
    expect(s1).toMatch(/^[0-9a-f]+$/);
    expect(p.currentState()).toBe(s1);

    p.redirectToAuthorization(new URL('https://auth.example.com/authorize?state=' + s1));
    expect(seen).toHaveLength(1);
    expect(p.lastAuthorizationUrl()).toContain('auth.example.com');
  });

  it('static clientId short-circuits DCR as a public client (no secret)', () => {
    const p = new HypergateOAuthProvider(new MemoryOAuthStore(), { redirectUrl: REDIRECT, clientId: 'Iv1.abc' });
    const info = p.clientInformation();
    expect(info?.client_id).toBe('Iv1.abc');
    expect((info as { client_secret?: string }).client_secret).toBeUndefined();
    expect(p.clientMetadata.token_endpoint_auth_method).toBe('none');
  });

  it('static clientId + clientSecret authenticates as a confidential client (GitHub)', () => {
    const p = new HypergateOAuthProvider(new MemoryOAuthStore(), {
      redirectUrl: REDIRECT, clientId: 'Iv1.abc', clientSecret: 'sec-xyz',
    });
    const info = p.clientInformation();
    expect(info?.client_id).toBe('Iv1.abc');
    expect((info as { client_secret?: string }).client_secret).toBe('sec-xyz');
    // Drives the SDK to send client auth at the token endpoint (client_secret_post).
    expect(p.clientMetadata.token_endpoint_auth_method).toBe('client_secret_post');
  });

  it('throws if asked for a verifier before one was saved', () => {
    const p = new HypergateOAuthProvider(new MemoryOAuthStore(), { redirectUrl: REDIRECT });
    expect(() => p.codeVerifier()).toThrow();
  });

  it('invalidateCredentials scopes what it clears; tokens survive a verifier-only clear', () => {
    const store = new MemoryOAuthStore();
    const p = new HypergateOAuthProvider(store, { redirectUrl: REDIRECT });
    p.saveTokens({ access_token: 'tok', token_type: 'bearer' });
    p.saveCodeVerifier('v');
    p.state();

    p.invalidateCredentials('verifier');
    expect(p.tokens()?.access_token).toBe('tok');
    expect(() => p.codeVerifier()).toThrow();

    p.invalidateCredentials('all');
    expect(p.tokens()).toBeUndefined();
    expect(p.currentState()).toBeUndefined();
    expect(p.lastAuthorizationUrl()).toBeUndefined();
  });

  it('clearFlowState drops transient bits but keeps tokens + client', () => {
    const store = new MemoryOAuthStore();
    const p = new HypergateOAuthProvider(store, { redirectUrl: REDIRECT });
    p.saveClientInformation({ client_id: 'abc', redirect_uris: [REDIRECT] });
    p.saveTokens({ access_token: 'tok', token_type: 'bearer' });
    p.saveCodeVerifier('v');
    p.state();
    p.redirectToAuthorization(new URL('https://auth.example.com/authorize'));

    p.clearFlowState();
    expect(p.hasTokens()).toBe(true);
    expect(p.clientInformation()?.client_id).toBe('abc');
    expect(p.currentState()).toBeUndefined();
    expect(p.lastAuthorizationUrl()).toBeUndefined();
  });
});

describe('client ID metadata document', () => {
  const DOC_URL = HYPERGATE_CLIENT_METADATA_URL;
  const withDoc = (extra: Partial<ConstructorParameters<typeof HypergateOAuthProvider>[1]> = {}) =>
    new HypergateOAuthProvider(new MemoryOAuthStore(), { redirectUrl: REDIRECT, clientMetadataUrl: DOC_URL, ...extra });
  const discovered = (registration_endpoint?: string) =>
    ({
      authorizationServerUrl: 'https://as.example',
      authorizationServerMetadata: {
        issuer: 'https://as.example',
        authorization_endpoint: 'https://as.example/authorize',
        token_endpoint: 'https://as.example/token',
        response_types_supported: ['code'],
        ...(registration_endpoint ? { registration_endpoint } : {}),
      },
    }) as Parameters<HypergateOAuthProvider['saveDiscoveryState']>[0];

  it('is offered only to a server with no dynamic registration', () => {
    const p = withDoc();
    expect(p.clientMetadataUrl).toBeUndefined(); // nothing discovered yet
    p.saveDiscoveryState(discovered('https://as.example/register'));
    expect(p.clientMetadataUrl).toBeUndefined();
    p.saveDiscoveryState(discovered());
    expect(p.clientMetadataUrl).toBe(DOC_URL);
  });

  it('is never offered with a pre-registered client id', () => {
    const p = withDoc({ clientId: 'static' });
    p.saveDiscoveryState(discovered());
    expect(p.clientMetadataUrl).toBeUndefined();
  });

  it('is never offered when the redirect is one the document does not list', () => {
    const p = withDoc({ redirectUrl: 'http://localhost:9999/oauth/callback' });
    p.saveDiscoveryState(discovered());
    expect(p.clientMetadataUrl).toBeUndefined();
    const ip = withDoc({ redirectUrl: 'http://127.0.0.1:7777/oauth/callback' });
    ip.saveDiscoveryState(discovered());
    expect(ip.clientMetadataUrl).toBe(DOC_URL);
  });

  it('is absent unless the daemon configures one', () => {
    const p = new HypergateOAuthProvider(new MemoryOAuthStore(), { redirectUrl: REDIRECT });
    p.saveDiscoveryState(discovered());
    expect(p.clientMetadataUrl).toBeUndefined();
  });

  it('describes Hypergate as a public client whose id is its own URL', () => {
    const doc = hypergateClientMetadataDocument();
    expect(doc.client_id).toBe(DOC_URL);
    expect(doc.token_endpoint_auth_method).toBe('none');
    expect(doc.redirect_uris).toEqual([...HYPERGATE_CLIENT_METADATA_REDIRECTS]);
    expect(doc.redirect_uris).toContain(REDIRECT);
    expect(doc.client_name).toBe('Hypergate');
  });

  it('matches the file hypergate.app serves, byte for byte in meaning', () => {
    const file = readFileSync(fileURLToPath(new URL('../../../apps/site/public/oauth/client-metadata.json', import.meta.url)), 'utf8');
    expect(JSON.parse(file)).toEqual(hypergateClientMetadataDocument());
    expect(new URL(DOC_URL).pathname).toBe('/oauth/client-metadata.json');
  });

  // The SDK's own flow, against a fake server, so the wiring is proven rather than assumed.
  function fakeServer(opts: { registration: boolean; cimd: boolean }) {
    const calls: string[] = [];
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    const fetchFn = async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      if (url === 'https://mcp.example/.well-known/oauth-protected-resource/mcp' || url === 'https://mcp.example/.well-known/oauth-protected-resource')
        return json({ resource: 'https://mcp.example/mcp', authorization_servers: ['https://mcp.example'] });
      if (url === 'https://mcp.example/.well-known/oauth-authorization-server')
        return json({
          issuer: 'https://mcp.example',
          authorization_endpoint: 'https://mcp.example/authorize',
          token_endpoint: 'https://mcp.example/token',
          response_types_supported: ['code'],
          code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: ['none'],
          ...(opts.registration ? { registration_endpoint: 'https://mcp.example/register' } : {}),
          ...(opts.cimd ? { client_id_metadata_document_supported: true } : {}),
        });
      if (url === 'https://mcp.example/register') return json({ client_id: 'registered-123', redirect_uris: [REDIRECT] }, 201);
      return new Response('not found', { status: 404 });
    };
    return { calls, fetchFn };
  }

  it('signs in to a Wise-style server with the document URL as client_id', async () => {
    const { calls, fetchFn } = fakeServer({ registration: false, cimd: true });
    let opened: URL | undefined;
    const p = withDoc({ onRedirect: (u) => (opened = u) });
    expect(await auth(p, { serverUrl: 'https://mcp.example/mcp', fetchFn })).toBe('REDIRECT');
    expect(opened?.searchParams.get('client_id')).toBe(DOC_URL);
    expect(opened?.searchParams.get('redirect_uri')).toBe(REDIRECT);
    expect(p.clientInformation()?.client_id).toBe(DOC_URL);
    expect(calls.some((c) => c.includes('/register'))).toBe(false);
  });

  it('keeps registering where a server offers both, so working servers do not move', async () => {
    const { calls, fetchFn } = fakeServer({ registration: true, cimd: true });
    let opened: URL | undefined;
    const p = withDoc({ onRedirect: (u) => (opened = u) });
    expect(await auth(p, { serverUrl: 'https://mcp.example/mcp', fetchFn })).toBe('REDIRECT');
    expect(calls).toContain('POST https://mcp.example/register');
    expect(opened?.searchParams.get('client_id')).toBe('registered-123');
  });
});
