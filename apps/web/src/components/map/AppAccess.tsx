import { useState, type ReactNode } from 'react';
import { APP_RULE_KINDS, APP_RULES, ruleOf, type AppRules, type AppRule, type AgentClientInfo, type CredentialInfo,
  type MapApp, type ServerStatus, type SetAppRuleRequest, type UsageEvent } from '@hypergate/shared';
import { api } from '../../api';
import { useToast } from '../../toast';
import { AgentMark } from '../agents/AgentMark';
import { AppMark } from './AppMark';
import { AccessGate, Icon } from './AccessArt';
import { AgentDetails } from './AgentDetails';
import { SignedOut } from './SignedOut';
import './app-access.css';

export interface AccessProps {
  app: MapApp;
  servers: ServerStatus[];
  keys: CredentialInfo[];
  agents: AgentClientInfo[];
  rules?: AppRules;
  recent?: UsageEvent[];
  token?: string;
  saving: boolean;
  decide: (request: SetAppRuleRequest) => Promise<void>;
  onChange: () => void;
  onBack: () => void;
  onFix: () => void;
  onOpenTools: () => void;
  onAgents: () => void;
  onSignIn: (server: ServerStatus) => void;
  initialServer?: string;
  /** Land on the shared rules rather than the first agent. */
  initialRules?: boolean;
  renderServer: (s: ServerStatus) => ReactNode;
  renderKeys: () => ReactNode;
}

const action = { read: 'Read', change: 'Change', delete: 'Delete' };
const description = { read: 'View data without changing it', change: 'Create, edit or run unlabelled actions', delete: 'Run actions marked as destructive' };
const label = { allow: 'Allow', ask: 'Ask', off: 'Off' };
const keyOptions = ['Off', 'Ask each time', 'On'];
const granted = (a: AgentClientInfo, id: string) => a.servers === '*' || a.servers.includes(id);
const keyLevel = (a: AgentClientInfo, id: string) => a.kind === 'remote' || !(a.credentials === '*' || a.credentials?.includes(id))
  ? 0 : a.askCredentials?.includes(id) ? 1 : 2;

function host(server: ServerStatus) {
  if (server.runtime !== 'remote') return server.name;
  try { return new URL(server.url ?? '').hostname || server.name; } catch { return server.name; }
}

/** Every way in, named by type. Opening one shows the existing server and vault controls. */
export function Methods({ p, calm = false }: { p: AccessProps; calm?: boolean }) {
  const { app, servers, keys } = p;
  const [open, setOpen] = useState(p.initialServer && !calm ? 'mcp:' + p.initialServer : '');
  const selected = servers.find(s => open === 'mcp:' + s.id);
  const toggle = (id: string) => setOpen(open === id ? '' : id);
  return <>
    <div className="aa-methods">
      {servers.map(s => {
        const id = 'mcp:' + s.id;
        const need = app.ways.find(w => w.kind === 'mcp' && w.serverId === s.id);
        const runtime = need?.kind === 'mcp' ? need.need : undefined;
        const signedOut = s.state === 'authorizing';
        return <div className="aa-method" key={id}>
          <button aria-expanded={open === id} onClick={() => toggle(id)}>
            <Icon name="mcp" size={22} /><span><b>MCP server{servers.length > 1 && ` · ${s.name}`}</b>
            <small>{host(s)}{runtime && ` · ${runtime.name}`}</small></span>
            {(calm || !signedOut) && !runtime?.missing && <span className="aa-state" data-status={s.state === 'ready' ? 'ok' : s.state === 'errored' || signedOut ? 'warn' : 'off'}>
              {signedOut ? s.auth === 'token' ? 'Needs a key' : 'Signed out' : s.state[0].toUpperCase() + s.state.slice(1)}</span>}
            <Icon name={open === id ? 'down' : 'right'} /></button>
          {runtime?.missing ? <button className="btn btn-primary sm" onClick={p.onFix}>Get {runtime.name}</button>
            : signedOut && !calm && <button className="btn btn-primary sm" onClick={() => p.onSignIn(s)}>{s.auth === 'token' ? 'Enter token' : 'Sign in'}</button>}
        </div>;
      })}
      {app.ways.map(w => w.kind === 'command' && <div className="aa-method" key={w.cliId}>
        <button onClick={p.onOpenTools}><Icon name="cli" size={22} /><span><b>CLI · {w.command}</b><small>{w.version || 'On this computer'}</small></span>
          <span className="aa-state" data-status={w.updateAvailable ? 'warn' : 'ok'}>{w.updateAvailable ? 'Update' : 'Installed'}</span><Icon name="right" /></button>
      </div>)}
      {keys.length > 0 && <div className="aa-method"><button aria-expanded={open === 'keys'} onClick={() => toggle('keys')}>
        <Icon name="key" size={22} /><span><b>{keys.every(c => c.signin) ? 'Sign-in' : 'API key'}{keys.length > 1 ? `s · ${keys.length}` : ''}</b>
          <small>{keys.map(c => c.name).join(', ')}</small></span><Icon name={open === 'keys' ? 'down' : 'right'} /></button></div>}
    </div>
    {selected && <div className="panel aa-setup"><div className="list">{p.renderServer(selected)}</div></div>}
    {open === 'keys' && <div className="aa-setup">{p.renderKeys()}</div>}
  </>;
}

