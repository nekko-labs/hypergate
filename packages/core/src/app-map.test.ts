import { describe, expect, it } from 'vitest';
import { buildAppMap, rankAddResults, waysText } from '@hypergate/shared';
import type { AgentClientInfo, AppMapInput, CliStatus, CredentialInfo, ServerStatus } from '@hypergate/shared';
import { programOf } from './supervisor.js';

const server = (id: string, o: Partial<ServerStatus> = {}): ServerStatus =>
  ({ id, name: id, runtime: 'process', state: 'ready', tools: [], restarts: 0, ...o });
const remote = (id: string, o: Partial<ServerStatus> = {}): ServerStatus =>
  server(id, { runtime: 'remote', auth: 'oauth', signedIn: true, ...o });
const cli = (id: string, o: Partial<CliStatus> = {}): CliStatus =>
  ({ id, name: id, command: id, description: '', category: 'other', found: true, ...o });
const agent = (id: string, o: Partial<AgentClientInfo> = {}): AgentClientInfo =>
  ({ id, name: id, token: 't', servers: '*', createdAt: '', url: '', connectCommand: '', clientSnippet: {}, ...o });
const cred = (id: string, o: Partial<CredentialInfo> = {}): CredentialInfo =>
  ({ id, name: id, kind: 'api-key', createdAt: '', storage: 'keychain', usedBy: { servers: [], agents: [] }, defaultPrograms: [], ...o }) as CredentialInfo;
const map = (o: Partial<AppMapInput>) => buildAppMap({ servers: [], agents: [], credentials: [], clis: [], ...o });

describe('the account rule', () => {
  it('makes a signed-in server an app and an accountless one a tool', () => {
    const m = map({ servers: [remote('linear'), server('playwright', { program: 'npx' }), remote('cloudflare-docs', { auth: undefined, signedIn: false })] });
    expect(m.apps.map((a) => a.id)).toEqual(['linear']);
    expect(m.tools.map((t) => t.id)).toEqual(['server:playwright', 'server:cloudflare-docs']);
  });
  it('makes a local server an app once a stored key feeds it', () => {
    const s = server('mine');
    expect(map({ servers: [s] }).apps).toEqual([]);
    const m = map({ servers: [s], credentials: [cred('k', { usedBy: { servers: ['mine'], agents: [] } })] });
    expect(m.apps).toMatchObject([{ id: 'server:mine', status: 'Key saved', group: 'other' }]);
  });
  it('never lists an app just because its command is installed', () => {
    const m = map({ clis: [cli('gh')] });
    expect(m.apps).toEqual([]);
    expect(m.tools).toMatchObject([{ id: 'cli:gh', appId: 'github' }]);
  });
  it('recognises a hand-added server by who hosts it, and not by a lookalike host', () => {
    const at = (url: string) => map({ servers: [remote('x', { url })] }).apps[0].id;
    expect(at('https://mcp.linear.app/mcp')).toBe('linear');
    expect(at('https://notlinear.app/mcp')).toBe('server:x');
    expect(at('https://linear.app.evil.test/mcp')).toBe('server:x');
  });
});

describe('ways in', () => {
  it('joins the server, the command and the key into one app', () => {
    const m = map({ servers: [remote('github')], clis: [cli('gh')], credentials: [cred('gh-pat', { service: 'github' })] });
    expect(m.apps).toHaveLength(1);
    expect(waysText(m.apps[0])).toBe('MCP and gh');
    expect(m.apps[0].credentialIds).toEqual(['gh-pat']);
  });
  it('shows a key as the way in when nothing else would use it', () => {
    expect(waysText(map({ credentials: [cred('o', { service: 'openai', envVar: 'OPENAI_API_KEY' })] }).apps[0])).toBe('Key');
  });
  it('keeps two keys for one account in one app', () => {
    const m = map({ credentials: [cred('a', { service: 'github' }), cred('b', { service: 'github' })] });
    expect(m.apps).toHaveLength(1);
  });
});

