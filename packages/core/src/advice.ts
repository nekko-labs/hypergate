import type { Advice, AdvicePreference, CliCatalogEntry, RegistryEntry } from '@hypergate/shared';

/**
 * "Is this the right thing to add?" — the sentence that goes directly under a
 * search result.
 *
 * A search box that lists twenty things named `github` and says nothing about
 * them pushes the hardest decision (which of these is real?) onto the person
 * least able to answer it. Everything here turns a signal we can actually stand
 * behind into one plain sentence, and where the answer is "not this one", it
 * names what the provider recommends instead.
 *
 * The signals, and exactly how much each one proves:
 *
 * - **Curated flags.** Hand-set from vendor docs when the entry was added, which
 *   is the only source that can say "and this is the approach they point agents
 *   at". Strongest, and the reason the curated catalog exists.
 * - **A domain-verified reverse-DNS namespace** in the MCP registry
 *   (`com.atlassian/…`), which requires proving control of the domain ⇒
 *   first-party. `io.github.*` proves control of a GitHub account only.
 *   See `officialFromNamespace` in registry-search.ts.
 * - **An npm scope.** `@playwright/cli` can only be published by whoever owns the
 *   `@playwright` scope, so a scope we have tied to a vendor by hand is a real
 *   publisher check enforced by the registry, not a guess from the name.
 * - **A maintainer's own deprecation notice**, which usually names its own
 *   replacement ("use @playwright/cli instead") and is quoted rather than
 *   paraphrased.
 * - **Homebrew core**, a reviewed tap that builds from the upstream project's own
 *   release, so the formula being there means the tool is the real one — not that
 *   the vendor endorses installing it that way.
 *
 * Everything else is `unverified`, said plainly. Pure functions; no IO.
 */

/**
 * npm scopes tied to the vendor that owns them. Only scopes checked against the
 * vendor's own docs/repo belong here: the whole value of the list is that a
 * membership claim is verifiable, and one wrong row makes every row worthless.
 */
export const VENDOR_SCOPES: Record<string, string> = {
  '@playwright': 'Microsoft (Playwright)',
  '@modelcontextprotocol': 'the Model Context Protocol project',
  '@anthropic-ai': 'Anthropic',
  '@azure': 'Microsoft Azure',
  '@microsoft': 'Microsoft',
  '@cloudflare': 'Cloudflare',
  '@supabase': 'Supabase',
  '@vercel': 'Vercel',
  '@netlify': 'Netlify',
  '@google-cloud': 'Google Cloud',
  '@googleapis': 'Google',
  '@aws-sdk': 'AWS',
  '@openai': 'OpenAI',
  '@stripe': 'Stripe',
  '@sentry': 'Sentry',
  '@figma': 'Figma',
  '@linear': 'Linear',
  '@sanity': 'Sanity',
  '@shopify': 'Shopify',
  '@ionic': 'Ionic',
  '@angular': 'Angular (Google)',
  '@nestjs': 'NestJS',
  '@storybook': 'Storybook',
  '@types': 'DefinitelyTyped',
};

/**
 * Unscoped packages that *are* the vendor's, name by name.
 *
 * A scope is self-verifying; a bare name is not, so each of these was checked
 * against the project's own repository and homepage. The list has to exist at all
 * because several of the most official CLIs there are predate npm scopes — calling
 * `playwright` an unverified lookalike of Playwright would be worse than saying
 * nothing.
 */
export const VENDOR_PACKAGES: Record<string, string> = {
  playwright: 'Microsoft (Playwright)',
  'playwright-core': 'Microsoft (Playwright)',
  wrangler: 'Cloudflare',
  vercel: 'Vercel',
  supabase: 'Supabase',
};

/** The vendor behind an npm package name, when we can name one. */
export const vendorForPackage = (pkg: string): string | undefined =>
  pkg.startsWith('@') ? VENDOR_SCOPES[pkg.split('/')[0]] : VENDOR_PACKAGES[pkg];

