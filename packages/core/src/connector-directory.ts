// Shared by Hypergate and Nekko Agent. Edit here, then run Nekko's sync-connector-directory.mjs.
// Discovery metadata only. Never turn a directory match into an install, credential or access grant.
export type ConnectorListing = {
  name: string;
  actions: string[];
  hypergate?: string;
  native?: string;
  registry?: string;
};

// Keep the two route IDs distinct: e.g. 'azure' means different products in the two catalogs.
const routes: [name: string, hypergate: string | null, native: string | null, examples: string][] = [
  ['Nekko Agent', 'nekko-agent', null, 'chat|train a model|list sessions'],
  ['Context7', 'context7', null, 'look up library documentation'],
  ['Supabase', 'supabase', null, 'list tables|run SQL|apply migrations|read logs'],
  ['Linear', 'linear', 'linear', 'find issues|list projects and cycles'],
  ['Figma', 'figma', null, 'read design context|inspect variables'],
  ['Figma Dev Mode', 'figma-devmode', null, 'read local design context'],
  ['Vercel', 'vercel', null, 'inspect deployments|read logs|query analytics'],
  ['GitHub', 'github', 'github', 'find repositories|read issues|inspect pull requests'],
  ['Playwright', 'playwright', null, 'navigate browser|fill forms|take screenshots'],
  ['Cloudflare', 'cloudflare', null, 'manage Workers|manage DNS records'],
  ['Cloudflare Docs', 'cloudflare-docs', null, 'search developer documentation'],
  ['Jira', 'atlassian', 'jira', 'search issues|read Confluence pages via Atlassian'],
  ['Azure', 'azure', null, 'list resources|inspect storage'],
  ['AWS', 'aws', null, 'discover AWS services'],
  ['GCP MCP Toolbox', 'gcp-toolbox', null, 'query BigQuery databases'],
  ['Higgsfield', 'higgsfield', null, 'generate images and video'],
  ['Meta Ads', 'meta-ads', null, 'read campaigns and audiences'],
  ['freee', 'freee', null, 'inspect invoices and expenses'],
  ['freee Sign', 'freee-sign', null, 'read contracts and templates'],
  ['Xero', 'xero', null, 'read invoices and payments'],
  ['Mercury', 'mercury', null, 'read banking transactions'],
  ['Ramp', 'ramp', null, 'inspect cards and bills'],
  ['Brex', 'brex', null, 'review expenses and receipts'],
  ['Wise', 'wise', null, 'read balances and exchange rates'],
  ['Filesystem', 'filesystem', null, 'read files|write files'],
  ['Fetch', 'fetch', null, 'read a web page as markdown'],
  ['Postgres', 'postgres', null, 'run read-only SQL queries'],
  ['Fly.io', 'fly', null, 'list machines|read application logs'],
  ['Nekko Vault', 'nekko-vault', null, 'search notes|create notes'],
  ['Floop', 'floop', 'floop', 'list tasks|claim tasks via Hypergate'],
  ['GitLab', null, 'gitlab', 'read merge requests and commit statuses'],
  ['GitHub Enterprise Server', null, 'ghe', 'inspect pull requests and checks'],
  ['Gitea', null, 'gitea', 'read open pull requests'],
  ['Forgejo', null, 'forgejo', 'read open pull requests on Codeberg'],
  ['Bitbucket Cloud', null, 'bitbucket', 'read open pull requests'],
  ['Azure DevOps', null, 'azure', 'read Azure Repos pull requests'],
  ['Slack', null, 'slack', 'read channels and messages'],
  ['Discord', null, 'discord', 'read servers and channels'],
  ['Microsoft Teams', null, 'teams', 'post to a channel via webhook'],
  ['Gmail', 'gmail', 'gmail', 'read email threads'],
  ['Google Drive', null, 'gdrive', 'find documents and files'],
  ['Google Docs', null, 'gdocs', 'read recent documents'],
  ['Google Calendar', null, 'gcal', 'read calendar events'],
  ['Outlook mail', null, 'outlook', 'read email'],
  ['Outlook calendar', null, 'outlookcal', 'read calendar events'],
  ['OneDrive', null, 'onedrive', 'find SharePoint files'],
  ['Trello', null, 'trello', 'list open cards'],
  ['Asana', null, 'asana', 'list incomplete tasks'],
  ['Todoist', null, 'todoist', 'list active tasks'],
  ['ClickUp', null, 'clickup', 'list open tasks'],
  ['Tasks file', null, 'tasksfile', 'read markdown checklists'],
  ['Apple Notes', null, 'applenotes', 'read recent notes on Mac'],
  ['Apple Reminders', null, 'applereminders', 'list open reminders on Mac'],
];

export const connectors: ConnectorListing[] = [
  { name: 'PostHog', registry: 'com.posthog/mcp', actions: ['query analytics', 'dashboard-create', 'dashboard-get', 'dashboard-create-tile', 'insight-create', 'insight-query'] },
  ...routes.map(([name, hypergate, native, examples]) => ({
    name, actions: examples.split('|'), ...(hypergate ? { hypergate } : {}), ...(native ? { native } : {}),
  })),
];

