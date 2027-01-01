import { useEffect, useRef, useState } from 'react';
import { api } from '../../api';
import { ConnectStage, useSignIn } from './ConnectStage';

/** The same view inside the manager, in place of the page that started it. */
export function ManagerStage({ serverId, onReopen, onSignIn, onReview, onClose, onChange }: {
  serverId: string;
  /** Put the provider's page back in front. */
  onReopen: () => void;
  /** Start the sign-in over. */
  onSignIn: () => void;
  onReview: () => void;
  onClose: () => void;
  onChange: () => void;
}) {
  const { at, missing } = useSignIn(serverId);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const phase = at?.phase;
  useEffect(() => { box.current?.focus(); }, []);
  // The lists behind this view should be right by the time it closes.
  useEffect(() => { if (phase === 'connected') onChange(); }, [phase, onChange]);
  useEffect(() => { if (missing) onClose(); }, [missing, onClose]);
  const reconnect = async () => {
    setBusy(true);
    await api.action(serverId, 'start').catch(() => null);
    setBusy(false);
  };
  const close = <button className="btn btn-ghost" onClick={onClose}>Close</button>;
  const retry = <><button className="btn btn-primary" onClick={onSignIn}>Try again</button>{close}</>;
  return <div className="manager-stage" ref={box} tabIndex={-1} onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }}>
    {at && <ConnectStage at={at} actions={{
      waiting: <><button className="btn" onClick={onReopen}>Open the page again</button><button className="btn btn-ghost" onClick={onClose}>Cancel</button></>,
      connected: <><button className="btn btn-primary" onClick={onClose}>Done</button><button className="btn" onClick={onReview}>Review what agents can do</button></>,
      denied: retry, failed: retry,
      unreachable: <><button className="btn btn-primary" disabled={busy} onClick={() => void reconnect()}>Try connecting again</button>{close}</>,
    }} />}
  </div>;
}
