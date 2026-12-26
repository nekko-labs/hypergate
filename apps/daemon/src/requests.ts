import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync, rmSync } from 'node:fs';
import type { CredentialRequest, NewKeyRequest } from '@hypergate/shared';
import type { NewKeyAsk } from '@hypergate/core';

/**
 * Pending credential-access requests: the missing half of deny-by-default.
 *
 * v1.7.0 got the permission model right and the loop wrong. An agent that
 * needed a key it had not been granted got a refusal naming the app, and the
 * user got nothing at all: no signal that anything had been asked for, no way
 * to find which of fifty switches to flip. The refusal was correct and the
 * outcome was a dead end, so in practice the agent fell back to asking the
 * human to paste a secret into a chat log, which is the exact thing the vault
 * exists to stop.
 *
 * A request is the cheapest possible fix. Filing one requires nothing (an agent
 * that can reach the gateway can file, and that is fine: a request grants
 * nothing), and approving one requires the master token plus a same-origin
 * request, exactly like every other vault mutation.
 *
 * The resident daemon snapshots identifiers, time and attempt count only.
 * Resolve display names from live metadata; never trust a saved label or
 * persist agent-supplied reasons, which may contain secrets.
 *
 * A request for a key the vault does not have yet is a second kind of row here
 * (`newKeys`). It shares the cap, the lifetime and the file, and follows the
 * same rule: a custom name is the agent's words, so only the variable is saved.
 */
const TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Hard cap on pending requests. The rate is agent-controlled, so this is a
 * bound on how much memory a misbehaving one can cost. Dedupe already collapses
 * a retry loop against a single credential to one row; the cap covers the case
 * of many distinct ids.
 */
const MAX_PENDING = 50;

/** How long a dismissed new-key request stays out of the person's way. */
const DISMISS_QUIET_MS = 60 * 60 * 1000;

/** Identity of one request: one agent asking about one credential. */
const keyOf = (agentId: string, credentialId: string): string => `${agentId}\0${credentialId}`;

/** Identity of one new-key request: one agent asking for one key of one account. */
const newKeyOf = (agentId: string, ask: Pick<NewKeyAsk, 'service' | 'envVar' | 'profile'>): string =>
  [agentId, ask.service ?? '', ask.envVar, ask.profile ?? ''].join('\0');

export class CredentialRequestStore {
  private rows = new Map<string, CredentialRequest>();
  private newKeys = new Map<string, NewKeyRequest>();
  /** When the person dismissed each new-key request. Memory only. */
  private dismissed = new Map<string, number>();
  private now: () => number;
  private path?: string;

  constructor(now: () => number = Date.now, path?: string) {
    this.now = now;
    this.path = path;
  }

  restore(
    lookup: (agentId: string, credentialId: string) => { agentName: string; credentialName: string } | undefined,
    lookupNewKey: (agentId: string, key: { service?: string; envVar?: string }) => ({ agentName: string } & NewKeyAsk) | undefined = () => undefined,
  ): void {
    if (!this.path) return;
    let saved: unknown;
    try {
      saved = JSON.parse(readFileSync(this.path, 'utf8'));
    } catch {
      return;
    }
    if (!Array.isArray(saved)) return;
    const seen = new Set<string>();
    for (const item of saved.slice(-MAX_PENDING)) {
      if (!item || typeof item !== 'object') continue;
      const { id, agentId, credentialId, service, envVar, askedAt, attempts } = item;
      if (typeof id !== 'string' || !/^(req|key)-[a-f0-9-]{36}$/.test(id) || seen.has(id) ||
          typeof agentId !== 'string' || typeof askedAt !== 'string' ||
          !Number.isSafeInteger(attempts) || attempts < 1) continue;
      const age = this.now() - Date.parse(askedAt);
      if (!Number.isFinite(age) || age < 0 || age >= TTL_MS) continue;
      if (id.startsWith('key-')) {
        const known = lookupNewKey(agentId, {
          service: typeof service === 'string' ? service : undefined,
          envVar: typeof envVar === 'string' ? envVar : undefined,
        });
        if (!known) continue;
        seen.add(id);
        this.newKeys.set(newKeyOf(agentId, known), { id, agentId, askedAt, attempts, ...known });
        continue;
      }
      if (typeof credentialId !== 'string') continue;
      const names = lookup(agentId, credentialId);
      if (!names) continue;
      seen.add(id);
      this.rows.set(keyOf(agentId, credentialId), { id, agentId, credentialId, askedAt, attempts, ...names });
    }
    if (this.count() !== saved.length) this.save();
  }

