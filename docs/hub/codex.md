# Connect Codex

Connect the local Codex CLI to Hypergate over Streamable HTTP. [Install and start Hypergate](install.md) on the machine running Codex and [add any servers](servers.md) you want it to use. Codex's local IDE extension uses the same MCP configuration when it runs on that host.

## Connect

1. In Hypergate, open **Connected agents** and add a **Custom agent** named **Codex**, or reuse an existing Codex agent. You can also create one from the terminal with `hypergate agent add Codex --server <server-id>` (replace `<server-id>` with an installed server ID and repeat `--server` for other allowed servers). `hypergate agent ls` lists existing agents and their IDs. Review the [agent's permissions](permissions.md) before making calls; omitting `--server` grants access to all servers.
2. Add the following to `~/.codex/config.toml` (or `config.toml` under `CODEX_HOME` if set). Update an existing `[mcp_servers.hypergate]` table rather than adding it twice. Use Hypergate's actual port if it differs from `7777`.

   ```toml
   [mcp_servers.hypergate]
   url = "http://localhost:7777/mcp"
   bearer_token_env_var = "HYPERGATE_CODEX_TOKEN"
   ```

   This is Codex's native configuration. Do not paste Hypergate's generic `.mcp.json` snippet into it. Codex also reads `.codex/config.toml` in trusted projects, but the user file is the simplest choice for a local gateway.
3. Provide the scoped **Codex agent token** as `HYPERGATE_CODEX_TOKEN` in the environment of the Codex process. Use the raw agent token, without a `Bearer ` prefix; Codex adds the prefix. Never use the gateway master token or put any token in TOML, shell history, a repo, or chat. For Bash or Zsh, this launches Codex with the token in its process environment without printing it. Replace `<codex-agent-id>` with the ID from `hypergate agent ls`:

   ```bash
   (HYPERGATE_CODEX_TOKEN="$(hypergate agent token '<codex-agent-id>')" &&
     [ -n "$HYPERGATE_CODEX_TOKEN" ] && export HYPERGATE_CODEX_TOKEN && codex)
   ```

   For the IDE extension, set the variable in the environment that launches the IDE, then restart it. Setting it in an already-open integrated terminal does not change the extension's environment.

## Verify without changing data

1. Run `codex mcp list` to confirm that `hypergate` is registered. In a fresh Codex session with the variable set, enter `/mcp` and check that Hypergate's tools appear. Registration alone does not prove the gateway accepted the connection.
2. Ask Codex to call `hypergate__clis_list` with no query and report the installed CLI names only. This tool reads metadata and does not install anything.
3. In Hypergate, confirm the successful call in [Analytics](audit.md) is attributed to the **Codex** agent.

## Troubleshooting

- **Server is not listed:** Check `CODEX_HOME`, the `[mcp_servers.hypergate]` table, and any trusted project or managed configuration that may override or disable it. Restart the session after editing the file.
- **Unauthorized or an unexpected sign-in prompt:** Make sure the process inherited `HYPERGATE_CODEX_TOKEN` and that it holds the current agent token. Restart with the new value after rotation. Gateway bearer authentication does not use `codex mcp login`.
- **Connection refused:** Check `hypergate status` and the configured port. `localhost` resolves on the host where Codex runs. A Codex cloud task or a separate remote host cannot reach your machine's local endpoint this way.
- **Connected but tools are missing:** Check the Codex agent's server and tool scope and read-only setting in Hypergate. Check any Codex-side tool filters and inspect [Analytics](audit.md) for refusals.

See [Connect an agent](connect.md), [Agents and permissions](permissions.md), and [Built-in gateway tools](gateway-tools.md). OpenAI documents [Codex MCP setup](https://learn.chatgpt.com/docs/extend/mcp?surface=cli) and the [configuration keys](https://learn.chatgpt.com/docs/config-file/config-reference).
