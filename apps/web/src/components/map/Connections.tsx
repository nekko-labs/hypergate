import { useEffect, useState, type ReactNode } from 'react';
import type { AgentClientInfo, CredentialInfo, MapApp, ServerStatus } from '@hypergate/shared';
import { api } from '../../api';
import { trackManagerFeature } from '../../manager-analytics';
import { useToast } from '../../toast';
import { nameList } from '../connect/ConnectStage';
import { Dialog } from '../Dialog';
import { LogConsole } from '../LogConsole';
import { ToolList } from '../ToolList';
import { Icon } from './AccessArt';
import type { AccessProps } from './AppAccess';

export function host(server: ServerStatus) {
  if (server.runtime !== 'remote') return server.name;
  try { return new URL(server.url ?? '').hostname || server.name; } catch { return server.name; }
}

const mayUse = (a: AgentClientInfo, servers: ServerStatus[], keys: CredentialInfo[]) =>
  servers.some(s => a.servers === '*' || a.servers.includes(s.id))
  || keys.some(c => a.credentials === '*' || a.credentials?.includes(c.id));

/** A line that opens something wide: the tool list, the log, a key's settings. */
function More({ label, count, onOpen }: { label: string; count?: ReactNode; onOpen: () => void }) {
  return <button className="aa-more" onClick={onOpen}><b>{label}</b>{count !== undefined && <small>{count}</small>}<Icon name="right" size={15} /></button>;
}

function Log({ s, onClose }: { s: ServerStatus; onClose: () => void }) {
  const [lines, setLines] = useState<string[]>();
  useEffect(() => {
    let live = true;
    const pull = () => void api.logs(s.id).then(r => { if (live) setLines(r.logs); }).catch(() => {});
    pull();
    const t = setInterval(pull, 3000);
    return () => { live = false; clearInterval(t); };
  }, [s.id]);
  return <Dialog title={`${s.name} log`} width={860} onClose={onClose}>
    {lines ? <LogConsole lines={lines} /> : <p className="small muted" role="status">Reading the log…</p>}
  </Dialog>;
}

/** What an MCP connection holds that its row does not already say. */
function ServerDetails({ s, p, onRemove }: { s: ServerStatus; p: AccessProps; onRemove: () => void }) {
  const [show, setShow] = useState<'tools' | 'log'>();
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const remote = s.runtime === 'remote';
  const signedOut = s.state === 'authorizing';
  const on = s.state !== 'stopped';
  const act = async (action: 'start' | 'stop' | 'restart') => {
    setBusy(true);
    try {
      const { state } = await api.action(s.id, action);
      if (action === 'stop' ? state === 'stopped' : state === 'ready')
        trackManagerFeature(action === 'stop' ? 'server_stopped' : action === 'start' ? 'server_started' : 'server_restarted');
    } catch { toast.show(`Could not ${action} ${s.name}`, 'error'); }
    setBusy(false);
    p.onChange();
  };
  const waiting = busy || s.state === 'starting';
  return <>
    {s.error && !signedOut && <p className="aa-error" role="alert">{s.error}</p>}
    {!signedOut && <div className="aa-line"><div><b>Use this connection</b>
      <small>{on ? `Off hides its tools from every agent${s.signedIn ? '. You stay signed in' : ''}` : 'Its tools are hidden from every agent'}</small></div>
      <button role="switch" className="aa-switch" aria-label={`Use the ${s.name} MCP server`} aria-checked={on} disabled={waiting}
        onClick={() => void act(on ? 'stop' : 'start')} /></div>}
    {/* With one connection, the top of the page already says whose account it is. */}
    {s.signedIn && p.servers.length > 1 && <div className="aa-line"><div><b>Signed in</b><small>{s.account
      ? [s.account.label, s.account.org].filter(Boolean).join(' · ') : 'This provider doesn’t say which account'}</small></div></div>}
    {remote && !signedOut && <div className="aa-setup aa-grants">{p.renderPermissions(s)}</div>}
    {signedOut && s.url && <div className="aa-line"><div><b>Address</b><small>{s.url}</small></div></div>}
    {s.updateAvailable && s.latestVersion && <More label="Update available" count={`v${s.latestVersion}`} onOpen={p.onOpenTools} />}
    {s.tools.length > 0 && <More label="Tools" count={s.tools.length} onOpen={() => setShow('tools')} />}
    {/* A hosted server runs at its provider, so it has a log only once Hypergate wrote to it. */}
    {(!remote || s.lastLog) && <More label="Log" onOpen={() => setShow('log')} />}
    <div className="aa-foot">
      {signedOut ? <span /> : <button className="aa-link" disabled={waiting} onClick={() => void act('restart')}>{s.state === 'errored' ? 'Try again' : 'Restart'}</button>}
      <button className="aa-link aa-remove" onClick={onRemove}>Remove connection</button>
    </div>
    {show === 'tools' && <Dialog title={`${s.name} tools`} width={720} onClose={() => setShow(undefined)}>
      <div className="aa-tools"><ToolList serverId={s.id} tools={s.toolDetails ?? s.tools.map(name => ({ name }))} /></div></Dialog>}
    {show === 'log' && <Log s={s} onClose={() => setShow(undefined)} />}
  </>;
}

