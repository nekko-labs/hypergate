import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { RegistryEntry } from '@hypergate/shared';
import { api, type ConnectorPage, type ConnectorResult } from '../api';
import { AppMark } from './map/AppMark';
import { Icon } from './map/AccessArt';
import './discovery.css';

interface Props {
  curated: RegistryEntry[];
  renderRoute: (entry: RegistryEntry) => ReactNode;
  onSearch: (text: string) => void;
}

/** Browse the public local index, not the harness's private or permitted tool list. */
export function Discovery({ curated, renderRoute, onSearch }: Props) {
  const [q, setQ] = useState('');
  const [cursors, setCursors] = useState<number[]>([0]);
  const offset = cursors[cursors.length - 1];
  const [page, setPage] = useState<ConnectorPage>();
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  const [selection, select] = useState<ConnectorResult>();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const term = q.trim();
  const setQuery = (text: string) => { setCursors([0]); setQ(text); };
  useEffect(() => {
    let current = true;
    setError(false);
    setPage(undefined);
    const timer = setTimeout(() => {
      void api.connectors(term, offset).then(data => {
        if (current) setPage(data);
      }).catch(() => { if (current) setError(true); });
    }, term ? 140 : 0);
    return () => { current = false; clearTimeout(timer); };
  }, [term, offset, retry]);
  useEffect(() => { if (!selection) input.current?.focus(); }, [selection]);
  useEffect(() => { if (list.current) list.current.scrollTop = 0; }, [page]);
  // Keep the same catalog pages and search ranks. On a browse page lead with local setup.
  const items = page?.results.slice();
  if (!term) items?.sort((a, b) => Number(!!b.hypergate) - Number(!!a.hypergate));
  const entry = selection?.hypergate && curated.find(item => item.id === selection.hypergate);
  if (selection) return <section className="discovery">
    <button className="btn sm btn-ghost" autoFocus onClick={() => select(undefined)}>Back to results</button>
    <h3>{selection.name}</h3>
    <p>Example actions, not permissions. Setup does not grant an agent access.</p>
    <ul>{selection.actions.map(a => <li key={a}>{a.replaceAll('-', ' ')}</li>)}</ul>
    {entry ? renderRoute(entry) : <p>This route is not in this version of the local catalog.</p>}
    {selection.native && <p>Also in Nekko Agent → Settings → Connectors.</p>}
  </section>;
  return <section className="discovery">
    <div className="discovery-search">
      <input ref={input} type="search" aria-label="Find an app or action" placeholder="Find an app or action, e.g. create dashboard" maxLength={120}
        value={q} onChange={e => setQuery(e.currentTarget.value)} />
      <button className="btn sm" onClick={() => onSearch('')}>Tools &amp; custom MCP</button>
    </div>
    {!term && <div className="discovery-examples">{['Read logs', 'Find issues', 'Query analytics'].map(label =>
      <button className="btn sm btn-ghost" key={label} onClick={() => setQuery(label)}>{label}</button>)}</div>}
    <div className="discovery-summary" role="status">{error ? 'Search unavailable' : !page ? 'Searching…' : page.total ? `${page.total} apps` : 'No matches'}
      <span>Local catalog · examples only</span></div>
    {term && <button className="btn sm btn-ghost" onClick={() => { setQuery(''); input.current?.focus(); }}>Clear search</button>}
    {error && <p>Use letters or numbers, or <button className="btn sm" onClick={() => setRetry(n => n + 1)}>Try again</button></p>}
    <div className="discovery-list" ref={list}>
      {items?.map(item => <article key={item.name} className="discovery-card">
        <AppMark id={item.hypergate ?? item.name.toLowerCase()} name={item.name} size={38} />
        <div><b>{item.name}</b>
          <small>{item.hypergate ? 'MCP server' : item.registry ? 'MCP registry' : item.native ? 'Nekko Agent only' : 'Directory only'}</small>
          <p>{item.actions.length ? item.actions.map(a => a.replaceAll('-', ' ')).join(' · ') : 'No reviewed setup available.'}</p>
          {item.hypergate ? <button className="btn sm" aria-label={'Review ' + item.name} onClick={() => select(item)}>Review setup <Icon name="right" size={14} /></button>
            : item.registry ? <button className="btn sm" onClick={() => onSearch(item.registry ?? item.name)}>Find in registry</button>
            : item.native ? <small>Nekko Agent → Settings → Connectors</small> : null}
        </div>
      </article>)}
    </div>
    <div className="discovery-footer">
      {term && <button className="btn sm btn-ghost" onClick={() => onSearch(term)}>Search public registries &amp; tools</button>}
      {page && (offset > 0 || page.nextOffset !== null) && <div>
        <button className="btn sm" disabled={!offset} onClick={() => setCursors(stack => stack.slice(0, -1))}>Previous page</button>
        <button className="btn sm" disabled={page.nextOffset === null} onClick={() => page.nextOffset !== null && setCursors([...cursors, page.nextOffset])}>Next page</button>
      </div>}
    </div>
  </section>;
}
