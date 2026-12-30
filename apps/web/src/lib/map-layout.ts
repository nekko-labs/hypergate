import type { AppGroupId, AppMap, MapPlaceId } from '@hypergate/shared';

/**
 * Where everything on the map goes. Pure geometry with no DOM, so it is tested
 * without a browser: names in, coordinates out.
 *
 * Agents sit inside the place they run in, every path meets at Hypergate, and
 * apps are on the far side. Past `GROUP_AT` apps they are boxed by what they
 * are for, with one line per box, because thirty separate lines are a net.
 */
export const GROUP_AT = 9;
/** Below this width the map stands up instead of lying down. */
export const TALL_BELOW = 600;

export interface Spot { id: string; x: number; y: number; w: number; h: number }
export interface MapBox extends Spot { label: string }
export interface MapLink {
  d: string;
  /** The agents whose requests this line carries, and the apps it can carry them to. */
  agents: string[];
  apps: string[];
  live: boolean;
}
export interface MapLayout {
  tall: boolean;
  grouped: boolean;
  width: number;
  height: number;
  you?: { x: number; y: number; size: number };
  hub: { x: number; y: number; size: number };
  places: (MapBox & { id: MapPlaceId })[];
  agents: Spot[];
  pills: Spot[];
  /** Tools that did not fit in the box. */
  more?: Spot & { count: number };
  groups: (MapBox & { id: AppGroupId })[];
  apps: Spot[];
  links: MapLink[];
}

const across = (x1: number, y1: number, x2: number, y2: number): string =>
  `M${x1} ${y1}C${(x1 + x2) / 2} ${y1} ${(x1 + x2) / 2} ${y2} ${x2} ${y2}`;
const down = (x1: number, y1: number, x2: number, y2: number): string =>
  `M${x1} ${y1}C${x1} ${(y1 + y2) / 2} ${x2} ${(y1 + y2) / 2} ${x2} ${y2}`;

const PILL_H = 24;
const pillWidth = (label: string): number => Math.min(132, Math.round(label.length * 7.4 + 18));

/** Lay pills out in rows, keeping room for "+3 more" when they do not all fit. */
export function flowPills(labels: { id: string; label: string }[], x: number, y: number, width: number, maxRows: number): { pills: Spot[]; more?: Spot & { count: number }; height: number } {
  const pills: Spot[] = [];
  const MORE_W = 74;
  let px = x, row = 0;
  for (let i = 0; i < labels.length; i++) {
    const w = pillWidth(labels[i].label);
    if (px > x && px + w > x + width) { px = x; row++; }
    const left = labels.length - i - 1;
    const lastRow = row === maxRows - 1;
    if (row >= maxRows || (lastRow && left > 0 && px + w + 6 + MORE_W > x + width)) {
      const at = Math.min(row, maxRows - 1);
      return { pills, more: { id: 'more', x: row >= maxRows ? x + width - MORE_W : px, y: y + at * 30, w: MORE_W, h: PILL_H, count: left + 1 }, height: (at + 1) * 30 };
    }
    pills.push({ id: labels[i].id, x: px, y: y + row * 30, w, h: PILL_H });
    px += w + 6;
  }
  return { pills, height: labels.length ? (row + 1) * 30 : 0 };
}

const byGroup = (map: AppMap, labels: Record<string, string>) => {
  const ids = [...new Set(map.apps.map((a) => a.group))];
  return ids.map((id) => ({ id, label: labels[id] ?? id, apps: map.apps.filter((a) => a.group === id) }));
};

export function layoutMap(map: AppMap, W: number, groupLabels: Record<string, string>): MapLayout {
  return W < TALL_BELOW ? tallLayout(map, W, groupLabels) : wideLayout(map, W, groupLabels);
}

/** Tools worth a pill: an app's own command is shown inside that app instead. */
const pillsOf = (map: AppMap) => map.tools.filter((t) => !t.appId).map((t) => ({ id: t.id, label: t.label }));
const liveApps = (map: AppMap): Set<string> => new Set(map.agents.map((a) => a.usingApp).filter((x): x is string => !!x));