/**
 * Where a provider's own recommendation differs from what a search turns up.
 * Each row is a service, the words a result about that service will carry, and
 * the path that service documents for agents. Applied only to results we could
 * *not* verify as first-party, so an official entry is never second-guessed.
 */
interface AlternativeRule {
  /** Matches a result's name, id, package or description. */
  match: RegExp;
  /** Why the provider's own path is better, in a clause that follows "…, but ". */
  reason: string;
  prefer: AdvicePreference;
}

export const OFFICIAL_ALTERNATIVES: AlternativeRule[] = [
  {
    match: /playwright/i,
    reason: 'Microsoft ships Playwright itself',
    prefer: {
      name: 'Playwright CLI (@playwright/cli)',
      entryId: 'playwright-cli',
      kind: 'cli',
      install: 'npm install -g @playwright/cli@latest',
      url: 'https://playwright.dev/agent-cli/introduction',
    },
  },
  {
    match: /\bgithub\b/i,
    reason: 'GitHub runs its own MCP server',
    prefer: { name: 'GitHub', entryId: 'github', kind: 'mcp', url: 'https://github.com/github/github-mcp-server' },
  },
  {
    match: /\bvercel\b/i,
    reason: 'Vercel hosts its own MCP server',
    prefer: { name: 'Vercel', entryId: 'vercel', kind: 'mcp', url: 'https://vercel.com/docs/agent-resources/vercel-mcp' },
  },
  {
    match: /\bsupabase\b/i,
    reason: 'Supabase hosts its own MCP server',
    prefer: { name: 'Supabase', entryId: 'supabase', kind: 'mcp', url: 'https://github.com/supabase/mcp' },
  },
  {
    match: /\blinear\b/i,
    reason: 'Linear hosts its own MCP server',
    prefer: { name: 'Linear', entryId: 'linear', kind: 'mcp', url: 'https://linear.app/docs/mcp' },
  },
  {
    match: /\bfigma\b/i,
    reason: 'Figma hosts its own MCP server',
    prefer: { name: 'Figma', entryId: 'figma', kind: 'mcp', url: 'https://developers.figma.com/docs/figma-mcp-server/' },
  },
  {
    match: /\bcloudflare\b/i,
    reason: 'Cloudflare runs its own MCP servers',
    prefer: { name: 'Cloudflare', entryId: 'cloudflare', kind: 'mcp', url: 'https://developers.cloudflare.com/agents/model-context-protocol/' },
  },
  {
    match: /\bcontext7\b/i,
    reason: 'Context7 hosts its own MCP server',
    prefer: { name: 'Context7', entryId: 'context7', kind: 'mcp', url: 'https://context7.com' },
  },
  {
    match: /\b(jira|confluence|atlassian)\b/i,
    reason: 'Atlassian runs its own remote MCP server',
    prefer: { name: 'Jira & Confluence', entryId: 'atlassian', kind: 'mcp', url: 'https://github.com/atlassian/atlassian-mcp-server' },
  },
  {
    match: /\bfly\.?io\b/i,
    reason: 'the Fly CLI ships an MCP server',
    prefer: { name: 'Fly.io', entryId: 'fly', kind: 'mcp', url: 'https://fly.io/docs/flyctl/mcp/' },
  },
  // freee's own server is not in the MCP registry, so without this rule a search
  // for freee shows only third-party wrappers. `\b` matters: `com.freeelatech`
  // (an unrelated memory product) must not read as freee.
  {
    match: /\bfreee\b/i,
    reason: 'freee runs its own MCP server',
    prefer: { name: 'freee', entryId: 'freee', kind: 'mcp', url: 'https://github.com/freee/freee-mcp' },
  },
  // n8n's own server is built into every n8n instance (Settings > Instance-level
  // MCP), so it can never appear in the registry at one fixed URL: without this
  // rule a search for n8n has no official row and a wrapper looks like the answer.
  {
    match: /\bn8n\b/i,
    reason: 'n8n builds its own MCP server into every n8n instance',
    prefer: { name: "n8n's instance-level MCP server", kind: 'mcp', url: 'https://docs.n8n.io/advanced-ai/accessing-n8n-mcp-server/' },
  },
  // Nekko Labs publishes under com.nekkolabs, and its products are not called
  // "nekkolabs": these are the aliases that let that namespace own a search for
  // "floop" or "hypergate", the way com.atlassian owns one for "jira".
  {
    match: /\bfloop\b/i,
    reason: 'Nekko Labs hosts Floop’s own MCP server',
    prefer: { name: 'Nekko Labs Floop', kind: 'mcp', url: 'https://floop-nekko.fly.dev/docs' },
  },
  {
    match: /\bhypergate\b/i,
    reason: 'Hypergate is made by Nekko Labs',
    prefer: { name: 'Nekko Labs Hypergate', kind: 'mcp', url: 'https://hypergate.app' },
  },
];

