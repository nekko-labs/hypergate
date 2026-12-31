import type { ReactNode } from 'react';
import type { AppMap, MapApp } from '@hypergate/shared';
import { APP_GROUPS, waysText } from '@hypergate/shared';
import { GROUP_AT } from '../../lib/map-layout';
import { AppMark } from './AppMark';
export { AppPage } from './AppAccess';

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
