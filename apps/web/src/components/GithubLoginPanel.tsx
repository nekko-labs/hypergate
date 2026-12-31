import { useCallback, useEffect, useRef, useState } from 'react';
import type { CredentialInfo, GithubLoginStatus } from '@hypergate/shared';
import { githubLoginApi } from '../api';
import { useCopy } from '../lib/useCopy';
import { useToast } from '../toast';

/**
 * Sign in with GitHub: one OAuth login for the person's own account, so a
 * single token reaches every org and repo they can already see, instead of a
 * fine-grained token per org. The daemon drives their installed gh and keeps
 * the token in the vault only; this panel shows the one-time code and waits.
 */
export function GithubLoginPanel({ token, creds, onStored }: { token?: string; creds: CredentialInfo[]; onStored: () => void }) {
  const [status, setStatus] = useState<GithubLoginStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  // Only a failure from a sign-in started on this page is worth showing.
  const [mine, setMine] = useState(false);
  const [copied, copy] = useCopy();
  const toast = useToast();
  const announced = useRef<number | undefined>(undefined);
  const existing = creds.find((c) => c.service === 'github');
  const signedInAt = existing && status?.state === 'done' && status.credentialId === existing.id &&
    status.endedAt && Date.parse(existing.rotatedAt ?? existing.createdAt) <= status.endedAt
    ? new Date(status.endedAt) : null;
  const active = status?.state === 'waiting' || status?.state === 'storing';

  const poll = useCallback(() => {
    if (!token) return;
    void githubLoginApi.status(token).then(setStatus).catch(() => {});
  }, [token]);
  // Pick up a sign-in already running (started from the CLI, or before a reload).
  useEffect(() => { poll(); }, [poll]);
  useEffect(() => {
    if (!active) return;
    const t = setInterval(poll, 1500);
    return () => clearInterval(t);
  }, [active, poll]);

  // Report each finished sign-in once.
  useEffect(() => {
    if (!status?.endedAt || announced.current === status.endedAt) return;
    if (announced.current === undefined && status.state !== 'waiting') {
      // A result from before this page loaded is history, not news.
      announced.current = status.endedAt;
      return;
    }
    announced.current = status.endedAt;
    if (status.state === 'done') {
      const who = status.login ? ` as ${status.login}` : '';
      toast.show(
        status.replaced
          ? `Signed in to GitHub${who}. ${status.credentialId} now holds the new token; its grants carry over`
          : `Signed in to GitHub${who}. Stored as ${status.credentialId}`,
        'success',
      );
      onStored();
    }
  }, [status, toast, onStored]);

  const start = async () => {
    if (!token) return;
    setStarting(true);
    setError(null);
    try {
      const s = await githubLoginApi.start(token);
      announced.current = -1;
      setMine(true);
      setStatus(s);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not start the sign-in');
    }
    setStarting(false);
  };

  const cancel = async () => {
    if (!token) return;
    try {
      setStatus(await githubLoginApi.cancel(token));
    } catch {
      /* the next poll shows where it is */
    }
  };

  return (
    <div className="panel gh-login" style={{ marginBottom: 12 }}>
      <div className="row between wrap-gap" style={{ gap: 12 }}>
        <div style={{ flex: 1, minWidth: 240 }}>
          <span className="server-name">
            {active ? 'Signing in to GitHub' : existing ? 'GitHub token saved' : 'Sign in with GitHub'}
          </span>
          <p className="small muted" style={{ margin: '4px 0 0', overflowWrap: 'anywhere' }}>
            {existing ? (
              <>
                <span className="mono">{existing.id}</span>
                {signedInAt && <> · Signed in{status?.login ? ` as @${status.login}` : ''} on {signedInAt.toLocaleString()}</>}
                {active && ' · Replacing this token keeps its grants.'}
              </>
            ) : (
              <>Use your installed <span className="mono">gh</span> to save <span className="mono">GH_TOKEN</span> in the vault, not in gh’s config.</>
            )}
          </p>
        </div>
        {active ? (
          <button className="btn sm" onClick={cancel}>Cancel</button>
        ) : (
          <button className={existing ? 'btn sm' : 'btn sm btn-primary'} disabled={!token || starting} onClick={start}>
            {starting ? 'Starting…' : existing ? 'Replace via GitHub' : 'Sign in with GitHub'}
          </button>
        )}
      </div>

      {active && (
        <div className="gh-login-code" role="status">
          {status?.state === 'storing' ? (
            <span className="small">Signed in. Moving the token into the vault…</span>
          ) : status?.code ? (
            <>
              <span className="small muted">Enter this code on GitHub</span>
              <span className="mono gh-login-digits">{status.code}</span>
              <button className="btn sm" onClick={() => copy('gh-code', status.code!, 'Code copied')}>
                {copied === 'gh-code' ? 'Copied!' : 'Copy'}
              </button>
              <a className="btn sm btn-primary" href={status.verificationUrl} target="_blank" rel="noreferrer">
                Open github.com/login/device
              </a>
            </>
          ) : (
            <span className="small muted">Asking GitHub for a code…</span>
          )}
        </div>
      )}

      {active && (
        <p className="small muted" style={{ margin: '8px 0 0' }}>
          GitHub lists this sign-in as the GitHub CLI app with scopes {status?.scopes.join(', ')}. An org that restricts
          OAuth apps has to allow GitHub CLI; one with SAML SSO may ask you to authorize it there.
        </p>
      )}
      {!active && (error || (mine && status?.state === 'failed')) && (
        <p className="small" style={{ margin: '8px 0 0', color: 'var(--danger)' }}>
          {error ?? `Sign-in failed: ${status?.error ?? 'unknown error'}`}
        </p>
      )}
    </div>
  );
}
