/**
 * A short-lived access token from a stored browser sign-in, for `hypergate run
 * --with gmail`. The refresh token stays here, in the daemon; a command only
 * ever gets the access token that the provider hands back, about an hour of it.
 *
 * Nothing in this file puts a token, a secret or a response body in an error: a
 * failure says what happened, never what was in the request or the reply.
 */

export type MintResult =
  | { ok: true; accessToken: string; expiresInSeconds: number }
  /** `signed_out`: the provider no longer honours the sign-in (revoked, expired, password changed). */
  | { ok: false; reason: 'signed_out' | 'unavailable'; detail: string };

export interface MintOptions {
  tokenUrl: string;
  clientId: string;
  clientSecret?: string;
  refreshToken: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

export async function mintAccessToken(o: MintOptions): Promise<MintResult> {
  const form = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: o.refreshToken,
    client_id: o.clientId,
  });
  if (o.clientSecret) form.set('client_secret', o.clientSecret);
  let res: Response;
  try {
    res = await (o.fetchFn ?? fetch)(o.tokenUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: form,
      signal: AbortSignal.timeout(o.timeoutMs ?? 15_000),
    });
  } catch {
    return { ok: false, reason: 'unavailable', detail: 'could not reach the provider to refresh the sign-in' };
  }
  let body: { access_token?: unknown; expires_in?: unknown; error?: unknown } = {};
  try {
    body = (await res.json()) as typeof body;
  } catch {
    /* not JSON: handled below */
  }
  if (res.ok && typeof body.access_token === 'string' && body.access_token) {
    const expires = typeof body.expires_in === 'number' && body.expires_in > 0 ? body.expires_in : 3600;
    return { ok: true, accessToken: body.access_token, expiresInSeconds: expires };
  }
  // invalid_grant is how Google says the refresh token is dead: the person
  // revoked it, an admin did, the password changed, or a test-mode app's seven
  // days ran out. The only fix is to sign in again.
  if (body.error === 'invalid_grant' || body.error === 'invalid_client' || body.error === 'unauthorized_client')
    return { ok: false, reason: 'signed_out', detail: 'the provider no longer accepts this sign-in' };
  return { ok: false, reason: 'unavailable', detail: `the provider could not refresh the sign-in (HTTP ${res.status})` };
}

/** Keeps a minted token until shortly before it ends, so a burst of runs is one refresh. */
export class AccessTokenCache {
  private entries = new Map<string, { token: string; until: number }>();
  // Plain fields, not parameter properties: the daemon runs under strip-only TypeScript.
  private marginSeconds: number;
  private now: () => number;
  /** `marginSeconds`: how long before the end a token is no longer reused. */
  constructor(marginSeconds = 120, now: () => number = Date.now) {
    this.marginSeconds = marginSeconds;
    this.now = now;
  }
  get(key: string): string | undefined {
    const e = this.entries.get(key);
    if (!e) return undefined;
    if (this.now() >= e.until) {
      this.entries.delete(key);
      return undefined;
    }
    return e.token;
  }
  set(key: string, token: string, expiresInSeconds: number): void {
    this.entries.set(key, { token, until: this.now() + (expiresInSeconds - this.marginSeconds) * 1000 });
  }
  forget(key: string): void {
    this.entries.delete(key);
  }
}
