# Agents and permissions

Give each client its own named **agent**, token, and scope to control which servers it can see and which MCP tools it can call. New agents have access to all servers by default. For a setup walkthrough, see [Restrict MCP tools per agent](restrict-tools.md).

## Scope

| Setting | Default | Notes |
| --- | --- | --- |
| Servers | All (`*`) | Disallowed servers are hidden from `tools/list` and refused on `tools/call`. |
| Tools | All tools of allowed servers | Block single tools (`server__tool`). |
| Read-only | Off | Admits only tools whose server marks them `readOnlyHint: true`. Unmarked tools are hidden. The hint is the server's own claim. |
| Credentials | None | Deny-by-default. See [Credential vault](credentials.md). |

Denying one server for an all-servers agent pins it to the servers that exist now. Servers added later are not granted.

Check the [audit log](audit.md) for recorded tool-policy and app-rule refusals.

## Rules for an app

Open **Apps**, then the app. Each rule applies to all its MCP connections, including calls with a master token. **Allow** keeps existing limits. **Off** hides and blocks matching actions. **Ask** holds a call for up to 50 seconds. Open **Requests** or **Needs you** on the map to inspect the tool and arguments. Deny or allow just that call. A timeout or cancellation requires a new request. Under lockdown, approval also requires OS confirmation.

Hypergate relies on the server’s annotations. An explicit destructive hint counts as **Delete**, otherwise a read-only hint counts as **Read**. Everything else counts as **Change**, including unlabelled deletes. If you need to check every write, set both Change and Delete to Ask. These labels are not a guarantee of what the server does.

**Commands and key access** is separate. For each agent and key, choose Off, Ask each time or On. Ask requires OS confirmation before a scoped `hypergate run` or `credential_env` hands over the key. If confirmation is unavailable, nothing is handed over. A command can do anything its account permits. Hypergate cannot control later uses of a copied key or credentials held outside it. The owner’s unscoped master access is separate. See [lockdown](lockdown.md).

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
