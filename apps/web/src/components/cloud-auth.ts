// Nekko Cloud email-code sign-in, shared by the portable-setup preview and the cloud bridge.
export const cloud = 'https://nekko-agent-api.fly.dev';
export async function request(url: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}) {
  const r = await fetch(url, { method, redirect: 'error', credentials: 'omit', cache: 'no-store', headers: { ...headers, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  if (!r.ok) throw new Error(r.status === 403 ? 'Coming soon for this account.' : r.status === 409 ? 'Setup changed. Refresh and review the latest revision.' : r.status === 401 ? 'Sign-in expired or code not accepted.' : 'Request failed (' + r.status + '). Try again.');
  return r.status === 204 ? null : r.json();
}
export async function sendCode(email: string): Promise<{ origin: string; key: string }> {
  const cfg = await request(cloud + '/v1/auth/config'), u = new URL(cfg.supabaseUrl);
  if (u.protocol !== 'https:' || !u.hostname.endsWith('.supabase.co')) throw new Error('Sign-in provider unavailable.');
  await request(u.origin + '/auth/v1/otp', 'POST', { email: email.trim(), create_user: false }, { apikey: cfg.supabaseAnonKey });
  return { origin: u.origin, key: cfg.supabaseAnonKey };
}
export async function verifyCode(p: { origin: string; key: string }, email: string, code: string, label: string, purpose?: 'hypergate-bridge'): Promise<{ token: string; account: { email: string } }> {
  const v = await request(p.origin + '/auth/v1/verify', 'POST', { email: email.trim(), token: code.trim(), type: 'email' }, { apikey: p.key });
  return request(cloud + '/v1/auth/session', 'POST', { accessToken: v.access_token, label, ...(purpose ? { purpose } : {}) });
}
