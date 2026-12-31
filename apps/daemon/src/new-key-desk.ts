import type {
  AgentClient,
  CreateCredentialRequest,
  CredentialMeta,
  CredentialRequestsResponse,
  SaveNewKeyRequest,
  SaveNewKeyResponse,
} from '@hypergate/shared';
import {
  agentText,
  guideForService,
  isCredentialAllowed,
  lockdownRunLine,
  matchingCredentials,
  normalisePrograms,
  parseNewKeyAsk,
  setCredentialAllowed,
} from '@hypergate/core';
import type { CredentialScope, SignInRoute } from '@hypergate/core';
import type { CredentialRequestStore } from './requests.ts';
import { consentSafeName, saveAndGrantReason } from './shell.ts';
import type { AuthorizeVerdict } from './shell.ts';

/**
 * An agent needs a key the vault does not have, and a person supplies it.
 *
 * The agent names the key; Hypergate opens its own form; the person pastes the
 * value there. So a value never passes through an agent, a tool call or a chat.
 * Asking stores nothing and grants nothing. Only `save`, behind the master
 * token and the OS prompt, does either.
 */

export type Shown = 'window' | 'notification' | 'none';

export interface NewKeyDeskDeps {
  store: CredentialRequestStore;
  vault: {
    list(): CredentialMeta[];
    ids(): string[];
    create(req: CreateCredentialRequest): CredentialMeta;
    setPrograms(id: string, programs: string[] | undefined): CredentialMeta | undefined;
  };
  agents: () => AgentClient[];
  saveAgents: (agents: AgentClient[]) => void;
  lockdown: () => boolean;
  /** Whether agents may learn the names of keys they were not granted. */
  namesVisible: () => boolean;
  authorize: (reason: string) => Promise<AuthorizeVerdict>;
  recordRefusal: (tool: string, client: string, error: string) => void;
  /** Bring the manager forward, or say how else the person was told. */
  show: (requestId: string, title: string, body: string) => Promise<Shown>;
  /** Does a sign-in cover what was asked for? Offered before any key form. */
  signInFor?: (named: { service?: string; name?: string; envVar?: string }) => SignInRoute | undefined;
  /** The manager's address, for links given to an agent. */
  baseUrl: string;
}

/** What `credential_request` answers. Never a value. */
export interface NewKeyAnswer {
  filed: boolean;
  allowed: boolean;
  /** The key to use, once it is allowed. */
  id?: string;
  url?: string;
  shown?: Shown;
  dismissed?: boolean;
  /** Set when a sign-in covers the ask, so there is no key form to wait for. */
  signIn?: { kind: 'browser' | 'cli'; target: string };
  message: string;
}

export type SaveResult =
  | { status: 200; body: SaveNewKeyResponse }
  | { status: 400 | 403 | 404 | 409; body: { error: string; consent?: 'denied' | 'error'; detail?: string } };

/** Longer than any real API key, short enough that a pasted file is refused. */
const MAX_VALUE = 16 * 1024;

export class NewKeyDesk {
  /** Requests being saved: the OS prompt is up, so a second click must not raise another. */
  private saving = new Set<string>();
  private deps: NewKeyDeskDeps;

  constructor(deps: NewKeyDeskDeps) {
    this.deps = deps;
  }

