import { isValidEnvVar } from '@hypergate/shared';
import type { CredentialGuide, CredentialMeta } from '@hypergate/shared';
import { CREDENTIAL_GUIDES, guideForService } from './credential-catalog.js';
import { normaliseProfileName } from './profiles.js';

/**
 * An agent asking for a key the vault does not have: the pure half.
 *
 * The agent names the key, the person pastes the value into Hypergate's own
 * form. Everything here treats the agent's input as untrusted: links come only
 * from a guide, and a variable name that changes how programs start is refused,
 * because the person would be asked to paste text into something that runs.
 */

/** Exact names, and prefixes ending in `*`, a requested key may never use. */
export const REFUSED_ENV_VARS: readonly string[] = [
  // where programs, homes and temp files are found
  'PATH', 'PATHEXT', 'HOME', 'SHELL', 'USER', 'LOGNAME', 'PWD', 'CDPATH', 'TMPDIR', 'TMP', 'TEMP', 'XDG_*',
  'COMSPEC', 'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'PROGRAMFILES*',
  'PSMODULEPATH',
  // loaders
  'LD_*', 'DYLD_*', 'GCONV_PATH', 'GLIBC_TUNABLES', 'LOCPATH', 'MALLOC_*',
  // shells
  'ENV', 'BASH_*', 'ZDOTDIR', 'IFS', 'PS1', 'PS2', 'PS4', 'PROMPT_COMMAND', 'SHELLOPTS', 'BASHOPTS',
  // interpreters and their package managers
  'NODE_OPTIONS', 'NODE_PATH', 'NODE_REPL_EXTERNAL_MODULE', 'NODE_EXTRA_CA_CERTS', 'NODE_TLS_REJECT_UNAUTHORIZED', 'NODE_USE_ENV_PROXY',
  'NPM_CONFIG_*', 'PYTHON*', 'PIP_*', 'RUBYOPT', 'RUBYLIB', 'PERL*',
  'PHPRC', 'PHP_INI_SCAN_DIR', 'LUA_*', 'JAVA_*', 'JDK_JAVA_OPTIONS', 'CLASSPATH', 'MAVEN_OPTS', 'GRADLE_OPTS', 'GOFLAGS',
  'GOPROXY', 'RUSTC*',
  // programs that other programs launch
  'EDITOR', 'VISUAL', 'PAGER', 'BROWSER', 'LESSOPEN', 'LESSCLOSE', 'SSH_ASKPASS*', 'SSH_AUTH_SOCK', 'SUDO_*', 'DOCKER_HOST', 'DOCKER_CONFIG',
  'GIT_SSH*', 'GIT_EXEC_PATH', 'GIT_CONFIG*', 'GIT_ASKPASS', 'GIT_EDITOR', 'GIT_SEQUENCE_EDITOR', 'GIT_PAGER',
  'GIT_PROXY_COMMAND', 'GIT_EXTERNAL_DIFF', 'GIT_TEMPLATE_DIR', 'GIT_DIR', 'GIT_WORK_TREE',
  'GH_CONFIG_DIR', 'GH_HOST', 'GH_PATH', 'GH_EDITOR', 'GH_PAGER', 'GH_BROWSER', 'KUBECONFIG',
  // where traffic goes and what it trusts
  'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'FTP_PROXY', 'NO_PROXY', 'SSL_CERT_*', 'CURL_CA_BUNDLE', 'CURL_HOME', 'REQUESTS_CA_BUNDLE',
  // ours
  'HYPERGATE_*',
];

/** Package managers whose variables are settings, except the ones that hold a key (`CARGO_REGISTRY_TOKEN`). */
const TOOL_SETTINGS = /^(BUN|BUNDLE|CARGO|DENO|GEM|UV|YARN)_(?!.*(TOKEN|KEY|PASSWORD|SECRET)$)/;

/** Whether a variable changes how programs start rather than carrying a key. */
export const isRefusedEnvVar = (name: string): boolean => {
  const n = name.trim().toUpperCase();
  if (TOOL_SETTINGS.test(n)) return true;
  return REFUSED_ENV_VARS.some((r) => (r.endsWith('*') ? n.startsWith(r.slice(0, -1)) : n === r));
};