function wideLayout(map: AppMap, W: number, labels: Record<string, string>): MapLayout {
  const PAD = 26, ROW = 42, GAP = 14;
  const withYou = W >= 780;
  const bx = withYou ? 104 : 2;
  const bw = Math.round(Math.min(280, Math.max(212, W * 0.31)));
  const grouped = map.apps.length > GROUP_AT;
  const aw = grouped ? Math.round(Math.min(330, Math.max(214, W * 0.36))) : 186;
  const ax = W - aw - 2;
  const hubSize = W >= 720 ? 84 : 60;
  const hx = Math.round((bx + bw + ax) / 2);

  const flow = flowPills(pillsOf(map), 0, 0, bw - 28, 3);
  const heights = map.places.map((p) => 48 + Math.max(1, p.agentIds.length) * ROW + (p.id === 'computer' && flow.height ? flow.height + 10 : 6));
  const left = heights.reduce((a, b) => a + b, 0) + GAP * (heights.length - 1);

  const groups = byGroup(map, labels);
  const cols = aw >= 260 ? 2 : 1;
  const groupH = groups.map((g) => 34 + Math.ceil(g.apps.length / cols) * 40 + 8);
  const APP_ROW = 48;
  const right = grouped ? groupH.reduce((a, b) => a + b, 0) + 10 * (groupH.length - 1) : map.apps.length * APP_ROW;

  const height = Math.max(left, right, 240) + PAD * 2;
  const hy = height / 2;
  const out: MapLayout = {
    tall: false, grouped, width: W, height, hub: { x: hx, y: hy, size: hubSize },
    places: [], agents: [], pills: [], groups: [], apps: [], links: [],
  };
  if (withYou) out.you = { x: 34, y: hy, size: 56 };
  const live = liveApps(map);
  const allApps = map.apps.map((a) => a.id);
  const r = hubSize / 2 + 5;

  let y = hy - left / 2;
  map.places.forEach((p, i) => {
    const h = heights[i];
    out.places.push({ id: p.id, label: p.name, x: bx, y, w: bw, h });
    const agents = map.agents.filter((a) => p.agentIds.includes(a.id));
    if (withYou) out.links.push({ d: across(66, hy, bx - 3, y + h / 2), agents: p.agentIds, apps: allApps, live: agents.some((a) => a.usingApp) });
    agents.forEach((a, j) => {
      const top = y + 44 + j * ROW;
      out.agents.push({ id: a.id, x: bx + 10, y: top, w: bw - 20, h: ROW - 4 });
      out.links.push({ d: across(bx + bw + 3, top + 19, hx - r, hy), agents: [a.id], apps: a.appIds, live: !!a.usingApp });
    });
    if (p.id === 'computer') {
      const f = flowPills(pillsOf(map), bx + 14, y + 48 + Math.max(1, agents.length) * ROW, bw - 28, 3);
      out.pills = f.pills;
      out.more = f.more;
    }
    y += h + GAP;
  });

  y = hy - right / 2;
  const reach = (ids: string[]) => map.agents.filter((a) => a.appIds.some((id) => ids.includes(id))).map((a) => a.id);
  if (!grouped) {
    map.apps.forEach((a, i) => {
      const top = y + i * APP_ROW;
      out.apps.push({ id: a.id, x: ax, y: top + 2, w: aw, h: APP_ROW - 4 });
      out.links.push({ d: across(hx + r, hy, ax - 4, top + APP_ROW / 2), agents: reach([a.id]), apps: [a.id], live: live.has(a.id) });
    });
  } else {
    groups.forEach((g, i) => {
      out.groups.push({ id: g.id, label: g.label, x: ax, y, w: aw, h: groupH[i] });
      const cw = (aw - 16) / cols;
      g.apps.forEach((a, j) => out.apps.push({ id: a.id, x: ax + 8 + (j % cols) * cw, y: y + 32 + Math.floor(j / cols) * 40, w: cw - 2, h: 38 }));
      const ids = g.apps.map((a) => a.id);
      out.links.push({ d: across(hx + r, hy, ax - 3, y + groupH[i] / 2), agents: reach(ids), apps: ids, live: ids.some((id) => live.has(id)) });
      y += groupH[i] + 10;
    });
  }
  return out;
}

