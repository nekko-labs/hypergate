import { createHash } from 'node:crypto';
import type { OAuthAppRequirement, RegistryConnection, RegistryEntry } from '@hypergate/shared';

/**
 * The curated catalog's source of truth is Vaizer (https://vaizer.app/mcp). It
 * publishes the list at `/api/mcp-servers`; Hypergate pulls it lazily at runtime
 * and ships a generated snapshot of it (`catalog-snapshot.ts`) as the offline
 * fallback. This module is the pure half: validate a response, merge it over the
 * snapshot, and render the snapshot file.
 *
 * Validation is strict on purpose. A catalog entry becomes a command Hypergate
 * runs on the user's machine, so anything that is not plainly a program name,
 * an argument list, an image reference or an https endpoint is refused, one
 * entry at a time: a bad entry is dropped with its reason and never takes the
 * rest of the list down with it.
 */

/** The response shape this build understands. Anything else falls back to the snapshot. */
export const CATALOG_SCHEMA_VERSION = 1;

/** Where the live catalog is published. `HYPERGATE_CATALOG_URL` overrides it in the daemon. */
export const VAIZER_CATALOG_URL = 'https://vaizer.app/api/mcp-servers';

/** Bounds, so a broken or hostile response cannot balloon memory or the UI. */
const MAX_SERVERS = 500;
const MAX_CONNECTIONS = 8;
const MAX_ARGS = 64;
const MAX_REQUIRES = 32;

/** An entry the parser refused, and why. */
export interface CatalogRejection {
  /** Position in the response's `servers` array. */
  index: number;
  /** The entry's id, when it had a readable one. */
  id?: string;
  reason: string;
}

export interface ParsedCatalog {
  ok: true;
  /** Valid, addable entries, in response order, with every unknown field stripped. */
  entries: RegistryEntry[];
  /** Entries dropped as invalid. */
  rejected: CatalogRejection[];
  /** Ids listed with `addable: false`: shown on Vaizer, never offered as a one-click add. */
  unaddable: string[];
}

export type CatalogParseResult = ParsedCatalog | { ok: false; error: string };

class Invalid extends Error {}
const fail = (reason: string): never => {
  throw new Invalid(reason);
};

const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
/** A program looked up on PATH: no separators, no drive letters, no shell syntax. */
const BARE_COMMAND = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;
/** A container image reference. Starting alphanumeric keeps it from reading as a `docker run` flag. */
const IMAGE_REF = /^[A-Za-z0-9][A-Za-z0-9._\-/:@]{0,255}$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const CONTROL = /[\u0000-\u001f\u007f]/;
/**
 * Characters no catalog argument needs and a shell would act on. Hypergate
 * spawns without a shell, but a Windows `.cmd` shim (npx, uvx) runs through
 * cmd.exe, so an argument is refused rather than trusted to be escaped.
 */
