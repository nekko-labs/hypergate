import type { ReactNode } from 'react';
import type { AppMap, MapApp } from '@hypergate/shared';
import { APP_GROUPS, waysText } from '@hypergate/shared';
import { GROUP_AT } from '../../lib/map-layout';
import { AgentMark } from '../agents/AgentMark';
import { AppMark } from './AppMark';
import { wayKey, waySub, wayTitle } from './MapView';

/** Every app in one list, for finding one by name rather than by where it sits. */
export function AppsList({ map, onOpen }: { map: AppMap; onOpen: (id: string) => void }) {
  const row = (a: MapApp): ReactNode => {
    const n = map.agents.filter((x) => x.appIds.includes(a.id)).length;
    return (
      <button key={a.id} type="button" className="app-row" onClick={() => onOpen(a.id)} aria-label={`Open ${a.name}`}>
        <AppMark id={a.id} name={a.name} size={36} warn={!!a.problem} off={a.off} />
        <span className="app-row-name"><b>{a.name}</b><small>{waysText(a)}</small></span>
        <span className="app-row-agents">{n ? `${n} agent${n === 1 ? '' : 's'}` : 'No agents'}</span>
        <span className={`app-row-status ${a.problem ? 'is-warn' : ''}`}>{a.problem ? a.status : a.account ?? a.status}</span>
      </button>
    );
  };
  if (map.apps.length <= GROUP_AT) return <div className="app-rows">{map.apps.map(row)}</div>;
  return (
    <>
      {APP_GROUPS.map((g) => {
        const apps = map.apps.filter((a) => a.group === g.id);
        return apps.length > 0 && <section key={g.id} className="app-rows" aria-label={g.label}><h3>{g.label}</h3>{apps.map(row)}</section>;
      })}
    </>
  );
}

/**
 * One app: who reaches it, the ways in, and what those need. The drawing says
 * how it fits together; `children` is where each part is changed.
 */
export function AppPage({ map, app, onBack, onFix, onOpenTools, children }: {
  map: AppMap;
  app: MapApp;
  onBack: () => void;
  onFix: () => void;
  onOpenTools: () => void;
  children: ReactNode;
}) {
  const agents = map.agents.filter((a) => a.appIds.includes(app.id));
  return (
    <>
      <button type="button" className="btn sm app-back" onClick={onBack}>All apps</button>
      <div className="app-head">
        <AppMark id={app.id} name={app.name} size={54} warn={!!app.problem} off={app.off} />
        <div>
          <h1>{app.name}</h1>
          <p className={app.problem ? 'is-warn' : ''}>{app.status}{app.account && app.status !== app.account ? `, ${app.account}` : ''}</p>
        </div>
        {app.problem === 'missing-tool' && <button type="button" className="btn btn-primary" onClick={onFix}>Get {app.needs.find((n) => n.missing)?.name}</button>}
      </div>
      <div className="flow" role="group" aria-label={`How agents reach ${app.name}`}>
        <div className="flow-col">
          <h2>{agents.length === 1 ? 'Agent' : 'Agents'}</h2>
          {agents.slice(0, 5).map((a) => <div key={a.id} className="flow-agent"><AgentMark id={a.target} name={a.name} small /><span>{a.name}</span></div>)}
          {agents.length > 5 && <span className="small muted">and {agents.length - 5} more</span>}
          {!agents.length && <span className="small muted">None may use it yet</span>}
        </div>
        <i className="flow-line" aria-hidden="true" />
        <div className="flow-hub"><span className="map-hub-ring"><span className="gate-mark gate-ring" aria-hidden="true" /></span><b>Hypergate</b></div>
        <i className="flow-line" aria-hidden="true" />
        <div className="flow-col is-ways">
          <h2>{app.ways.length === 1 ? 'Way in' : 'Ways in'}</h2>
          {app.ways.map((w) => (
            <div key={wayKey(w)} className="flow-way">
              <b className={w.kind === 'command' ? 'mono' : ''}>{wayTitle(w)}</b>
              <small>{waySub(w, app.name)}</small>
              {w.kind === 'mcp' && w.need && (
                <button type="button" className={`map-pill is-static ${w.need.missing ? 'is-warn' : ''}`} onClick={w.need.missing ? onFix : onOpenTools}>{w.need.missing ? `${w.need.name} is missing` : w.need.name}</button>
              )}
            </div>
          ))}
        </div>
      </div>
      {children}
    </>
  );
}
