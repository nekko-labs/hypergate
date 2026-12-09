/**
 * Pure helpers behind the manager's search results and its "update everything"
 * section. They live here, not in the React file, so the ordering and the
 * orchestration have tests without a browser.
 */
import type { RegistryEntry } from './index.js';

/** 0 = official, 1 = verified publisher, 2 = everything else. Same verdict the row's chip shows. */
function trustRank(e: RegistryEntry): number {
  switch (e.advice?.kind) {
    case 'recommended':
    case 'official':
      return 0;
    case 'verified':
      return 1;
    case undefined:
      return e.official === true ? 0 : 2;
    default:
      return 2;
  }
}

/**
 * Search results, official entries first, then verified-publisher entries, then
 * the rest. The order inside each group is kept as it came in. Hits that matched
 * only inside their publisher's namespace (`publisherOnlyMatch`) go after all of
 * that, ranked the same way among themselves: a verified publisher whose domain
 * happens to contain the query is still not an answer to it.
 */
export function rankSearchResults(entries: RegistryEntry[]): RegistryEntry[] {
  return entries
    .map((e, i) => ({ e, i, r: trustRank(e), last: e.publisherOnlyMatch ? 1 : 0 }))
    .sort((a, b) => a.last - b.last || a.r - b.r || a.i - b.i)
    .map((x) => x.e);
}

/**
 * What a search box shows: nothing at all (null) while the query is empty, so
 * clearing it drops the results instead of leaving a stale or empty list.
 */
export function visibleSearchResults<T>(query: string, results: T[] | null): T[] | null {
  return query.trim() ? results : null;
}

// ── Update everything ────────────────────────────────────────────────────────

export type UpdateItemState = 'queued' | 'updating' | 'done' | 'failed' | 'manual';

/** One MCP server or CLI in the update-all run. */
export interface UpdateItem {
  /** `cli:<id>` or `server:<id>`, matching the tool-updates cache keys. */
  key: string;
  kind: 'cli' | 'server';
  id: string;
  name: string;
  from?: string;
  to?: string;
  state: UpdateItemState;
  /** Why it failed, or why it needs a manual update. */
  reason?: string;
}

/** Items that can't be updated in-app are listed with their reason and never run. */
export function planUpdates(
  items: Array<Omit<UpdateItem, 'state' | 'reason'> & { unavailableReason?: string }>,
): UpdateItem[] {
  return items.map(({ unavailableReason, ...item }) =>
    unavailableReason ? { ...item, state: 'manual', reason: unavailableReason } : { ...item, state: 'queued' },
  );
}

export interface UpdateProgress {
  total: number;
  /** Finished, either way. */
  settled: number;
  done: number;
  failed: number;
  manual: number;
  updating: number;
  queued: number;
  /** Whether nothing is queued or running any more. */
  finished: boolean;
}

export function updateProgress(items: UpdateItem[]): UpdateProgress {
  const count = (s: UpdateItemState): number => items.filter((i) => i.state === s).length;
  const runnable = items.filter((i) => i.state !== 'manual');
  const done = count('done');
  const failed = count('failed');
  return {
    total: runnable.length,
    settled: done + failed,
    done,
    failed,
    manual: count('manual'),
    updating: count('updating'),
    queued: count('queued'),
    finished: count('queued') + count('updating') === 0,
  };
}

/**
 * Run the queued items one after another (package managers do not like two
 * global installs at once) and report each state change. A failure, thrown or
 * rejected, is recorded on that item and the run goes on with the next.
 */
export async function runUpdateAll(
  initial: UpdateItem[],
  update: (item: UpdateItem) => Promise<void>,
  onChange: (items: UpdateItem[]) => void,
): Promise<UpdateItem[]> {
  let items = initial.map((i) => ({ ...i }));
  const set = (key: string, patch: Partial<UpdateItem>): void => {
    items = items.map((i) => (i.key === key ? { ...i, ...patch } : i));
    onChange(items);
  };
  for (const item of initial) {
    if (item.state !== 'queued') continue;
    set(item.key, { state: 'updating' });
    try {
      await update(item);
      set(item.key, { state: 'done' });
    } catch (err) {
      set(item.key, { state: 'failed', reason: err instanceof Error ? err.message : String(err) });
    }
  }
  return items;
}
