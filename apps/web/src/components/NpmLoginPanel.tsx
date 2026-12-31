import { useEffect, useState } from 'react';
import type { CredentialInfo, NpmLoginStatus } from '@hypergate/shared';
import { loginApi } from '../api';

export function NpmLoginPanel({ token, creds, onStored }: { token?: string; creds: CredentialInfo[]; onStored: () => void }) {
  const [status, setStatus] = useState<NpmLoginStatus>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const existing = creds.some((c) => c.service === 'npm');
  const active = status?.state === 'waiting' || status?.state === 'storing';

  useEffect(() => {
    if (!token || busy || (status && !active)) return;
    let stale = false;
    const timer = window.setTimeout(async () => {
      try {
        const next = await loginApi.npmStatus(token);
        if (stale) return;
        setStatus(next);
        setError('');
        if (active && next.state === 'done') onStored();
      } catch {
        if (!stale && active) {
          setError('Could not check npm sign-in. Retrying…');
          setStatus({ ...status });
        }
      }
    }, active ? 1500 : 0);
    return () => { stale = true; window.clearTimeout(timer); };
  }, [token, status, busy, active, onStored]);

  async function change(cancel: boolean) {
    if (!token || busy) return;
    setBusy(true);
    setError('');
    try {
      const next = await (cancel ? loginApi.npmCancel(token) : loginApi.npmStart(token));
      setStatus(next);
      if (next.state === 'done') onStored();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not update npm sign-in.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="panel" style={{ marginBottom: 12, padding: '14px 16px' }}>
      <div className="row between wrap-gap" style={{ gap: 12 }}>
        <div style={{ flex: 1, minWidth: 220 }}>
          <span className="server-name">npm sign-in</span>
          <p className="small muted" aria-live="polite" style={{ margin: '4px 0 0', overflowWrap: 'anywhere' }}>
            {status?.state === 'storing' ? 'Saving the session…' : active ? (
              status?.verificationUrl ? <a href={status.verificationUrl} target="_blank" rel="noreferrer">Continue on npmjs.com</a> : 'Waiting for npm…'
            ) : status?.state === 'done' && status.expiresAt && Date.parse(status.expiresAt) > Date.now() && creds.some(c => c.id === status.credentialId) ? (
              <>Session saved{status.login && ` for ${status.login}`}. Expires {new Date(status.expiresAt).toLocaleString()}.</>
            ) : 'Start a two-hour session on npmjs.com. Saved access tokens stay separate.'}
          </p>
          {(error || status?.state === 'failed') && <p role="alert" className="small login-error">{error || status?.error || 'Sign-in failed. Try again.'}</p>}
        </div>
        <button className="btn sm" disabled={!token || busy || status?.state === 'storing'} onClick={() => void change(active)}>
          {active ? 'Cancel' : existing ? 'Sign in again' : 'Sign in to npm'}
        </button>
      </div>
    </div>
  );
}
