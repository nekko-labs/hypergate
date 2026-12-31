# Overview

Hypergate is a local MCP gateway that lets AI clients share MCP servers through one endpoint. Add each server once, give each client its own permissions, and review tool calls in a local audit log. The credential vault can give approved programs access to keys without exposing their values to the agent.

It runs on your machine: no account, no hosted control plane. Open source, MIT.

## How it fits

```text
Claude Code, Codex, Cursor, ...  ──►  Hypergate gateway (localhost:7777/mcp)
                                          │  per-agent token and scope
                                          │  audit log
                                          ▼
                                MCP servers (process, Docker or remote)
                                Credential vault (OS keychain)
```

- **Gateway.** One MCP endpoint merges the tools of every running server, named `server__tool`. HTTP at `/mcp` or stdio via `hypergated --stdio`.
- **Servers.** Hypergate starts, supervises and isolates each server: a sandboxed process, a Docker container, or a remote hosted endpoint.
- **Agents.** Each agent gets its own token, limited to the servers, tools and credentials you grant it.
- **Vault.** Credentials live in the OS keychain. Agents run commands with `hypergate run`, which injects them without showing them.
- **Audit log.** Every call is recorded locally: caller, tool, result, latency.

## Start here

1. [Install Hypergate](install.md).
2. [Connect your agent](connect.md).
3. [Add servers](servers.md) and [store credentials](credentials.md).

New to MCP? [Learn what a gateway does](mcp-gateway.md). If you already use more than one client, [share your MCP servers](share-servers.md) and [limit what each agent can do](restrict-tools.md).

Agents: read the [agent guide](agents.md).

## Machine-readable docs

Every page is also served as Markdown. Add `.md` to the slug, or use the **Markdown** link at the top of a page.

- [llms.txt](https://hypergate.app/llms.txt): an index of these docs.
- [llms-full.txt](https://hypergate.app/llms-full.txt): every page in one file.
