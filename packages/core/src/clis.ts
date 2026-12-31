import type { CliCatalogEntry, CliInstallOption, CliTool } from '@hypergate/shared';

/**
 * Command-line tools Hypergate knows about, hand-verified against each project's
 * own docs. Two jobs:
 *
 * 1. **Detection** — which of these is on this machine, so you know whether a
 *    given MCP server can run before you add it (runtimes, package runners, the
 *    Docker engine, the cloud CLIs the catalog's servers shell out to).
 * 2. **Installing** — the curated half of the CLI catalog. These sort ahead of
 *    anything looked up online (see cli-search.ts) because they are the only rows
 *    where "official" and "recommended" were checked by a person against the
 *    vendor's documentation.
 *
 * `official`/`publisher` say who distributes the tool; `recommended` marks the
 * short list worth having for agent work. This is pure data — the daemon does the
 * PATH lookup, the `--version` probe, and any network lookup.
 */

/** Curated tools, in a fixed order that puts the agent-facing ones first. */
export const KNOWN_CLIS: CliTool[] = [
  // ── Agent tooling (what an agent driving this machine actually reaches for) ──
  {
    id: 'playwright-cli',
    name: 'Playwright CLI',
    command: 'playwright-cli',
    category: 'testing',
    description: 'Drive a real browser from an agent: navigate, click, fill, assert, screenshot. Writes page state to disk instead of streaming it into the context window, which is why it costs a fraction of the tokens the MCP server does.',
    homepage: 'https://playwright.dev/agent-cli/introduction',
    install: 'npm install -g @playwright/cli@latest',
    official: true,
    recommended: true,
    publisher: 'Microsoft (Playwright)',
  },
  {
    id: 'claude',
    name: 'Claude Code',
    command: 'claude',
    category: 'mcp',
    description: "Anthropic's command-line coding assistant.",
    homepage: 'https://code.claude.com/docs/en/setup',
    install: 'curl -fsSL https://claude.ai/install.sh | bash',
    official: true,
    recommended: true,
    publisher: 'Anthropic',
  },
  {
    // Google retired Google-account sign-in for Gemini CLI on June 18, 2026;
    // Antigravity CLI is where a Google AI Pro/Ultra plan now runs from a
    // terminal, and `agy acp` is how other apps drive it on that plan.
    id: 'antigravity',
    name: 'Antigravity CLI',
    command: 'agy',
    category: 'mcp',
    description:
      "Google's terminal agent. Runs Gemini on your Google AI Pro/Ultra plan from the shell, and `agy acp` lets editors and apps drive it over the Agent Client Protocol.",
    homepage: 'https://antigravity.google/docs/getting-started?tab=cli',
    install: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
    official: true,
    recommended: true,
    publisher: 'Google',
    auth: {
      command: 'agy',
      note: 'Interactive: the first run asks for a theme and workspace trust, then opens the browser for Google sign-in.',
    },
  },
  {
    id: 'nekko-agent',
    name: 'Nekko Agent',
    command: 'nekko-agent',
    category: 'mcp',
    description: "Nekko Agent CLI, exposes this machine's local agent as an MCP server (`nekko-agent mcp`).",
    homepage: 'https://github.com/nekko-labs/nekko-agent',
    install: 'npm i -g nekko-agent',
    official: true,
    publisher: 'Nekko Labs',
  },
  {
    id: 'nekko-vault-mcp',
    name: 'Nekko Vault MCP',
    command: 'nekko-vault-mcp',
    category: 'mcp',
    description: 'Nekko Notes vault as an MCP server (memory + RAG).',
    homepage: 'https://github.com/nekko-labs/nekko-notes',
    install: 'Ships with Nekko Notes',
    official: true,
    publisher: 'Nekko Labs',
  },

  // ── Runtimes & package runners (what most catalog servers spawn) ────────────
  { id: 'node', name: 'Node.js', command: 'node', category: 'runtime', description: 'JavaScript runtime — required by every `npx` MCP server.', homepage: 'https://nodejs.org', install: 'https://nodejs.org (or nvm/fnm/volta)', official: true, recommended: true, publisher: 'OpenJS Foundation' },
  { id: 'npx', name: 'npx', command: 'npx', category: 'package', description: 'Runs npm-packaged MCP servers (ships with Node.js).', homepage: 'https://docs.npmjs.com/cli/commands/npx', install: 'Comes with Node.js', official: true, publisher: 'npm' },
  { id: 'npm', name: 'npm', command: 'npm', category: 'package', description: 'Node package manager (ships with Node.js).', homepage: 'https://www.npmjs.com', install: 'Comes with Node.js', official: true, publisher: 'npm' },
  { id: 'bun', name: 'Bun', command: 'bun', category: 'runtime', description: 'Fast JS runtime; Hypergate itself runs under it.', homepage: 'https://bun.sh', install: 'https://bun.sh', official: true, publisher: 'Oven' },
  { id: 'deno', name: 'Deno', command: 'deno', category: 'runtime', description: 'Secure TypeScript/JS runtime used by some MCP servers.', homepage: 'https://deno.com', install: 'https://deno.com', official: true, publisher: 'Deno Land' },
  { id: 'python', name: 'Python', command: 'python', category: 'runtime', description: 'Python runtime — required by Python (uvx) MCP servers.', homepage: 'https://www.python.org', install: 'https://www.python.org/downloads/', official: true, publisher: 'Python Software Foundation' },
  { id: 'uv', name: 'uv', command: 'uv', category: 'package', description: 'Fast Python package manager from Astral.', homepage: 'https://docs.astral.sh/uv/', install: 'https://docs.astral.sh/uv/getting-started/installation/', official: true, recommended: true, publisher: 'Astral' },
  { id: 'uvx', name: 'uvx', command: 'uvx', category: 'package', description: 'Runs Python-packaged MCP servers (e.g. AWS Labs); ships with uv.', homepage: 'https://docs.astral.sh/uv/', install: 'Comes with uv', official: true, publisher: 'Astral' },
  { id: 'pipx', name: 'pipx', command: 'pipx', category: 'package', description: 'Install/run Python CLI apps in isolated envs.', homepage: 'https://pipx.pypa.io', install: 'https://pipx.pypa.io/stable/installation/', official: true, publisher: 'PyPA' },

  // Container engine (the Docker runtime)
  { id: 'docker', name: 'Docker', command: 'docker', category: 'container', description: "Container engine — powers Hypergate's opt-in Docker isolation and the GCP Toolbox entry.", homepage: 'https://www.docker.com', install: 'https://docs.docker.com/get-docker/', official: true, publisher: 'Docker', auth: { command: 'docker login', note: 'Interactive: it reads credentials or a device code confirmation from the terminal.' } },

  // Version control
  { id: 'git', name: 'Git', command: 'git', category: 'vcs', description: 'Version control — needed to clone/build servers from source.', homepage: 'https://git-scm.com', install: 'https://git-scm.com/downloads', official: true, publisher: 'Git' },
  { id: 'gh', name: 'GitHub CLI', command: 'gh', category: 'vcs', description: 'GitHub from the terminal (auth, PRs, issues).', homepage: 'https://cli.github.com', install: 'https://cli.github.com', official: true, publisher: 'GitHub', auth: { command: 'gh auth login', note: 'Interactive: it asks which account and protocol before opening the browser.' } },

  // Cloud CLIs used by catalog servers
  { id: 'neon', name: 'Neon CLI', command: 'neon', category: 'cloud', description: 'Manage Neon Postgres projects and branches.', homepage: 'https://neon.com/docs/reference/cli-install', install: 'npm install -g neon@latest', publisher: 'Neon', auth: { command: 'neon login', note: 'Opens a browser. Vercel-managed accounts require an API key instead.' } },
  { id: 'flyctl', name: 'Fly CLI', command: 'flyctl', category: 'cloud', description: 'Fly.io CLI — required by the Fly.io catalog server.', homepage: 'https://fly.io/docs/flyctl/', install: 'https://fly.io/docs/flyctl/install/', official: true, publisher: 'Fly.io', auth: { command: 'flyctl auth login', runnable: true } },
  { id: 'wrangler', name: 'Wrangler', command: 'wrangler', category: 'cloud', description: 'Cloudflare Workers CLI.', homepage: 'https://developers.cloudflare.com/workers/wrangler/', install: 'npm install -g wrangler', official: true, publisher: 'Cloudflare', auth: { command: 'wrangler login', runnable: true } },
  { id: 'vercel', name: 'Vercel CLI', command: 'vercel', category: 'cloud', description: 'Deploy and manage Vercel projects.', homepage: 'https://vercel.com/docs/cli', install: 'npm install -g vercel', official: true, publisher: 'Vercel', auth: { command: 'vercel login', note: 'Interactive: it asks how you want to sign in.' } },
  { id: 'supabase', name: 'Supabase CLI', command: 'supabase', category: 'cloud', description: 'Local Supabase dev + project management.', homepage: 'https://supabase.com/docs/guides/local-development', install: 'https://supabase.com/docs/guides/local-development', official: true, publisher: 'Supabase', auth: { command: 'supabase login', note: 'Interactive: it waits for a keypress and can ask for a token.' } },
  { id: 'aws', name: 'AWS CLI', command: 'aws', category: 'cloud', description: 'Amazon Web Services CLI (auth/profiles for AWS servers).', homepage: 'https://aws.amazon.com/cli/', install: 'https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html', official: true, publisher: 'AWS', auth: { command: 'aws configure', note: 'Interactive: it prompts for the key pair and region.' } },
  { id: 'az', name: 'Azure CLI', command: 'az', category: 'cloud', description: 'Microsoft Azure CLI — `az login` authenticates the Azure server.', homepage: 'https://learn.microsoft.com/cli/azure/', install: 'https://learn.microsoft.com/cli/azure/install-azure-cli', official: true, publisher: 'Microsoft', auth: { command: 'az login', runnable: true } },
  { id: 'gcloud', name: 'Google Cloud CLI', command: 'gcloud', category: 'cloud', description: 'Google Cloud CLI (auth/config for GCP servers).', homepage: 'https://cloud.google.com/sdk/gcloud', install: 'https://cloud.google.com/sdk/docs/install', official: true, publisher: 'Google', auth: { command: 'gcloud auth login', note: 'Opens the browser, but wants an interactive terminal to confirm.' } },
];

