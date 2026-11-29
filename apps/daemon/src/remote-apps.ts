import type { AgentClient } from '@hypergate/shared';

/** The agent for an app reached through Nekko Cloud: found by app key, else created and pushed onto `clients`. */
export function agentForApp(
  clients: AgentClient[],
  app: { key: string; name: string },
  defaultServers: '*' | string[],
  mint: { id: (name: string) => string; token: () => string },
  now: Date,
): { agent: AgentClient; created: boolean } {
  const found = clients.find((c) => c.kind === 'remote' && c.remoteApp === app.key);
  if (found) return { agent: found, created: false };
  const agent: AgentClient = {
    id: mint.id(app.name),
    name: `${app.name} (via Nekko Cloud)`,
    token: mint.token(),
    servers: defaultServers,
    kind: 'remote',
    remoteApp: app.key,
    createdAt: now.toISOString(),
  };
  clients.push(agent);
  return { agent, created: true };
}
