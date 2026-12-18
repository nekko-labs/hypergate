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

Use HTTP for scoped integrations. Ask before creating an agent: new agents initially have access to every server. Have the user narrow access in the manager before using tools. Named agents are not an isolation boundary between local processes.

### HTTP with a headers helper (recommended)

Run this once with user consent:

```bash
hypergate mcp-headers "Your App"
```

It prints one JSON object of headers on stdout and nothing else. Send them on every request to `POST http://localhost:7777/mcp` (streamable HTTP). Errors go to stderr with a non-zero exit.

**Don't store the token.** On subsequent connections omit `--create`. If authorization fails, stop and ask the user to reconnect. Do not automatically recreate a revoked agent. For clients that support a headers helper:

```json
{
  "mcpServers": {
    "hypergate": {
      "type": "http",
      "url": "http://localhost:${HYPERGATE_PORT:-7777}/mcp",
      "headersHelper": "hypergate mcp-headers \"Your App\""
    }
  }
}
```

### stdio

For integrations that require scoped access, use HTTP rather than relying on a stdio agent name alone.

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
