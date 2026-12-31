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
type Limits = Partial<Record<AppRuleKind, AppRule>>;
export type AppRules = Limits & { agents?: Record<string, Limits> };

export const APP_RULES: AppRule[] = ['off', 'ask', 'allow'];
export const APP_RULE_KINDS: AppRuleKind[] = ['read', 'change', 'delete'];

export function ruleOf(rules: AppRules | undefined, kind: AppRuleKind, agentId?: string): AppRule {
  const shared = rules?.[kind] ?? 'allow';
  const limit = agentId ? rules?.agents?.[agentId]?.[kind] : undefined;
  return limit && APP_RULES.indexOf(limit) < APP_RULES.indexOf(shared) ? limit : shared;
}

/** Preserve narrower overrides even while a parent rule temporarily masks them. */
export function changeRule(current: AppRules, update: SetAppRuleRequest): AppRules | undefined {
  const { agentId, kind, rule } = update;
  if (!APP_RULE_KINDS.includes(kind) || (rule !== 'inherit' && !APP_RULES.includes(rule))) return;
  if (agentId === undefined) return rule === 'inherit' ? undefined : { ...current, [kind]: rule };
  if (!agentId || (rule !== 'inherit' && APP_RULES.indexOf(rule) >= APP_RULES.indexOf(ruleOf(current, kind)))) return;
  const agents = { ...current.agents };
  const limits = { ...agents[agentId] };
  if (rule === 'inherit') delete limits[kind];
  else limits[kind] = rule;
  if (Object.keys(limits).length) agents[agentId] = limits;
  else delete agents[agentId];
  return { ...current, agents };
}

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
  agentId?: string;
  rule: AppRule | 'inherit';
}

/** One call an agent is waiting on. Held in memory only: `detail` can carry what the agent typed. */
export interface Approval {
  id: string;
  agentName: string;
  agentId?: string;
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
