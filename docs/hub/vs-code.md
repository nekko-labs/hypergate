# Connect VS Code

Connect VS Code and Copilot Chat to Hypergate on the same machine to use permitted MCP tools through one gateway. If you use the OpenAI Codex extension instead of Copilot Chat, follow [Connect Codex](codex.md). Install and start Hypergate first, and add at least one server if you want to use that server's tools. See [Install](install.md) and [Servers](servers.md).

## Connect

1. In Hypergate, open **Connected agents** and choose **VS Code**. Hypergate shows a configuration snippet and its destination. Limit the VS Code agent to the servers and tools it needs before making calls; new agents can see all servers by default.
2. Merge the shown `hypergate` entry into the user MCP configuration, preserving existing `servers` entries. Hypergate targets these standard paths:
   - macOS: `~/Library/Application Support/Code/User/mcp.json`
   - Windows: `%APPDATA%\Code\User\mcp.json`
   - Linux: `~/.config/Code/User/mcp.json`
3. The snippet contains a scoped bearer token. Keep the file private and do not commit or share it. In VS Code, run **MCP: List Servers**, select `hypergate`, and start it if needed.

Hypergate generates a Streamable HTTP entry with this shape. The placeholder is not a working token; use the actual snippet shown privately by the manager and its actual endpoint.

```json
{
  "servers": {
    "hypergate": {
      "type": "http",
      "url": "http://localhost:7777/mcp",
      "headers": { "Authorization": "Bearer <VS_CODE_AGENT_TOKEN>" }
    }
  }
}
```

VS Code also supports workspace MCP configuration at `<project>/.vscode/mcp.json` and configurations in profiles or remote environments. Use the correct profile and host. Do not commit a token in a workspace file; VS Code supports secure input prompts for secrets as described in its [MCP configuration reference](https://code.visualstudio.com/docs/agents/reference/mcp-configuration). The default endpoint is local to the machine running the connection; use the endpoint shown by Hypergate if its port differs.

## Verify without changing data

1. Run **MCP: List Servers** and inspect `hypergate` and its status. In Copilot Chat agent mode, use **Select Tools** to see its tools. Ask the agent to call the read-only `hypergate__clis_list` tool with no query and report the installed CLI names. Do not ask it to install anything.
2. In Hypergate, check **Connected agents** for VS Code and **Analytics** for the corresponding call and caller. `hypergate status` checks daemon and server status; `hypergate usage` shows usage. Avoid `hypergate gateway` for this check because it displays the master token.

A successful connection does not grant every upstream server or credential. See [Agents and permissions](permissions.md), [Built-in gateway tools](gateway-tools.md), and [Audit log](audit.md).

## Troubleshooting

- **No server or tools:** Check the active profile, user versus workspace path, valid JSON, the `servers` root, and whether the server is running. Use **MCP: List Servers** to restart it or show its output; `hypergate status` checks the daemon. If the tool list is stale, use **MCP: Reset Cached Tools**.
- **Unauthorized after token rotation:** Reopen the VS Code connection instructions in Hypergate and update the entry with the current scoped token. Never substitute the master token.
- **A particular tool is missing or blocked:** Check the VS Code agent's allowed servers, tool restrictions and read-only setting in Hypergate. Read-only scope hides tools without a `readOnlyHint`, and credentials have separate grants. Check the audit log for refusals.
- **Remote session cannot connect:** `localhost` means the machine or container where the client connection runs, not necessarily the machine running Hypergate. Check whether the server is configured locally, remotely, or in a dev container. Use a suitable supported connection in that environment; do not expose the local gateway publicly as a shortcut.

See also [Connect an agent](connect.md), [Credential vault](credentials.md), and Microsoft's guide to [adding and using MCP servers](https://code.visualstudio.com/docs/agent-customization/mcp-servers).