export const knownCli = (id: string): CliTool | undefined => KNOWN_CLIS.find((c) => c.id === id);

/**
 * Extra install routes for curated tools, per platform. `install` on the entry is
 * the primary route (and stays the one the CLI prints); these are the alternatives
 * a given machine may prefer — a Windows user has no `brew`, and telling them to
 * open a download page when `winget` would do it is worse advice.
 *
 * Only commands taken from the vendor's own install docs belong here.
 */
const EXTRA_INSTALLS: Record<string, CliInstallOption[]> = {
  // Anthropic documents four routes and leads with the native script; Homebrew
  // and WinGet are the system-manager ones, and npm installs the same binary.
  claude: [
    { label: 'PowerShell', command: 'powershell -c "irm https://claude.ai/install.ps1 | iex"', platforms: ['win32'] },
    { label: 'Homebrew', command: 'brew install --cask claude-code', platforms: ['darwin'] },
    { label: 'winget', command: 'winget install Anthropic.ClaudeCode', platforms: ['win32'] },
    { label: 'npm', command: 'npm install -g @anthropic-ai/claude-code' },
  ],
  // Google documents only its own installer scripts (no winget, Homebrew or npm).
  antigravity: [
    { label: 'PowerShell', command: 'powershell -c "irm https://antigravity.google/cli/install.ps1 | iex"', platforms: ['win32'] },
  ],
  node: [
    { label: 'winget', command: 'winget install OpenJS.NodeJS.LTS', platforms: ['win32'] },
    { label: 'Homebrew', command: 'brew install node', platforms: ['darwin', 'linux'] },
  ],
  bun: [
    // Bun's docs write this without a scheme; `irm` would then resolve it over
    // http and follow the redirect. Naming https explicitly is the same install
    // and is what lets the host be verified before anything is executed.
    { label: 'PowerShell', command: 'powershell -c "irm https://bun.sh/install.ps1 | iex"', platforms: ['win32'] },
    { label: 'shell', command: 'curl -fsSL https://bun.sh/install | bash', platforms: ['darwin', 'linux'] },
    // Bun's docs name their own tap rather than the homebrew-core formula of the
    // same name, so the route says what the vendor says.
    { label: 'Homebrew', command: 'brew install oven-sh/bun/bun', platforms: ['darwin', 'linux'] },
  ],
  deno: [
    { label: 'PowerShell', command: 'powershell -c "irm https://deno.land/install.ps1 | iex"', platforms: ['win32'] },
    { label: 'shell', command: 'curl -fsSL https://deno.land/install.sh | sh', platforms: ['darwin', 'linux'] },
    { label: 'Homebrew', command: 'brew install deno', platforms: ['darwin', 'linux'] },
  ],
  python: [
    { label: 'winget', command: 'winget install Python.Python.3.13', platforms: ['win32'] },
    { label: 'Homebrew', command: 'brew install python', platforms: ['darwin', 'linux'] },
  ],
  uv: [
    { label: 'PowerShell', command: 'powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"', platforms: ['win32'] },
    { label: 'shell', command: 'curl -LsSf https://astral.sh/uv/install.sh | sh', platforms: ['darwin', 'linux'] },
    { label: 'Homebrew', command: 'brew install uv', platforms: ['darwin', 'linux'] },
  ],
  pipx: [{ label: 'Homebrew', command: 'brew install pipx', platforms: ['darwin', 'linux'] }],
  docker: [
    { label: 'winget', command: 'winget install Docker.DockerDesktop', platforms: ['win32'] },
    { label: 'Homebrew', command: 'brew install --cask docker', platforms: ['darwin'] },
  ],
  git: [
    { label: 'winget', command: 'winget install Git.Git', platforms: ['win32'] },
    { label: 'Homebrew', command: 'brew install git', platforms: ['darwin', 'linux'] },
  ],
  gh: [
    { label: 'winget', command: 'winget install GitHub.cli', platforms: ['win32'] },
    { label: 'Scoop', command: 'scoop install gh', platforms: ['win32'] },
    { label: 'Homebrew', command: 'brew install gh', platforms: ['darwin', 'linux'] },
  ],
  flyctl: [
    { label: 'PowerShell', command: 'powershell -c "iwr https://fly.io/install.ps1 -useb | iex"', platforms: ['win32'] },
    { label: 'shell', command: 'curl -L https://fly.io/install.sh | sh', platforms: ['darwin', 'linux'] },
    { label: 'Homebrew', command: 'brew install flyctl', platforms: ['darwin', 'linux'] },
  ],
  aws: [
    { label: 'winget', command: 'winget install Amazon.AWSCLI', platforms: ['win32'] },
    { label: 'Homebrew', command: 'brew install awscli', platforms: ['darwin', 'linux'] },
  ],
  az: [
    { label: 'winget', command: 'winget install Microsoft.AzureCLI', platforms: ['win32'] },
    { label: 'Homebrew', command: 'brew install azure-cli', platforms: ['darwin', 'linux'] },
  ],
  gcloud: [{ label: 'Homebrew', command: 'brew install --cask google-cloud-sdk', platforms: ['darwin'] }],
  supabase: [
    { label: 'Scoop', command: 'scoop install supabase', platforms: ['win32'] },
    { label: 'Homebrew', command: 'brew install supabase/tap/supabase', platforms: ['darwin', 'linux'] },
  ],
};

