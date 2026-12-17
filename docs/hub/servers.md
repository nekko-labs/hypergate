# Servers and isolation

Hypergate runs your MCP servers and exposes all their tools at one endpoint. You choose each server's isolation.

## Add a server

**Catalog.** A curated list of servers with tested launch settings: GitHub, Linear, Figma, Supabase, Context7, Atlassian, AWS, Azure, Google Cloud, Cloudflare, Fly.io, Nekko Agent and more. Each entry is marked **Official** (published by the vendor) or **Community**.

**Registry.** Search the official MCP registry at `registry.modelcontextprotocol.io`.

**Custom.** Any command that speaks MCP over stdio, or any remote MCP URL.

```bash
hypergate catalog                                  # browse the catalog
hypergate search postgres                          # search the registry
hypergate add github                               # add a catalog entry
hypergate add fly --secret FLY_API_TOKEN=...       # supply a required credential
hypergate add mine --command npx --arg -y --arg some-mcp-server
hypergate rm mine
```

Useful `add` flags: `--runtime docker`, `--image`, `--url`, `--env K=V`, `--secret K=V`, `--cwd`, `--no-start`. If an entry needs a credential and you don't pass it, Hypergate reads it from your environment. Secret values go into the [vault](credentials.md), never into logs.

## One-click sign-in

Remote first-party servers that support OAuth (GitHub, Context7, ...) add with one button. The provider's login opens in your browser. No token to paste. Sign-ins are stored in the OS keychain.

## Isolation

| Runtime | How it runs | Pros | Cons |
| --- | --- | --- | --- |
| **Process** (default) | Child process with a scrubbed environment, only its own injected credentials, a restricted working directory and limits, no shell. | No dependencies, starts instantly. | Shares the kernel; weaker than a container. |
| **Docker** | One container per server, capabilities dropped, `no-new-privileges`. | Strong isolation, reproducible. | Needs Docker; slower cold start. |
| **Remote** | Nothing runs locally. Hypergate holds an authenticated connection to the provider's hosted endpoint. | Nothing to install; official servers; OAuth sign-in. | You trust the provider; needs network. |

Set a default at setup. Override it per server.

## Run and inspect

```bash
hypergate list                          # servers and their state
hypergate server start|stop|restart <id>
hypergate logs <id>
hypergate tools --server <id>           # the tools a server exposes
hypergate call <server>__<tool> '{"key":"value"}'
```

`tools` and `call` go through `/mcp` with a token, like an agent, so they test the real gateway.

The manager shows each server's state, logs and tools. Its tool inspector shows each tool's description and typed parameters from the live schema.

## Command-line tools

Many servers need a CLI (`npx`, `uvx`, `docker`, `flyctl`, cloud CLIs). The **CLIs** view and `hypergate cli ls` show installed CLIs with version and path, and how to install a missing one.

```bash
hypergate cli check flyctl
hypergate cli install <id>          # prints the curated install command
hypergate cli install <id> --run    # runs it
```
