// Version 1 is a closed wire format: never reuse a local config or accept free-form strings.
// These are the ids of the bundled catalog snapshot (a daemon test holds them equal).
// An id Hypergate only knows from the live Vaizer pull is deliberately not portable:
// it joins this list when `npm run catalog:sync` brings it into the snapshot, in a
// release both ends can parse. Hypergate Cloud keeps its own copy of this list.
export const catalogIds = ["nekko-agent","context7","supabase","linear","figma","vercel","github","playwright","cloudflare","cloudflare-docs","atlassian","azure","aws","gcp-toolbox","higgsfield","meta-ads","freee","freee-sign","figma-devmode","filesystem","fetch","postgres","fly","nekko-vault","floop","gmail"] as const;
const catalog = new Set<string>(catalogIds);
export interface PortableSetup {
  version: 1; startMinimized: boolean; closeAction: 'ask' | 'tray' | 'quit';
  servers: { catalogId: string; enabled: boolean }[];
}
export function fields(x: unknown, keys: string[]): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x) && Object.keys(x).length === keys.length && keys.every(k => Object.hasOwn(x, k));
}
export function isSetup(x: unknown): x is PortableSetup {
  if (!fields(x,['version','startMinimized','closeAction','servers']) || x.version !== 1 || typeof x.startMinimized !== 'boolean' ||
    !['ask','tray','quit'].some(k => k === x.closeAction) || !Array.isArray(x.servers) || x.servers.length > catalog.size) return false;
  const seen = new Set<string>();
  return x.servers.every(s => {
    if (!fields(s,['catalogId','enabled']) || typeof s.catalogId !== 'string' || !catalog.has(s.catalogId) || seen.has(s.catalogId) || typeof s.enabled !== 'boolean') return false;
    seen.add(s.catalogId); return true;
  });
}