function Banner(p: AccessProps) {
  const { app } = p;
  return <>
    <button type="button" className="aa-link" onClick={p.onBack}><Icon name="back" />All apps</button>
    <div className="aa-banner">
      <div className="aa-brand"><AppMark id={app.id} name={app.name} size={64} />
        <div><h1>{app.name}</h1><span className="aa-state" data-status={app.problem ? 'warn' : app.off ? 'off' : 'ok'}>
          {app.status}{app.account && app.account !== app.status ? ` · ${app.account}` : ''}</span></div>
      </div>
      <AccessGate />
      <Methods p={p} />
    </div>
  </>;
}

/** Signed out is one job. The full page is one press away, and is back once it is done. */
export function AppPage(p: AccessProps) {
  const [open, setOpen] = useState<'agents' | 'rules' | undefined>(p.initialRules ? 'rules' : undefined);
  const need = p.servers.find(s => s.state === 'authorizing');
  if (need && !open && p.app.problem === 'sign-in') return <SignedOut p={p} server={need} onOpen={setOpen} />;
  return <AppDetails {...p} initialRules={open === 'rules'} />;
}

function Rules({ p, agent }: { p: AccessProps; agent?: AgentClientInfo }) {
  const { rules, app, token, saving } = p;
  if (!rules) return <p className="aa-note">{token ? 'Waiting for MCP rules…' : 'MCP rules require manager access.'}</p>;
  const limits = agent && rules.agents?.[agent.id];
  return <>
    {APP_RULE_KINDS.map(kind => {
      const parent = ruleOf(rules, kind);
      const readOnly = agent?.tools?.readOnly && kind !== 'read';
      const value = readOnly ? 'off' : ruleOf(rules, kind, agent?.id);
      const limit = limits?.[kind];
      const locked = readOnly || (parent === 'off' && !limit);
      const set = (rule: AppRule | 'inherit') => void p.decide({ appId: app.id, agentId: agent?.id, kind, rule });
      return <div className="aa-line" key={kind}><div className="aa-action"><Icon name={kind} size={19} />
        <div><b>{action[kind]}</b><small>{!agent ? description[kind] : readOnly ? 'Agent is read-only' : limit ? `Agent limit: ${label[limit]} · Shared: ${label[parent]}`
          : locked ? 'Off for every agent' : description[kind]}</small></div></div>
        {agent ? <label className={'aa-choice aa-' + value}>
          <Icon name={value === 'allow' ? 'ok' : value} size={15} />{label[value]}<Icon name={locked ? 'lock' : 'down'} size={14} />
          <select disabled={locked || saving || !token} aria-label={`${action[kind]} for ${agent.name}: ${label[value]}`}
            value={limit ?? 'inherit'} onChange={e => set(e.target.value as AppRule | 'inherit')}>
            <option value="inherit">Use shared rule ({label[parent]})</option>
            {APP_RULES.filter(r => r !== 'allow').map(r => <option key={r} value={r} disabled={APP_RULES.indexOf(r) >= APP_RULES.indexOf(parent)}>{label[r]}</option>)}
          </select></label> : <div className="seg" role="group" aria-label={action[kind] + ' for every agent'}>
            {APP_RULES.map(r => <button key={r} className={parent === r ? 'active aa-' + r : ''} aria-pressed={parent === r}
              disabled={saving || !token} onClick={() => set(r)}>{label[r]}</button>)}
          </div>}
      </div>;
    })}
    {!agent && <p className="aa-note"><b>Off</b> hides and blocks the action. <b>Ask</b> gives you 50 seconds to approve one call in Requests. <b>Allow</b> keeps each agent’s existing limits.</p>}
  </>;
}

