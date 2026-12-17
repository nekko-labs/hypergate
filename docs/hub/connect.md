# Connect an agent

All agents use the same endpoint. Each gets its own token and [scope](permissions.md).

| Transport | Address |
| --- | --- |
| HTTP | `http://localhost:7777/mcp` with `Authorization: Bearer <token>` |
| stdio | `hypergated --stdio` |

`hypergated --stdio` attaches to the running daemon. It does not start a second copy of your servers.

## From the manager

Open **Connected agents** and pick a client. Hypergate runs the client's own `mcp add` command, or shows the snippet and the file it goes in. The exact command is always shown.

| Client | How it connects |
| --- | --- |
| Claude Code, Gemini CLI, OpenClaw | Hypergate runs the client's CLI for you. |
| Cursor, VS Code, Antigravity, Warp, Hermes | Config snippet and file path. |
| `.mcp.json` (Codex, Windsurf, Zed, ...) | Generic `mcpServers` snippet. |
| Nekko Agent | One-click link. Also auto-detects a running daemon: **Settings → MCP servers → Connect gateway**. |
| DeepSeek Harness, Orca, Odysseus | Manual steps shown in the manager. |
| Devin (cloud) | Needs a public URL. A local gateway can't serve it directly. |

## From the terminal

```bash
hypergate targets                      # clients detected on this machine
hypergate connect claude-code          # create or reuse its agent, then wire it up
hypergate gateway                      # endpoint and master token
```

## Claude Code

Plugin (no token, port or JSON to manage):

```bash
claude plugin marketplace add nekko-labs/hypergate
claude plugin install hypergate@nekko-labs
```

Or by hand:

```bash
claude mcp add -t http hypergate http://localhost:7777/mcp -H "Authorization: Bearer <token>" -s user
```

The plugin and the manager's connect button use `hypergate mcp-headers claude-code --create` as a headers helper. Claude Code runs it on each connection and after any `401`. A rotated token or new port then needs only a reconnect.

## Claude Desktop

Install the `hypergate.mcpb` extension from **Settings → Extensions**. It runs `hypergated --stdio` as its own agent, **Claude Desktop**, which you can scope or revoke separately.

## stdio config

```json
{ "mcpServers": { "hypergate": { "command": "hypergated", "args": ["--stdio"] } } }
```

Without further setup, stdio uses the master token. To run as a scoped agent, set `HYPERGATE_STDIO_AGENT=<name>` in the config's `env`.

## claude.ai custom connectors

Not supported. Anthropic's cloud opens those connections, so the server must be public and `https://`. A local gateway is neither. Use the plugin, the Desktop extension or `mcp add`.

## Instruction files

Agents follow rules better from their global instruction file. Hypergate can add a short block telling the agent to use the vault, never handle raw credential values, and request what is missing.

```bash
hypergate instructions status
hypergate instructions install --all
hypergate instructions remove --all
```

| Harness | File |
| --- | --- |
| Claude Code | `~/.claude/CLAUDE.md` (honours `CLAUDE_CONFIG_DIR`) |
| Codex | `~/.codex/AGENTS.md` (honours `CODEX_HOME`) |
| Gemini CLI, Antigravity | `~/.gemini/GEMINI.md` |
| OpenCode | `~/.config/opencode/AGENTS.md`, or Claude Code's file when OpenCode falls back to it |
| Devin Desktop | `~/.devin/global_rules.md` |

The block sits between `<!-- hypergate:begin vN -->` and `<!-- hypergate:end -->`. Nothing outside the markers changes. The original file is backed up to `~/.hypergate/instructions-backup/` first. Nothing is written without your approval: the manager offers it per agent.