/**
 * Every install command in this file that is a vendor script rather than an
 * argv list, frozen at module load.
 *
 * This is the outer gate on running one: `parseCuratedScript` executes a script
 * only when the string is byte-identical to a member of this set, so nothing
 * from a registry lookup, an agent's request body, or a user's search can reach
 * a shell however well it imitates the grammar. Adding a route here is a
 * reviewable diff in the curated data, which is the only place it belongs.
 */
export const CURATED_SCRIPT_COMMANDS: ReadonlySet<string> = new Set(
  [...KNOWN_CLIS.map((t) => t.install), ...Object.values(EXTRA_INSTALLS).flat().map((o) => o.command)]
    .filter((c): c is string => !!c)
    .map((c) => c.trim())
    .filter((c) => c.includes('|')),
);

/** npm packages the curated commands come from, so a lookup can de-duplicate them. */
const CURATED_PACKAGES: Record<string, string> = {
  'playwright-cli': '@playwright/cli',
  claude: '@anthropic-ai/claude-code',
  neon: 'neon',
  wrangler: 'wrangler',
  vercel: 'vercel',
};

/** Does the tool answer to this search text? Name, command, description, package. */
export const matchesCli = (tool: CliTool, query: string): boolean => {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  const pkg = CURATED_PACKAGES[tool.id] ?? '';
  return [tool.name, tool.command, tool.description, tool.id, pkg].some((field) => field.toLowerCase().includes(needle));
};

