# Servers and isolation

Add an MCP server once in Hypergate to make its tools available to the clients you allow. Run the server in a local process or Docker container, or connect to a hosted endpoint. For a walkthrough with two clients, see [Share MCP servers](share-servers.md).

## Apps and tools

The manager opens on a **Map**: your agents on one side, Hypergate in the middle, your apps on the other. One rule sorts everything on it.

- **It has an account: it's an app.** GitHub, Fly.io, Gmail. An app can have several ways in: its MCP server, its command (`gh`, `flyctl`) or a stored key. They are listed together on the app's page.
- **It has no account: it's a tool on this computer.** `uv`, `node`, `git`, and MCP servers such as Playwright that sign in to nothing.

When a tool is missing, the app that needs it says so. AWS shows "Needs uv", with a button that finds it.

## Remove an app or a connection

Open the app and choose **Remove app**. Hypergate lists what will go before it removes anything: each MCP server with its saved sign-in, and each stored key. A command such as `gh` stays installed.

To remove one way in and keep the rest, open it under the app's connections and choose **Remove connection** or **Remove key**. To stop using a connection without signing out, turn off **Use this connection**.

Removing a sign-in deletes it from this computer. To end the access at the provider too, remove Hypergate in that account's settings.

## Add a server

In the manager, **Add** searches apps and tools together.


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

Compare the [Docker MCP Gateway and Hypergate setups](/compare/docker-mcp-toolkit/) before choosing a runtime.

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

Many servers need a CLI (`npx`, `uvx`, `docker`, `flyctl`, cloud CLIs). The **Tools** page and `hypergate cli ls` show installed CLIs with version and path, and how to install a missing one.

```bash
hypergate cli check flyctl
hypergate cli install <id>          # prints the curated install command
hypergate cli install <id> --run    # runs it
```
