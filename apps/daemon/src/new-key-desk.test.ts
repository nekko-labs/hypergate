import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentClient } from '@hypergate/shared';
import { parseNewKeyAsk, signInFor } from '@hypergate/core';
import { NewKeyDesk } from './new-key-desk.ts';
import { CredentialRequestStore } from './requests.ts';
import { CredentialVault } from './vault.ts';
import type { AuthorizeVerdict } from './shell.ts';

const HOUR = 60 * 60 * 1000;
const SECRET = 'fo1_made_up_value_for_tests';
const noKeychain = { available: () => false, get: () => undefined, set: () => false, delete: () => false };

let dir: string;
let now: number;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'hypergate-desk-'));
  now = Date.UTC(2026, 11, 26, 9);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const setup = (opts: { lockdown?: boolean; names?: boolean; verdict?: AuthorizeVerdict } = {}) => {
  const file = join(dir, 'credential-requests.json');
  const store = new CredentialRequestStore(() => now, file);
  const vault = new CredentialVault(dir, noKeychain);
  const agents = [
    { id: 'claude-1', name: 'Claude Code' },
    { id: 'codex-1', name: 'Codex' },
  ] as AgentClient[];
  const authorize = vi.fn(async (_reason: string): Promise<AuthorizeVerdict> => opts.verdict ?? { authorized: true });
  const recordRefusal = vi.fn();
  const show = vi.fn(async (id: string) => (store.markShown(id), 'window' as const));
  const desk = new NewKeyDesk({
    store,
    vault,
    agents: () => agents,
    saveAgents: vi.fn(),
    lockdown: () => opts.lockdown ?? false,
    namesVisible: () => opts.names ?? true,
    authorize,
    recordRefusal,
    show,
    signInFor: (named) => signInFor(named, [{ id: 'vercel', name: 'Vercel' }]),
    baseUrl: 'http://localhost:7777',
  });
  const ask = (args: Record<string, unknown>, who = agents[0]) => desk.ask(args, who, who.credentials);
  const pending = () => desk.list().newKeys[0];
  return { file, store, vault, agents, authorize, recordRefusal, show, desk, ask, pending };
};

