import { expect, it } from 'vitest';
import { connectors, searchConnectors } from './connector-directory.js';
import { CATALOG_SNAPSHOT } from './catalog-snapshot.js';

it('covers bundled routes and keeps native and gateway IDs distinct', () => {
  const ids = connectors.map(r => r.hypergate);
  for (const entry of CATALOG_SNAPSHOT) expect(ids).toContain(entry.id);
  expect(searchConnectors({ query: 'azure devops' }).results[0]).toMatchObject({ availability: 'native only', native: 'azure' });
  expect(searchConnectors({ query: 'Azure' }).results[0]).toMatchObject({ availability: 'gateway', hypergate: 'azure' });
});

it('uses the reviewed PostHog namespace and never invents a setup for unmatched names', () => {
  for (const query of ['POST HOG', 'create dashboard', 'posthog dashboard']) {
    expect(searchConnectors({ query }).results[0]).toMatchObject({ registry: 'com.posthog/mcp', availability: 'registry' });
  }
  expect(searchConnectors({ query: 'Notion' }).results[0]).toEqual({ name: 'Notion', actions: [], availability: 'directory only' });
  expect(searchConnectors({ query: 'not-a-service-at-all' }).total).toBe(0);
});

it('walks a stable, bounded sequence without leaking private actions into offline results', () => {
  const visible = [...Array.from({ length: 33 }, (_, i) => `private__read_${i}`), 'https://not-a-name'];
  const offline = searchConnectors({}, visible);
  expect(offline.visibleActions).toBeUndefined();
  const all: string[] = [];
  let offset: number | null = 0;
  do {
    const page = searchConnectors({ offset, live: true }, visible);
    expect(page.results.length + page.visibleActions!.length).toBeLessThanOrEqual(20);
    all.push(...page.results.map(r => r.name), ...page.visibleActions!);
    offset = page.nextOffset;
  } while (offset !== null);
  expect(new Set(all).size).toBe(offline.total + 33);
  expect(all.length).toBe(offline.total + 33);
  for (const offset of [-1, 0.5, '2']) expect(() => searchConnectors({ offset })).toThrow();
  expect(() => searchConnectors({ query: 'x'.repeat(121) })).toThrow();
});
