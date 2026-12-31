import { randomUUID } from 'node:crypto';
import type { Approval, AgentClient } from '@hypergate/shared';

// No replay token. A decision can release exactly one still-connected caller.
export class Approvals {
  private pending = new Map<string, { row: Approval; finish: (ok: boolean) => void }>();

  list(): Approval[] { return Array.from(this.pending.values(), (p) => p.row); }

  answer(id: string, ok: boolean): boolean {
    const item = this.pending.get(id);
    if (!item) return false;
    item.finish(ok);
    return true;
  }

  wait(request: Omit<Approval, 'id' | 'askedAt'>, signal: AbortSignal): Promise<boolean> {
    if (signal.aborted || this.pending.size >= 32) return Promise.resolve(false);
    const id = randomUUID();
    return new Promise((resolve) => {
      const cancel = () => finish(false);
      const timer = setTimeout(cancel, 50_000);
      const finish = (ok: boolean) => {
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
        this.pending.delete(id);
        resolve(ok);
      };
      signal.addEventListener('abort', cancel, { once: true });
      this.pending.set(id, { row: { ...request, id, askedAt: new Date().toISOString() }, finish });
    });
  }
}

/** No fallback to master access if this machine cannot ask. Recheck the entire batch after consent. */
export async function commandConsent(agent: AgentClient, ids: string[], live: () => boolean,
  prompt: (keys: string[]) => Promise<boolean>): Promise<boolean> {
  const granted = () => live() && ids.every((id) => agent.credentials === '*' || agent.credentials?.includes(id));
  if (!granted()) return false;
  const asks = ids.filter((id) => agent.askCredentials?.includes(id));
  if (asks.length && !await prompt(asks)) return false;
  return granted() && ids.every((id) => !agent.askCredentials?.includes(id) || asks.includes(id));
}