  /** An agent asks for a key by service, or by name and variable. */
  async ask(
    args: { service?: unknown; name?: unknown; envVar?: unknown; profile?: unknown; reason?: unknown },
    asker: { id: string; name: string } | undefined,
    scope: CredentialScope,
  ): Promise<NewKeyAnswer> {
    const { store, vault, lockdown, namesVisible, baseUrl } = this.deps;
    const ask = parseNewKeyAsk(args);
    const reason = agentText(args.reason, 200);
    const stored = matchingCredentials(ask, vault.list());

    // An account is a selection, not a preference. Even two granted tokens
    // can give very different answers for the same GitHub repository.
    if (ask.service === 'github' && stored.length > 1) {
      const choices = stored.filter(r => namesVisible() || isCredentialAllowed(scope, r.id))
        .map(r => `${r.id}${r.profile ? ` (${r.profile})` : ''}`);
      throw new Error('Multiple GitHub credentials match. Specify a profile or use credential_request with an exact id.' +
        (choices.length ? ` Choices: ${choices.join(', ')}.` : ''));
    }
    const usable = stored.find((r) => isCredentialAllowed(scope, r.id));
    if (usable) {
      return {
        filed: false,
        allowed: true,
        id: usable.id,
        message: `You can already use "${usable.id}". Run the command through Hypergate: ${lockdownRunLine(usable.id, asker?.id)}${
          lockdown() ? '' : ' (or call credential_env)'
        }.`,
      };
    }
    if (!asker) throw new Error('Only a connected agent can ask for a key. Add it on the Credentials page in Hypergate.');

    if (stored.length) {
      const visible = namesVisible();
      if (visible && stored.length > 1) {
        const list = stored.map((r) => `"${r.id}"${r.profile ? ` (profile ${r.profile})` : ''}`).join(', ');
        throw new Error(`Several stored keys match: ${list}. Ask again with the "id" of the one you need.`);
      }
      const row = stored[0];
      store.file({ credentialId: row.id, credentialName: row.name, agentId: asker.id, agentName: asker.name, reason });
      const url = visible ? `${baseUrl}/#credentials/${encodeURIComponent(row.id)}/request` : `${baseUrl}/#credentials`;
      return {
        filed: true,
        allowed: false,
        ...(visible ? { id: row.id } : {}),
        url,
        message: `Ask the user to approve this key at ${url}, then ask again.`,
      };
    }

    // Sign-in first: a browser sign-in (Gmail) or a CLI login covers this, so no
    // key form is filed. A sign-in that only brings a server's tools does not give
    // a command its key, so the form still opens and the answer names both.
    const route = this.deps.signInFor?.({ service: ask.service, name: ask.name, envVar: ask.envVar });
    if (route?.covers === 'commands' && !(route.kind === 'cli' && (ask.service === 'npm' || ask.service === 'github'))) {
      return { filed: false, allowed: false, signIn: { kind: route.kind, target: route.target }, message: route.instruction };
    }

    if (ask.service === 'npm' || ask.service === 'github') {
      return {
        filed: false,
        allowed: false,
        message: `The user signs in to ${ask.service === 'npm' ? 'npm' : 'GitHub'} instead of pasting a key. Call login_request with service "${ask.service}"${ask.profile && ask.service === 'github' ? ` and profile "${ask.profile}"` : ''}.`,
      };
    }

    const { request, dismissed } = store.fileNewKey({ ...ask, agentId: asker.id, agentName: asker.name, reason });
    const url = `${baseUrl}/#new-key/${request.id}`;
    if (dismissed) {
      return {
        filed: true,
        allowed: false,
        dismissed: true,
        url,
        shown: 'none',
        message: `The user dismissed this request less than an hour ago, so Hypergate did not open it again. Carry on without the key if you can. If they want to add it after all, they can do that at ${url}.`,
      };
    }
    const shown = await this.deps.show(
      request.id,
      `${asker.name} needs a key`,
      `Open Hypergate to add ${ask.service ? ask.name : ask.envVar}.`,
    );
    return {
      filed: true,
      allowed: false,
      url,
      shown,
      message:
        `${shown === 'window' ? 'Hypergate opened a form' : 'Hypergate has a form waiting'} where the user can paste this key. ` +
        `Tell them to finish it there${shown === 'window' ? '' : ` (${url})`}, then ask again. Do not ask them to paste the key into this conversation.` +
        (route?.covers === 'tools'
          ? ` If you only need ${route.label}'s tools and not this key for a command, the user can sign in to ${route.label} in Hypergate instead.`
          : ''),
    };
  }

  /** What is waiting, with anything answered another way already moved on. */
  list(): CredentialRequestsResponse {
    this.settle();
    return { requests: this.deps.store.list(), newKeys: this.deps.store.listNewKeys() };
  }

  dismiss(id: string): boolean {
    return this.deps.store.resolveNewKey(id, 'dismissed') !== undefined;
  }

