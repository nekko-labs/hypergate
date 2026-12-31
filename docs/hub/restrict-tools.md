# Restrict MCP tools per agent

To restrict an AI agent's MCP access, give it its own Hypergate token, allow only the servers it needs, and block specific tools or turn on read-only mode. Hypergate filters discovery and enforces restrictions on calls through the gateway. These settings don't restrict direct connections to the same server.

## Limit one agent

1. Open **Connected agents** and select the agent. Start with only the servers it needs. New agents default to all servers unless you narrow their scope.
2. Block individual tools by their `server__tool` names when most of a server is useful but a particular action isn't. Turn on **Read-only** if the agent should see only tools the server explicitly marks `readOnlyHint: true`. Unmarked tools are excluded in that mode.
3. Reconnect or refresh the client if it caches the tool list. Check the tools from that client's connection, not the manager's master connection. Try an allowed lookup and confirm that a tool you blocked is no longer listed.

**Example:** An editor assistant that only looks up GitHub issues needs the GitHub server and read-only mode, not access to every configured app. Read-only mode trusts the server's tool annotations. For stronger protection, also use a read-only account or upstream token with the minimum privileges.

## Require approval for writes across an app

Open **Apps**, select the app, and set both **Change** and **Delete** to **Ask** if you want to review actions in either category. Approving a request allows that call only. Choose **Off** to block a category instead. App rules add restrictions; they don't grant access the agent doesn't already have. The categories use server annotations, so a delete that isn't marked destructive may fall under **Change**.

## Keep credentials and other access paths separate

Tool limits apply to MCP calls through Hypergate. They don't limit what a CLI, directly connected server, or copied credential can do. Review [credential grants](credentials.md) and [lockdown](lockdown.md) separately, remove direct connections you don't want the client to use, and consult the [audit log](audit.md) for recorded gateway activity.

See [Agents and permissions](permissions.md) for token rotation, rule behavior, and team access.
