import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { AppMap, MapAgent, MapApp, MapTool } from '@hypergate/shared';
import { APP_GROUPS, waysText } from '@hypergate/shared';
import { layoutMap, litBy, type Spot } from '../../lib/map-layout';
import { fmtRel } from '../../lib/format';
import { AgentMark, hasAgentMark } from '../agents/AgentMark';
import { AppMark } from './AppMark';

/** The widest the diagram is laid out; a bigger board scales it up. */
const WIDEST = 1400;
const GROUP_LABELS = Object.fromEntries(APP_GROUPS.map((g) => [g.id, g.label]));

/** Something waiting for the person: an app that stopped, or an agent that asked. */
export interface MapNeed {
  key: string;
  title: string;
  detail: string;
  /** What to select on the map; `onOpen` wins when both are set. */
  select?: string;
  onOpen?: () => void;
  mark?: ReactNode;
}

export interface MapActions {
  onAdd: () => void;
  onOpenApp: (appId: string) => void;
  onOpenAgents: () => void;
  onOpenTools: () => void;
  onOpenTeam: () => void;
  /** Put right whatever stops this app: sign in, or go to the missing tool. */
  onFix: (app: MapApp) => void;
}

const fixLabel = (a: MapApp): string =>
  a.problem === 'missing-tool' ? `Get ${a.needs.find((n) => n.missing)?.name}` : a.problem === 'sign-in' ? 'Fix the sign-in' : 'See what went wrong';