  /** The person pasted the value. Store it, and grant it if they said so, or do neither. */
  async save(id: string, body: Partial<SaveNewKeyRequest>): Promise<SaveResult> {
    const { store, vault, lockdown, authorize, recordRefusal } = this.deps;
    const fail = (status: 400 | 404 | 409, error: string): SaveResult => ({ status, body: { error } });
    const request = store.getNewKey(id);
    if (!request) return fail(404, 'This request is no longer waiting.');
    const value = typeof body.value === 'string' ? body.value.trim() : '';
    if (!value) return fail(400, 'Paste the key first.');
    if (/[\r\n]/.test(value)) return fail(400, 'That has several lines, like a key file. Hypergate can only hold one-line keys for now.');
    if (value.length > MAX_VALUE) return fail(400, 'That is too long to be a key.');
    const allow = body.allow === true;
    const agentName = this.deps.agents().find((a) => a.id === request.agentId)?.name;
    if (!agentName) {
      store.resolveNewKey(id, 'stored');
      return fail(404, 'The agent that asked no longer exists.');
    }
    const base = request.service ? request.name : agentText(body.name, 60) ?? request.name;
    const name = request.profile ? `${base} (${request.profile})` : base;
    // A guide that signs in a CLI already says which programs may use the key.
    const bound = request.service && guideForService(request.service)?.clis?.length;
    const programs = bound || !Array.isArray(body.programs) ? [] : normalisePrograms(body.programs);

    if (this.saving.has(id)) return fail(409, 'Check the security prompt that is already open.');
    this.saving.add(id);
    try {
      let consent: SaveNewKeyResponse['consent'];
      // A grant always asks the OS for a person, like approving a request does.
      // Storing alone asks only under lockdown, like the Add credential form.
      // Either way it is one prompt, before anything is written.
      if (allow || lockdown()) {
        const verdict = await authorize(allow ? saveAndGrantReason(agentName, name) : `add the credential "${consentSafeName(name)}" to the vault`);
        if (!verdict.authorized && verdict.reason !== 'unavailable') {
          const why = verdict.reason === 'error' ? 'error' : 'denied';
          recordRefusal(allow ? 'credential_grant' : 'credential_create', agentName, `refused at the OS prompt (${why})`);
          return {
            status: 403,
            body: {
              error: why === 'denied' ? 'Not saved: the confirmation was refused.' : 'Not saved: the confirmation did not complete.',
              consent: why,
              detail: verdict.detail,
            },
          };
        }
        consent = verdict.authorized ? 'approved' : 'unavailable';
      }
      // The prompt can stay up for two minutes. Act only if both are still there.
      const agents = this.deps.agents();
      const agent = agents.find((a) => a.id === request.agentId);
      if (!agent || !store.getNewKey(id)) return fail(404, 'This request is no longer waiting.');

      const meta = vault.create({ name, value, service: request.service, envVar: request.envVar, profile: request.profile });
      if (programs.length) vault.setPrograms(meta.id, programs);
      if (allow) {
        agent.credentials = setCredentialAllowed(agent.credentials, meta.id, true, vault.ids());
        this.deps.saveAgents(agents);
      }
      store.resolveNewKey(id, 'stored');
      this.settle();
      return { status: 200, body: { ok: true, credentialId: meta.id, granted: isCredentialAllowed(agent.credentials, meta.id), consent } };
    } catch {
      // No detail: an error from the vault must never carry what was pasted.
      return fail(400, 'Could not store the key.');
    } finally {
      this.saving.delete(id);
    }
  }

  /**
   * A key can arrive another way: the Add credential form, a sign-in, or
   * another agent's request. Then this one is an access request, or done.
   */
  private settle(): void {
    const { store, vault, agents } = this.deps;
    const pending = store.listNewKeys();
    if (!pending.length) return;
    const rows = vault.list();
    for (const request of pending) {
      if (this.saving.has(request.id)) continue;
      const matches = matchingCredentials(request, rows);
      if (!matches.length) continue;
      store.resolveNewKey(request.id, 'stored');
      const scope = agents().find((a) => a.id === request.agentId)?.credentials;
      if (matches.some((r) => isCredentialAllowed(scope, r.id))) continue;
      store.file({
        credentialId: matches[0].id,
        credentialName: matches[0].name,
        agentId: request.agentId,
        agentName: request.agentName,
        reason: request.reason,
      });
    }
  }
}
