import type { ServerStatus, SignInPhase } from '@hypergate/shared';

/**
 * Where each browser sign-in has got to, for the page that shows it.
 *
 * Only the part the supervisor cannot see is kept here: the wait for the
 * browser, the code exchange, and the two ways those end badly. Once the
 * exchange is done the server's own state is the answer, so what the page
 * says and what the server is doing cannot drift apart.
 */
type Step = 'waiting' | 'signing-in' | 'denied' | 'failed' | 'signed-in';

export class SignIns {
  private readonly steps = new Map<string, { step: Step; error?: string }>();
  private readonly askers = new Map<string, string>();

  set(serverId: string, step: Step, error?: string): void {
    this.steps.set(serverId, { step, error });
  }

  /** An agent's request led to this sign-in, so the page can name who was waiting. */
  askedBy(serverId: string, agentName?: string): string | undefined {
    if (agentName) this.askers.set(serverId, agentName);
    return this.askers.get(serverId);
  }

  forget(serverId: string): void {
    this.steps.delete(serverId);
    this.askers.delete(serverId);
  }

  phase(status: Pick<ServerStatus, 'id' | 'state' | 'step' | 'error'>): { phase: SignInPhase; error?: string } {
    const seen = this.steps.get(status.id);
    if (seen && seen.step !== 'signed-in') return { phase: seen.step, ...(seen.error ? { error: seen.error } : {}) };
    switch (status.state) {
      case 'ready': return { phase: 'connected' };
      case 'starting': return { phase: status.step === 'tools' ? 'tools' : 'connecting' };
      // Turned away with a grant in hand is a sign-in that did not work, not a wait for one.
      case 'authorizing': return seen ? { phase: 'failed', error: status.error } : { phase: 'waiting' };
      default: return { phase: 'unreachable', error: status.error };
    }
  }
}

/** Which server the manager should show when it next comes to the front. Read once. */
export class OpenTarget {
  private target?: { serverId: string; at: number };
  private readonly now: () => number;
  constructor(now: () => number = Date.now) {
    this.now = now;
  }
  set(serverId: string): void {
    this.target = { serverId, at: this.now() };
  }
  take(): string | undefined {
    const t = this.target;
    this.target = undefined;
    return t && this.now() - t.at < 60_000 ? t.serverId : undefined;
  }
}