  private save(): void {
    if (!this.path) return;
    const temp = this.path + '.' + randomUUID();
    try {
      const rows = [...this.rows.values()].map(({ id, agentId, credentialId, askedAt, attempts }) =>
        ({ id, agentId, credentialId, askedAt, attempts }));
      const newKeys = [...this.newKeys.values()].map(({ id, agentId, service, envVar, askedAt, attempts }) =>
        ({ id, agentId, ...(service ? { service } : { envVar }), askedAt, attempts }));
      writeFileSync(temp, JSON.stringify([...rows, ...newKeys]), { mode: 0o600, flag: 'wx' });
      renameSync(temp, this.path);
    } catch {
      try { rmSync(temp, { force: true }); } catch { /* best effort */ }
      console.warn('Could not save pending credential requests; changes may not survive restart.');
    }
  }

  /** Drop anything past its TTL. Called on every read and write. */
  private prune(): void {
    const before = this.rows.size + this.newKeys.size;
    const cutoff = this.now() - TTL_MS;
    for (const map of [this.rows, this.newKeys]) {
      for (const [key, row] of map) if (Date.parse(row.askedAt) <= cutoff) map.delete(key);
    }
    for (const [key, at] of this.dismissed) if (at <= this.now() - DISMISS_QUIET_MS) this.dismissed.delete(key);
    if (before !== this.rows.size + this.newKeys.size) this.save();
  }

  /** Make room for one more. Oldest first: the request most likely to be stale loses. */
  private evict(): void {
    if (this.rows.size + this.newKeys.size < MAX_PENDING) return;
    let oldest: { map: Map<string, unknown>; key: string; at: number } | undefined;
    for (const map of [this.rows, this.newKeys]) {
      for (const [key, row] of map) {
        const at = Date.parse(row.askedAt);
        if (!oldest || at < oldest.at) oldest = { map, key, at };
      }
    }
    oldest?.map.delete(oldest.key);
  }

  /**
   * Record that an agent wants a credential.
   *
   * Deduped on (agent, credential): a retry loop bumps `attempts` on the one
   * row instead of producing twenty. `askedAt` deliberately stays at the *first*
   * ask, so the UI can say how long the agent has been blocked rather than how
   * recently it last tried.
   */
  file(input: {
    credentialId: string;
    credentialName: string;
    agentId: string;
    agentName: string;
    reason?: string;
  }): CredentialRequest {
    this.prune();
    const key = keyOf(input.agentId, input.credentialId);
    const existing = this.rows.get(key);
    if (existing) {
      existing.attempts += 1;
      // A later ask may carry a better reason than the first (an agent that
      // hit a refusal, then asked properly with one). Never overwrite a reason
      // with nothing.
      if (input.reason?.trim()) existing.reason = input.reason.trim();
      this.save();
      return { ...existing };
    }
    this.evict();
    const row: CredentialRequest = {
      id: 'req-' + randomUUID(),
      credentialId: input.credentialId,
      credentialName: input.credentialName,
      agentId: input.agentId,
      agentName: input.agentName,
      reason: input.reason?.trim() || undefined,
      askedAt: new Date(this.now()).toISOString(),
      attempts: 1,
    };
    this.rows.set(key, row);
    this.save();
    return { ...row };
  }

  /** Pending requests, oldest first: the one waiting longest is the one to answer. */
  list(): CredentialRequest[] {
    this.prune();
    return [...this.rows.values()]
      .sort((a, b) => Date.parse(a.askedAt) - Date.parse(b.askedAt))
      .map((r) => ({ ...r }));
  }