describe('asking for a key', () => {
  it('files a request, opens the form, and stores and grants nothing', async () => {
    const t = setup();
    const out = await t.ask({ service: 'fly', reason: 'Deploy the relay' });
    expect(out).toMatchObject({ filed: true, allowed: false, shown: 'window' });
    expect(out.url).toBe(`http://localhost:7777/#new-key/${t.pending().id}`);
    expect(t.pending()).toMatchObject({ service: 'fly', envVar: 'FLY_API_TOKEN', agentName: 'Claude Code', reason: 'Deploy the relay' });
    expect(t.vault.list()).toEqual([]);
    expect(t.agents[0].credentials).toBeUndefined();
    expect(t.authorize).not.toHaveBeenCalled();
  });

  it('opens the form for a command’s key even when a sign-in brings the service’s tools, and names both', async () => {
    const t = setup();
    const out = await t.ask({ service: 'vercel' });
    expect(out).toMatchObject({ filed: true, shown: 'window' });
    expect(out.signIn).toBeUndefined();
    expect(out.message).toContain('sign in to Vercel');
    expect(t.pending()).toMatchObject({ envVar: 'VERCEL_TOKEN' });
  });

  it('opens the form for a Gemini key, and a sign-in instead of one for Gmail', async () => {
    const t = setup();
    expect(await t.ask({ service: 'gemini' })).toMatchObject({ filed: true });
    const gmail = await t.ask({ envVar: 'GMAIL_APP_PASSWORD', name: 'Gmail app password' });
    expect(gmail).toMatchObject({ filed: false, signIn: { kind: 'browser', target: 'gmail' } });
  });

  it('says so when the agent can already use a match, and files nothing', async () => {
    const t = setup();
    const meta = t.vault.create({ name: 'Fly', value: SECRET, service: 'fly' });
    t.agents[0].credentials = [meta.id];
    const out = await t.ask({ service: 'fly' });
    expect(out).toMatchObject({ filed: false, allowed: true, id: meta.id });
    expect(JSON.stringify(out)).not.toContain(SECRET);
    expect(t.desk.list()).toEqual({ requests: [], newKeys: [] });
  });

  it('turns into an access request when the key is stored but not granted', async () => {
    const t = setup();
    const meta = t.vault.create({ name: 'Fly', value: SECRET, service: 'fly' });
    expect(await t.ask({ service: 'fly', reason: 'Deploy' })).toMatchObject({ filed: true, allowed: false, id: meta.id });
    expect(t.desk.list().newKeys).toEqual([]);
    expect(t.desk.list().requests).toMatchObject([{ credentialId: meta.id, reason: 'Deploy' }]);
    expect(t.show).not.toHaveBeenCalled();
  });

  it('does not name a stored key when agents may not see names', async () => {
    const t = setup({ names: false });
    t.vault.create({ name: 'Personal fly org', value: SECRET, service: 'fly' });
    t.vault.create({ name: 'Second fly org', value: SECRET, service: 'fly' });
    expect(JSON.stringify(await t.ask({ service: 'fly' }))).not.toMatch(/fly-org|fly org/i);
  });

  it('asks which one when several stored keys match, unless a profile says', async () => {
    const t = setup();
    t.vault.create({ name: 'Fly home', value: SECRET, service: 'fly', profile: 'home' });
    t.vault.create({ name: 'Fly work', value: SECRET, service: 'fly', profile: 'work' });
    await expect(t.ask({ service: 'fly' })).rejects.toThrow(/"fly-home" \(profile home\), "fly-work" \(profile work\)/);
    expect(await t.ask({ service: 'fly', profile: 'work' })).toMatchObject({ id: 'fly-work' });
    await t.ask({ service: 'fly', profile: 'third' });
    expect(t.pending()).toMatchObject({ profile: 'third' });
  });

  it('never guesses between GitHub accounts, even with both grants', async () => {
    const t = setup();
    const work = t.vault.create({ name: 'Work', service: 'github', profile: 'work', value: SECRET });
    const home = t.vault.create({ name: 'Home', service: 'github', profile: 'personal', value: SECRET });
    t.agents[0].credentials = [work.id, home.id];
    await expect(t.ask({ service: 'github' })).rejects.toThrow(/Specify a profile/);
    expect(await t.ask({ service: 'gh', profile: 'personal' })).toMatchObject({ allowed: true, id: home.id });
    expect(await t.ask({ service: 'github', profile: 'work' })).toMatchObject({ allowed: true, id: work.id });
    expect((await t.ask({ service: 'github', profile: 'missing' })).message).toContain('profile "missing"');
    expect(t.desk.list()).toEqual({ requests: [], newKeys: [] });
  });

  it('requests approval for the selected profile instead of substituting a shared token', async () => {
    const t = setup({ names: false });
    const shared = t.vault.create({ name: 'Shared', service: 'github', value: SECRET });
    const work = t.vault.create({ name: 'Private org', service: 'github', profile: 'work', value: SECRET });
    t.agents[0].credentials = [shared.id];
    await expect(t.ask({ service: 'github' })).rejects.not.toThrow(/private-org/);
    expect(await t.ask({ service: 'github', profile: 'work' })).toMatchObject({ allowed: false, filed: true });
    expect(t.desk.list().requests[0].credentialId).toBe(work.id);
  });

  it.each(['npm', 'github'])('sends %s to the sign-in tool', async (service) => {
    const t = setup();
    const out = await t.ask({ service });
    expect(out).toMatchObject({ filed: false, allowed: false });
    expect(out.message).toContain('login_request');
    expect(t.desk.list().newKeys).toEqual([]);
  });

  it('needs a connected agent', async () => {
    const t = setup();
    await expect(t.desk.ask({ service: 'fly' }, undefined, '*')).rejects.toThrow(/connected agent/);
  });
});

