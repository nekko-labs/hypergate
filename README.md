# Hypergate

![Hypergate: run MCP servers securely; one gateway for every agent](docs/splash.png)

[![Visit Hypergate](https://img.shields.io/badge/Website-hypergate.app-6555e8?style=for-the-badge)](https://hypergate.app/) [![Download Hypergate](https://img.shields.io/badge/Download-Hypergate-087c91?style=for-the-badge)](https://hypergate.app/#start) [![Latest release](https://img.shields.io/github/v/release/nekko-labs/hypergate?style=for-the-badge&label=release&color=087c91)](https://github.com/nekko-labs/hypergate/releases/latest) [![License](https://img.shields.io/github/license/nekko-labs/hypergate?style=for-the-badge&color=555555)](LICENSE) [![GitHub stars](https://img.shields.io/github/stars/nekko-labs/hypergate?style=for-the-badge&color=24292f&logo=github&logoColor=white)](https://github.com/nekko-labs/hypergate)

**Local-first runtime and manager for MCP servers.** Run MCP servers securely, supervise them, and expose **one gateway endpoint** any agent harness (Claude Code, Codex, Cursor, [Nekko Agent](https://github.com/nekko-labs/nekko-agent)) can use. Not just a connector list: a proper server runtime.

> Open source · MIT · [nekko-labs](https://github.com/nekko-labs) · [Docs](https://hypergate.app/docs/)

## Install

### Download

No dependencies, not even Node.

**Windows:** [x64 installer](https://github.com/nekko-labs/hypergate/releases/latest/download/hypergate-windows-x64-setup.exe) · [Arm64 installer](https://github.com/nekko-labs/hypergate/releases/latest/download/hypergate-windows-arm64-setup.exe)

**macOS (Apple silicon):** [Disk image](https://github.com/nekko-labs/hypergate/releases/latest/download/hypergate-macos-apple-silicon.dmg) · [Standalone binary](https://github.com/nekko-labs/hypergate/releases/latest/download/hypergate-darwin-arm64)

**Linux:** [DEB x64](https://github.com/nekko-labs/hypergate/releases/latest/download/hypergate-linux-x64.deb) · [DEB Arm64](https://github.com/nekko-labs/hypergate/releases/latest/download/hypergate-linux-arm64.deb) · [RPM and tarball options](https://hypergate.app/release-notes.html)

### Install with your agent

Paste this into Claude Code, Codex, Cursor or any agent with a terminal:

```text
Install Hypergate on this machine. Follow https://hypergate.app/docs/install.md
for my OS, start it with `hypergate start`, and confirm `hypergate doctor` passes.
Then connect yourself to the gateway using https://hypergate.app/docs/connect.md,
and read https://hypergate.app/docs/agents.md before managing servers.
```

### Install from Node

Node 20+ (22.5+ recommended for durable usage history):

The npm package is not yet published. For now, use the [platform downloads](#download) or [build from source](CONTRIBUTING.md#build-and-test).

`hypergate start` brings up the daemon, adds a launcher, and opens the manager at `http://localhost:7777`. Updating, uninstalling and headless setups are in [Install and update](https://hypergate.app/docs/install/).

## Connect an agent

Open **Connected agents** in the manager and pick your client, or for Claude Code:

```bash
claude plugin marketplace add nekko-labs/hypergate
claude plugin install hypergate@nekko-labs
```

Every other client (Codex, Cursor, VS Code, Gemini CLI, Claude Desktop, Nekko Agent) is in [Connect an agent](https://hypergate.app/docs/connect/).

## What you get

- **One gateway** that merges every server's tools into a single MCP endpoint, over streamable HTTP or stdio.
- **Your choice of isolation** per server: process sandbox (default), Docker, or a provider's hosted endpoint. [Servers and isolation](https://hypergate.app/docs/servers/)
- **A curated catalog** of official servers, registry search, and one-click OAuth sign-in.
- **Scoped agents**: each client gets its own token and server allow-list, revocable on its own. [Agents and permissions](https://hypergate.app/docs/permissions/)
- **Credential vault** in the OS keychain, granted per agent. [Credential vault](https://hypergate.app/docs/credentials/)
- **A local audit log** of every tool call, with nothing leaving your machine. [Audit log and analytics](https://hypergate.app/docs/audit/)
- **A full CLI** with `--json` on every command, so agents can manage it too. [CLI reference](https://hypergate.app/docs/cli/)

## Docs

Everything lives at **[hypergate.app/docs](https://hypergate.app/docs/)**, and every page is also served as Markdown for agents ([llms.txt](https://hypergate.app/llms.txt)).

## Build Hypergate into your app

> [!TIP]
> **Interested in integrating Hypergate into your app as a connector or plugin?** Your agent, harness or IDE can use every tool the user already has in Hypergate, as its own scoped agent the user can revoke. Read the [integration guide](https://hypergate.app/docs/integrate/), or paste this into your coding agent:

```text
Integrate Hypergate into this app as an MCP connector. Follow
https://hypergate.app/docs/integrate.md: detect the daemon with GET /health,
use HTTP with a dedicated agent and ask before creating it. Have the user
review server permissions before use. Stop if authorization fails, never
use the master token, and link to installation if Hypergate is missing.
```

## Contributing

<div align="center">
  <img src="docs/contributing-banner.png" alt="We welcome contributions! From people and from their agents." width="1200" />
</div>

We welcome contributions, from people and from agents. Here's where help has the most impact:

- **Catalog entries**: an official MCP server the [catalog](packages/core/src/registry.ts) doesn't have yet, with a launch config you've verified
- **Agent connections**: a client or harness that **Connected agents** can't wire up yet ([`connect.ts`](packages/core/src/connect.ts))
- **Docs**: fixes and new pages in [`docs/hub/`](docs/hub/), which publish to [hypergate.app/docs](https://hypergate.app/docs/)
- **Platform testing**: reports from running the installers on your OS, distro and hardware

See the [Contributing Guide](CONTRIBUTING.md) for setup and tests, and [AGENTS.md](AGENTS.md) for the rules every PR follows. They're written so your agent can follow them as-is. Check out issues labeled [`nekkodojo`](https://github.com/nekko-labs/hypergate/labels/nekkodojo) to get started, and come say hi in the [Nekko Dojo Discord](https://discord.gg/RCWm9DNQWd) if you'd like a pointer.

## Contributors

[![Contributors](https://contrib.rocks/image?repo=nekko-labs/hypergate)](https://github.com/nekko-labs/hypergate/graphs/contributors)

## Community

- [Nekko Dojo Discord](https://discord.gg/RCWm9DNQWd): join the community, ask questions, share what you're building
- [GitHub Issues](https://github.com/nekko-labs/hypergate/issues): bug reports and feature requests
- [Release notes](https://hypergate.app/release-notes.html): what shipped in each nightly release
- [Nekko Agent](https://github.com/nekko-labs/nekko-agent): our agent, which connects to a running Hypergate in one click

## Privacy

Hypergate runs locally and needs no account. Website and desktop analytics are off by default and never include your gateway activity. See [PRIVACY.md](PRIVACY.md).

## License

Hypergate is licensed under the [MIT License](LICENSE). Third-party fonts, icons and runtimes it ships with are listed in [ASSETS.md](ASSETS.md) and at [hypergate.app/docs/licenses](https://hypergate.app/docs/licenses/).

---

<div align="center">
  <sub>Built by <a href="https://github.com/nekko-labs">Nekko Labs</a> · <a href="https://hypergate.app">hypergate.app</a></sub>
</div>