describe('what an app needs', () => {
  const aws = (o: Partial<ServerStatus>) => server('aws', { program: 'uvx', ...o });
  it('reports a missing program as the app being stuck', () => {
    const m = map({ servers: [aws({ state: 'errored' })], clis: [cli('uv', { found: false })] });
    expect(m.apps[0]).toMatchObject({ problem: 'missing-tool', status: 'Needs uv' });
    expect(m.tools[0]).toMatchObject({ id: 'cli:uv', problem: 'Missing', neededByApps: ['aws'] });
  });
  it('believes a running server over a failed detection', () => {
    const m = map({ servers: [aws({ state: 'ready' })], clis: [cli('uv', { found: false })] });
    expect(m.apps[0].problem).toBeUndefined();
    expect(m.tools).toEqual([]);
  });
  it('calls nothing missing before detection answers', () => {
    expect(map({ servers: [aws({ state: 'errored' })], clis: null }).apps[0].status).toBe('Not working');
  });
  it('leaves launchers out, because they come with something else', () => {
    expect(map({ clis: [cli('uv'), cli('uvx'), cli('npx'), cli('node')] }).tools.map((t) => t.ref)).toEqual(['uv', 'node']);
  });
});

describe('agents', () => {
  const servers = [remote('github'), remote('linear')];
  it('reaches only the apps its token allows', () => {
    const m = map({ servers, credentials: [cred('n', { service: 'npm' })], agents: [
      agent('all'), agent('one', { servers: ['linear'] }), agent('keys', { servers: [], credentials: ['n'] }), agent('none', { servers: [] }),
    ] });
    expect(m.agents.map((a) => a.appIds)).toEqual([['github', 'linear'], ['linear'], ['npm'], []]);
  });
  it('is working now only after a recent call that went through', () => {
    const now = Date.parse('2026-12-31T10:00:00Z');
    const ev = (client: string, at: string, blocked?: 'policy') =>
      ({ client, at, serverId: 'github', server: 'github', tool: 't', ok: true, ms: 1, bytesIn: 0, bytesOut: 0, blocked });
    const m = map({ servers, now, agents: [agent('a'), agent('b'), agent('c')], recent: [
      ev('a', '2026-12-31T09:59:30Z'), ev('b', '2026-12-31T09:50:00Z'), ev('c', '2026-12-31T09:59:50Z', 'policy'),
    ] });
    expect(m.agents.map((a) => a.usingApp)).toEqual(['github', undefined, undefined]);
  });
  it('puts people and cloud apps in their own places', () => {
    const m = map({ agents: [agent('a'), agent('p', { kind: 'person' }), agent('r', { kind: 'remote' })] });
    expect(m.places.map((p) => [p.id, p.agentIds])).toEqual([['computer', ['a']], ['cloud', ['r']], ['team', ['p']]]);
  });
});

describe('sign-in state', () => {
  it('asks for a sign-in, a key, or neither', () => {
    const st = (o: Partial<ServerStatus>) => map({ servers: [remote('slack', { signedIn: false, ...o })] }).apps[0].status;
    expect(st({ state: 'authorizing' })).toBe('Sign in again');
    expect(st({ state: 'authorizing', auth: 'token' })).toBe('Add its key');
    expect(st({ state: 'stopped' })).toBe('Off');
  });
});

describe('one Add search', () => {
  const servers = [{ id: 'github', name: 'GitHub' }, { id: 'uvb', name: 'Something' }];
  const clis = [{ id: 'gh', name: 'GitHub CLI', command: 'gh' }, { id: 'uv', name: 'uv', command: 'uv' }];
  it('puts the exact name first whichever list it is in', () => {
    expect(rankAddResults('uv', servers, clis)[0]).toEqual({ kind: 'cli', id: 'uv' });
    expect(rankAddResults('GitHub', servers, clis)[0]).toEqual({ kind: 'server', id: 'github' });
  });
});

describe('programOf', () => {
  it('gives a bare name and never a path', () => {
    expect(programOf({ runtime: 'process', command: 'C:\\Users\\me\\bin\\uvx.EXE' })).toBe('uvx');
    expect(programOf({ runtime: 'process', command: '/opt/x/npx' })).toBe('npx');
    expect(programOf({ runtime: 'docker', command: '' })).toBe('docker');
    expect(programOf({ runtime: 'remote', command: '' })).toBeUndefined();
  });
});
