# Agents and permissions

Each connected client is an **agent**: a name, a token and a scope. An agent sees and calls only what its scope allows.

## Scope

| Setting | Default | Notes |
| --- | --- | --- |
| Servers | All (`*`) | Disallowed servers are hidden from `tools/list` and refused on `tools/call`. |
| Tools | All tools of allowed servers | Block single tools (`server__tool`). |
| Read-only | Off | Admits only tools whose server marks them `readOnlyHint: true`. Unmarked tools are hidden. The hint is the server's own claim. |
| Credentials | None | Deny-by-default. See [Credential vault](credentials.md). |

Denying one server for an all-servers agent pins it to the servers that exist now. Servers added later are not granted.

Every refusal is recorded in the [audit log](audit.md).

## Manage agents

In the manager: **Connected agents**, then an agent's row. In the terminal:

```bash
hypergate agent ls
hypergate agent add ci-bot --server github --server linear
hypergate agent allow <id> <server>
hypergate agent deny <id> <server>
hypergate agent rename <id> <name>
hypergate agent rotate <id>      # new token, same name and scope
hypergate agent rm <id>
```

An agent added without `--server` gets all servers.

## Tokens

- **Agent tokens** carry the agent's scope. Use one per client.
- **The master token** (shown in the gateway bar) reaches everything. Don't give it to a client.

If a token leaks, run `hypergate agent rotate <id>`. Clients connected with `hypergate mcp-headers` pick up the new token on their next connection.

## Team access

Off by default. Lets teammates on your network use your gateway as **people**: scoped like agents, but with no vault, install, request or audit tools.

Turn it on in **Settings** (master token required) and pick one listen address (Tailscale addresses are suggested first). That listener answers only `POST /mcp` with person tokens. The manager, API and vault stay on your machine. Traffic is plain HTTP, so use a private network such as Tailscale.

Manage people on the **Team** page.