/** The key an agent asked for, checked. `service` is set only when a guide covers it. */
export interface NewKeyAsk {
  service?: string;
  envVar: string;
  /** The guide's name, or the agent's own words when there is no guide. */
  name: string;
  profile?: string;
}

/** Characters that must not reach the form: C0 and C1 controls, and text-direction overrides. */
// eslint-disable-next-line no-control-regex
const UNSAFE_TEXT = /[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/g;

/** One line of an agent's words, safe to show as text. */
export const agentText = (input: unknown, cap: number): string | undefined => {
  if (typeof input !== 'string') return undefined;
  return input.replace(UNSAFE_TEXT, ' ').replace(/\s+/g, ' ').trim().slice(0, cap) || undefined;
};

/** A guide by service id, by the CLI it signs in (`flyctl`), or by the variable it fills. */
const findGuide = (service: string): CredentialGuide | undefined => {
  const s = service.trim().toLowerCase();
  return guideForService(s) ?? CREDENTIAL_GUIDES.find((g) => g.clis?.includes(s));
};
const guideForEnvVar = (envVar: string): CredentialGuide | undefined =>
  CREDENTIAL_GUIDES.find((g) => g.envVar === envVar || g.aliases?.includes(envVar));

/** The two ways to name a key that is not stored, for error messages. */
export const NEW_KEY_FORMS =
  'To ask for a key that is not stored yet, pass "service" (such as "fly") when Hypergate has a guide for it, or "name" and "envVar" (such as "ACME_API_KEY") for any other key.';

/**
 * Read an agent's request for a key. Throws with a message the agent can act on.
 *
 * A custom variable that a guide covers becomes that guide's key, so the
 * person sees the guide's name and link instead of the agent's wording.
 */
export const parseNewKeyAsk = (args: { service?: unknown; name?: unknown; envVar?: unknown; profile?: unknown }): NewKeyAsk => {
  let profile: string | undefined;
  if (args.profile !== undefined) {
    profile = typeof args.profile === 'string' ? normaliseProfileName(args.profile) : undefined;
    if (!profile) throw new Error('profile must be a short lowercase name like nekko-labs');
  }
  const fromGuide = (g: CredentialGuide): NewKeyAsk => ({ service: g.service, envVar: g.envVar, name: g.name, profile });

  if (typeof args.service === 'string' && args.service.trim()) {
    const guide = findGuide(args.service);
    if (!guide) throw new Error(`Hypergate has no guide for "${agentText(args.service, 64) ?? ''}". Pass "name" and "envVar" instead, such as {"name": "Acme API key", "envVar": "ACME_API_KEY"}.`);
    return fromGuide(guide);
  }
  const envVar = typeof args.envVar === 'string' ? args.envVar.trim() : '';
  const name = agentText(args.name, 60);
  if (!envVar || !name) throw new Error(NEW_KEY_FORMS);
  if (!isValidEnvVar(envVar)) throw new Error('envVar must look like ACME_API_KEY (A-Z, 0-9, _).');
  if (isRefusedEnvVar(envVar)) throw new Error(`"${envVar}" changes how programs run, so Hypergate does not store a key under it.`);
  const guide = guideForEnvVar(envVar);
  return guide ? fromGuide(guide) : { envVar, name, profile };
};

/**
 * Stored credentials that already are the key being asked for. A named profile
 * means that account and no other; without one, any account matches.
 */
export const matchingCredentials = <T extends Pick<CredentialMeta, 'service' | 'envVar' | 'profile' | 'expiresAt'>>(
  ask: Pick<NewKeyAsk, 'service' | 'envVar' | 'profile'>,
  rows: readonly T[],
  now: number = Date.now(),
): T[] =>
  rows.filter((r) => {
    if (r.expiresAt && Date.parse(r.expiresAt) <= now) return false;
    if (ask.profile && r.profile !== ask.profile) return false;
    return (ask.service !== undefined && r.service === ask.service) || r.envVar === ask.envVar;
  });
