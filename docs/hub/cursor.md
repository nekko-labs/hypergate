# Connect Cursor

Connect Cursor to Hypergate on the same machine to use permitted MCP tools through one gateway. Install and start Hypergate first, and add at least one server if you want to use that server's tools. See [Install](install.md) and [Servers](servers.md).

## Connect

1. In Hypergate, open **Connected agents** and choose **Cursor**. Hypergate shows a configuration snippet and its destination. Limit the Cursor agent to the servers and tools it needs before making calls; new agents can see all servers by default.
2. Merge the shown `hypergate` entry into `~/.cursor/mcp.json`, preserving any existing `mcpServers` entries. The snippet contains a scoped bearer token: keep the file private and do not commit or share it.
3. Cursor picks up the file without a restart. In Cursor's MCP settings, check that `hypergate` is enabled and connected.

Hypergate generates a Streamable HTTP entry with this shape. The placeholder is not a working token; use the actual snippet shown privately by the manager and its actual endpoint.

```json
{
  "mcpServers": {
    "hypergate": {
      "url": "http://localhost:7777/mcp",
      "headers": { "Authorization": "Bearer <CURSOR_AGENT_TOKEN>" }
    }
  }
}
```

The manager targets the global file above. Cursor also supports project configuration at `<project>/.cursor/mcp.json`. Project files can be shared or committed, so do not put a bearer token in one. The default endpoint is local to the machine running the client; use the endpoint shown by Hypergate if its port differs.

## Verify without changing data

1. In Cursor's MCP settings, inspect the `hypergate` server and its available tools. Ask Cursor to call the read-only `hypergate__clis_list` tool with no query and report the installed CLI names. Do not ask it to install anything.
2. In Hypergate, check **Connected agents** for Cursor and **Analytics** for the corresponding call and caller. `hypergate status` checks the daemon and server status; `hypergate usage` shows usage. Avoid `hypergate gateway` for this check because it displays the master token.

A successful connection does not grant every upstream server or credential. See [Agents and permissions](permissions.md), [Built-in gateway tools](gateway-tools.md), and [Audit log](audit.md).

## Troubleshooting

- **No server or tools:** Check the global versus project path, valid JSON, the `mcpServers` root, and whether the entry is enabled. Confirm Hypergate is running with `hypergate status`.
- **Unauthorized after token rotation:** Reopen the Cursor connection instructions in Hypergate and update the entry with the current scoped token. Never substitute the master token.
- **A particular tool is missing or blocked:** Check the Cursor agent's allowed servers, tool restrictions and read-only setting in Hypergate. Read-only scope hides tools without a `readOnlyHint`, and credentials have separate grants. Check the audit log for refusals.
- **Remote session cannot connect:** `localhost` means the machine or container where the client connection runs, not necessarily the machine running Hypergate. Use a suitable supported connection in that environment; do not expose the local gateway publicly as a shortcut.

See also [Connect an agent](connect.md), [Credential vault](credentials.md), and [the vendor's MCP reference for the editor (now under Grok Build)](https://docs.grok.com/build/agents-window/mcp).
