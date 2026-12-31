import { mkdirSync, writeFileSync } from 'node:fs';

const checkedOn = ['2026-12-31', 'December 31, 2026'];
const link = (href, label) => `<a href="${href}">${label}</a>`;

const products = [
  {
    slug: 'docker-mcp-toolkit', name: 'Docker MCP Toolkit',
    title: 'Docker MCP Gateway alternative for local tools | Hypergate',
    heading: 'Do you need Docker to share MCP servers?',
    lead: 'No. Hypergate can run a local MCP command without Docker. Choose Docker MCP Toolkit for a repeatable containerized setup, or connect a hosted MCP endpoint when the provider runs the server.',
    walkthrough: `<section><h2>Try one read-only tool</h2>
<p>Use a trusted, already-installed stdio server with a harmless read operation and synthetic data. You need a running Hypergate gateway and two MCP clients on the same machine. To evaluate Docker instead, use the same tool from a reviewed container version if available, and connect the two clients to separate Docker profiles.</p>
<ol><li>Add the command in Hypergate with the Process runtime. Connect two named clients with separate tokens and allow only that server. Confirm both list and call the same read-only tool.</li>
<li>Remove the server grant from the first client, then refresh discovery and repeat the read in both. Only the second client should still have access. Stop and start the server, and confirm the permitted client can read again.</li>
<li>Remove the test server from Hypergate and refresh both clients. Confirm neither can see it and remove any connection created just for the test. If comparing Docker, remove the server from both test profiles, reconnect and check again.</li></ol>
<p>${link('https://github.com/nekko-labs/hypergate/blob/main/docs/site-changes/2027-01-01-mcp-security/RESULTS.md', 'Local test results and versions')}: two test clients shared one tool, the restricted client lost access, and a stop/start restored the tool only for the permitted client. This core test did not cover Docker, saved configuration removal, or a daemon restart.</p>
<p>Process mode runs on the host under the gateway account. It does not provide a container boundary. Review filesystem and network access for either runtime; connecting a hosted server leaves execution and data handling with that provider.</p></section>`,
    cta: ['/docs/servers/#add-a-server', 'Connect your first local server'],
    rows: [
      ['Run your first server', `Add a local command that speaks MCP over stdio, choose Docker for a container, or connect to a hosted MCP URL. Direct processes do not need Docker, but they share the host kernel. ${link('/docs/servers/', 'Hypergate runtimes')}`, `Enable MCP Toolkit in the classic Docker Desktop UI, create a profile, add catalog servers, then connect your client. Profiles can mix containerized and remote servers. ${link('https://docs.docker.com/ai/mcp-catalog-and-toolkit/get-started/', 'Docker quickstart')}`],
      ['Decide what clients can use', `Give each client its own token. In Connected agents, select the servers it can reach and block individual tools without changing the other agents. ${link('/docs/permissions/', 'Agent permissions')}`, `Connect VS Code to a web-dev profile and another client to a separate profile. Use each profile’s Tools tab to turn individual tools on or off for that profile. ${link('https://docs.docker.com/ai/mcp-catalog-and-toolkit/profiles/#profile-capabilities', 'Docker profile controls')}`],
      ['Sign in and reuse credentials', `Save a key in the local vault and grant it to an agent separately from MCP tool access. Use <code>hypergate run</code> to inject the key into an allowed CLI command without returning the value to the agent. ${link('/docs/credentials/', 'Credential vault')}`, `Docker documents credential storage in the Docker Desktop VM. OAuth credentials are shared across profiles on that installation, so switching profiles does not switch accounts for the same service. ${link('https://docs.docker.com/ai/mcp-catalog-and-toolkit/faqs/#how-are-credentials-managed-for-mcp-servers', 'Docker credential storage')} · ${link('https://docs.docker.com/ai/mcp-catalog-and-toolkit/profiles/#oauth-credentials', 'Docker OAuth scope')}`],
      ['Roll out to a team', `Use Hypergate when teammates need different local commands or agent permissions. Each developer running their own gateway manages its setup and grants. The MIT license does not charge per seat; connected services can still charge. ${link('/docs/licenses/', 'Hypergate licenses')}`, `Publish a versioned profile to an OCI-compatible registry so teammates can pull the same server configuration. Credentials are not included; teammates sign in separately. Check Docker Desktop subscription requirements for your organization. ${link('https://docs.docker.com/ai/mcp-catalog-and-toolkit/profiles/#sharing-profiles', 'Share a Docker profile')} · ${link('https://docs.docker.com/subscription-billing/desktop-license/', 'Docker Desktop terms')}`],
    ],
  },
  {
    slug: 'toolhive', name: 'ToolHive',
    lead: 'Choose Hypergate to manage MCP tools and CLI credentials on a workstation. Choose ToolHive for local container workflows or when a platform team already runs shared services on Kubernetes.',
    rows: [
      ['Start on a workstation', `Add an installed stdio command to the local gateway and connect your client from Connected agents. Pick Docker instead when you want container isolation, or add a hosted MCP URL. ${link('/docs/servers/', 'Hypergate runtimes')} · ${link('/docs/connect/', 'Connect an agent')}`, `Install <code>thv</code> and a container runtime such as Docker, Podman, or Colima for the local container workflow. <code>thv run</code> pulls the selected image, runs it in the background, and sets up a reverse proxy for clients. The registry also lists hosted remote servers. ${link('https://docs.stacklok.com/toolhive/guides-cli/quickstart', 'ToolHive CLI quickstart')}`],
      ['Give a team one endpoint', `Keep the gateway on a machine you control. Optional team access exposes only MCP to scoped person tokens, not the manager or vault. Use a private network because the team listener uses plain HTTP. ${link('/docs/permissions/#team-access', 'Hypergate team access')}`, `Run Virtual MCP Server (vMCP) locally or on Kubernetes. On a cluster, install the operator with Helm, declare MCP servers, group them in an MCPGroup, and point a VirtualMCPServer at that group to give clients one endpoint. ${link('https://docs.stacklok.com/toolhive/', 'ToolHive components')} · ${link('https://docs.stacklok.com/toolhive/guides-k8s/quickstart', 'Kubernetes quickstart')}`],
      ['Manage credentials', `Store workstation credentials in the OS keychain when available. Use the same vault to supply a managed server or grant a specific agent key access for CLI commands. ${link('/docs/credentials/', 'Credential vault')}`, `Use ToolHive’s built-in secrets providers for local servers. On Kubernetes, use Kubernetes Secrets or configure the Vault Agent Injector to supply a server’s token without putting it in the manifest. ${link('https://docs.stacklok.com/toolhive/guides-k8s/vault', 'ToolHive secrets and Vault')}`],
      ['Choose what to operate', `A workstation gateway avoids cluster setup, but shared access depends on that host staying reachable. Local processes also trade container isolation for simpler startup. ${link('/docs/servers/', 'Runtime tradeoffs')}`, `The operator manages server pods and services, but your team still operates the cluster. With vMCP, discovered mode finds group members through the Kubernetes API and needs namespace read permissions; inline mode reduces those permissions but requires config updates and a restart when backends change. ${link('https://docs.stacklok.com/toolhive/guides-vmcp/backend-discovery', 'vMCP discovery tradeoffs')}`],
    ],
  },
  {
    slug: 'composio', name: 'Composio',
    lead: 'Choose Hypergate to govern your own MCP servers and CLI credentials. Choose Composio when you want managed app connections for an existing agent or an application you are building.',
    rows: [
      ['Connect an existing agent', `Install the gateway on your machine, add the MCP servers you need, then connect the client. Each client gets its own token and tool scope. Use a remote server when its publisher runs the integration. ${link('/docs/connect/', 'Connect an agent')} · ${link('/docs/permissions/', 'Agent permissions')}`, `Add Composio Connect’s hosted MCP URL in a compatible client, then sign in. When the agent first needs an app such as Slack, approve the app’s OAuth link in your browser. Composio keeps the connection for later sessions. ${link('https://docs.composio.dev/docs/composio-connect', 'Composio Connect setup')}`],
      ['Scope tools and accounts', `Allow specific servers and block individual tools by agent. CLI key grants are separate: for each agent and key you can turn access off, require confirmation, or enable it. ${link('/docs/permissions/', 'Agent and key permissions')}`, `For an app you are building, create a session for your user ID with MCP enabled and pass its URL and headers to the client. The direct-tools preset can expose only named actions, such as fetching Gmail messages and drafting mail, without exposing a send action. Treat the headers as secrets. ${link('https://docs.composio.dev/docs/sessions-via-mcp', 'Composio session workflow')}`],
      ['Decide where it runs', `Run the gateway on hardware you control without a hosted Hypergate account. You operate that host. A local gateway does not make a remote MCP server or connected API local. ${link('/docs/servers/', 'Hypergate runtimes')} · ${link('/docs/audit/', 'Hypergate audit log')}`, `Use Composio’s managed gateway for app connectivity without running the gateway yourself. Composio also offers bring-your-own-cloud (BYOC): tool execution, provider auth, and storage run in your cloud account, while Composio operates the deployment and you approve releases. ${link('https://composio.dev/mcp-gateway', 'Managed gateway')} · ${link('https://composio.dev/byoc', 'Composio BYOC')}`],
      ['Budget for usage', `Hypergate’s MIT license has no per-seat gateway fee. Budget for the host and any services your servers or CLIs call. ${link('/docs/licenses/', 'Hypergate licenses')}`, `Composio publishes separate plans for connecting an existing agent and building on the platform. Compare tool-call allowances and credits on the plan that matches your workflow instead of assuming the same limits apply. ${link('https://composio.dev/pricing/for-you', 'Composio For You pricing')} · ${link('https://composio.dev/pricing/platform', 'Composio Platform pricing')}`],
    ],
  },
];

