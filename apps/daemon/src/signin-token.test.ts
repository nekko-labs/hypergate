import { describe, it, expect } from 'vitest';
import { mintAccessToken, AccessTokenCache } from './signin-token.ts';

const reply = (status: number, body: unknown) => async () =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const base = { tokenUrl: 'https://oauth2.googleapis.com/token', clientId: 'cid', clientSecret: 'csecret', refreshToken: 'REFRESH-TOKEN-VALUE' };

describe('mintAccessToken', () => {
  it('returns the short-lived access token and sends the refresh grant', async () => {
    let seen: { url: string; body: string } | undefined;
    const r = await mintAccessToken({
      ...base,
      fetchFn: async (u, init) => {
        seen = { url: String(u), body: String((init?.body as URLSearchParams).toString()) };
        return new Response(JSON.stringify({ access_token: 'ya29.fresh', expires_in: 3599, token_type: 'Bearer' }), { status: 200 });
      },
    });
    expect(r).toEqual({ ok: true, accessToken: 'ya29.fresh', expiresInSeconds: 3599 });
    expect(seen?.url).toBe(base.tokenUrl);
    expect(seen?.body).toContain('grant_type=refresh_token');
  });
  it('never returns the refresh token', async () => {
    const r = await mintAccessToken({ ...base, fetchFn: reply(200, { access_token: 'a', refresh_token: 'ROTATED', expires_in: 10 }) });
    expect(JSON.stringify(r)).not.toContain('ROTATED');
    expect(JSON.stringify(r)).not.toContain('REFRESH-TOKEN-VALUE');
  });
  it('reads invalid_grant as signed out', async () => {
    const r = await mintAccessToken({ ...base, fetchFn: reply(400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }) });
    expect(r).toMatchObject({ ok: false, reason: 'signed_out' });
  });
  it('reads a 500 or a network failure as unavailable, not signed out', async () => {
    expect(await mintAccessToken({ ...base, fetchFn: reply(503, {}) })).toMatchObject({ ok: false, reason: 'unavailable' });
    const down = await mintAccessToken({
      ...base,
      fetchFn: async () => {
        throw new Error(`connect failed for ${base.refreshToken}`);
      },
    });
    expect(down).toMatchObject({ ok: false, reason: 'unavailable' });
  });
  it('puts no token, secret or provider text in a failure', async () => {
    const cases = [
      await mintAccessToken({ ...base, fetchFn: reply(400, { error: 'invalid_grant', error_description: 'secret csecret REFRESH-TOKEN-VALUE' }) }),
      await mintAccessToken({ ...base, fetchFn: reply(500, { error: 'boom csecret' }) }),
      await mintAccessToken({
        ...base,
        fetchFn: async () => {
          throw new Error('REFRESH-TOKEN-VALUE csecret');
        },
      }),
    ];
    for (const c of cases) {
      const text = JSON.stringify(c);
      expect(text).not.toContain('REFRESH-TOKEN-VALUE');
      expect(text).not.toContain('csecret');
    }
  });
});

describe('AccessTokenCache', () => {
  it('reuses a token until shortly before it ends', () => {
    let t = 0;
    const c = new AccessTokenCache(120, () => t);
    c.set('gmail', 'tok', 3600);
    t = 3000 * 1000;
    expect(c.get('gmail')).toBe('tok');
    t = 3500 * 1000;
    expect(c.get('gmail')).toBeUndefined();
  });
  it('forgets on request', () => {
    const c = new AccessTokenCache();
    c.set('gmail', 'tok', 3600);
    c.forget('gmail');
    expect(c.get('gmail')).toBeUndefined();
  });
});
