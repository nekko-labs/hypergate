import { describe, expect, it } from 'vitest';
import type { AppMap, MapAgent, MapApp } from '@hypergate/shared';
// Pure geometry with type-only imports, so it is tested here with the rest.
import { flowPills, layoutMap, litBy } from '../../web/src/lib/map-layout.ts';

const app = (id: string, o: Partial<MapApp> = {}): MapApp =>
  ({ id, name: id, group: 'build', ways: [], serverIds: [], credentialIds: [], status: '', off: false, needs: [], ...o });
const agent = (id: string, appIds: string[], o: Partial<MapAgent> = {}): MapAgent => ({ id, name: id, place: 'computer', appIds, ...o });
const make = (nApps: number, nAgents: number): AppMap => {
  const groups = ['build', 'run', 'data', 'talk'] as const;
  const apps = Array.from({ length: nApps }, (_, i) => app(`x${i}`, { group: groups[i % 4] })).sort((a, b) => groups.indexOf(a.group as 'build') - groups.indexOf(b.group as 'build'));
  const agents = Array.from({ length: nAgents }, (_, i) => agent(`a${i}`, apps.map((x) => x.id)));
  const tools = ['uv', 'node', 'git', 'docker', 'playwright', 'python', 'bun', 'deno', 'pipx', 'filesystem'].map((l) => (
    { id: `cli:${l}`, kind: 'program' as const, ref: l, label: l, name: l, description: '', found: true, updateAvailable: false, neededByApps: [], neededByTools: [] }));
  return { apps, agents, tools, places: [{ id: 'computer', name: 'This computer', agentIds: agents.map((a) => a.id) }] };
};
const overlap = (a: { x: number; y: number; w: number; h: number }, b: typeof a) =>
  a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5;

describe('layoutMap', () => {
  for (const W of [270, 354, 520, 600, 640, 748, 812, 1100]) {
    for (const [nApps, nAgents] of [[0, 0], [1, 1], [9, 6], [10, 3], [30, 12]]) {
      it(`keeps everything apart and inside at ${W}px with ${nApps} apps and ${nAgents} agents`, () => {
        const l = layoutMap(make(nApps, nAgents), W, {});
        const spots = [...l.agents, ...l.apps, ...l.pills, ...(l.more ? [l.more] : [])];
        for (const s of spots) {
          expect(s.x).toBeGreaterThanOrEqual(0);
          expect(s.x + s.w).toBeLessThanOrEqual(W + 0.5);
          expect(s.y).toBeGreaterThanOrEqual(0);
          expect(s.y + s.h).toBeLessThanOrEqual(l.height);
        }
        spots.forEach((a, i) => spots.slice(i + 1).forEach((b) => expect(overlap(a, b), `${a.id} over ${b.id}`).toBe(false)));
        const hub = { x: l.hub.x - l.hub.size / 2, y: l.hub.y - l.hub.size / 2, w: l.hub.size, h: l.hub.size };
        for (const s of [...l.places, ...l.groups, ...l.apps]) expect(overlap(hub, s)).toBe(false);
        expect(l.links.every((k) => !/NaN|undefined/.test(k.d))).toBe(true);
        expect(l.apps).toHaveLength(nApps);
        expect(l.agents).toHaveLength(nAgents);
      });
    }
  }
  it('boxes apps by what they are for only when there are many', () => {
    expect(layoutMap(make(9, 1), 900, {}).groups).toEqual([]);
    expect(layoutMap(make(10, 1), 900, { build: 'Build' }).groups.map((g) => g.label)[0]).toBe('Build');
  });
  it('accounts for every tool, drawn or counted', () => {
    const l = layoutMap(make(3, 2), 640, {});
    expect(l.pills.length + (l.more?.count ?? 0)).toBe(10);
  });
});

describe('flowPills', () => {
  it('leaves nothing out when they fit, and takes no space when there are none', () => {
    expect(flowPills([{ id: 'a', label: 'uv' }], 0, 0, 200, 1)).toEqual({ pills: [{ id: 'a', x: 0, y: 0, w: 33, h: 24 }], height: 30 });
    expect(flowPills([], 0, 0, 200, 1).height).toBe(0);
  });
});

describe('litBy', () => {
  const m: AppMap = {
    ...make(0, 0),
    apps: [app('aws', { needs: [{ toolId: 'uv', name: 'uv', missing: false }] }), app('github')],
    agents: [agent('one', ['aws']), agent('two', ['github'])],
    tools: [{ id: 'cli:uv', kind: 'program', ref: 'uv', label: 'uv', name: 'uv', description: '', found: true, updateAvailable: false, neededByApps: ['aws'], neededByTools: ['server:fetch'] }],
  };
  const read = (s: string) => { const l = litBy(m, s)!; return [[...l.agents], [...l.apps], [...l.tools]]; };
  it('follows an app back to its agents and what it runs with', () => { expect(read('app|aws')).toEqual([['one'], ['aws'], ['cli:uv']]); });
  it('follows a tool to the apps that stop without it', () => { expect(read('tool|cli:uv')).toEqual([['one'], ['aws'], ['cli:uv', 'server:fetch']]); });
  it('follows an agent to its apps', () => { expect(read('agent|two')).toEqual([['two'], ['github'], []]); });
  it('lights nothing when nothing is chosen', () => { expect(litBy(m, null)).toBeNull(); });
});