describe('saving', () => {
  it('Save and allow stores and grants with one prompt that names the key and the agent', async () => {
    const t = setup({ lockdown: true });
    await t.ask({ service: 'fly' });
    const out = await t.desk.save(t.pending().id, { value: ` ${SECRET}\n`, allow: true });
    expect(out).toEqual({ status: 200, body: { ok: true, credentialId: 'fly-io-api-token', granted: true, consent: 'approved' } });
    expect(t.authorize.mock.calls).toEqual([['save the credential "Fly.io API token" and grant Claude Code access to it']]);
    expect(t.vault.value('fly-io-api-token')).toBe(SECRET);
    expect(t.agents[0].credentials).toEqual(['fly-io-api-token']);
    expect(t.desk.list()).toEqual({ requests: [], newKeys: [] });
    expect(await t.ask({ service: 'fly' })).toMatchObject({ allowed: true, id: 'fly-io-api-token' });
  });

  it.each(['denied', 'error'] as const)('stores and grants nothing when the prompt is %s, and can be tried again', async (reason) => {
    const t = setup({ lockdown: true, verdict: { authorized: false, reason } });
    await t.ask({ service: 'fly' });
    for (const allow of [true, false]) {
      const out = await t.desk.save(t.pending().id, { value: SECRET, allow });
      expect(out).toMatchObject({ status: 403, body: { consent: reason } });
      expect(JSON.stringify(out)).not.toContain(SECRET);
    }
    expect(t.vault.list()).toEqual([]);
    expect(t.agents[0].credentials).toBeUndefined();
    expect(t.pending()).toBeTruthy();
    expect(JSON.stringify(t.recordRefusal.mock.calls)).not.toContain(SECRET);
  });

  it('Save only grants nothing, and asks the OS only under lockdown', async () => {
    const t = setup();
    await t.ask({ service: 'fly' });
    expect(await t.desk.save(t.pending().id, { value: SECRET, allow: false })).toMatchObject({ status: 200, body: { granted: false } });
    expect(t.authorize).not.toHaveBeenCalled();
    expect(t.agents[0].credentials).toBeUndefined();
    expect(await t.ask({ service: 'fly' })).toMatchObject({ filed: true, allowed: false, id: 'fly-io-api-token' });
  });

  it('raises one prompt for two clicks', async () => {
    const t = setup({ lockdown: true });
    await t.ask({ service: 'fly' });
    let answer!: (v: AuthorizeVerdict) => void;
    t.authorize.mockImplementationOnce(() => new Promise((r) => (answer = r)));
    const id = t.pending().id;
    const first = t.desk.save(id, { value: SECRET, allow: true });
    expect(await t.desk.save(id, { value: SECRET, allow: true })).toMatchObject({ status: 409 });
    answer({ authorized: true });
    expect(await first).toMatchObject({ status: 200 });
    expect(t.vault.list()).toHaveLength(1);
  });

  it('stores nothing if the request or the agent went away behind the prompt', async () => {
    const t = setup({ lockdown: true });
    await t.ask({ service: 'fly' });
    t.authorize.mockImplementationOnce(async () => (t.agents.shift(), { authorized: true }));
    expect(await t.desk.save(t.pending().id, { value: SECRET, allow: true })).toMatchObject({ status: 404 });
    expect(t.vault.list()).toEqual([]);
  });

  it('refuses an empty value, a key file and a huge paste', async () => {
    const t = setup();
    await t.ask({ service: 'fly' });
    const id = t.pending().id;
    for (const value of ['  ', '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----', 'x'.repeat(20_000)])
      expect(await t.desk.save(id, { value, allow: true })).toMatchObject({ status: 400 });
    expect(t.vault.list()).toEqual([]);
  });

  it('binds a custom key only to the programs the person picks', async () => {
    const t = setup({ lockdown: true });
    await t.ask({ name: 'Acme key', envVar: 'ACME_API_KEY' });
    await t.desk.save(t.pending().id, { value: SECRET, allow: true, name: 'Acme billing', programs: ['acme'] });
    expect(t.vault.list()).toMatchObject([{ name: 'Acme billing', envVar: 'ACME_API_KEY', programs: ['acme'] }]);
    await t.ask({ name: 'Other', envVar: 'OTHER_KEY' });
    await t.desk.save(t.pending().id, { value: SECRET, allow: true });
    expect(t.vault.get('other')!.programs).toBeUndefined();
  });

  it('lets the person pick a program when the guide has none', async () => {
    const t = setup({ lockdown: true });
    await t.ask({ service: 'resend' });
    await t.desk.save(t.pending().id, { value: SECRET, allow: true, programs: ['resend'] });
    expect(t.vault.list()).toMatchObject([{ service: 'resend', programs: ['resend'] }]);
  });

  it('ignores a name, programs or variable sent for a key with a guide', async () => {
    const t = setup();
    await t.ask({ service: 'fly' });
    await t.desk.save(t.pending().id, { value: SECRET, allow: true, name: 'x', programs: ['sh'], envVar: 'PATH', service: 'npm' } as never);
    expect(t.vault.list()).toMatchObject([{ name: 'Fly.io API token', service: 'fly', envVar: 'FLY_API_TOKEN' }]);
    expect(t.vault.list()[0].programs).toBeUndefined();
  });

  it('turns another agent’s request for the same key into an access request', async () => {
    const t = setup();
    await t.ask({ service: 'fly' });
    await t.ask({ service: 'fly', reason: 'Logs' }, t.agents[1]);
    await t.desk.save(t.pending().id, { value: SECRET, allow: true });
    expect(t.desk.list()).toMatchObject({ newKeys: [], requests: [{ agentId: 'codex-1', credentialId: 'fly-io-api-token', reason: 'Logs' }] });
  });

  it('notices a key added another way', async () => {
    const t = setup();
    await t.ask({ service: 'fly' });
    t.vault.create({ name: 'Fly', value: SECRET, service: 'fly' });
    expect(t.desk.list()).toMatchObject({ newKeys: [], requests: [{ credentialId: 'fly' }] });
  });
});