function AppDetails(p: AccessProps) {
  const { app, agents, servers, keys, rules } = p;
  const mcp = servers.length > 0;
  const cli = app.ways.some(w => w.kind === 'command');
  const [id, setId] = useState<string | null>(p.initialRules && mcp ? null : agents[0]?.id ?? null);
  const [focus, setFocus] = useState(!!p.initialRules);
  const [addingKey, setAddingKey] = useState(false);
  const [showKey, setShowKey] = useState(!mcp);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<{ agent: AgentClientInfo; server: ServerStatus }>();
  const toast = useToast();
  const selected = id === null && mcp ? undefined : agents.find(a => a.id === id) ?? agents[0];
  const hasServer = (a: AgentClientInfo) => servers.some(s => granted(a, s.id));
  const hasKey = (a: AgentClientInfo) => keys.some(c => keyLevel(a, c.id));
  const custom = (a: AgentClientInfo) => !!rules?.agents?.[a.id];
  const pick = (next: string | null) => { setId(next); setShowKey(!mcp); setFocus(true); setConfirm(undefined); };
  const update = async (save: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    try { await save(); p.onChange(); }
    catch { toast.show('Could not update access. Check the grant and try again.', 'error'); }
    finally { setBusy(false); }
  };
  const toggle = (a: AgentClientInfo, s: ServerStatus) => {
    if (a.servers === '*') { setConfirm({ agent: a, server: s }); return; }
    void update(() => api.setAgentServer(a.id, s.id, !granted(a, s.id)));
  };
  const grant = (a: AgentClientInfo, s: ServerStatus) => <button role="switch" className="aa-switch" aria-label={`${a.name} MCP access to ${s.name}`}
    aria-checked={granted(a, s.id)} disabled={busy} onClick={() => toggle(a, s)} />;
  const keyAccess = (a: AgentClientInfo) => a.kind === 'remote' ? <p className="aa-note">Remote agents cannot receive local credentials.</p> : <>
    {keys.map(c => <div className="aa-line" key={c.id}><div><b>{c.name}</b><small>{c.envVar || 'Sign-in'}</small></div>
      <div className="seg" role="group" aria-label={`${a.name} access to ${c.name}`}>
        {keyOptions.map((text, i) => <button key={text} className={keyLevel(a, c.id) === i ? 'active' : ''} aria-pressed={keyLevel(a, c.id) === i}
          disabled={busy || !p.token} onClick={() => void update(() => api.setAgentCredential(a.id, c.id, i !== 0, p.token!, i === 1))}>{text}</button>)}
      </div></div>)}
    <p className="aa-note">{keys.length ? 'Ask each time requires device confirmation for the key handoff, not later uses. MCP rules do not apply to commands.' : 'This command has no key managed by Hypergate.'}</p>
  </>;
  const permissions = (a: AgentClientInfo) => <>
    {mcp && (cli || keys.length > 0) && <div className="aa-scope">
      <button aria-pressed={!showKey} onClick={() => setShowKey(false)}>MCP server</button>
      <button aria-pressed={showKey} onClick={() => setShowKey(true)}>{cli ? 'CLI access' : 'Key access'}</button></div>}
    {!mcp || (showKey && (cli || keys.length > 0)) ? keyAccess(a) : <>
      {(servers.length > 1 || keys.length > 0 || cli) && servers.map(s => <div className="aa-line" key={s.id}><b>{s.name} · {host(s)}</b>{grant(a, s)}</div>)}
      {hasServer(a) ? <>
        {a.tools && (a.tools.readOnly || !!a.tools.blocked?.length) && <p className="aa-note">{a.tools.readOnly ? 'Read-only access. ' : ''}Individual tool restrictions still apply. <button className="aa-link" onClick={p.onAgents}>Manage tools</button></p>}
        <Rules p={p} agent={a} />
        <div className="aa-foot"><span><Icon name="shield" />{custom(a) ? 'Custom limits apply' : 'Uses rules for every agent'}</span>
          <button className="aa-link" onClick={() => pick(null)}>View rules <Icon name="right" /></button></div>
      </> : <div className="aa-empty"><h3>MCP access is off</h3><p>{app.name} tools are hidden from {a.name}. Its MCP calls are refused.</p>
        {servers.length === 1 && <button className="btn btn-primary" disabled={busy} onClick={() => toggle(a, servers[0])}>Enable MCP access</button>}</div>}
    </>}
  </>;
  return <div className={'app-access' + (focus ? ' inspecting' : '')}>
    <Banner {...p} />
    {confirm && <div className="aa-confirm" role="alert">
      <b>Turn off {confirm.server.name} for {confirm.agent.name}?</b>
      <p>This agent currently uses all servers. It will keep its other current servers but won’t automatically get new ones.</p>
      <button className="btn sm" onClick={() => setConfirm(undefined)}>Cancel</button>{' '}
      <button className="btn sm btn-danger" onClick={() => {
        setConfirm(undefined);
        void update(() => api.setAgentServer(confirm.agent.id, confirm.server.id, false));
      }}>Turn off</button></div>}
    <div className="aa-workspace">
      <section className="aa-roster"><div className="aa-heading"><h2>Agents</h2><small>{agents.filter(a => hasServer(a) || hasKey(a)).length} of {agents.length} configured</small></div>
        {mcp && <button className="aa-parent" aria-pressed={!selected} onClick={() => pick(null)}>
          <span className="aa-shield"><Icon name="shield" size={22} /></span><span><b>Rules for every agent</b>
          <small>{rules ? APP_RULE_KINDS.map(k => <span key={k}>{action[k]} <strong className={'aa-' + ruleOf(rules, k)}>{label[ruleOf(rules, k)]}</strong></span>) : 'MCP permissions'}</small></span>
          <Icon name="right" /></button>}
        <div className={mcp ? 'aa-tree' : ''}>
          {agents.map(a => <div key={a.id} className={'aa-member' + (a === selected ? ' chosen' : '')}>
            <button aria-pressed={a === selected} onClick={() => pick(a.id)}><AgentMark id={a.target} name={a.name} />
              <span><b>{a.name}</b><small>{mcp && !keys.length && !cli ? !hasServer(a) ? 'Access off' : app.problem === 'sign-in' ? 'Waiting for sign-in'
                : custom(a) ? 'Custom limits' : 'Uses shared rules'
                : `${mcp ? `MCP ${hasServer(a) ? 'on' : 'off'} · ` : ''}${cli ? 'CLI key' : 'Key'} ${hasKey(a) ? 'granted' : 'off'}`}</small></span>
            </button>
            {servers.length === 1 && !keys.length && !cli ? grant(a, servers[0]) : <Icon name="right" />}
          </div>)}
        </div>
        {!agents.length && <button className="btn" onClick={p.onAgents}>Add an agent</button>}
        {mcp && (cli || !!keys.length) && <p className="aa-note">Shared rules apply to MCP only. Key access is separate.</p>}
      </section>
      {(selected || mcp) && <section className="aa-detail">
        <button className="aa-link aa-back" onClick={() => setFocus(false)}><Icon name="back" /> Agents</button>
        {selected ? <AgentDetails key={selected.id} agent={selected} app={app} recent={p.recent}
          unattended={keys.filter(c => keyLevel(selected, c.id) === 2).length} onReviewKeys={() => setShowKey(true)}>
          {permissions(selected)}
        </AgentDetails> : <><div className="aa-who"><span className="aa-shield"><Icon name="shield" size={23} /></span>
          <div><h3>Rules for every agent</h3><small>{app.name} · MCP server</small></div></div>
          <p>Applies to all current and future agents with MCP access. Individual agents can have stricter limits.</p>
          <Rules p={p} /></>}
      </section>}
    </div>
    {!keys.length && <details className="aa-add" onToggle={e => setAddingKey(e.currentTarget.open)}>
      <summary>Manage keys</summary>{addingKey && p.renderKeys()}
    </details>}
  </div>;
}
