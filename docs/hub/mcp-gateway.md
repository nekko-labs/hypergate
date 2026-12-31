# What is an MCP gateway?

An MCP gateway gives AI clients one connection to tools from multiple Model Context Protocol (MCP) servers. Instead of configuring each server in each client, you add the servers to the gateway. The gateway shows each client the tools it is allowed to use and forwards calls to the server that provides them.

## Client, gateway, and server

| Role | What it does |
| --- | --- |
| MCP client | An app such as Claude Code or Cursor that discovers tools and calls them on the model's behalf. |
| MCP gateway | An intermediary that combines tool lists, applies access rules, and routes calls. |
| MCP server | Provides the actual tools, such as reading a GitHub issue or looking up a document. |

In Hypergate, a client asks for the tool list at `http://localhost:7777/mcp`. It sees the tools allowed for its agent token. A name like `github__get_issue` identifies the server and tool, so Hypergate knows where to send the call. The model still runs wherever your client runs. Hypergate's gateway combines **tools**, not MCP prompts or resources.

## When a gateway helps

- **You use more than one client.** [Share the servers you already configured](share-servers.md) rather than maintaining a separate list in each app.
- **Different agents need different access.** [Restrict which tools each agent can call](restrict-tools.md) and review gateway activity in the [audit log](audit.md).
- **You run a mix of local and hosted servers.** Hypergate can supervise a local process or Docker container and connect to hosted servers from the same endpoint. See [server runtimes](servers.md#isolation).

If you have one client and one server and don't need shared access rules or logging, a direct connection may be simpler. Hypergate runs on your machine by default. It can reach a hosted MCP server, but that doesn't make its localhost endpoint reachable from a cloud client.

## Try it

[Install Hypergate](install.md), [add a server](servers.md#add-a-server), then [connect an MCP client](connect.md).
