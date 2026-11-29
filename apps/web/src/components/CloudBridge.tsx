import { useEffect, useState } from 'react';
import type { CloudBridgeInfo } from '@hypergate/shared';
import { api } from '../api';
import { sendCode, verifyCode } from './cloud-auth';

const STATE_LABEL = { off: 'Off', connecting: 'Connecting…', connected: 'Connected', error: 'Error' } as const;
const LOAD_ERR = 'Could not load the cloud bridge settings.';

export function CloudBridge({ token }: { token?: string }) {
  const [info, setInfo] = useState<CloudBridgeInfo | null>(null);
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [provider, setProvider] = useState<{ origin: string; key: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    // A good poll clears its own earlier failure, never an action's error.
    const load = () => void api.cloudBridge().then((i) => { setInfo(i); setErr((e) => (e === LOAD_ERR ? null : e)); }).catch(() => setErr(LOAD_ERR));
    load();
    const t = setInterval(load, 4000);
    return () => clearInterval(t);
  }, []);
  const run = async (f: () => Promise<CloudBridgeInfo | void>) => {
    if (!token) { setErr('No gateway token, reload the page.'); return; }
    setBusy(true);
    setErr(null);
    try {
      const next = await f();
      if (next) setInfo(next);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not reach Nekko Cloud.');
    }
    setBusy(false);
  };
  const verify = () => run(async () => {
    if (!provider || !info) return;
    const s = await verifyCode(provider, email, code, `Hypergate bridge (${info.machine})`, 'hypergate-bridge');
    const next = await api.cloudBridgeSignIn(token!, { token: s.token, email: s.account?.email ?? email.trim() });
    setCode('');
    setProvider(null);
    return next;
  });
  // The daemon does not restart a bridge that stopped with an error while it is still enabled, so cycle it.
  const retry = () => run(async () => {
    await api.setCloudBridge(token!, { enabled: false });
    return api.setCloudBridge(token!, { enabled: true });
  });
  const copy = (text: string) => void navigator.clipboard.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }, () => setErr('Could not copy to clipboard.'));

  return (
    <>
      <div className="section-title">Cloud bridge · Employee preview</div>
      <p className="small muted section-sub">
        Reach this Mac's connectors from Claude, ChatGPT and your phone. Off by default, and Hypergate works fully without it.
      </p>
      <div className="panel">
        {!info ? (
          <div className="list-row small muted">{err ?? 'Loading…'}</div>
        ) : (
          <div className="list">
            {!info.signedIn ? (
              <div className="list-row">
                <div className="row wrap-gap team-fields">
                  {!provider ? (
                    <>
                      <label className="field">
                        Email
                        <input type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} disabled={busy} />
                      </label>
                      <button className="btn" disabled={busy || !email.trim()} onClick={() => void run(async () => { setProvider(await sendCode(email)); })}>Send sign-in code</button>
                    </>
                  ) : (
                    <>
                      <label className="field">
                        Email code
                        <input autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} disabled={busy} />
                      </label>
                      <button className="btn btn-primary" disabled={busy || !code.trim()} onClick={() => void verify()}>Verify code</button>
                      <button className="btn btn-ghost" disabled={busy} onClick={() => { setProvider(null); setCode(''); }}>Change email</button>
                    </>
                  )}
                </div>
                <div className="small muted" style={{ marginTop: 8 }}>Sign in with a Nekko account to turn the bridge on.</div>
              </div>
            ) : (
              <div className="list-row">
                <div className={`team-status ${info.state === 'connected' ? 'on' : ''}`}>
                  <span className="team-status-dot" aria-hidden="true" />
                  <span>Signed in as {info.email} · {STATE_LABEL[info.state]}</span>
                </div>
              </div>
            )}
            <div className="list-row">
              <div className="setting-row">
                <div className="setting-text">
                  <div className="setting-label">Turn on the cloud bridge</div>
                  <div className="small muted">
                    Nekko Cloud passes your tool calls and results between your apps and this Mac and can read them while
                    the bridge is on. Keys stay on this Mac.
                  </div>
                </div>
                <button
                  className={`toggle ${info.enabled ? 'on' : ''}`}
                  role="switch"
                  aria-checked={info.enabled}
                  aria-label="Turn on the cloud bridge"
                  disabled={busy || !info.signedIn}
                  onClick={() => void run(() => api.setCloudBridge(token!, { enabled: !info.enabled }))}
                >
                  <span className="knob" />
                </button>
              </div>
            </div>
            <div className="list-row">
              <label className="field">
                New apps get
                <select
                  value={info.remoteDefault}
                  disabled={busy}
                  onChange={(e) => void run(() => api.setCloudBridge(token!, { remoteDefault: e.target.value as 'all' | 'none' }))}
                >
                  <option value="all">Every server</option>
                  <option value="none">No servers until I allow them</option>
                </select>
              </label>
            </div>
            {info.enabled && info.state === 'error' && (
              <div className="list-row">
                <div className="small" style={{ color: 'var(--danger)' }}>{info.error ?? 'The bridge stopped.'}</div>
                <button className="btn sm" style={{ marginTop: 6 }} disabled={busy} onClick={() => void retry()}>Try again</button>
              </div>
            )}
            {info.state === 'connected' && (
              <div className="list-row">
                <code className="mono">{info.endpoint}</code>{' '}
                <button className="btn sm btn-ghost" onClick={() => copy(info.endpoint)}>{copied ? 'Copied!' : 'Copy'}</button>
                <div className="small muted" style={{ marginTop: 6 }}>
                  Paste this into Claude (Settings → Connectors → Add custom connector) or ChatGPT (developer mode).
                </div>
              </div>
            )}
            {info.signedIn && (
              <div className="list-row">
                <button className="btn sm" disabled={busy} onClick={() => void run(() => api.cloudBridgeSignOut(token!))}>Sign out</button>
              </div>
            )}
            {err && <div className="list-row small" style={{ color: 'var(--danger)' }}>{err}</div>}
          </div>
        )}
      </div>
    </>
  );
}