/**
 * Text worth matching a service name against: what the thing calls itself and
 * what it says it does, with URLs taken out.
 *
 * URLs have to go, and the reason is worth remembering: nearly every community
 * MCP server has a `github.com` homepage and a registry id like
 * `io-github-someone-notion-mcp-server`, so matching on those told every one of
 * them to go and use GitHub's official server instead. A hosting URL is not a
 * statement about which service a tool is for.
 */
const searchable = (...parts: (string | undefined)[]): string =>
  parts.filter(Boolean).join(' ').replace(/https?:\/\/\S+/g, ' ');

/** The official path for a service named in this text, if there is one. */
export const officialAlternative = (text: string): AlternativeRule | undefined =>
  OFFICIAL_ALTERNATIVES.find((rule) => rule.match.test(text));

/**
 * Does a domain-verified namespace belong to the service the entry is *about*?
 *
 * The MCP registry's namespace check proves control of a domain, and nothing more.
 * `com.atlassian/jira` and `com.mcparmory/notion` both clear it, but only the
 * first is the service's own server — and a row that says "Official" about the
 * second is telling the user something untrue in the one place they are deciding
 * who to trust. So compare the namespace's organisation label (the segment after
 * the reverse-DNS TLD) with what the entry says it is.
 */
export function namespaceMatchesEntry(namespace: string, name: string, description = ''): boolean {
  const org = namespaceOrg(namespace);
  if (!org) return false;
  return squash(searchable(name, description)).includes(org);
}

/** Lowercase letters and digits only, so `Fly.io`, `fly-io` and `flyio` compare equal. */
const squash = (text: string): string => text.replace(/[^a-z0-9]/gi, '').toLowerCase();

/** The organisation label of a reverse-DNS namespace (`com.myclawn` → `myclawn`). */
const namespaceOrg = (namespace: string): string | undefined => {
  const org = squash(namespace.split('.')[1] ?? '');
  return org.length >= 3 ? org : undefined;
};

/**
 * Does the namespace belong to *the service this entry is for*, and not just to
 * whoever wrote it?
 *
 * `namespaceMatchesEntry` alone is fooled by a publisher that names itself in its
 * own server: `com.myclawn` publishing "MyClawn n8n Workflows" mentions MyClawn,
 * so it passed, and a search for n8n showed a third party's server as n8n's
 * official one. That is the impersonation the badge exists to catch, so on top of
 * "the publisher is named" this also requires that no *other* service is:
 *
 * - **The service the person searched for.** Searching "n8n" asks "which of these
 *   is n8n's?". A result about n8n from a publisher that isn't n8n is a wrapper,
 *   however verified its domain. Aliases come from `OFFICIAL_ALTERNATIVES`, so
 *   `com.atlassian` still owns a search for "jira".
 * - **A service we know has its own server**, named in the entry, that the
 *   publisher isn't (`com.acme`'s "Acme Figma tools" is not Figma's).
 */
