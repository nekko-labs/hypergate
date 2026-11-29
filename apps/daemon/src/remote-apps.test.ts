import { describe, it, expect } from 'vitest';
import type { AgentClient } from '@hypergate/shared';
import { agentForApp } from './remote-apps.ts';

let n = 0;
const mint = { id: (name: string) => `${name.toLowerCase()}-${++n}`, token: () => `tok${++n}` };
const claude = { key: 'https://claude.ai', name: 'Claude' };
const now = new Date('2026-01-01T00:00:00Z');

describe('agentForApp', () => {
  it('creates a remote agent for a new app', () => {
    const clients: AgentClient[] = [];
    const { agent, created } = agentForApp(clients, claude, '*', mint, now);
    expect(created).toBe(true);
    expect(agent.kind).toBe('remote');
    expect(agent.remoteApp).toBe('https://claude.ai');
    expect(agent.servers).toBe('*');
    expect(agent.credentials).toBeUndefined();
    expect(agent.name).toBe('Claude (via Nekko Cloud)');
    expect(clients).toEqual([agent]);
  });

  it('reuses the agent for a re-registered app', () => {
    const clients: AgentClient[] = [];
    const first = agentForApp(clients, claude, '*', mint, now).agent;
    first.servers = ['github'];
    const again = agentForApp(clients, claude, '*', mint, now);
    expect(again.created).toBe(false);
    expect(again.agent.servers).toEqual(['github']);
    expect(clients).toHaveLength(1);
  });

  it('different app gets a different agent', () => {
    const clients: AgentClient[] = [];
    const a = agentForApp(clients, claude, '*', mint, now).agent;
    const b = agentForApp(clients, { key: 'https://chatgpt.com', name: 'ChatGPT' }, '*', mint, now).agent;
    expect(b.id).not.toBe(a.id);
    expect(clients).toHaveLength(2);
  });
});
