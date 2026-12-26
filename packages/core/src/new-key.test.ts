import { describe, expect, it } from 'vitest';
import { CREDENTIAL_GUIDES } from './credential-catalog.js';
import { agentText, isRefusedEnvVar, matchingCredentials, parseNewKeyAsk } from './new-key.js';

describe('parseNewKeyAsk', () => {
  it('resolves a service, or the CLI it signs in, to its guide', () => {
    const fly = { service: 'fly', envVar: 'FLY_API_TOKEN', name: 'Fly.io API token', profile: undefined };
    expect(parseNewKeyAsk({ service: ' Fly ' })).toMatchObject(fly);
    expect(parseNewKeyAsk({ service: 'flyctl' })).toMatchObject(fly);
  });

  it('takes the guide over the agent’s wording when the variable has one', () => {
    expect(parseNewKeyAsk({ name: 'Totally not Stripe', envVar: 'STRIPE_SECRET_KEY' })).toMatchObject({
      service: 'stripe',
      name: CREDENTIAL_GUIDES.find((g) => g.service === 'stripe')!.name,
    });
  });

  it('keeps a custom key’s name and variable, and never a link', () => {
    const ask = parseNewKeyAsk({ name: 'Acme key', envVar: 'ACME_API_KEY', url: 'https://evil.example', createUrl: 'https://evil.example' } as never);
    expect(ask).toEqual({ name: 'Acme key', envVar: 'ACME_API_KEY', profile: undefined });
  });

  it('says how to ask when the form is incomplete or the service is unknown', () => {
    expect(() => parseNewKeyAsk({})).toThrow(/"service".*"name" and "envVar"/);
    expect(() => parseNewKeyAsk({ envVar: 'ACME_API_KEY' })).toThrow(/"name" and "envVar"/);
    expect(() => parseNewKeyAsk({ service: 'acme' })).toThrow(/no guide for "acme"/);
    expect(() => parseNewKeyAsk({ service: 'fly', profile: 'Not A Profile!' })).toThrow(/profile/);
  });

  it.each(['acme_key', 'ACME-KEY', '1KEY', 'A B', 'KEY=1'])('refuses %s as a variable name', (envVar) => {
    expect(() => parseNewKeyAsk({ name: 'x', envVar })).toThrow(/must look like/);
  });

  it.each([
    'PATH', 'HOME', 'LD_PRELOAD', 'LD_LIBRARY_PATH', 'DYLD_INSERT_LIBRARIES', 'NODE_OPTIONS', 'BASH_ENV', 'ENV', 'PYTHONPATH',
    'PYTHONSTARTUP', 'PERL5OPT', 'RUBYOPT', 'GIT_SSH_COMMAND', 'GIT_CONFIG_COUNT', 'NPM_CONFIG_REGISTRY', 'JAVA_TOOL_OPTIONS',
    'HTTPS_PROXY', 'SSL_CERT_FILE', 'EDITOR', 'HYPERGATE_DIR', 'CARGO_BUILD_RUSTC_WRAPPER', 'UV_INDEX_URL',
  ])('refuses %s, which changes how programs run', (envVar) => {
    expect(() => parseNewKeyAsk({ name: 'x', envVar })).toThrow(/changes how programs run/);
  });

  it('allows a package manager’s own token', () => {
    for (const envVar of ['CARGO_REGISTRY_TOKEN', 'UV_PUBLISH_TOKEN', 'GEM_HOST_API_KEY']) expect(isRefusedEnvVar(envVar)).toBe(false);
  });

  it('refuses no variable a guide uses', () => {
    const all = CREDENTIAL_GUIDES.flatMap((g) => [g.envVar, ...(g.aliases ?? [])]);
    expect(all.filter(isRefusedEnvVar)).toEqual([]);
  });
});

describe('agentText', () => {
  it('is one capped line with no control or direction characters', () => {
    expect(agentText('a\nb‮c\u0007  d', 60)).toBe('a b c d');
    expect(agentText('x'.repeat(300), 200)).toHaveLength(200);
    expect(agentText('  ', 60)).toBeUndefined();
    expect(agentText(5, 60)).toBeUndefined();
  });
});

describe('matchingCredentials', () => {
  const rows = [
    { id: 'a', service: 'fly', envVar: 'FLY_API_TOKEN' },
    { id: 'b', envVar: 'FLY_API_TOKEN', profile: 'work' },
    { id: 'c', envVar: 'ACME_API_KEY' },
    { id: 'd', service: 'npm', envVar: 'NPM_TOKEN', expiresAt: '2026-01-01T00:00:00Z' },
  ];
  const ids = (ask: { service?: string; envVar: string; profile?: string }) => matchingCredentials(ask, rows).map((r) => r.id);
  it('matches by service or variable', () => {
    expect(ids({ service: 'fly', envVar: 'FLY_API_TOKEN' })).toEqual(['a', 'b']);
    expect(ids({ envVar: 'ACME_API_KEY' })).toEqual(['c']);
  });
  it('a profile means that account only', () => {
    expect(ids({ service: 'fly', envVar: 'FLY_API_TOKEN', profile: 'work' })).toEqual(['b']);
    expect(ids({ service: 'fly', envVar: 'FLY_API_TOKEN', profile: 'home' })).toEqual([]);
  });
  it('ignores a session that has ended', () => {
    expect(ids({ service: 'npm', envVar: 'NPM_TOKEN' })).toEqual([]);
  });
});