export function namespaceOwnsService(namespace: string, name: string, description = '', query = ''): boolean {
  const org = namespaceOrg(namespace);
  if (!org || !namespaceMatchesEntry(namespace, name, description)) return false;
  const text = searchable(name, description);
  const ownedBy = (rule: AlternativeRule): boolean => rule.match.test(org) || squash(rule.prefer.name).includes(org);

  // A named service the publisher does not own.
  if (OFFICIAL_ALTERNATIVES.some((rule) => rule.match.test(text) && !ownedBy(rule))) return false;

  for (const term of query.toLowerCase().split(/\s+/).map(squash)) {
    // Short or generic words ("mcp", "server") say nothing about whose it is.
    if (term.length < 3 || GENERIC_QUERY_WORDS.has(term)) continue;
    if (term.includes(org) || org.includes(term)) continue;
    const rule = OFFICIAL_ALTERNATIVES.find((r) => r.match.test(term));
    if (rule && ownedBy(rule)) continue;
    // The entry is about the searched service, and the publisher isn't it.
    if (squash(text).includes(term)) return false;
  }
  return true;
}

/** Search words that describe the kind of thing wanted, not whose it is. */
const GENERIC_QUERY_WORDS = new Set(['mcp', 'server', 'servers', 'cli', 'tool', 'tools', 'api', 'official', 'remote', 'local']);

/**
 * The replacement out of a maintainer's deprecation notice. npm's convention is
 * a sentence naming the successor ("use @playwright/cli instead"), which is worth
 * far more than the fact of the deprecation on its own.
 */
export function preferredFromDeprecation(notice: string): string | undefined {
  const m = notice.match(/\buse\s+`?([@\w][\w./@^~-]*)`?\s+(?:package\s+)?instead/i)
    ?? notice.match(/\b(?:replaced|superseded)\s+by\s+`?([@\w][\w./@^~-]*)`?/i)
    ?? notice.match(/\bmoved\s+to\s+`?([@\w][\w./@^~-]*)`?/i);
  const name = m?.[1]?.replace(/[.,]$/, '');
  return name && name.length > 1 ? name : undefined;
}

/** Trim a notice to something that fits under a row without losing its meaning. */
const oneLine = (text: string, max = 220): string => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

/**
 * The verdict for one MCP catalog row (curated or a live registry hit).
 * `query` is what the person searched for, when the row came from a search: it
 * is the service they are asking about, and only that service's own server may
 * be called Official in answer to it.
 */
export function adviceForServer(entry: RegistryEntry, query = ''): Advice {
  const vendor = entry.publisher;
  const haystack = searchable(entry.name, entry.description);

  if (entry.source !== 'registry') {
    // Curated: added by hand from the vendor's docs, so this is the one place
    // that can honestly say "and it's the way they recommend".
    //
    // A cross-kind alternative is *also* worth naming on an official entry — the
    // vendor sometimes ships both an MCP server and a CLI, and which one to reach
    // for depends on the harness (see the Playwright entries). Only cross-kind,
    // so an official MCP server is never told to consider itself.
    const sameVendorTool = officialAlternative(haystack);
    const alsoConsider = sameVendorTool?.prefer.kind && sameVendorTool.prefer.kind !== 'mcp' ? sameVendorTool.prefer : undefined;
    if (entry.recommended) {
      return {
        kind: 'recommended',
        message: `${entry.name}'s own server, and the connection Hypergate suggests starting with.`,
        prefer: alsoConsider,
      };
    }
    if (entry.official) {
      return {
        kind: 'official',
        message: `${entry.name}'s own server, configured the way its docs describe.`,
        prefer: alsoConsider,
      };
    }
    return {
      kind: 'community',
      message: `A community server for ${entry.name}, not published by the service itself. Read its source before you hand it credentials.`,
    };
  }

  const alternative = officialAlternative(haystack);

  if (entry.official === true) {
    // The namespace check proves a domain, so say which claim it actually backs.
    if (vendor && namespaceOwnsService(vendor, entry.name, entry.description, query)) {
      return {
        kind: 'official',
        message: `Its domain-verified namespace belongs to the service itself, and only that domain's owner can publish to it.`,
      };
    }
    return {
      kind: 'verified',
      message: `The domain-verified namespace proves who published it, not that it's the service's own server. Third-party wrappers are legitimate; check whose credentials it wants.`,
      prefer: alternative?.prefer,
    };
  }

  if (entry.official === false) {
    if (alternative) {
      return {
        kind: 'superseded',
        message: `Community server, and ${alternative.reason}. Use the official one unless you need this implementation specifically.`,
        prefer: alternative.prefer,
      };
    }
    return {
      kind: 'community',
      message: `Community server, not published by the service it connects to. Read its source before you hand it credentials.`,
    };
  }

  return {
    kind: 'unverified',
    message: alternative
      ? `Hypergate can't verify who published this, and ${alternative.reason}.`
      : "Hypergate can't verify who published this. Check the source before adding it.",
    prefer: alternative?.prefer,
  };
}

