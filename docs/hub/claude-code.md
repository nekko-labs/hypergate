# Connect Claude Code

Use Hypergate's MCP tools from a local Claude Code session without connecting each server separately. [Install and start Hypergate](install.md) on the same machine, and install [Claude Code](https://code.claude.com/docs/en/setup). Add any upstream [servers](servers.md) you want Claude Code to use.

## Connect

Choose one setup method to avoid duplicate MCP entries.

**From Hypergate:** Open **Connected agents**, choose **Claude Code**, and follow the connection instructions. Or run `hypergate connect claude-code` from your terminal. Hypergate registers the Streamable HTTP server `hypergate` in Claude Code's user scope, so it is available across projects. It uses a `headersHelper` when it can run the Hypergate CLI. If it falls back to a static header, the configuration contains a scoped agent token: keep it private and never substitute the gateway master token.

**From Claude Code:** Install the Hypergate plugin if you prefer to manage the connection through Claude Code:

```bash
claude plugin marketplace add nekko-labs/hypergate
claude plugin install hypergate@nekko-labs
```

Start a new local Claude Code session. The plugin runs `hypergate mcp-headers claude-code --create` to obtain the Authorization header and can create the **Claude Code** agent on first use. You do not need to copy a token. The `hypergate` executable must be on the session's `PATH`. If the daemon uses a nondefault port, set `HYPERGATE_PORT` in the environment that launches Claude Code; the plugin defaults to `http://localhost:7777/mcp`.

New agents can see all servers by default. In **Connected agents**, open **Claude Code** and limit its server and tool access before using it for work. Vault credentials are granted separately.

## Secure Claude Code MCP access

- Keep the service credential in the server's approved sign-in or [Hypergate vault](credentials.md), not in `.mcp.json`, chat, or shell startup files. The gateway entry needs only its own scoped authorization. Treat the helper and any static client token as sensitive configuration.
- Review project `.mcp.json` entries before approving them. In Claude Code, review `/mcp` and remove unused or duplicate direct entries. Start with [read-only scope](restrict-tools.md#limit-one-agent); allow only the writes you actually need, with confirmation where supported.
- Manage Claude Code's native shell and file access separately with its [permissions and Bash sandbox](https://code.claude.com/docs/en/sandboxing). Terminal commands, existing CLI logins, and direct MCP connections do not go through Hypergate. A local gateway also does not make Claude model requests local or prevent tool results from reaching the model provider.

Follow the [MCP security checklist](credentials.md#mcp-security-checklist), then [test a restricted client](credentials.md#test-a-restricted-client) before connecting real data.

## Verify without changing data

1. Open `/mcp` inside Claude Code and find the Hypergate server. Connect or reconnect it if needed; it should show as connected and list tools. For the direct user-scope entry, `claude mcp list` also shows connection status.
2. In Claude Code, ask it to call `hypergate__clis_list` with no query and report the installed CLI names only. This tool reads metadata and does not install anything.
3. In Hypergate, confirm **Claude Code** appears under **Connected agents** and the successful call is attributed to that agent in [Analytics](audit.md).

## Troubleshooting

- **Connection refused:** Run `hypergate status` to check the daemon. Confirm the `/mcp` endpoint and port, then reconnect from `/mcp` in Claude Code. A local gateway is not reachable via Claude Code on the web or a claude.ai cloud connector.
- **Helper missing or unauthorized:** Start Claude Code from an environment where `hypergate` is on `PATH`. Reconnect to refresh a rotated token when a helper is configured. For a static header, reconnect from Hypergate to update the entry. If you want to revoke the plugin connection, uninstall the plugin first, then remove the agent in Hypergate; the plugin's `--create` helper can otherwise create the agent again.
- **Entry is missing or duplicated:** Check `/plugin` for the plugin and `/mcp` for the registered server. Keep one setup method. Claude Code's local or project MCP entry can override a same-name user entry; check the scope before removing it.
- **Connected but a tool is missing:** Check the Claude Code agent's server, tool, and read-only settings in Hypergate, and Claude Code's own permissions or managed MCP policies. Reconnect to refresh discovery after a scope change.

See [Connect an agent](connect.md), [Agents and permissions](permissions.md), and [Built-in gateway tools](gateway-tools.md). For client details, see Anthropic's [Claude Code MCP reference](https://code.claude.com/docs/en/mcp) and [plugin CLI reference](https://code.claude.com/docs/en/plugins/cli-reference).
