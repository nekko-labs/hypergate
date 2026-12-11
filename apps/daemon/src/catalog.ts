import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { REGISTRY, VAIZER_CATALOG_URL, isAllowedCatalogUrl, mergeCatalog, parseCatalogResponse, type ParsedCatalog } from '@hypergate/core';
import type { RegistryEntry } from '@hypergate/shared';

/**
 * The curated MCP catalog, pulled from Vaizer and merged over the bundled snapshot.
 *
 * Lazy, like popularity and update checks: nothing is fetched until something
 * asks for the catalog (SPEC §1: no network on boot). A good response is cached
 * to `<data dir>/catalog.json` for six hours and revalidated with its ETag. Any
 * failure (offline, a 5xx, a schema this build doesn't know) logs once and
 * falls back to the cache, then to the snapshot, so the catalog always answers.
 *
 *   HYPERGATE_CATALOG_URL        another endpoint (a preview deploy, a test server)
 *   HYPERGATE_NO_REMOTE_CATALOG  `1` = snapshot only, never touch the network
 */

/** How long a fetched catalog is fresh before the next read revalidates it. */
export const CATALOG_TTL_MS = 6 * 60 * 60 * 1000;
/** Budget for one fetch. The snapshot answers if it runs out. */
export const CATALOG_TIMEOUT_MS = 5000;
/** How long a failed fetch holds off the next attempt. */
export const RETRY_AFTER_FAILURE_MS = 5 * 60 * 1000;
/** Far beyond the real list (tens of KB); a response past this is refused unread. */
const MAX_BODY_BYTES = 2 * 1024 * 1024;

/** What `catalog.json` holds. The raw body is kept so each load re-validates it with the current rules. */
interface CatalogCache {
  url: string;
  fetchedAt: number;
  etag?: string;
  body: unknown;
}

export type CatalogSource = 'remote' | 'cache' | 'snapshot';

export interface RemoteCatalogOptions {
  dataDir: string;
  url?: string;
  disabled?: boolean;
  ttlMs?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  log?: (line: string) => void;
  now?: () => number;
  bundled?: RegistryEntry[];
}

export class RemoteCatalog {
  readonly url: string;
  readonly disabled: boolean;
  private readonly path: string;
  private readonly ttl: number;
  private readonly timeout: number;
  private readonly fetchImpl: typeof fetch;
  private readonly log: (line: string) => void;
  private readonly now: () => number;
  private readonly bundled: RegistryEntry[];
  private cache: CatalogCache | undefined;
  private parsed: ParsedCatalog | undefined;
  private loaded = false;
  private inflight: Promise<void> | undefined;
  private warned = false;
  private failedAt: number | undefined;
  private lastSource: CatalogSource = 'snapshot';

  constructor(opts: RemoteCatalogOptions) {
    const configured = opts.url?.trim() || VAIZER_CATALOG_URL;
    this.url = configured;
    // A catalog URL that isn't https (or loopback http) is refused outright, the
    // same rule the entries' own endpoints follow: the snapshot serves instead.
    this.disabled = !!opts.disabled || !isAllowedCatalogUrl(configured);
    this.path = join(opts.dataDir, 'catalog.json');
    this.ttl = opts.ttlMs ?? CATALOG_TTL_MS;
    this.timeout = opts.timeoutMs ?? CATALOG_TIMEOUT_MS;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.log = opts.log ?? ((line) => process.stderr.write(`${line}\n`));
    this.now = opts.now ?? Date.now;
    this.bundled = opts.bundled ?? REGISTRY;
    if (!opts.disabled && this.disabled) this.log(`[catalog] ignoring ${configured}: the catalog URL must be https (http only for localhost); using the bundled catalog`);
  }

  /** Where the entries `entries()` returns came from. */
  get source(): CatalogSource {
    return this.disabled ? 'snapshot' : this.lastSource;
  }

  /**
   * The merged catalog from what is already known (memory, then disk), with no
   * network. For callers that must stay offline or synchronous.
   */
  entries(): RegistryEntry[] {
    if (this.disabled) return this.bundled;
    this.loadFromDisk();
    if (!this.parsed) return this.bundled;
    return mergeCatalog(this.bundled, this.parsed.entries, this.parsed.unaddable);
  }

