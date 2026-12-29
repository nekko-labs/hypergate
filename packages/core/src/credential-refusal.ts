import type { CredentialRefusal } from '@hypergate/shared';

/**
 * The two ways a credential asked for by id can be refused, kept apart because
 * the next step is different: "not set up" needs somebody to connect or add it,
 * "not allowed" needs the person to grant this agent access to something that
 * already exists. One sentence each, with the one next step in it.
 *
 * Whether the two may be told apart to a given caller is the daemon's call (see
 * `canDistinguish` there): an agent that cannot see ungranted ids gets the
 * generic `not_allowed` for both, so the refusal leaks nothing `credentials_list`
 * does not.
 */
export interface RefusalInput {
  id: string;
  /** The stored row's display name, when a row exists. */
  rowName?: string;
  /** Whether a credential with this id exists. */
  exists: boolean;
  /** Whether the caller may tell "missing" from "not granted". */
  distinguish: boolean;
  /** A sentence naming where to set it up, when the id maps to a sign-in. See `setupHint`. */
  hint?: string;
}

export const refusalForMissing = (input: RefusalInput): CredentialRefusal => {
  const { id } = input;
  if (input.exists || !input.distinguish) {
    const name = input.rowName ?? id;
    return {
      code: 'not_allowed',
      id,
      name,
      error: `This agent is not allowed to use "${id}". Ask the person to allow it in Hypergate (hypergate__credential_request), then run again.`,
    };
  }
  return {
    code: 'not_set_up',
    id,
    name: id,
    error: `"${id}" is not set up on this machine. ${input.hint ?? 'Ask the person to set it up in Hypergate (hypergate__credential_request), then run again.'}`,
  };
};

/** The last stderr line `hypergate run` prints for a refusal. One line, parseable. */
export const needsLine = (code: CredentialRefusal['code'], id: string, name: string): string =>
  `hypergate: ${code === 'not_set_up' ? 'needs-setup' : 'needs-access'} id=${id} name="${name.replace(/"/g, "'").replace(/[\r\n\\]/g, ' ')}"`;

/** The exit codes `hypergate run` uses for a refusal (sysexits: EX_NOPERM, EX_CONFIG). */
export const EXIT_NOT_ALLOWED = 77;
export const EXIT_NOT_SET_UP = 78;