const SHELL_META = /[`$&|;<>^%!"'\r\n]/;

const RUNTIMES = new Set(['process', 'docker', 'remote']);
const TRANSPORTS = new Set(['http', 'sse']);
const AUTHS = new Set(['oauth', 'token', 'none']);

const text = (value: unknown, field: string, max: number, required = false): string | undefined => {
  if (value === undefined || value === null) return required ? fail(`${field} is missing`) : undefined;
  if (typeof value !== 'string') return fail(`${field} is not a string`);
  if (required && !value.trim()) return fail(`${field} is empty`);
  if (value.length > max) return fail(`${field} is longer than ${max} characters`);
  if (CONTROL.test(value)) return fail(`${field} contains a control character`);
  return value;
};

const flag = (value: unknown, field: string): boolean | undefined => {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'boolean') return fail(`${field} is not a boolean`);
  return value;
};

const oneOf = <T extends string>(value: unknown, field: string, allowed: Set<string>): T | undefined => {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' || !allowed.has(value)) return fail(`${field} must be one of ${[...allowed].join(', ')}`);
  return value as T;
};

const isLoopbackHost = (host: string): boolean => host === 'localhost' || host === '127.0.0.1';

/**
 * True for an https URL, or a plain-http one on this machine (`localhost` /
 * `127.0.0.1`, e.g. Figma's local Dev Mode server). Never with embedded
 * credentials, which a catalog has no business shipping.
 */
export function isAllowedCatalogUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.username || url.password) return false;
  if (url.protocol === 'https:') return !!url.hostname;
  return url.protocol === 'http:' && isLoopbackHost(url.hostname);
}

const link = (value: unknown, field: string): string | undefined => {
  const url = text(value, field, 2048);
  if (url === undefined) return undefined;
  if (!isAllowedCatalogUrl(url)) fail(`${field} must be an https URL (http only for localhost)`);
  return url;
};

const stringList = (value: unknown, field: string, max: number, check: (item: string) => string | undefined): string[] | undefined => {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) return fail(`${field} is not an array`);
  if (value.length > max) return fail(`${field} has more than ${max} items`);
  return value.map((item, i) => {
    if (typeof item !== 'string') return fail(`${field}[${i}] is not a string`);
    const problem = check(item);
    if (problem) fail(`${field}[${i}] ${problem}`);
    return item;
  });
};

const argProblem = (arg: string): string | undefined => {
  if (arg.length > 512) return 'is longer than 512 characters';
  if (CONTROL.test(arg) || SHELL_META.test(arg)) return 'contains a shell metacharacter';
  return undefined;
};

const oauthApp = (value: unknown, field: string): OAuthAppRequirement | undefined => {
  if (value === undefined || value === null) return undefined;
  if (!isRecord(value)) return fail(`${field} is not an object`);
  const out: OAuthAppRequirement = { registerUrl: link(value.registerUrl, `${field}.registerUrl`) ?? fail(`${field}.registerUrl is missing`) };
  const secretRequired = flag(value.secretRequired, `${field}.secretRequired`);
  if (secretRequired !== undefined) out.secretRequired = secretRequired;
  const docsUrl = link(value.docsUrl, `${field}.docsUrl`);
  if (docsUrl !== undefined) out.docsUrl = docsUrl;
  const hint = text(value.hint, `${field}.hint`, 1000);
  if (hint !== undefined) out.hint = hint;
  return out;
};

type ConnectionFields = Omit<RegistryConnection, 'id' | 'label' | 'description'>;

/**
 * The fields that say how to connect, shared by an entry and each of its
 * `connections`, read in one fixed order so the snapshot renders byte-stable.
 */
function connectionFields(raw: Record<string, unknown>, where: string): ConnectionFields {
  const runtime = oneOf<RegistryConnection['runtime']>(raw.runtime, `${where}runtime`, RUNTIMES) ?? fail(`${where}runtime is missing`);
  const out: ConnectionFields = { runtime };

  const command = text(raw.command, `${where}command`, 64);
  if (command && !BARE_COMMAND.test(command)) fail(`${where}command must be a bare program name (no path or shell syntax)`);
  if (command !== undefined) out.command = command;
  if (runtime === 'process' && !command) fail(`${where}command is required for a process server`);
  if (runtime !== 'process' && command) fail(`${where}command must be empty for a ${runtime} server`);

  const args = stringList(raw.args, `${where}args`, MAX_ARGS, argProblem);
  if (args !== undefined) out.args = args;

  const image = text(raw.image, `${where}image`, 256);
  if (image !== undefined) {
    if (!IMAGE_REF.test(image)) fail(`${where}image is not a valid image reference`);
    out.image = image;
  }
  if (runtime === 'docker' && !image) fail(`${where}image is required for a docker server`);

  const url = link(raw.url, `${where}url`);
  if (url !== undefined) out.url = url;
  if (runtime === 'remote' && !url) fail(`${where}url is required for a remote server`);

  const transport = oneOf<NonNullable<RegistryConnection['transport']>>(raw.transport, `${where}transport`, TRANSPORTS);
  if (transport !== undefined) out.transport = transport;
  const auth = oneOf<NonNullable<RegistryConnection['auth']>>(raw.auth, `${where}auth`, AUTHS);
  if (auth !== undefined) out.auth = auth;

  const clientId = text(raw.clientId, `${where}clientId`, 256);
  if (clientId !== undefined) out.clientId = clientId;
  const scope = text(raw.scope, `${where}scope`, 512);
  if (scope !== undefined) out.scope = scope;
  const tokenLabel = text(raw.tokenLabel, `${where}tokenLabel`, 120);
  if (tokenLabel !== undefined) out.tokenLabel = tokenLabel;
  const tokenUrl = link(raw.tokenUrl, `${where}tokenUrl`);
  if (tokenUrl !== undefined) out.tokenUrl = tokenUrl;
  const requires = stringList(raw.requires, `${where}requires`, MAX_REQUIRES, (name) => (ENV_NAME.test(name) ? undefined : 'is not an environment variable name'));
  if (requires !== undefined) out.requires = requires;
  const note = text(raw.note, `${where}note`, 2000);
  if (note !== undefined) out.note = note;
  const app = oauthApp(raw.oauthApp, `${where}oauthApp`);
  if (app !== undefined) out.oauthApp = app;
  return out;
}

function connection(raw: unknown, index: number): RegistryConnection {
  const where = `connections[${index}].`;
  if (!isRecord(raw)) return fail(`connections[${index}] is not an object`);
  const id = text(raw.id, `${where}id`, 64, true)!;
  if (!SLUG.test(id)) fail(`${where}id is not a slug`);
  const label = text(raw.label, `${where}label`, 120, true)!;
  const description = text(raw.description, `${where}description`, 1000);
  const fields = connectionFields(raw, where);
  return { id, label, ...(description !== undefined ? { description } : {}), ...fields };
}

/** One catalog server, validated, or why it was refused. `unaddable` for an `addable: false` listing. */
export type CatalogServerResult = { entry: RegistryEntry } | { unaddable: string } | { reason: string; id?: string };

export function parseCatalogServer(raw: unknown): CatalogServerResult {
  const id = isRecord(raw) && typeof raw.id === 'string' ? raw.id : undefined;
  try {
    if (!isRecord(raw)) return fail('is not an object');
    const entryId = text(raw.id, 'id', 64, true)!;
    if (!SLUG.test(entryId)) fail('id is not a slug');
    if (raw.addable !== undefined && typeof raw.addable !== 'boolean') fail('addable is not a boolean');
    // A listing with nothing fixed to add (an n8n instance's own server,
    // Hypergate's gateway). Not an error: it just isn't a one-click entry.
    if (raw.addable === false) return { unaddable: entryId };

    const name = text(raw.name, 'name', 120, true)!;
    const description = text(raw.description, 'description', 2000, false) ?? '';
    const fields = connectionFields(raw, '');
    const entry: RegistryEntry = { id: entryId, name, description, ...fields, command: fields.command ?? '' };

    const homepage = link(raw.homepage, 'homepage');
    if (homepage !== undefined) entry.homepage = homepage;
    const official = flag(raw.official, 'official');
    if (official !== undefined) entry.official = official;
    const nekkoLabs = flag(raw.nekkoLabs, 'nekkoLabs');
    if (nekkoLabs !== undefined) entry.nekkoLabs = nekkoLabs;
    const recommended = flag(raw.recommended, 'recommended');
    if (recommended !== undefined) entry.recommended = recommended;

    if (raw.connections !== undefined && raw.connections !== null) {
      if (!Array.isArray(raw.connections)) fail('connections is not an array');
      const list = raw.connections as unknown[];
      if (list.length === 0 || list.length > MAX_CONNECTIONS) fail(`connections must have 1 to ${MAX_CONNECTIONS} items`);
      const connections = list.map(connection);
      if (new Set(connections.map((c) => c.id)).size !== connections.length) fail('connections has duplicate ids');
      entry.connections = connections;
    }
    return { entry: canonicalEntry(entry) };
  } catch (e) {
    if (e instanceof Invalid) return { reason: e.message, ...(id !== undefined ? { id } : {}) };
    throw e;
  }
}

/** The order an entry's fields render in. Unlisted fields never survive parsing. */
const ENTRY_ORDER = [
  'id', 'name', 'description', 'runtime', 'command', 'args', 'image', 'url', 'transport', 'auth', 'clientId', 'scope',
  'tokenLabel', 'tokenUrl', 'requires', 'homepage', 'note', 'official', 'nekkoLabs', 'recommended', 'oauthApp', 'connections',
] as const;

const canonicalEntry = (entry: RegistryEntry): RegistryEntry => {
  const out: Record<string, unknown> = {};
  for (const key of ENTRY_ORDER) if (entry[key] !== undefined) out[key] = entry[key];
  return out as unknown as RegistryEntry;
};

/**
 * Validate a whole `/api/mcp-servers` response. The envelope must be this
 * build's schema version with a `servers` array, or nothing from it is used;
 * inside it, each server stands or falls on its own.
 */
export function parseCatalogResponse(body: unknown): CatalogParseResult {
  if (!isRecord(body)) return { ok: false, error: 'response is not a JSON object' };
  if (body.schemaVersion !== CATALOG_SCHEMA_VERSION) return { ok: false, error: `unsupported schemaVersion ${JSON.stringify(body.schemaVersion)}` };
  if (!Array.isArray(body.servers)) return { ok: false, error: 'response has no servers array' };
  if (body.servers.length > MAX_SERVERS) return { ok: false, error: `response lists more than ${MAX_SERVERS} servers` };

  const entries: RegistryEntry[] = [];
  const rejected: CatalogRejection[] = [];
  const unaddable: string[] = [];
  const seen = new Set<string>();
  body.servers.forEach((raw, index) => {
    const result = parseCatalogServer(raw);
    if ('reason' in result) {
      rejected.push({ index, ...(result.id !== undefined ? { id: result.id } : {}), reason: result.reason });
      return;
    }
    const id = 'entry' in result ? result.entry.id : result.unaddable;
    if (seen.has(id)) {
      rejected.push({ index, id, reason: 'duplicate id' });
      return;
    }
    seen.add(id);
    if ('entry' in result) entries.push(result.entry);
    else unaddable.push(id);
  });
  return { ok: true, entries, rejected, unaddable };
}

/**
 * The catalog Hypergate serves: the remote list over the bundled snapshot.
 *
 * Remote wins for an id both have and adds the ids only it has. A bundled id the
 * remote does not mention is kept, so an outage or a half-published list can
 * never remove a server. The one way the remote takes a bundled entry away is
 * by naming it `addable: false` (`withdrawn`): an explicit statement that there
 * is nothing fixed to add, not an omission.
 */
export function mergeCatalog(bundled: RegistryEntry[], remote: RegistryEntry[], withdrawn: string[] = []): RegistryEntry[] {
  const remoteIds = new Set(remote.map((e) => e.id));
  const gone = new Set(withdrawn);
  return [...remote, ...bundled.filter((e) => !remoteIds.has(e.id) && !gone.has(e.id))];
}

/** A digest of the snapshot's data, so a hand edit to a value fails the generator check. */
export function catalogDigest(entries: RegistryEntry[]): string {
  return createHash('sha256').update(JSON.stringify(entries)).digest('hex');
}

/** The generated `catalog-snapshot.ts`, exactly. `scripts/sync-catalog.mjs` writes it and `--check` compares. */
export function renderCatalogSnapshot(entries: RegistryEntry[]): string {
  return [
    '// GENERATED by scripts/sync-catalog.mjs: do not edit by hand (the catalog check fails on any edit).',
    '//',
    "// Hypergate's curated MCP catalog comes from Vaizer: https://vaizer.app/mcp.",
    '// To change an entry, edit src/data/mcp-servers.ts in nekko-labs/vaizer and deploy',
    '// it, then run `npm run catalog:sync` here. The daemon pulls the live list at',
    '// runtime; this snapshot is the offline fallback.',
    `// sha256: ${catalogDigest(entries)}`,
    '',
    "import type { RegistryEntry } from '@hypergate/shared';",
    '',
    `export const CATALOG_SNAPSHOT: RegistryEntry[] = ${JSON.stringify(entries, null, 2)};`,
    '',
  ].join('\n');
}

