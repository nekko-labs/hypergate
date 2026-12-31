# Share MCP servers across AI clients

Add an MCP server to Hypergate once, then connect each local AI client to the same gateway. Give each client a separate named agent and token. They can share a server without sharing permissions or editing separate copies of its configuration.

## Example: use GitHub from Claude Code and Cursor

1. [Install and start Hypergate](install.md). In the manager, use **Add** to find the [GitHub MCP server](servers.md#add-a-server) and complete its browser sign-in.
2. Follow the [Claude Code](claude-code.md) and [Cursor](cursor.md) guides. On the same machine, both clients can use `http://localhost:7777/mcp` (or your configured port). Use each client's scoped token, not the master token.
3. In **Connected agents**, limit each client to the servers it needs. For example, let both clients see GitHub, but [set Cursor to read-only](restrict-tools.md#limit-one-agent) if you only use it to look up issues. Without a server restriction, a new agent can access all servers by default.
4. In each client, check that `hypergate` is connected and ask it to look up an issue. Check the [audit log](audit.md) for the caller name. Once the gateway route works, remove any duplicate direct GitHub MCP entry in the client so it can't keep calling GitHub outside the gateway.

Add or update servers in Hypergate rather than in every client. A new server is available only to clients whose scope includes it, which includes any agent configured for all servers. Upstream sign-in belongs to the server connection you added; separate client tokens do not create separate GitHub identities.

For a local command that does not need Docker, see the [Docker MCP Gateway comparison](/compare/docker-mcp-toolkit/) and its two-client walkthrough.

## Connect another client

Use the [Codex](codex.md), [VS Code](vs-code.md), or [other MCP client](connect.md) instructions. Use [Team access](permissions.md#team-access) for teammates on a private network. That is a separate setup from sharing servers across apps on your own computer.