export function MapView({ map, needs, updates, loading, rules, ...act }: {
  rules?: Record<string, import('@hypergate/shared').AppRules>;
  map: AppMap;
  needs: MapNeed[];
  updates: number;
  loading: boolean;
} & MapActions) {
  const asks = (id: string) => Object.values(rules?.[id] ?? {}).includes('ask');
  const [sel, setSel] = useState<string | null>(null);
  // Details starts open wherever it does not cover the map.
  const [open, setOpen] = useState(() => !window.matchMedia('(min-width: 720.02px) and (max-width: 1040px)').matches);
  const toggle = useRef<HTMLButtonElement>(null);
  const board = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLElement>(null);
  function dismiss() {
    setOpen(false);
    setSel(null);
  }
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (e.target instanceof Node && !panel.current?.contains(e.target) && !board.current?.contains(e.target)) dismiss();
    };
    document.addEventListener('pointerdown', outside, true);
    return () => document.removeEventListener('pointerdown', outside, true);
  }, [open]);
  const [box, setBox] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = board.current;
    if (!el) return;
    // Stable content bounds exclude navigation and the open drawer, even while sliding.
    const ro = new ResizeObserver(([{ contentRect }]) => {
      setBox({ w: contentRect.width, h: contentRect.height });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Something chosen that has since gone away must not leave the map dimmed.
  const [kind, id] = sel ? [sel.slice(0, sel.indexOf('|')), sel.slice(sel.indexOf('|') + 1)] : [null, null];
  const app = kind === 'app' ? map.apps.find((a) => a.id === id) : undefined;
  const agent = kind === 'agent' ? map.agents.find((a) => a.id === id) : undefined;
  const tool = kind === 'tool' ? map.tools.find((t) => t.id === id) : undefined;
  const place = kind === 'place' ? map.places.find((p) => p.id === id) : undefined;
  const chosen = app || agent || tool || place ? sel : null;

  const lay = useMemo(() => (box.w ? layoutMap(map, Math.min(box.w, WIDEST), GROUP_LABELS) : null), [map, box.w]);
  const lit = useMemo(() => litBy(map, chosen), [map, chosen]);

  // The wide map fits itself to the board and can then be dragged and zoomed.
  // The tall one is as long as it needs to be and scrolls with the page.
  // Past WIDEST it grows to fill a big window instead of stretching its lines.
  const fit = lay && !lay.tall && box.h ? Math.max(0.6, Math.min(1.4, box.w / lay.width, box.h / lay.height)) : 1;
  const [move, setMove] = useState<{ z: number; x: number; y: number } | null>(null);
  const home = { z: fit, x: lay && !lay.tall ? (box.w - lay.width * fit) / 2 : 0, y: lay && !lay.tall ? Math.max(0, (box.h - lay.height * fit) / 2) : 0 };
  const view = move ?? home;
  useEffect(() => { setMove(null); }, [box.w, box.h]);
  const zoom = (f: number, cx = box.w / 2, cy = box.h / 2): void => {
    const z = Math.max(0.5, Math.min(2, view.z * f)), k = z / view.z;
    setMove({ z, x: cx - (cx - view.x) * k, y: cy - (cy - view.y) * k });
  };
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  useEffect(() => {
    const el = board.current;
    if (!el) return;
    // Plain scrolling stays the page's; only a pinch or Ctrl+wheel zooms.
    const onWheel = (e: WheelEvent): void => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      dismiss();
      const r = el.getBoundingClientRect();
      const shift = parseFloat(getComputedStyle(el.querySelector('.map-world') ?? el).translate) || 0;
      const pad = getComputedStyle(el);
      zoomRef.current(e.deltaY < 0 ? 1.1 : 1 / 1.1, e.clientX - r.left - parseFloat(pad.paddingLeft) - shift, e.clientY - r.top - parseFloat(pad.paddingTop));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);
  const drag = useRef<{ x: number; y: number; px: number; py: number; moved: boolean } | null>(null);
  const swallow = useRef(false);

  const choose = (next: string | null): void => {
    setOpen(true);
    setSel((was) => (was === next ? null : next));
    // Scroll vertically only: the drawer starts offscreen during its entrance.
    requestAnimationFrame(() => {
      const details = panel.current;
      const page = details?.closest('.map-view');
      if (!details || !page || !window.matchMedia('(max-width: 720px)').matches) return;
      const rect = details.getBoundingClientRect();
      const viewport = page.getBoundingClientRect();
      page.scrollTop += Math.max(0, Math.min(rect.top - viewport.top, rect.bottom - viewport.bottom));
    });
  };
  const at = (s: Spot): React.CSSProperties => ({ left: s.x, top: s.y, width: s.w, height: s.h });
  const dim = (on: boolean | undefined): string => (lit && !on ? 'is-dim' : '');
  const pick = (key: string): string => (chosen === key ? 'is-picked' : '');
  const agentSub = (a: MapAgent): string => {
    const using = map.apps.find((x) => x.id === a.usingApp)?.name ?? map.tools.find((t) => t.id === a.usingTool)?.label;
    return using ? `Using ${using}` : a.lastUsed ? `Used ${fmtRel(a.lastUsed)}` : 'Not used yet';
  };

  const empty = !loading && map.apps.length === 0;
  const shared = { map, choose: setSel, agentSub };
  return (
    <div className={`map${open ? '' : ' details-closed'}${open && app ? ' shows-app' : ''}`} onKeyDown={(e) => {
      if (e.key !== 'Escape' || !open) return;
      e.stopPropagation();
      if (panel.current?.contains(e.target as Node)) toggle.current?.focus();
      dismiss();
    }}>
      <div
        ref={board}
        className={`map-board ${lay?.tall ? 'is-tall' : ''}`}
        style={lay?.tall ? { height: lay.height } : undefined}
        role="group"
        aria-label="Your agents, Hypergate and your apps"
        onPointerDown={(e) => {
          swallow.current = false;
          if (lay?.tall || e.button !== 0 || (e.target as HTMLElement).closest('.map-zoom')) return;
          drag.current = { x: e.clientX, y: e.clientY, px: view.x, py: view.y, moved: false };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          if (!e.buttons) { drag.current = null; return; }
          if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 5) return;
          if (!d.moved) {
            dismiss();
            e.currentTarget.setPointerCapture(e.pointerId);
            d.moved = true;
          }
          swallow.current = true;
          setMove({ z: view.z, x: d.px + e.clientX - d.x, y: d.py + e.clientY - d.y });
        }}
        onPointerUp={() => { drag.current = null; }}
        onPointerCancel={() => { drag.current = null; }}
        onPointerLeave={() => { drag.current = null; }}
        onClickCapture={(e) => {
          if (swallow.current && e.detail) {
            swallow.current = false;
            e.stopPropagation();
          } else if (!(e.target as Element).closest('button[aria-pressed], .map-toggle')) dismiss();
        }}
      >
        {lay && (
          <div className="map-world" style={{ width: lay.width, height: lay.height, transform: lay.tall ? undefined : `translate(${view.x}px, ${view.y}px) scale(${view.z})` }}>
            {[...lay.places, ...lay.groups].map((b) => {
              const isPlace = lay.places.includes(b as (typeof lay.places)[number]);
              const on = !lit || (isPlace
                ? map.agents.some((a) => a.place === b.id && lit.agents.has(a.id)) || (b.id === 'computer' && lit.tools.size > 0)
                : map.apps.some((a) => a.group === b.id && lit.apps.has(a.id)));
              return <div key={b.id} className={`map-box ${dim(on)}`} style={at(b)} />;
            })}
            <svg className="map-links" width={lay.width} height={lay.height} aria-hidden="true">
              {lay.links.map((l, i) => {
                const on = !!lit && l.agents.some((x) => lit.agents.has(x)) && l.apps.some((x) => lit.apps.has(x));
                return <path key={i} strokeDasharray={l.apps.some(asks) ? "5 5" : undefined} className={`map-link ${lit ? (on ? 'is-on' : 'is-dim') : l.live ? 'is-live' : ''}`} d={l.d} />;
              })}
              {!lit && lay.links.map((l, i) => l.live && (
                <circle key={i} className="map-mote" r="2.6">
                  <animateMotion dur={`${2.2 + (i % 4) * 0.35}s`} begin={`-${(i * 0.7) % 3}s`} repeatCount="indefinite" path={l.d} />
                </circle>
              ))}
            </svg>
            {lay.you && <div className="map-you" style={{ left: lay.you.x, top: lay.you.y }}><PersonGlyph /><span>You</span></div>}
            {lay.places.map((p) => (
              <button key={p.id} type="button" className={`map-place ${pick(`place|${p.id}`)}`} style={{ left: p.x + 8, top: p.y + 6, maxWidth: p.w - 16 }} aria-pressed={chosen === `place|${p.id}`} onClick={() => choose(`place|${p.id}`)}>
                <PlaceGlyph id={p.id} />{p.label}
              </button>
            ))}
            {map.places.filter((p) => !p.agentIds.length).map((p) => {
              const b = lay.places.find((x) => x.id === p.id)!;
              return <button key={p.id} type="button" className="map-none" style={{ left: b.x + 14, top: b.y + 48 }} onClick={act.onOpenAgents}>Connect an agent</button>;
            })}
            {lay.agents.map((s) => {
              const a = map.agents.find((x) => x.id === s.id)!;
              return (
                <button key={a.id} type="button" className={`map-node ${dim(lit?.agents.has(a.id))} ${pick(`agent|${a.id}`)}`} style={at(s)} aria-pressed={chosen === `agent|${a.id}`} onClick={() => choose(`agent|${a.id}`)}>
                  <AgentFace a={a} />
                  <span className="map-tx"><b>{a.name}</b><small className={a.usingApp || a.usingTool ? 'is-live' : ''}>{agentSub(a)}</small></span>
                </button>
              );
            })}
            {lay.pills.map((s) => {
              const t = map.tools.find((x) => x.id === s.id)!;
              return (
                <button key={t.id} type="button" className={`map-pill ${t.problem ? 'is-warn' : ''} ${dim(lit?.tools.has(t.id))} ${pick(`tool|${t.id}`)} ${lit?.tools.has(t.id) ? 'is-lit' : ''}`} style={at(s)} title={t.problem ? `${t.label}: ${t.problem}` : t.name} aria-pressed={chosen === `tool|${t.id}`} onClick={() => choose(`tool|${t.id}`)}>
                  {t.label}
                </button>
              );
            })}
            {lay.more && <button type="button" className="map-pill is-more" style={at(lay.more)} onClick={act.onOpenTools}>+{lay.more.count} more</button>}
            <div className={`map-hub ${lay.tall ? 'is-tall' : ''}`} style={{ left: lay.hub.x, top: lay.hub.y }}>
              <span className="gate-mark gate-ring" style={{ width: lay.hub.size, height: lay.hub.size }} aria-hidden="true" />
              <span className="map-hub-name"><b>Hypergate</b>{!lay.tall && !lay.grouped && <small>Checks every request</small>}</span>
            </div>
            {lay.groups.map((g) => <div key={g.id} className="map-group" style={{ left: g.x + 14, top: g.y + 8 }}>{g.label}</div>)}
            {lay.apps.map((s) => {
              const a = map.apps.find((x) => x.id === s.id)!;
              return (
                <button key={a.id} type="button" className={`map-node ${lay.grouped ? 'is-small' : ''} ${dim(lit?.apps.has(a.id))} ${pick(`app|${a.id}`)}`} style={at(s)} title={`${a.name}: ${a.status}`} aria-pressed={chosen === `app|${a.id}`} onClick={() => choose(`app|${a.id}`)}>
                  <AppMark id={a.id} name={a.name} size={lay.grouped && !lay.tall ? 28 : 34} warn={!!a.problem} off={a.off} />
                  <span className="map-tx"><b>{a.name}</b>{(!lay.grouped || a.problem) && <small className={a.problem ? 'is-warn' : ''}>{a.status}</small>}</span>
                </button>
              );
            })}
            {empty && (
              <div className={`map-empty ${lay.tall ? 'is-tall' : ''}`} style={lay.tall ? { top: lay.hub.y + 60 } : { top: lay.hub.y }}>
                <b>Your apps go here</b>
                <button type="button" className="btn btn-primary" onClick={act.onAdd}>Add your first app</button>
              </div>
            )}
          </div>
        )}
        <div className="map-zoom" role="group" aria-label="Map controls">
          {lay && !lay.tall && <>
            <button type="button" aria-label="Zoom out" onClick={() => zoom(1 / 1.2)}>−</button>
            <button type="button" onClick={() => setMove(null)}>Fit</button>
            <button type="button" aria-label="Zoom in" onClick={() => zoom(1.2)}>+</button>
          </>}
          <button type="button" className="map-toggle" ref={toggle} aria-controls="map-details" aria-expanded={open}
            onClick={() => open ? dismiss() : choose(null)}>Details</button>
        </div>
      </div>

      <aside id="map-details" inert={!open} className="map-panel" ref={panel} aria-label="Details">
        {app ? <AppPanel a={app} {...shared} act={act} />
          : agent ? <AgentPanel a={agent} {...shared} act={act} />
            : tool ? <ToolPanel t={tool} {...shared} act={act} />
              : place ? (
                <>
                  <Head title={place.name} sub={place.id === 'team' ? 'People who reach this Hypergate with their own token' : place.id === 'cloud' ? 'Apps that connect from outside this computer' : 'Where your agents and tools run'} choose={setSel} />
                  <Rows title={place.id === 'team' ? 'People' : 'Agents'}>{map.agents.filter((a) => a.place === place.id).map((a) => <AgentRow key={a.id} a={a} sub={count(a.appIds.length, 'app')} choose={setSel} />)}</Rows>
                  {place.id === 'computer' && <Pills title="Tools" tools={map.tools.filter((t) => !t.appId)} choose={setSel} />}
                  {place.id === 'computer' && <Pills title="App commands" tools={map.tools.filter((t) => t.appId)} choose={setSel} />}
                </>
              ) : (
                <>
                  <h2>Your setup</h2>
                  {map.apps.some(a => asks(a.id)) && <p className="rule-legend">Asks you first</p>}
                  <div className="map-nums">
                    <button type="button" onClick={() => act.onOpenApp('')}><b>{map.apps.length}</b>{map.apps.length === 1 ? 'App' : 'Apps'}</button>
                    <button type="button" onClick={act.onOpenAgents}><b>{map.agents.filter((a) => a.place !== 'team').length}</b>{map.agents.filter((a) => a.place !== 'team').length === 1 ? 'Agent' : 'Agents'}</button>
                    <button type="button" onClick={act.onOpenTools}><b>{map.tools.length}</b>{map.tools.length === 1 ? 'Tool' : 'Tools'}</button>
                    {map.places.some((p) => p.id === 'team') && <button type="button" onClick={act.onOpenTeam}><b>{map.places.find((p) => p.id === 'team')!.agentIds.length}</b>Team</button>}
                  </div>
                  {needs.length > 0 && (
                    <Rows title="Needs you">
                      {needs.slice(0, 5).map((n) => (
                        <button key={n.key} type="button" className="map-row" onClick={() => (n.onOpen ? n.onOpen() : n.select && setSel(n.select))}>
                          {n.mark}<span><b>{n.title}</b><small className="is-warn">{n.detail}</small></span>
                        </button>
                      ))}
                      {needs.length > 5 && <p className="small muted">And {needs.length - 5} more</p>}
                    </Rows>
                  )}
                  {updates > 0 && <Rows title="Updates"><button type="button" className="map-row" onClick={act.onOpenTools}><span><b>{count(updates, 'update')} ready</b><small>See them in Tools</small></span></button></Rows>}
                  {map.agents.some((a) => a.usingApp || a.usingTool) && (
                    <Rows title="Working now">{map.agents.filter((a) => a.usingApp || a.usingTool).slice(0, 4).map((a) => <AgentRow key={a.id} a={a} sub={agentSub(a)} choose={setSel} />)}</Rows>
                  )}
                  {!loading && !needs.length && map.apps.length > 0 && <p className="map-quiet">Everything is connected. Choose an app or an agent to see what it can reach.</p>}
                  <div className="map-acts"><button type="button" className="btn btn-primary" onClick={act.onAdd}>Add an app or a tool</button></div>
                </>
              )}
      </aside>
    </div>
  );
}

/** A person or an agent we have no logo for gets an initial: a plus would read as "add". */
export function AgentFace({ a, small = false }: { a: MapAgent; small?: boolean }) {
  if (a.place !== 'team' && hasAgentMark(a.target, a.name)) return <AgentMark id={a.target} name={a.name} small={small} />;
  return <span className={`ag-mark map-face ${small ? 'small' : ''} ${a.place === 'team' ? 'is-person' : ''}`} aria-hidden="true">{([...a.name.trim()][0] ?? '?').toUpperCase()}</span>;
}

const count = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;

type PanelProps = { map: AppMap; choose: (sel: string | null) => void; act: MapActions };

function Head({ mark, title, sub, warn, choose }: { mark?: ReactNode; title: string; sub: string; warn?: boolean; choose: (sel: string | null) => void }) {
  return (
    <>
      <button type="button" className="map-back" onClick={() => choose(null)}>Back to everything</button>
      <div className="map-who">{mark}<div><h2>{title}</h2><p className={warn ? 'is-warn' : ''}>{sub}</p></div></div>
    </>
  );
}
function Rows({ title, children }: { title: string; children: ReactNode }) {
  return <section><h3>{title}</h3>{children}</section>;
}
function AgentRow({ a, sub, choose }: { a: MapAgent; sub: string; choose: (sel: string) => void }) {
  return <button type="button" className="map-row" onClick={() => choose(`agent|${a.id}`)}><AgentFace a={a} /><span><b>{a.name}</b><small>{sub}</small></span></button>;
}
function AppRow({ a, choose }: { a: MapApp; choose: (sel: string) => void }) {
  return <button type="button" className="map-row" onClick={() => choose(`app|${a.id}`)}><AppMark id={a.id} name={a.name} size={30} warn={!!a.problem} off={a.off} /><span><b>{a.name}</b><small className={a.problem ? 'is-warn' : ''}>{a.problem ? a.status : waysText(a)}</small></span></button>;
}
function Pills({ title, tools, choose }: { title: string; tools: MapTool[]; choose: (sel: string) => void }) {
  if (!tools.length) return null;
  return <Rows title={title}><div className="map-pills">{tools.map((t) => <button key={t.id} type="button" className={`map-pill is-static ${t.problem ? 'is-warn' : ''}`} onClick={() => choose(`tool|${t.id}`)}>{t.label}</button>)}</div></Rows>;
}

function AppPanel({ a, map, choose, agentSub, act }: { a: MapApp; agentSub: (a: MapAgent) => string } & PanelProps) {
  const agents = map.agents.filter((x) => x.appIds.includes(a.id));
  const stopped = a.problem === 'missing-tool' || a.problem === 'sign-in';
  return (
    <>
      <Head mark={<AppMark id={a.id} name={a.name} size={46} warn={!!a.problem} off={a.off} />} title={a.name} sub={a.problem ? a.status : a.account ?? a.status} warn={!!a.problem} choose={choose} />
      <div className="map-acts">
        {a.problem && <button type="button" className="btn btn-primary" onClick={() => act.onFix(a)}>{fixLabel(a)}</button>}
        <button type="button" className="btn" onClick={() => act.onOpenApp(a.id)}>Open {a.name}</button>
      </div>
      <Rows title={a.ways.length > 1 ? 'Ways in' : 'Way in'}>
        {a.ways.map((w) => <div key={wayKey(w)} className="map-row is-plain"><span><b className={w.kind === 'command' ? 'mono' : ''}>{wayTitle(w)}</b><small>{waySub(w, a.name)}</small></span></div>)}
      </Rows>
      {a.needs.length > 0 && <Pills title="Runs with" tools={a.needs.map((n) => map.tools.find((t) => t.ref === n.toolId && t.kind === 'program')).filter((t): t is MapTool => !!t)} choose={choose} />}
      <Rows title="Agents">
        {agents.length ? agents.map((x) => <AgentRow key={x.id} a={x} sub={stopped ? "Can't use it yet" : agentSub(x)} choose={choose} />) : <p className="small muted">No agent may use it yet.</p>}
      </Rows>
    </>
  );
}

function AgentPanel({ a, map, choose, agentSub, act }: { a: MapAgent; agentSub: (a: MapAgent) => string } & PanelProps) {
  const apps = map.apps.filter((x) => a.appIds.includes(x.id));
  return (
    <>
      <Head mark={<AgentFace a={a} />} title={a.name} sub={agentSub(a)} choose={choose} />
      <div className="map-acts"><button type="button" className="btn" onClick={a.place === 'team' ? act.onOpenTeam : act.onOpenAgents}>Change its apps</button></div>
      <Rows title={count(apps.length, 'app')}>{apps.length ? apps.map((x) => <AppRow key={x.id} a={x} choose={choose} />) : <p className="small muted">It has no apps yet.</p>}</Rows>
    </>
  );
}

function ToolPanel({ t, map, choose, act }: { t: MapTool } & PanelProps) {
  const owner = map.apps.find((a) => a.id === t.appId);
  const needed = map.apps.filter((a) => t.neededByApps.includes(a.id));
  const sub = t.problem ?? (t.updateAvailable ? 'An update is ready' : t.version ? `Version ${t.version}` : t.kind === 'server' ? 'MCP server' : 'Installed');
  return (
    <>
      <Head title={t.label} sub={sub} warn={!!t.problem} choose={choose} />
      <p className="map-say">{t.description}</p>
      <div className="map-acts"><button type="button" className={`btn ${t.problem || t.updateAvailable ? 'btn-primary' : ''}`} onClick={act.onOpenTools}>{t.problem === 'Missing' ? `Get ${t.label}` : t.updateAvailable ? 'Update it' : 'Open in Tools'}</button></div>
      {owner && <Rows title="Way into"><AppRow a={owner} choose={choose} /></Rows>}
      {needed.length > 0 && <Rows title="Needed by">{needed.map((a) => <AppRow key={a.id} a={a} choose={choose} />)}</Rows>}
      <Pills title="Also runs" tools={map.tools.filter((x) => t.neededByTools.includes(x.id))} choose={choose} />
      {!t.appId && <p className="map-quiet">It has no account, so there is no sign-in to protect.</p>}
    </>
  );
}

type Way = MapApp['ways'][number];
export const wayKey = (w: Way): string => (w.kind === 'mcp' ? `s:${w.serverId}` : w.kind === 'command' ? `c:${w.cliId}` : `k:${w.credentialId}`);
export const wayTitle = (w: Way): string => (w.kind === 'mcp' ? 'MCP server' : w.kind === 'command' ? `CLI · ${w.command}` : 'API key');
export const waySub = (w: Way, app: string): string =>
  w.kind === 'mcp' ? (w.hosted ? `MCP, hosted by ${app}` : w.need ? `MCP, runs here with ${w.need.name}` : 'MCP, runs on this computer')
    : w.kind === 'command' ? `Command on this computer${w.version ? `, ${w.version}` : ''}`
      : `${w.name}, for commands and scripts`;

function PersonGlyph() {
  return <span className="map-person" aria-hidden="true"><svg viewBox="0 0 24 24" width="26" height="26"><circle cx="12" cy="8.5" r="3.8" /><path d="M4.8 20c.6-4 3.5-6.2 7.2-6.2s6.6 2.2 7.2 6.2" /></svg></span>;
}
function PlaceGlyph({ id }: { id: string }) {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
      {id === 'computer' ? <><rect x="4.5" y="5" width="15" height="10.5" rx="1.8" /><path d="M2.5 18.5h19" /></>
        : id === 'cloud' ? <path d="M7 18.5a4 4 0 0 1-.4-8A5.6 5.6 0 0 1 17.4 9 4.8 4.8 0 0 1 17 18.500Z" />
          : <><circle cx="9" cy="8.500" r="3" /><path d="M3.500 18.500c.4-3.200 2.700-5 5.500-5s5.100 1.800 5.500 5M15.500 6a2.800 2.800 0 0 1 0 5M17.300 13.900c1.800.7 2.900 2.300 3.200 4.600" /></>}
    </svg>
  );
}
