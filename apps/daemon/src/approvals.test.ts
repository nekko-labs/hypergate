import { expect, it, vi } from 'vitest';
import { changeRule, toolRuleKind, ruleOf, appIdForServer, type AgentClient } from '@hypergate/shared';
import { Approvals, commandConsent } from './approvals.ts';

it('uses declared effects and never treats missing annotations as a read', () => {
  expect(toolRuleKind(undefined)).toBe('change');
  expect(toolRuleKind({ readOnlyHint: true })).toBe('read');
  expect(toolRuleKind({ destructiveHint: true, readOnlyHint: true })).toBe('delete');
  expect(ruleOf(undefined, 'change')).toBe('allow');
  expect(appIdForServer({ id: 'custom', url: 'https://api.github.com/mcp' })).toBe('github');
});

it('keeps narrower rules through shared changes, isolates agents and rejects widening', () => {
  const base = { appId: 'github', kind: 'change', agentId: 'first' } as const;
  const restricted = changeRule({}, { ...base, rule: 'ask' })!;
  expect(ruleOf(restricted, 'change', 'first')).toBe('ask');
  expect(ruleOf(restricted, 'change', 'second')).toBe('allow');
  expect(ruleOf(restricted, 'read', 'first')).toBe('allow');
  expect(ruleOf(restricted, 'change')).toBe('allow');
  const closed = changeRule(restricted, { ...base, agentId: undefined, rule: 'off' })!;
  expect(ruleOf(closed, 'change', 'first')).toBe('off');
  expect(changeRule(closed, { ...base, rule: 'allow' })).toBeUndefined();
  expect(changeRule(closed, { ...base, agentId: undefined, rule: 'inherit' })).toBeUndefined();
  const reopened = changeRule(closed, { ...base, agentId: undefined, rule: 'allow' })!;
  expect(ruleOf(reopened, 'change', 'first')).toBe('ask');
  const reset = changeRule(reopened, { ...base, rule: 'inherit' })!;
  expect(ruleOf(reset, 'change', 'first')).toBe('allow');
  expect(reset.agents?.first).toBeUndefined();
});

const request = { appId: 'github', appName: 'GitHub', agentName: 'agent', what: 'create_issue', kind: 'change' as const };
it('releases one live call, not a twin, a cancelled call or a retry', async () => {
  const desk = new Approvals();
  const ctrl = new AbortController();
  const a = desk.wait(request, ctrl.signal);
  const b = desk.wait(request, ctrl.signal);
  const [first, second] = desk.list();
  expect(desk.answer(first.id, true)).toBe(true);
  expect(desk.answer(first.id, true)).toBe(false);
  ctrl.abort();
  expect(desk.answer(second.id, true)).toBe(false);
  expect(await Promise.all([a, b])).toEqual([true, false]);
  expect(desk.list()).toEqual([]);
});

it('expires requests without a reusable grant', async () => {
  vi.useFakeTimers();
  try {
    const desk = new Approvals();
    const call = desk.wait(request, new AbortController().signal);
    vi.advanceTimersByTime(50000);
    expect(await call).toBe(false);
    expect(desk.list()).toEqual([]);
  } finally { vi.useRealTimers(); }
});

it('prompts every handoff, checking revocation again after consent', async () => {
  const agent = { credentials: ['a','b'], askCredentials: ['a'] } as AgentClient;
  const prompt = vi.fn(async () => true);
  for (let i = 0; i < 2; i++) expect(await commandConsent(agent, ['a','b'], () => true, prompt)).toBe(true);
  expect(prompt).toHaveBeenCalledTimes(2);
  expect(prompt).toHaveBeenCalledWith(['a']);
  expect(await commandConsent(agent, ['a'], () => true, async () => false)).toBe(false);
  expect(await commandConsent(agent, ['a'], () => true, async () => { agent.credentials = []; return true; })).toBe(false);
});
