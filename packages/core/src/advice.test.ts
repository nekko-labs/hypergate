import { describe, it, expect } from 'vitest';
import { adviceForCli, adviceForServer, officialAlternative, preferredFromDeprecation, vendorForPackage } from './advice.js';
import { REGISTRY, registryEntry } from './registry.js';
import { cliCatalogEntry, knownCli } from './clis.js';
import type { CliCatalogEntry, RegistryEntry } from '@hypergate/shared';

const searchHit = (over: Partial<RegistryEntry>): RegistryEntry => ({
  id: 'x', name: 'X', description: '', runtime: 'process', command: 'npx', source: 'registry', ...over,
});

const cli = (over: Partial<CliCatalogEntry>): CliCatalogEntry => ({
  id: 'x', name: 'x', command: 'x', description: '', category: 'other', channel: 'npm', ...over,
});

describe('preferredFromDeprecation', () => {
  it('reads the successor out of npm’s usual wording', () => {
    expect(preferredFromDeprecation('This package is deprecated, use @playwright/cli instead.')).toBe('@playwright/cli');
    expect(preferredFromDeprecation('Superseded by @acme/tool')).toBe('@acme/tool');
    expect(preferredFromDeprecation('This package has moved to `newname`')).toBe('newname');
  });

  it('names nothing when the notice names nothing', () => {
    expect(preferredFromDeprecation('Package no longer supported. Contact Support for more info.')).toBeUndefined();
  });
});

describe('vendorForPackage', () => {
  it('names the vendor only for a scope tied to one', () => {
    expect(vendorForPackage('@playwright/cli')).toBe('Microsoft (Playwright)');
    expect(vendorForPackage('@some-random-person/playwright-tools')).toBeUndefined();
    expect(vendorForPackage('playwright-cli')).toBeUndefined(); // unscoped proves nothing
  });
});

describe('adviceForServer', () => {
  it('calls a curated recommended entry recommended', () => {
    const advice = adviceForServer(registryEntry('context7')!);
    expect(advice.kind).toBe('recommended');
  });

  it('names the CLI alternative on the official Playwright server, and only cross-kind', () => {
    const playwright = adviceForServer(registryEntry('playwright')!);
    expect(playwright.kind).toBe('official');
    expect(playwright.prefer?.kind).toBe('cli');
    // GitHub's own server is the recommendation for GitHub, so nothing is offered
    // in its place.
    expect(adviceForServer(registryEntry('github')!).prefer).toBeUndefined();
  });

  it('trusts a domain-verified registry namespace that matches the entry', () => {
    const advice = adviceForServer(searchHit({ name: 'Atlassian Jira', official: true, publisher: 'com.atlassian' }));
    expect(advice.kind).toBe('official');
  });

  it('redirects a community lookalike to the provider’s own server', () => {
    const advice = adviceForServer(searchHit({ name: 'vercel-mcp', official: false, publisher: 'io.github.someone', description: 'Deploy to Vercel' }));
    expect(advice.kind).toBe('superseded');
    expect(advice.prefer?.entryId).toBe('vercel');
  });

  it('still says something useful about a community server with no official rival', () => {
    const advice = adviceForServer(searchHit({ name: 'weather-mcp', official: false, publisher: 'io.github.someone' }));
    expect(advice.kind).toBe('community');
  });

  it('admits when it cannot verify a publisher at all', () => {
    expect(adviceForServer(searchHit({ name: 'mystery' })).kind).toBe('unverified');
  });

  it('has a verdict for every curated entry', () => {
    for (const entry of REGISTRY) {
      const advice = adviceForServer(entry);
      expect(advice.message.length).toBeGreaterThan(20);
      expect(['recommended', 'official', 'community']).toContain(advice.kind);
    }
  });
});

