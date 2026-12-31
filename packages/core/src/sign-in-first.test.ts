import { describe, it, expect } from 'vitest';
import { signInFor } from './sign-in-first.js';

describe('signInFor', () => {
  it('steers gmail and google asks, including app passwords, to the browser sign-in', () => {
    for (const named of [{ id: 'gmail-app-password' }, { service: 'gmail' }, { service: 'google' }, { name: 'Google account' }, { envVar: 'GMAIL_APP_PASSWORD' }]) {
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
  it('does not take another Google key for Gmail', () => {
    for (const named of [
      { service: 'gemini', name: 'Google Gemini API key', envVar: 'GEMINI_API_KEY' },
      { name: 'Google API key', envVar: 'GOOGLE_API_KEY' },
      { name: 'Google Maps' },
      { envVar: 'GOOGLE_APPLICATION_CREDENTIALS' },
      { name: 'Slack workspace token' },
    ])
      expect(signInFor(named), JSON.stringify(named)).toBeUndefined();
  });
  it('says whether a sign-in also covers commands', () => {
    expect(signInFor({ id: 'gmail' })!.covers).toBe('commands');
    expect(signInFor({ service: 'npm' })!.covers).toBe('commands');
    expect(signInFor({ service: 'vercel' }, [{ id: 'vercel', name: 'Vercel' }])!.covers).toBe('tools');
  });
  it('leaves a real key alone', () => {
    expect(signInFor({ service: 'fly' })).toBeUndefined();
    expect(signInFor({ name: 'Acme', envVar: 'ACME_API_KEY' }, [{ id: 'linear', name: 'Linear' }])).toBeUndefined();
  });
});
