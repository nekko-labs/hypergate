import { describe, expect, it } from 'vitest';
import { OpenTarget, SignIns } from './signins.ts';

const at = (state: 'ready' | 'starting' | 'authorizing' | 'errored' | 'stopped', o = {}) => ({ id: 'posthog', state, ...o });

describe('SignIns', () => {
  it('follows a sign-in from the browser to a connected server', () => {
    const s = new SignIns();
    s.set('posthog', 'waiting');
    expect(s.phase(at('authorizing')).phase).toBe('waiting');
    s.set('posthog', 'signing-in');
    expect(s.phase(at('authorizing')).phase).toBe('signing-in');
    s.set('posthog', 'signed-in');
    expect(s.phase(at('starting', { step: 'connecting' })).phase).toBe('connecting');
    expect(s.phase(at('starting', { step: 'tools' })).phase).toBe('tools');
    expect(s.phase(at('ready')).phase).toBe('connected');
  });

  it('keeps the three ways it goes wrong apart', () => {
    const s = new SignIns();
    s.set('posthog', 'denied');
    expect(s.phase(at('authorizing')).phase).toBe('denied');
    s.set('posthog', 'failed', 'bad code');
    expect(s.phase(at('authorizing'))).toEqual({ phase: 'failed', error: 'bad code' });
    s.set('posthog', 'signed-in');
    expect(s.phase(at('errored', { error: 'timed out' }))).toEqual({ phase: 'unreachable', error: 'timed out' });
    // A token the server then refuses is a failed sign-in, not an endless wait.
    expect(s.phase(at('authorizing', { error: 'HTTP 401' }))).toEqual({ phase: 'failed', error: 'HTTP 401' });
  });

  it('reads the server alone after a restart, and remembers who asked', () => {
    const s = new SignIns();
    expect(s.phase(at('ready')).phase).toBe('connected');
    expect(s.phase(at('authorizing')).phase).toBe('waiting');
    s.askedBy('posthog', 'Claude Code');
    expect(s.askedBy('posthog')).toBe('Claude Code');
    s.forget('posthog');
    expect(s.askedBy('posthog')).toBeUndefined();
  });
});

describe('OpenTarget', () => {
  it('is read once and goes stale after a minute', () => {
    let now = 0;
    const t = new OpenTarget(() => now);
    t.set('posthog');
    expect(t.take()).toBe('posthog');
    expect(t.take()).toBeUndefined();
    t.set('posthog');
    now = 61_000;
    expect(t.take()).toBeUndefined();
  });
});