describe('repeats, dismissals and restarts', () => {
  it('adds a repeat to the same row', async () => {
    const t = setup();
    await t.ask({ service: 'fly', reason: 'first' });
    await t.ask({ service: 'flyctl' });
    await t.ask({ service: 'fly', profile: 'work' });
    expect(t.desk.list().newKeys).toMatchObject([{ attempts: 3, reason: 'first', profile: 'work' }]);
  });

  it('stays quiet for an hour after a dismissal, and tells the agent', async () => {
    const t = setup();
    await t.ask({ service: 'fly' });
    expect(t.desk.dismiss(t.pending().id)).toBe(true);
    expect(t.desk.list().newKeys).toEqual([]);
    now += HOUR - 1;
    expect(await t.ask({ service: 'fly' })).toMatchObject({ dismissed: true, shown: 'none' });
    expect(t.show).toHaveBeenCalledTimes(1);
    expect(t.pending().shownAt).toBeUndefined();
    now += 1;
    expect(await t.ask({ service: 'fly' })).toMatchObject({ shown: 'window' });
    expect(t.show).toHaveBeenCalledTimes(2);
  });

  it('shares the limit of 50 with access requests, oldest out first', async () => {
    const t = setup();
    t.store.file({ credentialId: 'old', credentialName: 'Old', agentId: 'claude-1', agentName: 'Claude Code' });
    for (let i = 0; i < 50; i += 1) {
      now += 1;
      await t.ask({ name: `K${i}`, envVar: `KEY_${i}` });
    }
    expect(t.store.count()).toBe(50);
    expect(t.store.list()).toEqual([]);
  });

  it('expires after 24 hours', async () => {
    const t = setup();
    await t.ask({ service: 'fly' });
    now += 24 * HOUR;
    expect(t.desk.list().newKeys).toEqual([]);
  });

  it('saves the agent, key, time and attempts, and never the agent’s words or a value', async () => {
    const t = setup({ lockdown: true, verdict: { authorized: false, reason: 'denied' } });
    await t.ask({ service: 'fly', reason: 'reason words', profile: 'work' });
    await t.ask({ name: 'custom words', envVar: 'ACME_API_KEY', reason: 'reason words' });
    await t.desk.save(t.pending().id, { value: SECRET, allow: true });
    const saved = readFileSync(t.file, 'utf8');
    expect(JSON.parse(saved)).toEqual([
      { id: expect.any(String), agentId: 'claude-1', service: 'fly', askedAt: expect.any(String), attempts: 1 },
      { id: expect.any(String), agentId: 'claude-1', envVar: 'ACME_API_KEY', askedAt: expect.any(String), attempts: 1 },
    ]);
    for (const f of readdirSync(dir)) expect(readFileSync(join(dir, f), 'utf8')).not.toMatch(/words|fo1_/);

    const again = new CredentialRequestStore(() => now, t.file);
    again.restore(() => undefined, (_agent, key) => ({
      agentName: 'Claude Code',
      ...parseNewKeyAsk(key.service ? { service: key.service } : { name: key.envVar, envVar: key.envVar }),
    }));
    const rows = again.listNewKeys();
    expect(rows).toMatchObject([{ name: 'Fly.io API token' }, { name: 'ACME_API_KEY', envVar: 'ACME_API_KEY' }]);
    expect(rows[0].shownAt).toBeUndefined();
    expect(rows[0].reason).toBeUndefined();
  });

  it('forgets a deleted agent’s requests', async () => {
    const t = setup();
    await t.ask({ service: 'fly' });
    t.store.forgetAgent('claude-1');
    expect(t.desk.list().newKeys).toEqual([]);
  });
});