  /**
   * The merged catalog, fetching first when there is nothing cached and
   * revalidating in the background when the cache is stale. Never throws.
   */
  async get(): Promise<RegistryEntry[]> {
    if (this.disabled) return this.bundled;
    this.loadFromDisk();
    const fresh = this.cache && this.now() - this.cache.fetchedAt < this.ttl;
    // After a failure, give it a few minutes before trying again, so an outage
    // costs one timeout rather than one per catalog read.
    const backingOff = this.failedAt !== undefined && this.now() - this.failedAt < RETRY_AFTER_FAILURE_MS;
    if (!fresh && !backingOff) {
      const refresh = this.refresh();
      // With nothing usable yet, wait (bounded by the timeout) so the first
      // open shows the live list; with a stale copy, serve it and refresh behind.
      if (!this.parsed) await refresh;
    }
    return this.entries();
  }

  /** Fetch now (deduplicated). Resolves whether or not the fetch worked. */
  refresh(): Promise<void> {
    if (this.disabled) return Promise.resolve();
    this.inflight ??= this.fetchOnce().finally(() => {
      this.inflight = undefined;
    });
    return this.inflight;
  }

  private loadFromDisk(): void {
    if (this.loaded) return;
    this.loaded = true;
    let cache: CatalogCache | undefined;
    try {
      cache = JSON.parse(readFileSync(this.path, 'utf8')) as CatalogCache;
    } catch {
      return; // none yet, or unreadable: the snapshot serves
    }
    // A cache written for another URL (a test server, a preview) is not this catalog.
    if (!cache || cache.url !== this.url || typeof cache.fetchedAt !== 'number') return;
    const parsed = parseCatalogResponse(cache.body);
    if (!parsed.ok) return;
    this.cache = cache;
    this.parsed = parsed;
    this.lastSource = 'cache';
  }

  private async fetchOnce(): Promise<void> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.timeout);
    try {
      const headers: Record<string, string> = { Accept: 'application/json', 'User-Agent': 'hypergate' };
      if (this.cache?.etag) headers['If-None-Match'] = this.cache.etag;
      const res = await this.fetchImpl(this.url, { headers, signal: ctrl.signal });
      if (res.url && !isAllowedCatalogUrl(res.url)) throw new Error(`redirected to ${res.url}`);
      if (res.status === 304 && this.cache) {
        this.cache = { ...this.cache, fetchedAt: this.now() };
        this.save(this.cache);
        this.lastSource = 'remote';
        this.warned = false;
        this.failedAt = undefined;
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const declared = Number(res.headers.get('content-length'));
      if (declared > MAX_BODY_BYTES) throw new Error('response too large');
      const raw = await res.text();
      if (raw.length > MAX_BODY_BYTES) throw new Error('response too large');
      const body = JSON.parse(raw) as unknown;
      const parsed = parseCatalogResponse(body);
      if (!parsed.ok) throw new Error(parsed.error);
      if (parsed.rejected.length) {
        this.log(`[catalog] dropped ${parsed.rejected.length} invalid entr${parsed.rejected.length === 1 ? 'y' : 'ies'} from ${this.url}: ${parsed.rejected.map((r) => `${r.id ?? `#${r.index}`} (${r.reason})`).join('; ')}`);
      }
      const etag = res.headers.get('etag') ?? undefined;
      this.cache = { url: this.url, fetchedAt: this.now(), ...(etag ? { etag } : {}), body };
      this.parsed = parsed;
      this.lastSource = 'remote';
      this.warned = false;
      this.failedAt = undefined;
      this.save(this.cache);
    } catch (e) {
      this.failedAt = this.now();
      // Once per outage, not once per catalog read.
      if (!this.warned) {
        this.warned = true;
        const why = ctrl.signal.aborted ? `timed out after ${this.timeout}ms` : e instanceof Error ? e.message : String(e);
        this.log(`[catalog] could not fetch ${this.url} (${why}); using the ${this.parsed ? 'cached' : 'bundled'} catalog`);
      }
    } finally {
      clearTimeout(timer);
    }
  }

  private save(cache: CatalogCache): void {
    try {
      mkdirSync(join(this.path, '..'), { recursive: true });
      const tmp = `${this.path}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(cache));
      renameSync(tmp, this.path);
    } catch {
      /* best-effort: the in-memory copy still serves this run */
    }
  }
}

/** The daemon's catalog, configured from the environment. */
export const catalogFromEnv = (dataDir: string, env: NodeJS.ProcessEnv = process.env): RemoteCatalog =>
  new RemoteCatalog({
    dataDir,
    url: env.HYPERGATE_CATALOG_URL,
    disabled: env.HYPERGATE_NO_REMOTE_CATALOG === '1',
  });
