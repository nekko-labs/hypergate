import { describe, it, expect } from 'vitest';
// The manager's link logic is pure TypeScript with no imports, so it is tested here with the rest.
import { parseConnectHash, resolveConnectTarget, viewForHash } from '../../web/src/lib/connect-link.ts';

describe('parseConnectHash', () => {
  it('reads an id and nothing else', () => {
    expect(parseConnectHash('#connect/gmail')).toBe('gmail');
    expect(parseConnectHash('#connect/gmail-work.2')).toBe('gmail-work.2');
  });
  it('rejects anything that is not a plain id', () => {
    for (const h of ['#connect/', '#connect', '#connect/a/b', '#connect/<script>', '#connect/a b', '#connect/%3Cb%3E', '#credentials/gmail', '#connect/' + 'a'.repeat(65), 'connect/gmail'])
      expect(parseConnectHash(h)).toBeUndefined();
  });
});

describe('resolveConnectTarget', () => {
  const servers = [
    { id: 'gmail', runtime: 'remote', auth: 'oauth' },
    { id: 'fly', runtime: 'process' },
    { id: 'tok', runtime: 'remote', auth: 'token' },
  ];
  const catalog = [{ id: 'gmail' }, { id: 'linear' }, { id: 'tok' }, { id: 'fly' }];
  it('opens an installed server that signs in by browser', () => {
    expect(resolveConnectTarget('gmail', servers, catalog)).toEqual({ kind: 'server', id: 'gmail' });
  });
  it('shows a catalog entry that is not installed', () => {
    expect(resolveConnectTarget('linear', servers, catalog)).toEqual({ kind: 'catalog', id: 'linear' });
  });
  it('does not offer to add what is already installed another way', () => {
    expect(resolveConnectTarget('tok', servers, catalog)).toEqual({ kind: 'credential', id: 'tok' });
    expect(resolveConnectTarget('fly', servers, catalog)).toEqual({ kind: 'credential', id: 'fly' });
  });
  it('falls back to credentials for an unknown id', () => {
    expect(resolveConnectTarget('nope', servers, catalog)).toEqual({ kind: 'credential', id: 'nope' });
  });
});

describe('viewForHash', () => {
  it('sends the links agents are given to the page that answers them', () => {
    expect(viewForHash('#credentials/gh-pat/request')).toBe('apps');
    expect(viewForHash('#credentials')).toBe('apps');
    expect(viewForHash('#servers/requests')).toBe('apps');
    expect(viewForHash('#cli/requests')).toBe('tools');
  });
  it('leaves everything else on the map', () => {
    for (const h of ['', '#', '#private-fragment', '#connect/gmail', '#clicker']) expect(viewForHash(h)).toBeUndefined();
  });
});
