import { useEffect, useId, useState, type ReactNode } from 'react';
import type { AgentClientInfo, MapApp, UsageEvent } from '@hypergate/shared';
import { api } from '../../api';
import { AgentMark } from '../agents/AgentMark';
import { Icon } from './AccessArt';

const tabs = ['Permissions', 'Usage', 'Risks', 'Logs'] as const;
type Tab = typeof tabs[number];

/** The display name can change or be shared. Never attach historical name-only events. */
function useActivity(agentId: string, app: MapApp, recent: UsageEvent[] = []) {
  const [history, setHistory] = useState<UsageEvent[]>();
  const [failed, setFailed] = useState(false);
  const today = new Date();
  const days = Array.from({ length: 7 }, (_, i) => new Date(today.getFullYear(), today.getMonth(), today.getDate() - 6 + i));
  const since = days[0].toISOString();
  useEffect(() => {
    let active = true;
    let timer: number;
    async function load() {
      try {
        const events = await api.agentEvents(agentId, since);
        if (active) { setHistory(events); setFailed(false); }
      } catch { if (active) setFailed(true); }
      if (active) timer = window.setTimeout(load, 15000);
    }
    void load();
    return () => { active = false; clearTimeout(timer); };
  }, [agentId, since]);
  const events = (history?.length ? history : recent).filter(e => e.agentId === agentId && e.at >= since &&
    (e.keyIds ? e.keyIds.some(id => app.credentialIds.includes(id)) : app.serverIds.includes(e.serverId)));
  const counts = days.map(() => 0);
  for (const event of events) {
    const i = days.findLastIndex(day => day.getTime() <= Date.parse(event.at));
    if (i >= 0) counts[i]++;
  }
  const coverage = failed ? 'History unavailable. Showing cached activity.' : !history ? 'Loading history…'
    : history.length >= 5000 ? 'Last 5,000 agent events · up to 7 days' : !history.length && events.length ? 'Recent activity only' : 'Last 7 days';
  return { events, days, counts, coverage };
}

function Trend({ counts }: { counts: number[] }) {
  const id = useId();
  const peak = Math.max(...counts, 1);
  const points = counts.map((n, i) => [i * 50, 57 - 53 * n / peak]);
  const line = points.map(([x,y], i) => i ? `C${x-25} ${points[i-1][1]} ${x-25} ${y} ${x} ${y}` : `M0 ${y}`).join(' ');
  return <svg className="aa-trend" viewBox="0 0 300 62" preserveAspectRatio="none" aria-hidden="true">
    <defs><linearGradient id={id}><stop stopColor="var(--violet)" /><stop offset="1" stopColor="var(--cyan)" /></linearGradient></defs>
    <path d={`${line}V62H0Z`} fill={`url(#${id})`} opacity=".1" />
    <path d={line} fill="none" stroke={`url(#${id})`} strokeWidth="2" vectorEffect="non-scaling-stroke" />
  </svg>;
}

interface Props {
  agent: AgentClientInfo;
  app: MapApp;
  recent?: UsageEvent[];
  unattended: number;
  onReviewKeys: () => void;
  children: ReactNode;
}

export function AgentDetails({ agent, app, recent, unattended, onReviewKeys, children }: Props) {
  const [tab, setTab] = useState<Tab>('Permissions');
  const [blockedOnly, setBlockedOnly] = useState(false);
  const [limit, setLimit] = useState(20);
  const { events, days, counts, coverage } = useActivity(agent.id, app, recent);
  const blocked = events.filter(e => !!e.blocked);
  const risks = Number(blocked.length > 0) + Number(unattended > 0);
  const displayed = blockedOnly ? blocked : events;
  const select = (name: Tab, filter = false) => { setTab(name); setBlockedOnly(filter); setLimit(20); };
  const latest = events[0] && new Date(events[0].at);
  const logs = (filter = false) => <button className="aa-link" onClick={() => select('Logs', filter)}>
    {filter ? `View blocked calls (${blocked.length})` : 'View logs'}<Icon name="right" /></button>;
  return <>
    <div className="aa-who"><AgentMark id={agent.target} name={agent.name} />
      <div><h3>{agent.name}</h3><small>{latest ? `Last activity · ${latest.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}` : 'No recent activity'}</small></div>
      {!!events.length && tab !== 'Usage' && <button className="aa-spark" onClick={() => select('Usage')}>
        <Trend counts={counts} /><span><b>{events.length} {app.credentialIds.length ? 'events' : 'calls'}</b><small>{coverage}</small></span></button>}
    </div>
    <nav className="aa-tabs" aria-label="Agent details">{tabs.map(t => <button key={t} onClick={() => select(t)} aria-pressed={t === tab}>
      {t}{t === 'Risks' && risks > 0 && <span>{risks}</span>}</button>)}</nav>
    {tab === 'Permissions' && children}
    {tab === 'Usage' && <>
      <div className="aa-totals"><span><strong>{events.filter(e => !e.keyIds).length}</strong>MCP calls</span>
        <span><strong>{events.filter(e => e.keyIds).length}</strong>Key handoffs</span><span><strong>{blocked.length}</strong>Blocked</span></div>
      <Trend counts={counts} /><div className="aa-days">{days.map((day, i) => <span key={i}><b>{counts[i]}</b>{day.toLocaleDateString([], { weekday: 'short' })}</span>)}</div>
      <div className="aa-foot">{coverage}{logs()}</div>
    </>}
    {tab === 'Risks' && <div className="aa-empty">
      {!!blocked.length && <><h3>{blocked.length > 1 ? 'Repeated blocked calls' : 'Blocked call'}</h3>
        <p>Hypergate refused {blocked.length} {blocked.length === 1 ? 'call' : 'calls'} from {agent.name} to {app.name}.</p>{logs(true)}</>}
      {!!unattended && <><h3>Key access without a prompt</h3><p>{agent.name} can use {unattended} {unattended === 1 ? 'key' : 'keys'} without per-handoff confirmation.</p>
        <button className="aa-link" onClick={() => { onReviewKeys(); select('Permissions'); }}>Review key access</button></>}
      {!risks && <p>No blocked calls or unattended key grants found.</p>}<small>{coverage}</small>
    </div>}
    {tab === 'Logs' && <>
      <div className="aa-foot">{coverage}{(blockedOnly || !!blocked.length) && <button className="aa-link" onClick={() => select('Logs', !blockedOnly)}>{blockedOnly ? 'Clear filter' : 'Blocked only'}</button>}</div>
      {!displayed.length && <p>No matching events.</p>}
      {displayed.slice(0,limit).map((e,i) => <div key={i} className="aa-event">
        <time dateTime={e.at}>{new Date(e.at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</time>
        <span>{e.keyIds ? 'Key handoff' : e.tool}<small>{e.blocked === 'secret' ? 'Secret protection' : e.blocked ? 'Access policy' : e.server}</small></span>
        <b className={e.ok ? 'aa-allow' : 'aa-ask'}>{e.blocked ? 'Blocked' : e.ok ? 'Succeeded' : 'Failed'}</b></div>)}
      {displayed.length > limit && <button className="aa-link" onClick={() => setLimit(limit + 20)}>Show more</button>}
    </>}
  </>;
}