export function addCompare(html) {
  const links = products.map(p => `<a href="/compare/${p.slug}/">${p.name}</a>`).join('');
  const menu = `<div class="compare-menu">
    <button class="compare-toggle" type="button" aria-expanded="false" aria-controls="comparisons">Compare</button>
    <div class="compare-links" id="comparisons" hidden>${links}</div></div>`;
  return html.replace(/<nav class="nav-links"/, menu + '<nav class="nav-links"')
    .replace('<div class="foot-in">', `<nav class="compare-footer" aria-label="Compare Hypergate"><strong>Compare</strong>${links}</nav><div class="foot-in">`)
    .replace('</body>', '<script type="module" src="/src/compare.ts"></script></body>');
}

export function buildComparisons() {
  return products.map(({ slug, name, lead, rows, title = 'Hypergate vs ' + name, heading = title, walkthrough = '', cta = ['/#start', 'Download Hypergate'] }) => {
    const dir = 'compare/' + slug;
    mkdirSync(dir, { recursive: true });
    const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title><meta name="description" content="${lead}">
<link rel="canonical" href="https://hypergate.app/${dir}/"><link rel="icon" href="/favicon.svg">
<link rel="stylesheet" href="/src/styles.css"></head><body>
<header class="nav scrolled"><a class="nav-brand" href="/"><img class="nav-mark" src="/favicon.svg" alt="">Hypergate</a>
<nav class="nav-links"><a href="/docs/">Docs</a><a href="/release-notes.html">Release notes</a></nav><a class="nav-cta" href="/#start">Download</a></header>
<main class="comparison"><span>Compare MCP gateways</span><h1>${heading}</h1><p>${lead}</p>
<p class="comparison-date">Official sources checked <time datetime="${checkedOn[0]}">${checkedOn[1]}</time>. Links appear next to the claims they support.</p>
${rows.map(([label, ours, theirs]) => `<section><h2>${label}</h2><div class="comparison-pair"><div><h3>Hypergate</h3><p>${ours}</p></div><div><h3>${name}</h3><p>${theirs}</p></div></div></section>`).join('')}
${walkthrough}
<section><h2>What stays on your machine?</h2><p>Hypergate keeps credentials in your OS keychain when available, with a local file fallback. Optional product usage reports are off by default. See the <a href="/docs/credentials/">credential vault</a> and <a href="/privacy/">privacy policy</a>.</p>
<p>Local does not mean zero retention: Hypergate keeps usage events for 90 days and server logs for 14 days by default. The usage log excludes tool inputs and results, but connected services may keep their own records. See the <a href="/docs/audit/">audit log documentation</a>.</p></section>
<a class="btn btn-primary" href="${cta[0]}">${cta[1]}</a></main>
<footer class="foot"><div class="foot-in"><a href="/">Hypergate · MIT</a><a href="/privacy/">Privacy</a><a href="/terms/">Terms</a><a href="/docs/">Docs</a></div></footer></body></html>`;
    writeFileSync(dir + '/index.html', html);
    return dir + '/index.html';
  });
}
