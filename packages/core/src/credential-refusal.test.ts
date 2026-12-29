import { describe, it, expect } from 'vitest';
import { refusalForMissing, needsLine, EXIT_NOT_ALLOWED, EXIT_NOT_SET_UP } from './credential-refusal.js';

describe('refusalForMissing', () => {
  it('says not set up when nothing exists and the caller may know', () => {
    const r = refusalForMissing({ id: 'gmail-app-password', exists: false, distinguish: true });
    expect(r.code).toBe('not_set_up');
    expect(r.id).toBe('gmail-app-password');
    expect(r.error).toContain('is not set up');
    expect(r.error).not.toContain('not allowed');
  });
  it('says not allowed when it exists', () => {
    const r = refusalForMissing({ id: 'fly', rowName: 'Fly token', exists: true, distinguish: true });
    expect(r).toMatchObject({ code: 'not_allowed', id: 'fly', name: 'Fly token' });
  });
  it('does not reveal absence to a caller that cannot see ungranted ids', () => {
    const r = refusalForMissing({ id: 'whatever', exists: false, distinguish: false });
    expect(r.code).toBe('not_allowed');
    expect(r.error).not.toContain('not set up');
  });
});

describe('needsLine', () => {
  it('prints the contract line', () => {
    expect(needsLine('not_set_up', 'gmail', 'Gmail')).toBe('hypergate: needs-setup id=gmail name="Gmail"');
    expect(needsLine('not_allowed', 'fly', 'Fly "x"')).toBe(`hypergate: needs-access id=fly name="Fly 'x'"`);
  });
  it('uses sysexits codes', () => {
    expect([EXIT_NOT_ALLOWED, EXIT_NOT_SET_UP]).toEqual([77, 78]);
  });
});