/**
 * Read the data back out of a rendered snapshot file, for the check. Returns
 * undefined when the file is not in the generated shape at all.
 */
export function snapshotEntriesFromSource(source: string): unknown[] | undefined {
  const normalized = source.replace(/\r\n/g, '\n');
  const marker = 'export const CATALOG_SNAPSHOT: RegistryEntry[] = ';
  const start = normalized.indexOf(marker);
  if (start < 0) return undefined;
  const body = normalized.slice(start + marker.length).replace(/;\s*$/, '');
  try {
    const data = JSON.parse(body) as unknown;
    return Array.isArray(data) ? data : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether a snapshot file is exactly what the generator would write for the data
 * it holds. A hand edit changes the data, the digest no longer matches, and the
 * file stops round-tripping.
 */
export function checkCatalogSnapshot(source: string): { ok: true } | { ok: false; error: string } {
  const data = snapshotEntriesFromSource(source);
  if (!data) return { ok: false, error: 'catalog-snapshot.ts is not in the generated shape' };
  const parsed = parseCatalogResponse({ schemaVersion: CATALOG_SCHEMA_VERSION, servers: data });
  if (!parsed.ok) return { ok: false, error: parsed.error };
  if (parsed.rejected.length) return { ok: false, error: `snapshot holds invalid entries: ${parsed.rejected.map((r) => `${r.id ?? r.index}: ${r.reason}`).join('; ')}` };
  if (renderCatalogSnapshot(parsed.entries) !== source.replace(/\r\n/g, '\n'))
    return { ok: false, error: 'catalog-snapshot.ts differs from the generator output: re-run `npm run catalog:sync` instead of editing it' };
  return { ok: true };
}
