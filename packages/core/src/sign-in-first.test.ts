import { describe, it, expect } from 'vitest';
import { signInFor } from './sign-in-first.js';

describe('signInFor', () => {
  it('steers gmail and google asks, including app passwords, to the browser sign-in', () => {
    for (const named of [{ id: 'gmail-app-password' }, { service: 'gmail' }, { name: 'Google API key' }, { envVar: 'GMAIL_APP_PASSWORD' }]) {
      const r = signInFor(named);
      expect(r).toMatchObject({ kind: 'browser', target: 'gmail' });
      expect(r!.instruction).toContain('--with gmail');
    }
  });
  it('steers npm and github to their CLI sign-in', () => {
    expect(signInFor({ service: 'npm' })).toMatchObject({ kind: 'cli', target: 'npm' });
    expect(signInFor({ envVar: 'GITHUB_TOKEN' })).toMatchObject({ kind: 'cli', target: 'github' });
  });
  it('steers any catalog OAuth server to its sign-in', () => {
    expect(signInFor({ service: 'linear' }, [{ id: 'linear', name: 'Linear' }])).toMatchObject({ kind: 'browser', target: 'linear' });
  });
  it('leaves a real key alone', () => {
    expect(signInFor({ service: 'fly' })).toBeUndefined();
    expect(signInFor({ name: 'Acme', envVar: 'ACME_API_KEY' }, [{ id: 'linear', name: 'Linear' }])).toBeUndefined();
  });
});