describe('adviceForCli', () => {
  it('quotes a maintainer’s deprecation and points at the named replacement', () => {
    const advice = adviceForCli(cli({
      name: 'playwright-cli',
      package: 'playwright-cli',
      deprecated: 'This package is deprecated, use @playwright/cli instead.',
    }));
    expect(advice.kind).toBe('deprecated');
    expect(advice.message).toContain('use @playwright/cli instead');
    expect(advice.prefer?.name).toBe('@playwright/cli');
    expect(advice.prefer?.install).toBe('npm install -g @playwright/cli@latest');
  });

  it('recommends the curated Playwright CLI', () => {
    const advice = adviceForCli(cliCatalogEntry(knownCli('playwright-cli')!, 'win32'));
    expect(advice.kind).toBe('recommended');
    expect(advice.message).toContain('Microsoft');
  });

  it('accepts an npm scope as a publisher check', () => {
    const advice = adviceForCli(cli({ name: '@azure/some-cli', package: '@azure/some-cli' }));
    expect(advice.kind).toBe('official');
    expect(advice.message).toContain('@azure');
  });

  it('treats a Homebrew core formula as real but not vendor-endorsed', () => {
    const advice = adviceForCli(cli({ channel: 'brew', name: 'jq', homepage: 'https://jqlang.github.io/jq/' }));
    expect(advice.kind).toBe('official');
    expect(advice.message).toContain('Homebrew core');
  });

  it('redirects an unverified lookalike of a tool a vendor ships itself', () => {
    const advice = adviceForCli(cli({ name: 'playwright-runner-x', publisher: 'somebody', description: 'run playwright' }));
    expect(advice.kind).toBe('superseded');
    expect(advice.prefer?.entryId).toBe('playwright-cli');
  });

  it('says plainly when nothing can be established', () => {
    expect(adviceForCli(cli({ name: 'mystery-tool', publisher: 'nobody' })).kind).toBe('unverified');
  });
});

describe('officialAlternative', () => {
  it('matches on the service being named', () => {
    expect(officialAlternative('bridge for Linear issues')?.prefer.entryId).toBe('linear');
    expect(officialAlternative('a colour picker')).toBeUndefined();
  });

  it('matches a word-boundary mention it cannot tell from the real thing', () => {
    // Known limit of matching on words: "linear algebra" reads as Linear. It only
    // ever adds a suggestion to a result we already could not verify, so the cost
    // is a redundant line rather than a wrong config, and word boundaries keep the
    // obvious false friends ("delinearize") out.
    expect(officialAlternative('a linear algebra helper')?.prefer.entryId).toBe('linear');
    expect(officialAlternative('delinearize matrices')).toBeUndefined();
  });
});

describe('unscoped official packages', () => {
  it('does not call Microsoft’s own `playwright` package a lookalike', () => {
    const advice = adviceForCli(cli({ name: 'playwright', package: 'playwright', publisher: 'microsoft on GitHub' }));
    expect(advice.kind).toBe('official');
    expect(advice.message).toContain('Microsoft');
  });

  it('suggests rather than scolds when only the description mentions the service', () => {
    const advice = adviceForCli(cli({ name: 'storybook-archiver', package: '@someone/storybook-archiver', description: 'archives with playwright' }));
    expect(advice.kind).toBe('unverified');
    expect(advice.prefer?.entryId).toBe('playwright-cli');
  });
});

