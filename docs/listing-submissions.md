# Getting Hypergate listed

Where Hypergate can be listed in Claude's own surfaces, what each one needs,
and which steps only a human with an account can do.

Read the short version first, because it decides everything below: **the
Connectors Directory is not one of the doors.** Hypergate is listable in three
places, and the one most people mean by "an official Claude connector" is the
one it cannot use.

## Why the Connectors Directory is closed to us

The Connectors Directory takes **internet-hosted remote MCP servers only**:

- a publicly reachable `https://` endpoint, conventionally ending `/mcp`
- Streamable HTTP transport (SSE is no longer accepted)
- OAuth 2.1 with PKCE and the 401 discovery contract
- every tool carrying a title and the applicable `readOnlyHint`/`destructiveHint`
- a public privacy policy — a missing one is an immediate rejection

Claude reaches a submitted server by dialling **out** to it from Anthropic's own
IP ranges. Hypergate serves `http://localhost:7777/mcp` on the user's machine.
There is no address for Anthropic to dial, and giving them one would mean
running a gateway of ours on the public internet — which is the opposite of the
promise in [PRIVACY.md](../PRIVACY.md), that nothing leaves the machine because
there is no server of ours to leave it to.

So the directory is not a gap in our paperwork. It is a different product. If we
ever want it, it is a hosted-gateway decision first and a submission second.

**Update, 2026-11-29:** the opt-in cloud bridge
([design](superpowers/specs/2026-11-29-cloud-bridge-connector-design.md)) gives
every user a public `https://mcp.hypergate.app/mcp` that relays to their own
machine, so the directory is now open in principle. It is not a hosted gateway:
tools still run on the user's Mac, and [PRIVACY.md](../PRIVACY.md) says what
Nekko Cloud can read while the bridge is on. Do not submit until the bridge is
released and its OAuth discovery, tool titles and hints pass the checklist above.

Worth keeping: we already meet the parts of that bar that are about quality
rather than hosting. Tool titles and behavioural hints survive the gateway hop
(`packages/core/src/gateway.ts`), and the privacy policy is public.

## The three doors that are open

| Surface | What it lists | Metadata source | State |
| --- | --- | --- | --- |
| Claude Code plugin directory | the `hypergate` plugin | `.claude-plugin/marketplace.json`, `plugins/hypergate/.claude-plugin/plugin.json` | manifests complete, needs submitting |
| Claude Desktop extensions | `hypergate.mcpb` | `packaging/mcpb/manifest.json` | icon wired, needs signing + submitting |
| MCP registry | the npm package | `server.json` | committed, needs publishing |

### 1. Claude Code plugin directory

Both manifests are complete and version-locked by `npm run version:check`, so
there is nothing to write. Submit at `clau.de/plugin-directory-submission`.

Two destinations sit behind that one form:

- the **community marketplace** (`anthropics/claude-plugins-community`), which
  runs automated validation and safety screening — this is the one to expect
- the **official directory** (`anthropics/claude-plugins-official`), curated by
  Anthropic with no public application; you do not apply, you get picked

Until then the marketplace installs directly from the repo, which already works
and needs nobody's permission:

```bash
claude plugin marketplace add nekko-labs/hypergate
claude plugin install hypergate@nekko-labs
```

### 2. Claude Desktop extensions

`npm run build:mcpb` produces `dist-mcpb/hypergate.mcpb`. The manifest now
carries `icon`/`icons`, copied into the archive from the same gate mark the site
and the PWA use, because a bundle has no network at install time and the
submission form wants an icon.

Signing is wired on the same secret-gated terms as every other artifact (see
[signing.md](signing.md)):

```bash
npm run build:mcpb -- --self-signed   # local check, not for release
MCPB_SIGNING_CERT=cert.pem MCPB_SIGNING_KEY=key.pem \
  npm run build:mcpb -- --sign        # release
```

Unsigned, Desktop installs it behind an "unverified" warning. A signing
certificate is the one blocking item here, and it is the same procurement
problem as the dormant Windows Authenticode account in `signing.md` — not a
code change.

### 3. MCP registry

The target namespace is **`com.nekkolabs/hypergate`**. The [distribution audit](search-distribution.md) found no public record on December 31, 2026. The
[MCP Registry workflow](../.github/workflows/mcp-registry.yml) handles publication: `release.yml`
runs it after every release, and it can be run by hand for any tag (no tag means
the latest release).

**Why `com.nekkolabs`.** Hypergate's own trust logic, `officialFromNamespace()` in
`packages/core/src/registry-search.ts`, reads a reverse-DNS namespace as
domain-verified and an `io.github.*` one as community, so only a domain namespace
earns the **✓ Official** chip, including inside Hypergate's own catalog. The
`v=MCPv1` TXT record on nekkolabs.com already proves `com.nekkolabs/floop`, and the
same record covers every `com.nekkolabs/*` server, so this needed no new DNS. (It
replaced the earlier, never-published `io.github.nekko-labs/hypergate`.) In
Hypergate's search, "hypergate" and "floop" are aliases of `com.nekkolabs` in
`OFFICIAL_ALTERNATIVES`, so a search by product name keeps the Official verdict.

**What gets listed.** The registry only takes npm packages that are actually on
npmjs.com, and `hypergated` is published there only when `NPM_TOKEN` is set. So
each release is listed by its **`.mcpb`** (`hypergate-<version>.mcpb`, a GitHub
release asset, by URL and SHA-256; the workflow builds and attaches it if the
release doesn't carry one), plus the **npm package** when that version is on npm.
`scripts/registry-server-json.mjs` writes that release's `server.json` from the
committed one and refuses what the registry would refuse.

**What the workflow needs.** The `MCP_PRIVATE_KEY` repo secret: the nekkolabs.com
ed25519 key, as the PEM file or as the 64-character hex seed. `mcp-publisher`
v1.8.9 only takes it as `--private-key` in hex; the workflow converts a PEM and
masks it. Without the secret or the TXT record, or when the version is already
listed, the workflow says so and stops. To set it from the Mac that holds the key:

```bash
gh secret set MCP_PRIVATE_KEY -R nekko-labs/hypergate < ~/.config/mcp-registry/nekkolabs.com-ed25519.pem
```

Still wired rather than remembered:

- **`mcpName` must match.** The `hypergated` package carries `mcpName`, and
  `scripts/build-npm.mjs` reads it out of `server.json` so the two cannot drift.
- **Versions must agree.** `server.json` states the version twice (its own and
  the npm package's); `scripts/bump-version.mjs` moves both, and
  `npm run version:check` fails on drift. The workflow lists the *released*
  version (the tag), not the committed one, which can trail it.

## What still needs a human

| Step | Blocked on |
| --- | --- |
| Submit the plugin | an account at `clau.de/plugin-directory-submission` |
| Submit the `.mcpb` | the desktop-extension form, plus a signing certificate |
| The registry listing | the `MCP_PRIVATE_KEY` secret on this repo (the nekkolabs.com key, see above) |

Everything a repo can carry is in the repo. What is left is accounts and a
certificate.
