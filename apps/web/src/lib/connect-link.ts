/**
 * `#connect/<id>`: a link from another app (Nekko Agent's "Connect Gmail") that
 * lands on signing in. Pure: it only decides where to go. The caller opens the
 * panel, and never starts a sign-in or an install, which stay the person's click.
 *
 * The id comes from a link anyone can craft, so it is parsed strictly and matched
 * against known ids only. It never reaches a request or the DOM as typed.
 */

const CONNECT_HASH = /^#connect\/([A-Za-z0-9._-]{1,64})$/;

/** The id in a `#connect/<id>` hash, or undefined for anything else. */
export const parseConnectHash = (hash: string): string | undefined => CONNECT_HASH.exec(hash)?.[1];

export interface ConnectServer {
  id: string;
  runtime: string;
  auth?: string;
}
export interface ConnectCatalogEntry {
  id: string;
}

export type ConnectTarget =
  /** Installed and signs in by browser: open its row (sign-in button, or the agents that may use it). */
  | { kind: 'server'; id: string }
  /** In the catalog and not installed: show it in the add panel, highlighted. */
  | { kind: 'catalog'; id: string }
  /** Anything else: what `#credentials/<id>` does. */
  | { kind: 'credential'; id: string };

export function resolveConnectTarget(id: string, servers: readonly ConnectServer[], catalog: readonly ConnectCatalogEntry[]): ConnectTarget {
  const installed = servers.find((s) => s.id === id);
  if (installed && installed.runtime === 'remote' && installed.auth === 'oauth') return { kind: 'server', id: installed.id };
  if (!installed) {
    const entry = catalog.find((e) => e.id === id);
    if (entry) return { kind: 'catalog', id: entry.id };
  }
  return { kind: 'credential', id };
}

/**
 * Which page a link into the manager means. Agents are handed these URLs when
 * something needs the person, so the old section names keep working.
 */
export function viewForHash(hash: string): 'apps' | 'agents' | 'tools' | undefined {
  const head = /^#([a-z-]+)(?:\/|$)/.exec(hash)?.[1];
  if (head === 'credentials' || head === 'servers' || head === 'apps') return 'apps';
  if (head === 'cli' || head === 'mcp-servers' || head === 'tools') return 'tools';
  return head === 'agents' ? 'agents' : undefined;
}
