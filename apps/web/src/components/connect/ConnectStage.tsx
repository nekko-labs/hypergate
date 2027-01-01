import { useEffect, useState, type ReactNode } from 'react';
import type { SignInPhase, SignInProgress } from '@hypergate/shared';
import { api } from '../../api';
import { AgentMark } from '../agents/AgentMark';
import { AppMark } from '../map/AppMark';
import { StageGate } from './StageGate';
import './connect-stage.css';

const CHAIN: SignInPhase[] = ['waiting', 'signing-in', 'connecting', 'tools', 'connected'];
const LOOK: Record<SignInPhase, string> = {
  waiting: 'waiting', 'signing-in': 'connecting', connecting: 'connecting', tools: 'connecting',
  connected: 'connected', denied: 'stopped', failed: 'stopped', unreachable: 'stopped',
};

/** "A", "A and B", "A, B and C", then a count. */
export const nameList = (names: string[]): string =>
  names.length > 3 ? `${names.length} agents`
    : names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0] ?? '';

/**
 * Follow a sign-in. Steps are shown one at a time and never early: a server
 * that answers in 100ms would otherwise flash past unread.
 */
export function useSignIn(serverId: string): { at?: SignInProgress; missing: boolean } {
  const [latest, setLatest] = useState<SignInProgress>();
  const [phase, setPhase] = useState<SignInPhase>();
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    let live = true;
    let timer = 0;
    const poll = async () => {
      try {
        const next = await api.signIn(serverId);
        if (!live) return;
        setLatest(next);
        setMissing(false);
      } catch (e) {
        if (live && e instanceof Error && e.message === '404') setMissing(true);
      }
      if (live) timer = window.setTimeout(() => void poll(), 500);
    };
    void poll();
    return () => { live = false; window.clearTimeout(timer); };
  }, [serverId]);
  const target = latest?.phase;
  useEffect(() => {
    if (!target || target === phase) return;
    const from = phase ? CHAIN.indexOf(phase) : -1, to = CHAIN.indexOf(target);
    // The first look, a failure and a fresh start show at once.
    if (from < 1 || to <= from) { setPhase(target); return; }
    const t = window.setTimeout(() => setPhase(CHAIN[from + 1]), 550);
    return () => window.clearTimeout(t);
  }, [target, phase]);
  return { at: latest && phase ? { ...latest, phase } : undefined, missing };
}

const Glyph = ({ d, size = 17, width = 2.6 }: { d: string; size?: number; width?: number }) => (
  <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={width} strokeLinecap="round" strokeLinejoin="round"><path d={d} /></svg>
);
const CHECK = 'm5 12 4.5 4.5L19 7', CROSS = 'M6 6l12 12M6 18 18 6', BANG = 'M12 5v9m0 4v.3';

/** The picture and the words. `at` is absent for a link that leads nowhere. */
export function Stage({ at, title, children, steps, actions, foot }: {
  at?: SignInProgress; title: string; children?: ReactNode; steps?: [string, 'done' | 'now' | 'next' | 'bad'][]; actions?: ReactNode; foot?: ReactNode;
}) {
  const asker = at?.agents.find((a) => a.name === at.askedBy);
  const agents = asker ? [asker] : at?.agents.slice(0, 3) ?? [];
  return (
    <section className={`connect-stage is-${at ? LOOK[at.phase] : 'stopped'}`}>
      <div className="cs-scene">
        <StageGate />
        <div className="cs-from">{agents.map((a) => <AgentMark key={a.id} id={a.target} name={a.name} />)}</div>
        {at && <div className="cs-to">
          <AppMark id={at.appId} name={at.name} size={84} />
          <span className="cs-badge cs-good"><Glyph d={CHECK} /></span><span className="cs-badge cs-poor"><Glyph d={BANG} /></span>
        </div>}
      </div>
      <div className="cs-words" role="status" key={at ? LOOK[at.phase] + at.phase.replace(/signing-in|connecting|tools/, '') : 'none'}>
        <h1>{title}</h1>
        {children}
        {steps && <ol className="cs-steps">{steps.map(([text, state]) => (
          <li key={text} className={`is-${state}`} aria-current={state === 'now' ? 'step' : undefined}>
            <span>{state === 'done' ? <Glyph d={CHECK} size={13} /> : state === 'bad' ? <Glyph d={CROSS} size={12} /> : null}</span>{text}</li>
        ))}</ol>}
        {actions && <div className="cs-acts">{actions}</div>}
        {foot && <p className="cs-foot">{foot}</p>}
      </div>
    </section>
  );
}

/** What every surface says about a sign-in. The caller supplies only its own buttons. */
export function ConnectStage({ at, actions, foot, note }: {
  at: SignInProgress; actions: Partial<Record<SignInPhase, ReactNode>>; foot?: ReactNode; note?: ReactNode;
}) {
  const names = nameList(at.agents.map((a) => a.name));
  const acts = actions[at.phase];
  switch (at.phase) {
    case 'waiting':
      return <Stage at={at} title={`Finish signing in to ${at.name}`} actions={acts}><p>Approve Hypergate on the {at.name} page in your browser.</p></Stage>;
    case 'signing-in': case 'connecting': case 'tools': {
      const n = CHAIN.indexOf(at.phase) - 1;
      const state = (i: number) => i < n ? 'done' : i === n ? 'now' : 'next';
      return <Stage at={at} title={`Connecting to ${at.name}`} actions={acts}
        steps={[[n ? 'Signed in' : 'Signing in', state(0)], ['Connecting to the MCP server', state(1)], ['Finding its tools', state(2)]]}>
        <p>This takes a few seconds.</p></Stage>;
    }
    case 'connected':
      return <Stage at={at} title={`${at.name} is connected`} actions={acts} foot={foot}>
        <p>{note ?? <>
          {at.account && <>Signed in as <b>{at.account}</b>. </>}
          {at.askedBy ? `${at.askedBy} asked for this. ` : ''}
          {names ? `${names} can use it now.` : 'No agent can use it yet.'}
          {at.tools > 0 && <> It has <b>{at.tools} tool{at.tools === 1 ? '' : 's'}</b>.</>}
        </>}</p></Stage>;
    case 'denied':
      return <Stage at={at} title={`You didn’t approve ${at.name}`} actions={acts}><p>Nothing changed.{!at.ready && names ? ' Your agents still can’t use it.' : ''}</p></Stage>;
    case 'failed':
      return <Stage at={at} title={`Couldn’t sign in to ${at.name}`} actions={acts}><p>{at.error ?? 'The sign-in did not finish.'}</p></Stage>;
    case 'unreachable':
      return <Stage at={at} title={`Signed in, but ${at.name} isn’t answering`} actions={acts}
        steps={[['Signed in', 'done'], [`${at.host || at.name} didn’t respond`, 'bad']]}>
        <p>Your sign-in is saved, so you won’t need to do it again.</p></Stage>;
  }
}
