import { mkdirSync, writeFileSync } from 'node:fs';

const products = [
  {
    slug: 'docker-mcp-toolkit', name: 'Docker MCP Toolkit',
    source: 'https://docs.docker.com/ai/mcp-catalog-and-toolkit/',
    lead: 'Use Hypergate to run local tools without installing Docker. If your team already packages tools as containers, Docker profiles make them easy to share.',
    rows: [
      ['Running a server', 'Start a local command directly, run a container or connect to a remote server.', 'Combine containerized servers from the catalog and remote servers in a profile.'],
      ['Connecting agents', 'Point your agents at one local gateway. Decide which tools each agent can call.', 'Connect compatible clients to a profile through the MCP Gateway.'],
      ['Signing in', 'Grant an agent access to a saved key. Use the same vault for scripts and MCP servers.', 'The gateway handles authentication and manages server lifecycles.'],
    ],
  },
  {
    slug: 'toolhive', name: 'ToolHive', source: 'https://docs.stacklok.com/toolhive/',
    lead: 'Choose Hypergate to manage tools and keys on each developer’s computer. ToolHive is a good fit when your platform team runs shared servers on Kubernetes.',
    rows: [
      ['Where tools run', 'Run local commands or containers on a company machine. No cluster required.', 'Run locally or manage shared servers with the Kubernetes operator.'],
      ['Sharing connections', 'Give your agents one endpoint and change their permissions in the local manager.', 'Combine servers behind one virtual MCP endpoint locally or on Kubernetes.'],
      ['Handling keys', 'Choose which agents may use each key. Inject it into an approved command without pasting it into chat.', 'Use the Kubernetes operator to inject server secrets from HashiCorp Vault.'],
    ],
  },
  {
    slug: 'composio', name: 'Composio', source: 'https://composio.dev/mcp-gateway',
    lead: 'Hypergate lets you keep credentials and tool access on your own machines. Composio suits teams that want a managed gateway for connected apps.',
    rows: [
      ['Hosting', 'Run the gateway on hardware your company controls without a hosted Hypergate account.', 'Use a managed endpoint. Enterprise options include a private cloud or self-hosted deployment.'],
      ['Credentials', 'Store keys locally and grant access to individual agents. Reuse those grants with command-line tools.', 'Manage app connections and permissions centrally across agents.'],
      ['Cost', 'The MIT license allows commercial use without a per-seat gateway fee. Services you connect may still charge you.', 'Choose a free or paid plan. Check the <a href="https://composio.dev/pricing/for-you">plan details</a> for credits and enterprise controls.'],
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
  return products.map(({ slug, name, source, lead, rows }) => {
    const dir = 'compare/' + slug;
    mkdirSync(dir, { recursive: true });
    const title = 'Hypergate vs ' + name;
    const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title><meta name="description" content="${lead}">
<link rel="canonical" href="https://hypergate.app/${dir}/"><link rel="icon" href="/favicon.svg">
<link rel="stylesheet" href="/src/styles.css"></head><body>
<header class="nav scrolled"><a class="nav-brand" href="/"><img class="nav-mark" src="/favicon.svg" alt="">Hypergate</a>
<nav class="nav-links"><a href="/docs/">Docs</a><a href="/release-notes.html">Release notes</a></nav><a class="nav-cta" href="/#start">Download</a></header>
<main class="comparison"><span>Compare MCP gateways</span><h1>${title}</h1><p>${lead}</p>
${rows.map(([label, ours, theirs]) => `<section><h2>${label}</h2><div><p><strong>Hypergate</strong>${ours}</p><p><strong>${name}</strong>${theirs}</p></div></section>`).join('')}
<section><h2>What stays on your machine?</h2><p>Hypergate keeps credentials in your OS keychain when available, with a local file fallback. Turn off optional usage reports to stop sending those reports to Nekko Labs.</p>
<p>For a zero retention policy (ZRP), check more than analytics. Hypergate keeps local usage events for 90 days and server logs for 14 days by default. The usage log excludes tool inputs and results. Connected services may keep their own records.</p></section>
<p><a href="/docs/credentials/">Credential vault</a> · <a href="/docs/audit/">Audit log</a> · <a href="${source}">${name} overview</a></p>
<a class="btn btn-primary" href="/#start">Download Hypergate</a></main>
<footer class="foot"><div class="foot-in"><a href="/">Hypergate · MIT</a><a href="/privacy/">Privacy</a><a href="/terms/">Terms</a><a href="/docs/">Docs</a></div></footer></body></html>`;
    writeFileSync(dir + '/index.html', html);
    return dir + '/index.html';
  });
}