  get(id: string): CredentialRequest | undefined {
    this.prune();
    const row = [...this.rows.values()].find((r) => r.id === id);
    return row ? { ...row } : undefined;
  }

  /** How many are waiting. Drives the nav badge. */
  count(): number {
    this.prune();
    return this.rows.size + this.newKeys.size;
  }

  /** Remove one request, however it was answered. Returns what it was. */
  resolve(id: string): CredentialRequest | undefined {
    this.prune();
    for (const [key, row] of this.rows) {
      if (row.id === id) {
        this.rows.delete(key);
        this.save();
        return { ...row };
      }
    }
    return undefined;
  }

  /**
   * Drop every request naming a credential. Called when one is deleted, so a
   * request cannot outlive the thing it asks for and offer to grant access to
   * an id that no longer exists.
   */
  forgetCredential(credentialId: string): void {
    for (const [key, row] of this.rows) {
      if (row.credentialId === credentialId) this.rows.delete(key);
    }
    this.save();
  }

  /** Same, for a deleted agent. */
  forgetAgent(agentId: string): void {
    for (const map of [this.rows, this.newKeys]) {
      for (const [key, row] of map) if (row.agentId === agentId) map.delete(key);
    }
    this.save();
  }

  // ── keys the vault does not have yet ──────────────────────────────────────

  /**
   * Record that an agent needs a key that is not stored. `dismissed` says the
   * person put this same request away within the last hour: it is listed again,
   * but the caller must not bring the window forward for it.
   */
  fileNewKey(input: NewKeyAsk & { agentId: string; agentName: string; reason?: string }): { request: NewKeyRequest; dismissed: boolean } {
    this.prune();
    const { service, envVar, name, profile, agentId, agentName, reason } = input;
    const key = newKeyOf(agentId, input);
    const dismissed = this.dismissed.has(key);
    // Naming the account later narrows the same request rather than adding one
    // (and a restart forgets the account, which is not saved).
    const broadKey = newKeyOf(agentId, { service, envVar });
    const broad = profile && !this.newKeys.has(key) ? this.newKeys.get(broadKey) : undefined;
    if (broad) {
      this.newKeys.delete(broadKey);
      this.newKeys.set(key, Object.assign(broad, { profile }));
    }
    const existing = this.newKeys.get(key);
    if (existing) {
      existing.attempts += 1;
      existing.name = name;
      if (reason) existing.reason = reason;
      this.save();
      return { request: { ...existing }, dismissed };
    }
    this.evict();
    const row: NewKeyRequest = {
      id: 'key-' + randomUUID(),
      service,
      envVar,
      name,
      profile,
      agentId,
      agentName,
      reason,
      askedAt: new Date(this.now()).toISOString(),
      attempts: 1,
    };
    this.newKeys.set(key, row);
    this.save();
    return { request: { ...row }, dismissed };
  }

  listNewKeys(): NewKeyRequest[] {
    this.prune();
    return [...this.newKeys.values()]
      .sort((a, b) => Date.parse(a.askedAt) - Date.parse(b.askedAt))
      .map((r) => ({ ...r }));
  }

  getNewKey(id: string): NewKeyRequest | undefined {
    return this.listNewKeys().find((r) => r.id === id);
  }

  /** Note that the form is being put in front of the person now. */
  markShown(id: string): void {
    for (const row of this.newKeys.values()) if (row.id === id) row.shownAt = new Date(this.now()).toISOString();
  }

  /** Remove one new-key request: the key was stored, or the person dismissed it. */
  resolveNewKey(id: string, how: 'stored' | 'dismissed'): NewKeyRequest | undefined {
    this.prune();
    for (const [key, row] of this.newKeys) {
      if (row.id !== id) continue;
      this.newKeys.delete(key);
      if (how === 'dismissed') this.dismissed.set(key, this.now());
      else this.dismissed.delete(key);
      this.save();
      return { ...row };
    }
    return undefined;
  }
}