/**
 * A curated tool as a catalog entry, with the install routes that apply to this
 * platform first. `platform` is Node's `process.platform`; an unknown one simply
 * gets the primary route.
 */
export function cliCatalogEntry(tool: CliTool, platform?: string): CliCatalogEntry {
  const primary = tool.install?.trim();
  const isUrl = !!primary && /^https?:\/\//i.test(primary);
  // A piped primary is a script for one shell family: `curl ... | bash` cannot run
  // under cmd.exe, and `powershell ...` is not the route to offer on macOS/Linux.
  // Both script routes share the manager id `script`, so a route left in the list
  // for the wrong platform can be picked by `chooseInstall` ahead of the right one.
  const wrongShell =
    !!platform && !!primary?.includes('|') && (/^powershell/i.test(primary) ? platform !== 'win32' : platform === 'win32');
  const isCommand = !!primary && !isUrl && !wrongShell && /^(npm|npx|pnpm|yarn|bun|brew|pipx|pip|winget|scoop|choco|apt|cargo|go|curl|powershell) /i.test(primary);
  const extras = (EXTRA_INSTALLS[tool.id] ?? []).filter((option) => !platform || !option.platforms || option.platforms.includes(platform));
  // A piped primary is a vendor script; label it the way the extras do
  // (`shell` / `PowerShell`) rather than after whichever fetcher it happens to
  // use, so one tool's toggle does not read `curl` where every other says `shell`.
  const primaryLabel = !primary?.includes('|')
    ? primary?.split(' ')[0]
    : /^powershell/i.test(primary)
      ? 'PowerShell'
      : 'shell';
  const installs: CliInstallOption[] = [
    ...(isCommand ? [{ label: primaryLabel!, command: primary! }] : []),
    ...extras,
    ...(isUrl ? [{ label: 'download', command: primary! }] : []),
  ];
  return {
    ...tool,
    channel: 'curated',
    package: CURATED_PACKAGES[tool.id],
    installs: installs.length > 0 ? installs : undefined,
  };
}

/** Hypergate's recommended tools, in display order, for the catalog's top rows. */
export const RECOMMENDED_CLI_IDS: readonly string[] = KNOWN_CLIS.filter((c) => c.recommended).map((c) => c.id);

/**
 * Order CLI results the way the UI shows them: recommended curated tools first,
 * then the rest of the curated set, then looked-up channels, **Homebrew before
 * npm**, matching the same preference the install routes use (see `rankInstall`).
 * A Homebrew hit is an exact formula match against a curated native catalog,
 * where an npm hit is one of several relevance-ranked guesses, so it is both the
 * more native answer and usually the more precise one. Anything the maintainer
 * has deprecated sinks to the bottom whatever channel it came from — it is still
 * worth showing, since the user searched for it by name, but never as the answer.
 * Pure + unit-tested.
 */
export function sortCliCatalog(entries: CliCatalogEntry[]): CliCatalogEntry[] {
  const rank = (e: CliCatalogEntry): number => {
    if (e.deprecated) return 4;
    if (e.channel === 'curated') return e.recommended ? 0 : 1;
    return e.channel === 'brew' ? 2 : 3;
  };
  return entries
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => rank(a.entry) - rank(b.entry) || a.index - b.index)
    .map((x) => x.entry);
}
