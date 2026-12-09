import { describe, expect, it } from 'vitest';
import type { RegistryEntry } from '@hypergate/shared';
import {
  planUpdates,
  rankSearchResults,
  runUpdateAll,
  updateProgress,
  visibleSearchResults,
  type UpdateItem,
} from '@hypergate/shared';

const entry = (id: string, over: Partial<RegistryEntry> = {}): RegistryEntry =>
  ({ id, name: id, description: '', runtime: 'process', command: 'x', ...over }) as RegistryEntry;
const advice = (kind: NonNullable<RegistryEntry['advice']>['kind']) => ({ kind, message: '' });

describe('rankSearchResults', () => {
  it('puts official first, then verified publisher, then the rest, keeping order within a group', () => {
    const ranked = rankSearchResults([
      entry('c1', { advice: advice('community') }),
      entry('v1', { advice: advice('verified') }),
      entry('o1', { advice: advice('official') }),
      entry('c2'),
      entry('v2', { advice: advice('verified') }),
      entry('o2', { advice: advice('recommended') }),
      entry('legacy', { official: true }),
    ]);
    expect(ranked.map((e) => e.id)).toEqual(['o1', 'o2', 'legacy', 'v1', 'v2', 'c1', 'c2']);
  });
  it('puts publisher-only matches after everything else, still ranked by trust among themselves', () => {
    // Searching "freee": com.freeelatech's verified server is not about freee,
    // so it goes below even an unverified row that is.
    const ranked = rankSearchResults([
      entry('oneda', { advice: advice('verified'), publisherOnlyMatch: true }),
      entry('wrapper', { advice: advice('verified') }),
      entry('community', { advice: advice('community') }),
      entry('noise-community', { advice: advice('community'), publisherOnlyMatch: true }),
      entry('freee', { advice: advice('official') }),
      entry('noise-official', { advice: advice('official'), publisherOnlyMatch: true }),
    ]);
    expect(ranked.map((e) => e.id)).toEqual(['freee', 'wrapper', 'community', 'noise-official', 'oneda', 'noise-community']);
  });
  it('does not mutate its input', () => {
    const input = [entry('a'), entry('b', { advice: advice('official') })];
    rankSearchResults(input);
    expect(input.map((e) => e.id)).toEqual(['a', 'b']);
  });
});

describe('visibleSearchResults', () => {
  it('hides the list entirely once the query is cleared', () => {
    const results = [entry('a')];
    expect(visibleSearchResults('github', results)).toBe(results);
    expect(visibleSearchResults('', results)).toBeNull();
    expect(visibleSearchResults('   ', results)).toBeNull();
    expect(visibleSearchResults('', [])).toBeNull();
  });
});

const items = (): UpdateItem[] =>
  planUpdates([
    { key: 'cli:gh', kind: 'cli', id: 'gh', name: 'GitHub CLI', from: '2.0.0', to: '2.1.0' },
    { key: 'server:a', kind: 'server', id: 'a', name: 'A', from: '1.0.0', to: '1.1.0' },
    { key: 'cli:deno', kind: 'cli', id: 'deno', name: 'Deno', unavailableReason: 'Installed outside a package manager' },
    { key: 'cli:bun', kind: 'cli', id: 'bun', name: 'Bun', from: '1.0.0', to: '1.1.0' },
  ]);

describe('runUpdateAll', () => {
  it('queues runnable items, lists manual ones, and runs in order', async () => {
    const planned = items();
    expect(planned.map((i) => i.state)).toEqual(['queued', 'queued', 'manual', 'queued']);
    const order: string[] = [];
    const seen: UpdateItem[][] = [];
    const final = await runUpdateAll(planned, async (i) => { order.push(i.key); }, (s) => seen.push(s));
    expect(order).toEqual(['cli:gh', 'server:a', 'cli:bun']);
    expect(final.map((i) => i.state)).toEqual(['done', 'done', 'manual', 'done']);
    // each item passed through "updating" while the others were still queued
    expect(seen[0].map((i) => i.state)).toEqual(['updating', 'queued', 'manual', 'queued']);
    expect(updateProgress(final)).toMatchObject({ total: 3, settled: 3, done: 3, failed: 0, manual: 1, finished: true });
  });

  it('one failure, thrown or rejected, does not stop the others and keeps its reason', async () => {
    const final = await runUpdateAll(
      items(),
      async (i) => {
        if (i.key === 'cli:gh') throw new Error('npm exited 1');
        if (i.key === 'server:a') return Promise.reject('registry unreachable');
      },
      () => {},
    );
    expect(final.map((i) => [i.key, i.state, i.reason])).toEqual([
      ['cli:gh', 'failed', 'npm exited 1'],
      ['server:a', 'failed', 'registry unreachable'],
      ['cli:deno', 'manual', 'Installed outside a package manager'],
      ['cli:bun', 'done', undefined],
    ]);
    expect(updateProgress(final)).toMatchObject({ total: 3, settled: 3, done: 1, failed: 2, finished: true });
  });

  it('reports progress mid-run', async () => {
    const mid: number[] = [];
    await runUpdateAll(items(), async () => {}, (s) => mid.push(updateProgress(s).settled));
    expect(mid).toEqual([0, 1, 1, 2, 2, 3]);
  });
});
