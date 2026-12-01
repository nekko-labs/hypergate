import { describe, expect, it } from 'vitest';
import {
  collisionMessage,
  envCollisions,
  inProfile,
  isPathPattern,
  matchProfile,
  normalisePath,
  normaliseProfileName,
  normaliseRemote,
  setProfileRule,
} from './profiles.js';

const home = '/Users/me';

describe('profile rules', () => {
  it('normalises every remote form to host/owner/repo', () => {
    for (const url of [
      'git@github.com:Nekko-Labs/hypergate.git',
      'https://github.com/nekko-labs/hypergate',
      'https://user@github.com/nekko-labs/hypergate.git',
      'ssh://git@github.com:22/nekko-labs/hypergate.git',
      'ssh://git@github.com/nekko-labs/hypergate/',
    ])
      expect(normaliseRemote(url)).toBe('github.com/nekko-labs/hypergate');
  });

  it('tells path patterns from remote patterns', () => {
    expect(isPathPattern('~/code/acme')).toBe(true);
    expect(isPathPattern('/srv/acme')).toBe(true);
    expect(isPathPattern('C:\\code\\acme')).toBe(true);
    expect(isPathPattern('github.com/acme')).toBe(false);
  });

  it('normalises paths: ~, backslashes, trailing slash, Windows case', () => {
    expect(normalisePath('~/code/', home)).toBe('/Users/me/code');
    expect(normalisePath('C:\\Users\\Me\\Code\\', home)).toBe('c:/users/me/code');
  });

  it('matches a remote owner, but not a lookalike owner', () => {
    const rules = [{ pattern: 'github.com/nekko-labs', profile: 'nekko-labs' }];
    expect(matchProfile(rules, { home, remote: 'git@github.com:nekko-labs/app.git' })).toEqual({
      profile: 'nekko-labs',
      via: 'github.com/nekko-labs',
    });
    expect(matchProfile(rules, { home, remote: 'git@github.com:nekko-labs-evil/app.git' })).toBeUndefined();
  });

  it('a path rule beats a remote rule, and the longest path wins', () => {
    const rules = [
      { pattern: 'github.com/nekko-labs', profile: 'nekko-labs' },
      { pattern: '~/code', profile: 'personal' },
      { pattern: '~/code/client-x', profile: 'client-x' },
    ];
    const remote = 'https://github.com/nekko-labs/app';
    expect(matchProfile(rules, { home, remote, cwd: '/Users/me/code/app' })?.profile).toBe('personal');
    expect(matchProfile(rules, { home, remote, cwd: '/Users/me/code/client-x/sub' })?.profile).toBe('client-x');
    expect(matchProfile(rules, { home, remote, cwd: '/tmp/app' })?.profile).toBe('nekko-labs');
    expect(matchProfile(rules, { home, cwd: '/Users/me/codex' })).toBeUndefined();
  });

  it('adds, replaces and removes a rule by pattern', () => {
    let rules = setProfileRule([], 'github.com/a', 'one');
    rules = setProfileRule(rules, 'github.com/a', 'two');
    expect(rules).toEqual([{ pattern: 'github.com/a', profile: 'two' }]);
    expect(setProfileRule(rules, 'github.com/a', null)).toEqual([]);
  });

  it('profile names are short lowercase slugs', () => {
    expect(normaliseProfileName(' Nekko-Labs ')).toBe('nekko-labs');
    expect(normaliseProfileName('has space')).toBeUndefined();
    expect(normaliseProfileName('')).toBeUndefined();
  });
});

describe('choosing credentials', () => {
  it('an unlabelled credential is in every profile; a labelled one only in its own', () => {
    expect(inProfile(undefined, 'work')).toBe(true);
    expect(inProfile('work', 'work')).toBe(true);
    expect(inProfile('personal', 'work')).toBe(false);
    expect(inProfile('personal', undefined)).toBe(true);
  });

  it('finds variables two credentials would both set, and says how to fix it', () => {
    const c = envCollisions([
      { id: 'gh-work', vars: ['GH_TOKEN', 'GITHUB_TOKEN'] },
      { id: 'gh-home', vars: ['GH_TOKEN', 'GITHUB_TOKEN'] },
      { id: 'fly', vars: ['FLY_API_TOKEN'] },
    ]);
    expect(c).toEqual([
      { envVar: 'GH_TOKEN', ids: ['gh-work', 'gh-home'] },
      { envVar: 'GITHUB_TOKEN', ids: ['gh-work', 'gh-home'] },
    ]);
    const msg = collisionMessage(c);
    expect(msg.endsWith('Variable: GH_TOKEN')).toBe(true);
    expect(msg).toContain('gh-work, gh-home');
    expect(msg).toContain('--with');
    expect(msg).toContain('hypergate profile rule');
  });
});
