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

/** Sends each pending revoke; returns the keys that could not be sent yet. */
export const flushRevokes = (pending: readonly string[], send: (key: string) => boolean): string[] =>
  pending.filter((key) => !send(key));

const rpcError = (message: string) => JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32001, message } });

/** The answer to a bridged call that must not run, or null to run it. */
export function refusedCall(appKey: string, pendingRevokes: readonly string[], noAuth: boolean): { status: number; body: string } | null {
  // With auth off every token is master: a cloud-reached app would get everything.
  if (noAuth) return { status: 503, body: rpcError('The cloud bridge is off while HYPERGATE_NO_AUTH=1.') };
  // Deleted here but the cloud doesn't know yet: running it would re-create the agent with the default scope.
  if (pendingRevokes.includes(appKey)) return { status: 403, body: rpcError('This app was disconnected on this Mac.') };
  return null;
}