export const directoryTool = {
  description: 'Find connectors by service or action. Lists setup routes and examples, not permissions. Check tools/list for callable actions. Does not connect, install or send anything.',
  inputSchema: {
    type: 'object', additionalProperties: false,
    properties: {
      query: { type: 'string', maxLength: 120, description: 'Service or action, e.g. PostHog or create dashboard. Empty lists all.' },
      offset: { type: 'integer', minimum: 0 },
      live: { type: 'boolean', description: 'Include matching tool names visible to this caller, including private MCP servers.' },
    },
  },
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
};

const normalize = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const key = (s: string) => normalize(s).replaceAll(' ', '');
const pageSize = 20;

// Priority requests: common to three public directories. Names are not endorsements or install targets.
const candidates = [
  'Affinity', 'Ahrefs', 'Airtable', 'Amplitude', 'Ashby', 'Attio', 'Box', 'Calendly', 'Canva', 'Clay',
  'ClickHouse', 'Close', 'Cloudinary', 'Consensus', 'Constant Contact', 'Convex', 'Customer.io', 'Datadog',
  'Docusign', 'Dropbox', 'Egnyte', 'Exa', 'Fibery', 'Firecrawl', 'Fireflies', 'FullEnrich', 'Gamma', 'Grain',
  'Gusto', 'Hevy', 'Hex', 'HubSpot', 'Hugging Face', 'Jam', 'Jotform', 'Klaviyo', 'Lovable', 'Lusha', 'MeetGeek',
  'Mem', 'Miro', 'Mixpanel', 'Mobbin', 'Neon', 'NetSuite', 'Notion', 'PandaDoc', 'Quo', 'Railway', 'Render',
  'Salesforce', 'Sanity', 'Semrush', 'Shopify', 'Shutterstock', 'SignNow', 'Spotify', 'Statsig', 'Stripe',
  'Tally', 'Tavily', 'TinyFish', 'Tripadvisor', 'Webflow', 'Windsor.ai', 'Wix', 'Wrike', 'ZoomInfo',
];

/** The caller supplies only permitted action names, never endpoints, credentials or descriptions. */
export function searchConnectors(args: Record<string, unknown>, visible: readonly string[] = []) {
  const { query = '', offset = 0 } = args;
  if (args.live !== undefined && typeof args.live !== 'boolean') throw new Error('Use true or false for live.');
  if (typeof query !== 'string' || query.length > 120 || (query.trim() && !key(query))) throw new Error('Use a service or action up to 120 characters.');
  if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) throw new Error('Use a non-negative integer offset.');
  const exact = key(query);
  const words = normalize(query).split(' ');
  const known = new Set(connectors.map(row => key(row.name)));
  const rows = [...connectors];
  for (const name of candidates) {
    if (typeof name !== 'string' || name.length > 100 || !/^[\p{L}\p{N} .&+()_'-]+$/u.test(name)) continue;
    const id = key(name);
    if (!id || known.has(id)) continue;
    known.add(id);
    rows.push({ name, actions: [] });
  }
  const results = rows.flatMap(row => {
    const name = key(row.name);
    const fields = [row.name, ...row.actions, row.native, row.hypergate, row.registry].filter(Boolean).join(' ');
    const haystack = normalize(fields);
    if (!name.includes(exact) && !words.every(word => haystack.includes(word))) return [];
    const rank = !exact ? (row.actions.length ? 0 : 1) : name === exact ? 0 : name.startsWith(exact) ? 1 : name.includes(exact) ? 2 : 3;
    return [{ rank, row }];
  }).sort((a, b) => a.rank - b.rank || a.row.name.localeCompare(b.row.name, 'en'));
  const page = results.slice(offset, offset + pageSize).map(({ row }) => ({
    ...row, availability: row.registry ? 'registry' : row.hypergate ? 'gateway' : row.native ? 'native only' : 'directory only',
  }));
  const matching = args.live === true ? visible.filter(name => typeof name === 'string' && name.length <= 256 &&
    /^[a-zA-Z0-9_.:-]+$/.test(name) && words.every(word => normalize(name).includes(word))).sort() : [];
  const total = results.length + matching.length;
  // Treat both lists as a single sequence so one cursor walks every match.
  const start = Math.max(0, offset - results.length);
  const visibleActions = matching.slice(start, start + pageSize - page.length);
  return {
    ...(args.live === true ? { visibleActions } : {}),
    total, results: page, nextOffset: offset + pageSize < total ? offset + pageSize : null,
    setup: 'Gateway: add in Hypergate, then grant the agent access. Registry: check server_resolve first. Native: Nekko Agent Settings > Connectors. Directory only: no reviewed route here.',
    private: 'Add a custom MCP server privately in Hypergate or Nekko Agent Settings. Check tools/list for permitted actions.',
    community: 'Propose a public connector for review, without credentials or private URLs: https://github.com/nekko-labs/hypergate/issues/new?template=connector.yml',
  };
}
