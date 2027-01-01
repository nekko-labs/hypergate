import { useEffect, useState } from 'react';
import { api } from '../../api';
import { GateMark } from '../GateMark';
import { ConnectStage, Stage, useSignIn } from './ConnectStage';

/** The browser tab a provider's sign-in page comes back to. */
export function SignInPage({ serverId }: { serverId: string }) {
  return <div className="signin-page">
    <header><GateMark /><span className="wordmark">Hypergate</span></header>
    {serverId ? <Following serverId={serverId} /> : <Expired />}
  </div>;
}

function useOpenHypergate(serverId = '') {
  const [state, setState] = useState<'idle' | 'busy' | 'open' | 'no'>('idle');
  const open = async () => {
    setState('busy');
    const out = await api.openManager(serverId).catch(() => null);
    setState(!out || out.opened === 'none' ? 'no' : 'open');
  };
  const here = serverId ? `/#connect/${encodeURIComponent(serverId)}` : '/';
  const button = (primary: boolean) => state === 'open'
    ? <span className="cs-opened" role="status">Hypergate is open</span>
    : state === 'no'
      ? <><button className="btn" onClick={() => void open()}>Try again</button><a className="btn btn-ghost" href={here}>Open it in this tab</a></>
      : <button className={`btn ${primary ? 'btn-primary' : ''}`} disabled={state === 'busy'} onClick={() => void open()}>Open Hypergate</button>;
  return { state, button };
}

function Expired() {
  const { state, button } = useOpenHypergate();
  useEffect(() => { document.title = 'Sign-in link expired · Hypergate'; }, []);
  return <Stage title="This sign-in link has expired" actions={button(true)}>
    <p>{state === 'no' ? 'Hypergate couldn’t come to the front. Open it from your menu bar or taskbar.' : 'Start again from the app’s page in Hypergate.'}</p>
  </Stage>;
}

function Following({ serverId }: { serverId: string }) {
  const { at, missing } = useSignIn(serverId);
  const { state, button } = useOpenHypergate(serverId);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const title = at?.phase === 'connected' ? `${at.name} is connected` : at ? `Connecting to ${at.name}` : 'Connecting';
  useEffect(() => { document.title = `${title} · Hypergate`; }, [title]);
  if (missing) return <Expired />;
  if (!at) return null;
  const again = async () => {
    setBusy(true);
    setProblem('');
    const st = await api.authorize(serverId).catch(() => null);
    if (st?.authUrl) { window.location.assign(st.authUrl); return; }
    if (st?.state !== 'ready') setProblem(st?.error ?? 'Could not start the sign-in. Try it from Hypergate.');
    setBusy(false);
  };
  const reconnect = async () => {
    setBusy(true);
    await api.action(serverId, 'start').catch(() => null);
    setBusy(false);
  };
  const retry = <><button className="btn btn-primary" disabled={busy} onClick={() => void again()}>Try again</button>{button(false)}
    {problem && <p className="cs-foot" role="alert">{problem}</p>}</>;
  return <ConnectStage at={at} foot="You can close this tab."
    note={state === 'no' ? 'Hypergate couldn’t come to the front. Open it from your menu bar or taskbar.' : undefined}
    actions={{
      waiting: button(false), connected: button(true), denied: retry, failed: retry,
      unreachable: <><button className="btn btn-primary" disabled={busy} onClick={() => void reconnect()}>Try connecting again</button>{button(false)}</>,
    }} />;
}
