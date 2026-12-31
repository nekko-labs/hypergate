import { describe, expect, it } from 'vitest';
import { LoginConfirmations, LoginRequestStore, existingLogin, loginService } from './login-requests.ts';

describe('existingLogin', () => {
  it('distinguishes a local grant from verified GitHub access', () => {
    const result = existingLogin('github', 'editor', 'work');
    expect(result).toMatchObject({ filed: false, allowed: true, credentialId: 'work', shown: 'none' });
    expect(result.message).toContain('No sign-in request filed');
    expect(result.message).toContain('repository access is not verified');
    expect(result.message).toContain('hypergate run --agent editor --with work -- gh');
  });

  it('keeps npm advice specific to package access', () => {
    const { message } = existingLogin('npm', 'editor', 'publish');
    expect(message).toContain('npm package permissions are not verified');
    expect(message).toContain('--with publish -- npm');
    expect(message).not.toContain('GitHub');
  });
});

describe('LoginRequestStore', () => {
  it('files one request per agent and service, counting retries and keeping the first ask', () => {
    let now = 1_000;
    const store = new LoginRequestStore(() => now);
    const a = store.file({ service: 'npm', agentId: 'nekko', agentName: 'Nekko Agent', reason: 'publish 5 packages' });
    expect(a.fresh).toBe(true);
    now += 5_000;
    const b = store.file({ service: 'npm', agentId: 'nekko', agentName: 'Nekko Agent' });
    expect(b.fresh).toBe(false);
    expect(b.request).toMatchObject({ id: a.request.id, attempts: 2, reason: 'publish 5 packages', askedAt: a.request.askedAt, serviceName: 'npm' });
    store.file({ service: 'github', agentId: 'nekko', agentName: 'Nekko Agent' });
    store.file({ service: 'npm', agentId: 'claude', agentName: 'Claude Code' });
    expect(store.list().map((r) => `${r.agentId}/${r.service}`)).toEqual(['nekko/npm', 'nekko/github', 'claude/npm']);
  });

  it('deduplicates and resolves only the requested GitHub account', () => {
    const store = new LoginRequestStore();
    const input = { service: 'github' as const, agentId: 'editor', agentName: 'Editor' };
    const personal = store.file({ ...input, profile: 'personal' }).request;
    store.file({ ...input, profile: 'personal' });
    store.file({ ...input, profile: 'work' });
    store.file(input);
    expect(store.resolveService('github', 'personal')).toMatchObject([
      { id: personal.id, serviceName: 'GitHub (personal)', attempts: 2 },
    ]);
    expect(store.list().map(r => r.profile)).toEqual(['work', undefined]);
  });

  it('resolves every request for a service at once, and forgets old ones', () => {
    let now = 0;
    const store = new LoginRequestStore(() => now);
    store.file({ service: 'npm', agentId: 'a', agentName: 'A' });
    store.file({ service: 'npm', agentId: 'b', agentName: 'B' });
    const gh = store.file({ service: 'github', agentId: 'a', agentName: 'A' }).request;
    expect(store.resolveService('npm').map((r) => r.agentId)).toEqual(['a', 'b']);
    expect(store.list().map((r) => r.id)).toEqual([gh.id]);
    now += 61 * 60_000;
    expect(store.list()).toEqual([]);
  });

  it('knows which services it can sign in to', () => {
    expect(loginService('npm')).toBe('npm');
    expect(loginService(' GitHub ')).toBe('github');
    expect(loginService('gh')).toBe('github');
    expect(loginService('fly')).toBeUndefined();
    expect(loginService(undefined)).toBeUndefined();
  });
});

it('opens one OS confirmation per service, then allows retry after denial or failure', async () => {
  const gate = new LoginConfirmations();
  let release!: (ok: boolean) => void;
  const first = gate.run('npm', () => new Promise<boolean>(resolve => { release = resolve; }));
  expect(await gate.run('npm', async () => { throw Error('duplicate'); })).toBeUndefined();
  expect(await gate.run('github', async () => true)).toBe(true);
  release(false);
  expect(await first).toBe(false);
  await expect(gate.run('npm', async () => { throw Error('failure'); })).rejects.toThrow('failure');
  expect(await gate.run('npm', async () => true)).toBe(true);
});