/** The verdict for one CLI row (curated, or looked up on npm or Homebrew). */
export function adviceForCli(entry: CliCatalogEntry): Advice {
  const haystack = searchable(entry.name, entry.package, entry.description);
  const alternative = officialAlternative(haystack);

  if (entry.deprecated) {
    const named = preferredFromDeprecation(entry.deprecated);
    return {
      kind: 'deprecated',
      message: `Deprecated by its maintainer: “${oneLine(entry.deprecated)}”`,
      prefer: named
        ? { name: named, kind: 'cli', install: `npm install -g ${named}@latest`, entryId: alternative?.prefer.entryId }
        : alternative?.prefer,
    };
  }

  if (entry.channel === 'curated') {
    if (entry.recommended) {
      return {
        kind: 'recommended',
        message: `${entry.publisher ? `${entry.publisher}'s own tool` : 'A first-party tool'}, and the one Hypergate suggests for this job.`,
      };
    }
    if (entry.official) {
      return { kind: 'official', message: `Distributed by ${entry.publisher ?? 'the project itself'}; this is the install its docs describe.` };
    }
  }

  const vendor = entry.package ? vendorForPackage(entry.package) : undefined;
  if (vendor) {
    return {
      kind: 'official',
      message: entry.package?.startsWith('@')
        ? `Published to the ${entry.package.split('/')[0]} npm scope, which only ${vendor} can publish to.`
        : `${vendor}'s own package, checked against its repository.`,
    };
  }

  if (entry.channel === 'brew') {
    return {
      kind: 'official',
      message: `In Homebrew core, built from the upstream project's own release. Homebrew reviews what goes in, though the project doesn't endorse this route specifically.`,
    };
  }

  // Wearing the service's name and not being it is a different thing from merely
  // mentioning it: `some-playwright-runner` invites the mistake, while a Chromatic
  // integration for Playwright is its own tool that happens to work with one. Both
  // get told where the official route is; only the first is told not to take this one.
  const impersonates = officialAlternative(searchable(entry.name, entry.package, entry.command));
  const who = entry.publisher ? ` (${entry.publisher})` : '';
  if (impersonates) {
    return {
      kind: 'superseded',
      message: `Not verifiably first-party${who}, and ${impersonates.reason}. Use the official route if what you want is the service itself.`,
      prefer: impersonates.prefer,
    };
  }

  return {
    kind: 'unverified',
    message: alternative
      ? `Hypergate can't tie this publisher${who} to a project it names. It may be exactly what you want; ${alternative.reason}, if that's what you were after.`
      : `Hypergate can't tie this publisher${who} to the project it claims to be from. Check the repository before installing.`,
    prefer: alternative?.prefer,
  };
}
