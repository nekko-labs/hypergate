/**
 * What agents may do in one app, for every agent at once.
 *
 * An agent's own permissions (which apps, which tools) come first and these
 * only narrow them. Off refuses, Ask holds the call until the person answers in
 * Hypergate, Allow lets it through. Nothing set means Allow.
 */
import type { ServerStatus } from './index.js';
import { knownAppForServer } from './app-map.js';

export type AppRule = 'off' | 'ask' | 'allow';
export type AppRuleKind = 'read' | 'change' | 'delete';
export type AppRules = Partial<Record<AppRuleKind, AppRule>>;

export const APP_RULES: AppRule[] = ['off', 'ask', 'allow'];
export const APP_RULE_KINDS: AppRuleKind[] = ['read', 'change', 'delete'];

export const ruleOf = (rules: AppRules | undefined, kind: AppRuleKind): AppRule => rules?.[kind] ?? 'allow';

/**
 * Which rule a tool falls under, by what its server declares. A tool that says
 * nothing counts as one that changes things: only a declared reader is a read,
 * and only a declared destructive tool is a delete.
 */
export const toolRuleKind = (hints: { readOnlyHint?: boolean; destructiveHint?: boolean } | undefined): AppRuleKind =>
  hints?.destructiveHint === true ? 'delete' : hints?.readOnlyHint === true ? 'read' : 'change';

/** The id the map gives a server's app. */
export const appIdForServer = (s: Pick<ServerStatus, 'id' | 'url'>): string => knownAppForServer(s)?.id ?? `server:${s.id}`;

/** `GET /api/app-rules`. */
export interface AppRulesResponse {
  rules: Record<string, AppRules>;
}

/** `POST /api/app-rules` (master token; loosening may need a person at the keyboard). */
export interface SetAppRuleRequest {
  appId: string;
  kind: AppRuleKind;
  rule: AppRule;
}

/** One call an agent is waiting on. Held in memory only: `detail` can carry what the agent typed. */
export interface Approval {
  id: string;
  agentName: string;
  appId: string;
  appName: string;
  kind: AppRuleKind;
  /** The server and tool. */
  what: string;
  /** The arguments, for the person to read. */
  detail?: string;
  askedAt: string;
}

/** `GET /api/approvals` (master token). */
export interface ApprovalsResponse {
  approvals: Approval[];
}
