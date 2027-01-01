import { APP_RULE_KINDS, ruleOf, type ServerStatus } from '@hypergate/shared';
import { AgentMark } from '../agents/AgentMark';
import { nameList } from '../connect/ConnectStage';
import { AccessGate, Icon } from './AccessArt';
import { Methods, type AccessProps } from './AppAccess';
import { AppMark } from './AppMark';

const KIND = { read: 'Read', change: 'Change', delete: 'Delete' };
const RULE = { allow: 'Allow', ask: 'Ask', off: 'Off' };

/** An app that needs signing in. Design: nekko-brain hypergate-app-access-design-v3, frame 02. */
export function SignedOut({ p, server, onOpen }: { p: AccessProps; server: ServerStatus; onOpen: (what: 'agents' | 'rules') => void }) {
  const { app, rules } = p;
  const users = p.agents.filter(a => a.servers === '*' || a.servers.includes(server.id));
  const names = nameList(users.map(a => a.name));
  const pasted = server.auth === 'token';
  const again = server.signedInBefore || server.signedIn || !!p.recent?.some(e => e.serverId === server.id);
  // Another way in that still works is worth saying, and makes this less urgent.
  const command = app.ways.find(w => w.kind === 'command');
  const other = p.servers.find(s => s.id !== server.id && s.state === 'ready');
  const works = command?.kind === 'command' ? <>The <b>{command.command}</b> command still works.</> : other ? <>{other.name} still works.</> : null;
  const which = p.servers.length > 1 ? server.name : app.name;
  return <div className="app-access">
    <button type="button" className="aa-link" onClick={p.onBack}><Icon name="back" />All apps</button>
    <div className="aa-topline"><AppMark id={app.id} name={app.name} size={44} /><h2>{app.name}</h2></div>
    <section className={'aa-again' + (works ? ' part' : '')}>
      <AccessGate />
      <div>
        <h1>{pasted ? `${which} needs its key` : `Sign in to ${which}${again ? ' again' : ''}`}</h1>
        <p>{works ? <>{again && !pasted ? 'The MCP server’s sign-in ended. ' : 'The MCP server isn’t connected. '}{works}</>
          : <>{again && !pasted && 'Your sign-in ended. '}{names ? `${names} can’t use ${app.name} until you ${pasted ? 'add it' : 'sign in'}.` : 'No agent has access yet.'}</>}</p>
        <button className="btn btn-primary" onClick={() => p.onSignIn(server)}>{pasted ? 'Enter key' : `Sign in to ${which}`}</button>
        <small>{pasted ? 'Saved in Hypergate’s vault on this computer.' : 'Opens in your browser. Your agents and rules stay as they are.'}</small>
      </div>
    </section>
    <div className="aa-calm">
      <section><h2>Connections</h2><Methods p={p} calm /></section>
      <section><h2>{pasted ? 'After you add it' : 'After you sign in'}</h2>
        <div className="aa-line">
          {users.length > 0 && <span className="aa-faces">{users.slice(0, 3).map(a => <AgentMark key={a.id} id={a.target} name={a.name} />)}</span>}
          <div><b>{names || 'No agents yet'}</b><small>{names ? again ? 'Access comes back on its own' : 'Already allowed to use it' : 'Choose who can use it'}</small></div>
          <button className="aa-link" onClick={() => onOpen('agents')}>Agents <Icon name="right" size={14} /></button>
        </div>
        <div className="aa-line"><span className="aa-shield"><Icon name="shield" /></span>
          <div><b>Rules for every agent</b>{rules && <small className="aa-rules">{APP_RULE_KINDS.map(k => <span key={k}>{KIND[k]} <b className={'aa-' + ruleOf(rules, k)}>{RULE[ruleOf(rules, k)]}</b></span>)}</small>}</div>
          <button className="aa-link" onClick={() => onOpen('rules')}>Rules <Icon name="right" size={14} /></button>
        </div>
      </section>
    </div>
  </div>;
}