function tallLayout(map: AppMap, W: number, labels: Record<string, string>): MapLayout {
  const cols = Math.max(3, Math.floor((W - 12) / 82));
  const cell = (W - 12) / cols, CH = 74;
  const grouped = map.apps.length > GROUP_AT;
  const out: MapLayout = {
    tall: true, grouped, width: W, height: 0, hub: { x: W / 2, y: 0, size: 48 },
    places: [], agents: [], pills: [], groups: [], apps: [], links: [],
  };
  const everyApp = map.apps.map((a) => a.id), everyAgent = map.agents.map((a) => a.id);
  const live = liveApps(map);
  let y = 8;
  for (const p of map.places) {
    const n = p.agentIds.length;
    let h = 38 + Math.max(1, Math.ceil(n / cols)) * CH;
    p.agentIds.forEach((id, j) => out.agents.push({ id, x: 6 + (j % cols) * cell, y: y + 36 + Math.floor(j / cols) * CH, w: cell, h: CH - 4 }));
    if (p.id === 'computer') {
      const f = flowPills(pillsOf(map), 12, y + h, W - 24, 2);
      out.pills = f.pills;
      out.more = f.more;
      if (f.height) h += f.height + 6;
    }
    out.places.push({ id: p.id, label: p.name, x: 0, y, w: W, h });
    y += h + 10;
  }
  const from = y - 8;
  out.hub.y = y + 62;
  out.links.push({ d: `M${W / 2} ${from}V${out.hub.y - 29}`, agents: everyAgent, apps: everyApp, live: live.size > 0 });
  y = out.hub.y + 62;
  const placeApps = (apps: AppMap['apps'], top: number): number => {
    apps.forEach((a, j) => out.apps.push({ id: a.id, x: 6 + (j % cols) * cell, y: top + Math.floor(j / cols) * CH, w: cell, h: CH - 4 }));
    return Math.ceil(apps.length / cols) * CH;
  };
  if (grouped) {
    out.links.push({ d: `M${W / 2} ${out.hub.y + 29}V${y - 2}`, agents: everyAgent, apps: everyApp, live: live.size > 0 });
    for (const g of byGroup(map, labels)) {
      const h = 36 + placeApps(g.apps, y + 34);
      out.groups.push({ id: g.id, label: g.label, x: 0, y, w: W, h });
      y += h + 10;
    }
  } else {
    const h = placeApps(map.apps, y);
    map.apps.slice(0, cols).forEach((a, j) => out.links.push({
      d: down(W / 2, out.hub.y + 29, 6 + (j + 0.5) * cell, y - 2),
      agents: map.agents.filter((g) => g.appIds.includes(a.id)).map((g) => g.id), apps: [a.id], live: live.has(a.id),
    }));
    y += h;
  }
  out.height = y + 6;
  return out;
}

/** What stays lit when one thing on the map is chosen. */
export function litBy(map: AppMap, sel: string | null): { agents: Set<string>; apps: Set<string>; tools: Set<string> } | null {
  if (!sel) return null;
  const [kind, ...rest] = sel.split('|');
  const id = rest.join('|');
  const agents = new Set<string>(), apps = new Set<string>(), tools = new Set<string>();
  const toolsOf = (appIds: Iterable<string>): void => {
    for (const x of appIds) for (const n of map.apps.find((a) => a.id === x)?.needs ?? []) tools.add(`cli:${n.toolId}`);
  };
  if (kind === 'app') {
    apps.add(id);
    for (const a of map.agents) if (a.appIds.includes(id)) agents.add(a.id);
    toolsOf(apps);
  } else if (kind === 'agent' || kind === 'place') {
    for (const a of map.agents) if (kind === 'agent' ? a.id === id : a.place === id) { agents.add(a.id); a.appIds.forEach((x) => apps.add(x)); }
    if (kind === 'place' && id === 'computer') map.tools.forEach((t) => tools.add(t.id));
    else toolsOf(apps);
  } else if (kind === 'tool') {
    tools.add(id);
    const t = map.tools.find((x) => x.id === id);
    t?.neededByApps.forEach((x) => apps.add(x));
    t?.neededByTools.forEach((x) => tools.add(x));
    for (const a of map.agents) if (a.appIds.some((x) => apps.has(x))) agents.add(a.id);
  }
  return { agents, apps, tools };
}