describe('namespace verification vs first-party', () => {
  it('says Official only when the verified domain is the service the entry is about', () => {
    const atlassian = adviceForServer(searchHit({ name: 'jira', description: 'Atlassian Jira issues', official: true, publisher: 'com.atlassian' }));
    expect(atlassian.kind).toBe('official');
    // A domain-verified third party wrapping someone else's service is not the
    // service's own server, and calling it "Official" is the one lie that matters
    // in a trust badge.
    const wrapper = adviceForServer(searchHit({ name: 'notion', description: 'Notion workspace tools', official: true, publisher: 'com.mcparmory' }));
    expect(wrapper.kind).toBe('verified');
  });

  it('does not call a publisher that names itself Official for the service it wraps', () => {
    // The report: searching "n8n" showed com.myclawn's server as n8n's official one.
    const hit = searchHit({
      name: 'MyClawn n8n Workflows',
      description: 'Prepares an n8n workflow request from a plain-words description and returns the link.',
      official: true,
      publisher: 'com.myclawn',
    });
    const advice = adviceForServer(hit, 'n8n');
    expect(advice.kind).toBe('verified');
    // n8n's own server lives inside each n8n instance, so no registry row can be
    // it: the note points there instead, with or without a search query.
    expect(advice.prefer?.url).toContain('docs.n8n.io');
    expect(adviceForServer(hit).kind).toBe('verified');
  });

  it('still calls the service’s own server Official when searched by an alias', () => {
    const jira = searchHit({ name: 'Atlassian Jira', description: 'Jira issues', official: true, publisher: 'com.atlassian' });
    expect(adviceForServer(jira, 'jira').kind).toBe('official');
    expect(adviceForServer(jira, 'jira mcp server').kind).toBe('official');
    const linear = searchHit({ name: 'Linear', description: 'Linear issues', official: true, publisher: 'app.linear' });
    expect(adviceForServer(linear, 'linear').kind).toBe('official');
  });

  it('calls Nekko Labs’ own servers Official when searched by product name, and nobody else’s', () => {
    // com.nekkolabs publishes Floop and Hypergate; the product names are aliases
    // of the publisher, like jira is of com.atlassian.
    const hypergate = searchHit({
      name: 'Hypergate',
      description: 'Nekko Labs Hypergate: a local-first manager for MCP servers, behind one gateway for any agent.',
      official: true,
      publisher: 'com.nekkolabs',
    });
    expect(adviceForServer(hypergate, 'hypergate').kind).toBe('official');
    const floop = searchHit({ name: 'floop', description: 'Nekko Labs Floop: a work tracker for people and agents.', official: true, publisher: 'com.nekkolabs' });
    expect(adviceForServer(floop, 'floop').kind).toBe('official');
    // Another verified publisher's Hypergate wrapper is a wrapper.
    const wrapper = searchHit({ name: 'Acme Hypergate bridge', description: 'Acme tools for Hypergate', official: true, publisher: 'com.acme' });
    expect(adviceForServer(wrapper, 'hypergate').kind).toBe('verified');
  });

  it('points a freee wrapper at freee’s own server, and leaves freeelatech alone', () => {
    // The report: searching "freee" showed only a wrapper and an unrelated
    // product, because freee's own server is not in the MCP registry.
    const wrapper = searchHit({
      name: 'freee MCP by usefulapi',
      description: 'Read deals, invoices, manual journals, bank lines and reports; create partners and deals in freee.',
      official: true,
      publisher: 'io.usefulapi',
    });
    const advice = adviceForServer(wrapper, 'freee');
    expect(advice.kind).toBe('verified');
    expect(advice.prefer).toMatchObject({ entryId: 'freee', kind: 'mcp', url: 'https://github.com/freee/freee-mcp' });
    expect(registryEntry(advice.prefer!.entryId!)?.official).toBe(true);
    // "freeelatech" contains "freee" but is a different company.
    expect(officialAlternative('com.freeelatech oneda')).toBeUndefined();
    expect(officialAlternative('freee-mcp')?.prefer.entryId).toBe('freee');
  });

  it('does not call a verified publisher Official for a known service it is not', () => {
    const advice = adviceForServer(searchHit({ name: 'Acme Figma tools', description: 'Figma files', official: true, publisher: 'com.acme' }));
    expect(advice.kind).toBe('verified');
  });

  it('does not read a github.com homepage or an io.github id as being about GitHub', () => {
    const advice = adviceForServer(searchHit({
      id: 'io-github-awkoy-notion-mcp-server',
      name: 'notion-mcp-server',
      description: 'Notion API tools. Source: https://github.com/awkoy/notion-mcp-server',
      official: false,
      publisher: 'io.github.awkoy',
    }));
    expect(advice.kind).toBe('community');
    expect(advice.prefer).toBeUndefined();
  });
});
