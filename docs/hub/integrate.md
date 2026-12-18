# Integrate Hypergate into your app

For people building an agent, harness, IDE or desktop app that should use the tools a user already has in Hypergate. Your app connects as its own **agent**: it shows up under its name in **Connected agents**, reaches only the servers the user allows, and can be revoked without touching anything else.

## 1. Detect a running daemon

```http
GET http://localhost:7777/health
```

```json
{ "ok": true, "service": "hypergated", "version": "1.38.15", "servers": 4, "bootComplete": true }
```

Check `service` is `hypergated`. Honour `HYPERGATE_PORT` if the user has set it. If nothing answers, offer the [install page](install.md) or run `hypergate start` if the CLI is on `PATH`.

## 2. Connect as your own agent

Pick one transport. Both create your agent on first use, with access to every server, and the user narrows it from the manager.

### HTTP with a headers helper (recommended)

Run this at every connection and again after any `401`:

```bash
hypergate mcp-headers "Your App" --create
```

It prints one JSON object of headers on stdout and nothing else. Send them on every request to `POST http://localhost:7777/mcp` (streamable HTTP). Errors go to stderr with a non-zero exit.

**Don't store the token.** Fetching it each time means a rotated token, a re-created agent or a moved port costs a reconnect, not a broken config. If your client supports a headers helper (Claude Code's `headersHelper` does), point it at the command directly:

```json
{
  "mcpServers": {
    "hypergate": {
      "type": "http",
      "url": "http://localhost:${HYPERGATE_PORT:-7777}/mcp",
      "headersHelper": "hypergate mcp-headers \"Your App\" --create"
    }
  }
}
```

### stdio

Spawn the gateway as a child process with your agent's name:

```json
{
  "mcpServers": {
    "hypergate": {
      "command": "hypergated",
      "args": ["--stdio"],
      "env": { "HYPERGATE_STDIO_AGENT": "Your App" }
    }
  }
}
```

`hypergated --stdio` attaches to the running daemon instead of starting a second copy of every server. Without `HYPERGATE_STDIO_AGENT` it uses the master token, so always set it.

## 3. Package it as a plugin or connector

The repo ships working examples you can copy:

| Package | Source | What it does |
| --- | --- | --- |
| Claude Code plugin | [`plugins/hypergate/`](https://github.com/nekko-labs/hypergate/tree/main/plugins/hypergate), [`.claude-plugin/marketplace.json`](https://github.com/nekko-labs/hypergate/blob/main/.claude-plugin/marketplace.json) | HTTP + headers helper, installed with two `claude plugin` commands |
| Claude Desktop extension | [`packaging/mcpb/manifest.json`](https://github.com/nekko-labs/hypergate/blob/main/packaging/mcpb/manifest.json) | stdio with `HYPERGATE_STDIO_AGENT=claude-desktop` |

## 4. Get listed in Connected agents

To make your app a one-click choice in the manager and in `hypergate connect`, add it as a target in [`packages/core/src/connect.ts`](https://github.com/nekko-labs/hypergate/blob/main/packages/core/src/connect.ts) and open a pull request. Follow [CONTRIBUTING.md](https://github.com/nekko-labs/hypergate/blob/main/CONTRIBUTING.md).

## Rules

- Connect as a named agent, never with the master token.
- Don't read files under `~/.hypergate` or the keychain directly. Use `/health`, the CLI and `/mcp`.
- Hypergate is local only. A cloud service can't reach it; see [team access](permissions.md#team-access) for other machines.
- Tell the user what you're doing: creating an agent is a new credential, and it appears in their manager.