function KeyDetails({ c, p, onRemove }: { c: CredentialInfo; p: AccessProps; onRemove: () => void }) {
  const [settings, setSettings] = useState(false);
  return <>
    <div className="aa-line"><div><b>{c.storage === 'keychain' ? 'In this computer’s keychain' : 'In a file only you can read'}</b>
      <small>{c.lastUsedAt ? `Last used ${new Date(c.lastUsedAt).toLocaleString()}` : `Added ${new Date(c.createdAt).toLocaleDateString()}`}</small></div></div>
    <More label="Key settings" onOpen={() => setSettings(true)} />
    <div className="aa-foot">{c.signin ? <span>Ends when you remove its MCP server</span>
      : <><span /><button className="aa-link aa-remove" onClick={onRemove}>Remove key</button></>}</div>
    {settings && <Dialog title={c.name} width={640} onClose={() => setSettings(false)}>{p.renderKey(c)}</Dialog>}
  </>;
}

/**
 * Removing says what goes, what stays and who notices, then does it once.
 * Keys go first: deleting one can be refused at the OS prompt, and a refusal
 * should leave the app as it was.
 */
export function RemoveDialog({ app, servers, keys, whole, agents, token, onClose, onRemoved }: {
  app: MapApp;
  servers: ServerStatus[];
  keys: CredentialInfo[];
  /** The app itself, not one of several connections. */
  whole: boolean;
  agents: AgentClientInfo[];
  token?: string;
  onClose: () => void;
  onRemoved: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const toast = useToast();
  // A sign-in's own row goes with its server.
  const ownKeys = keys.filter(c => !c.signin);
  const names = nameList(agents.filter(a => mayUse(a, servers, keys)).map(a => a.name));
  const signedIn = servers.some(s => s.signedIn || s.signedInBefore);
  const what = whole ? app.name : servers[0] ? `the ${servers[0].name} MCP server` : ownKeys[0]?.name ?? app.name;
  const remove = async () => {
    setBusy(true);
    setError('');
    let removed = 0;
    try {
      for (const c of ownKeys) { await api.deleteCredential(c.id, token!); removed += 1; }
      for (const s of servers) { await api.remove(s.id); removed += 1; }
      toast.show(`Removed ${what}`, 'success');
      onRemoved();
    } catch {
      setError(removed ? 'Some of it could not be removed. What is left is still listed here.' : 'Nothing was removed. Try again.');
      setBusy(false);
      if (removed) onRemoved();
    }
  };
  return <Dialog title={`Remove ${what}?`} width={480} onClose={busy ? () => {} : onClose}>
    <ul className="aa-going">
      {servers.map(s => <li key={s.id}><Icon name="mcp" size={19} /><div><b>{whole ? `MCP server · ${host(s)}` : host(s)}</b>
        <small>{s.signedIn || s.signedInBefore ? 'Removed, and its sign-in is deleted from this computer' : 'Stopped and removed'}</small></div></li>)}
      {ownKeys.map(c => {
        const others = c.usedBy.servers.filter(id => !servers.some(s => s.id === id));
        return <li key={c.id}><Icon name="key" size={19} /><div><b>{c.name}</b>
          <small>Deleted from Hypergate{others.length > 0 && `. ${nameList(others)} also ${others.length > 1 ? 'use' : 'uses'} it and will stop working`}</small></div></li>;
      })}
      {whole && app.ways.map(w => w.kind === 'command' && <li key={w.cliId}><Icon name="cli" size={19} /><div><b>CLI · {w.command}</b><small>Stays installed</small></div></li>)}
    </ul>
    <p className="aa-after">{names ? `${names} can’t use ${whole ? 'it' : 'this connection'} after this.` : 'No agent is using it.'}
      {signedIn && ` To end the access at ${app.name} too, remove Hypergate in your ${app.name} settings.`}</p>
    {error && <p className="aa-error" role="alert">{error}</p>}
    <div className="login-actions"><button className="btn" disabled={busy} onClick={onClose}>Cancel</button>
      <button className="btn btn-danger" disabled={busy || (ownKeys.length > 0 && !token)} onClick={() => void remove()}>{busy ? 'Removing…' : 'Remove'}</button></div>
  </Dialog>;
}

/** The top of every app page: the way back, and the way to be rid of it. */
export function AppTop({ p }: { p: AccessProps }) {
  const [removing, setRemoving] = useState(false);
  return <div className="aa-top">
    <button type="button" className="aa-link" onClick={p.onBack}><Icon name="back" />All apps</button>
    <button type="button" className="aa-link aa-remove" onClick={() => setRemoving(true)}><Icon name="delete" size={15} />Remove app</button>
    {removing && <RemoveDialog app={p.app} servers={p.servers} keys={p.keys} whole agents={p.agents} token={p.token}
      onClose={() => setRemoving(false)} onRemoved={p.onRemoved} />}
  </div>;
}

/** Every way in, named by type. Each opens in place, onto only what its row does not say. */
export function Connections({ p, calm = false }: { p: AccessProps; calm?: boolean }) {
  const { app, servers, keys } = p;
  const [open, setOpen] = useState(p.initialServer && !calm ? 'mcp:' + p.initialServer : '');
  const [removing, setRemoving] = useState<{ servers: ServerStatus[]; keys: CredentialInfo[] }>();
  const row = (id: string, head: ReactNode, details: ReactNode, action?: ReactNode) => <div className="aa-conn" key={id}>
    <div className="aa-method"><button aria-expanded={open === id} onClick={() => setOpen(open === id ? '' : id)}>{head}<Icon name="down" /></button>{action}</div>
    {open === id && <div className="agent-detail-reveal"><div className="agent-detail-clip"><div className="aa-open">{details}</div></div></div>}
  </div>;
  return <div className="aa-methods">
    {servers.map(s => {
      const way = app.ways.find(w => w.kind === 'mcp' && w.serverId === s.id);
      const runtime = way?.kind === 'mcp' ? way.need : undefined;
      const signedOut = s.state === 'authorizing';
      return row('mcp:' + s.id, <><Icon name="mcp" size={22} /><span><b>MCP server{servers.length > 1 && ` · ${s.name}`}</b>
        <small title={s.url}>{host(s)}{runtime && ` · ${runtime.name}`}</small></span>
        {(calm || !signedOut) && !runtime?.missing && <span className="aa-state" data-status={s.state === 'ready' ? 'ok' : s.state === 'errored' || signedOut ? 'warn' : 'off'}>
          {signedOut ? s.auth === 'token' ? 'Needs a key' : 'Signed out' : s.state[0].toUpperCase() + s.state.slice(1)}</span>}</>,
      <ServerDetails s={s} p={p} onRemove={() => setRemoving({ servers: [s], keys: [] })} />,
      runtime?.missing ? <button className="btn btn-primary sm" onClick={p.onFix}>Get {runtime.name}</button>
        : signedOut && !calm && <button className="btn btn-primary sm" onClick={() => p.onSignIn(s)}>{s.auth === 'token' ? 'Enter token' : 'Sign in'}</button>);
    })}
    {app.ways.map(w => w.kind === 'command' && <div className="aa-conn" key={w.cliId}><div className="aa-method">
      <button onClick={p.onOpenTools}><Icon name="cli" size={22} /><span><b>CLI · {w.command}</b><small>{w.version || 'On this computer'}</small></span>
        <span className="aa-state" data-status={w.updateAvailable ? 'warn' : 'ok'}>{w.updateAvailable ? 'Update' : 'Installed'}</span><Icon name="right" /></button>
    </div></div>)}
    {keys.map(c => row('key:' + c.id, <><Icon name="key" size={22} /><span><b>{c.signin ? 'Sign-in' : 'API key'}{keys.length > 1 && ` · ${c.name}`}</b>
      <small>{keys.length > 1 ? c.envVar || c.hint || c.profile : c.name}</small></span></>,
    <KeyDetails c={c} p={p} onRemove={() => setRemoving({ servers: [], keys: [c] })} />))}
    {removing && <RemoveDialog {...removing} app={app} whole={false} agents={p.agents} token={p.token}
      onClose={() => setRemoving(undefined)} onRemoved={() => { setRemoving(undefined); setOpen(''); p.onRemoved(); }} />}
  </div>;
}
