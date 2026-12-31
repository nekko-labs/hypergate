# Hypergate CLI

`hypergate` is a thin client for the local daemon. Policy and server lifecycle stay in the daemon.

## For agents

Start with:

1. `hypergate doctor --json`
2. `hypergate mcp-headers <agent> --create` when a client needs credentials
3. `hypergate agent add <name>` followed by `hypergate agent allow <id> <server>`
4. `hypergate tools --json`
5. `hypergate --json call <tool> '<json arguments>'`

Use `--json` for automation. Success prints `{"ok":true,"data":...}`. Errors print `{"ok":false,"error":"..."}` to stdout and exit non-zero.

## Find a connector

Ask your connected agent to search for a service or action with `hypergate__connectors_search`, for example `{"query":"create dashboard"}`. Search is local. It returns 20 matches at a time. Pass `nextOffset` back as `offset` for the next page. Nekko Agent's `nekko-agent_connectors_search` uses the same reviewed snapshot. It is not a replacement for registry search and does not fetch updates.

A gateway ID points to the Add flow. A registry name like `com.posthog/mcp` goes to `hypergate__server_resolve` before requesting an install. Check the server, publisher and agent permissions before connecting. **Native only** needs a Nekko Agent account connector. **Directory only** is a suggestion, not an installer. Example actions are not a promise of access. With `live: true`, `visibleActions` contains matching names from the last tool listing of running servers visible to the caller. Recheck `tools/list` before use.

Keep internal services private by adding a custom MCP server in the manager and granting just the agents and actions you need. To [propose a public connector](https://github.com/nekko-labs/hypergate/issues/new?template=connector.yml), provide only public documentation and needed permissions. Maintainers check publisher identity, licensing and isolated operation before publishing. No private configuration is copied into the form.

## Add an app by name

```sh
hypergate add neon                       # hosted MCP with browser sign-in
hypergate add Neon --connector mcp       # explicitly choose MCP
hypergate add Neon --connector cli       # preview the curated CLI install
hypergate add Neon --connector cli --run # execute the installer
```

Exact catalog IDs take precedence over case-insensitive display names. MCP is preferred; an exact curated CLI match can also be previewed by name. No fuzzy registry result is installed. `--connection` still picks a method within one MCP entry. Custom commands, images and URLs keep the positional ID. Neon uses [hosted MCP](https://neon.com/docs/ai/neon-mcp-server) and the [vendor CLI](https://neon.com/docs/reference/cli-install).

## Commands

```
app
tray
start [--no-open] [--no-shortcut] [--desktop]
stop
restart
update [--apply]
status
list
logs <server>
catalog [filter]
search <query>
add <name-or-id> [--connector mcp|cli] [--run] [--id ID] [--name NAME] [--connection ID] [--command CMD] [--arg ARG]... [--env KEY=VALUE]... [--secret KEY=VALUE]... [--runtime RUNTIME] [--image IMAGE] [--url URL] [--cwd DIR] [--no-start]
rm <server>
server start|stop|restart <server>
tools [--server ID]
call <tool> [args] [--arg KEY=VALUE]...
open
gateway [--token-only]
mcp-headers <agent> [--create]
icon <path>
shortcut install|uninstall|status [--desktop]
autostart on|off|status
secret get|set|delete|check <key>
sandbox-exec [--mem MB] [--cpu PERCENT] [--nofile COUNT] [--strict] -- <program> [args...]
agent ls
agent add <name> [--server ID]... [--target TARGET]
agent rm <id>
agent allow <id> <server>
agent deny <id> <server>
agent rename <id> <name>
agent token <id>
agent rotate <id>
targets
connect <target> [--agent ID]
cli ls
cli search <query>
cli check <command>
cli install <id> [--run|--yes]
instructions status
instructions install <harness>|--all
instructions remove <harness>|--all
run [--agent ID] [--with CRED]... [--profile NAME] -- <command> [args...]
login <npm|github> --agent ID [--profile NAME] [--reason TEXT]
cred ls
cred set <key> [--env VAR] [--profile NAME]
cred update|roll <id>
cred rm <id>
cred guide [service]
cred allow|deny <agent> <id>
cred profile <id> [name] [--none]
cred programs <id> [program...] [--default | --none]
cred github-login [--into ID | --new | --cancel]
cred sweep [--import ID | --all]
profile ls
profile rule <pattern> <profile> | profile rule <pattern> --rm
lockdown on|off|status
authorize
notify --title TITLE [--body BODY]
usage
doctor
```

## Exit codes

All commands exit 0 on success and 1 on an operational or validation error. Exceptions:

- `status` exits 0 when the daemon is down (reporting that state is a successful check).
- `call` exits 1 when the tool reports `isError`.
- `doctor` exits 1 when the daemon is down, authentication is disabled, or a plaintext token is used while a keychain is available.
- `secret check` exits 1 when no usable keychain exists.
- `cli install` exits 0 when it prints a manual instruction without running it. It exits 1 when an executed installer fails.
- `authorize` and `notify` use code 3 when this machine cannot ask or show (see below).

`agent token` prints only the token, without a trailing newline.

## Machine-readable output

`--json` is global and may appear before or after the subcommand. It applies to:
status, list, logs, catalog, search, tools, call, gateway, usage, doctor, agent, cli, instructions, targets, connect, start, stop, restart, update, add, rm, server start|stop|restart, mcp-headers, secret check, shortcut status, autostart status.

`app`, `tray`, `open`, `icon` and `sandbox-exec` are interactive only. `status --json` succeeds when the daemon is down, with `running: false` in `data`. A tool error exits non-zero even though its JSON is well formed.

Common shapes:

* Read commands: `{"ok":true,"data": <daemon response or rendered read model>}`
* Mutations: `{"ok":true,"data": <created, updated, or action result>}`
* Errors: `{"ok":false,"error":"message"}`
* `doctor`: `data.daemon`, `data.auth`, `data.agents`, `data.servers`,
  `data.update`, `data.dataDirectory`, and `data.problems`
* `agent token`: `data` is the token string
* `targets`: `data.targets` contains detected and runnable harness rows
* `usage`: `data` contains total calls/errors and server analytics
* `start`/`restart`: `data.running`, URL, and (for restart) PID
* `stop`: `data.stopped` and current running state
* `update`: update information, or `{"applied":true}` with `--apply`
* `server` actions: the affected server id and completed action
* `secret check`: `data.available`; `shortcut status`: launcher rows;
  `autostart status`: `data.enabled`
* `cli install`: `data` includes `id`, curated instruction, and `executed`;
  prose/URL instructions are never executed

## Agent and connection management

- `agent add` without `--server` grants access to all servers. One or more `--server` flags create an explicit allow-list.
- `allow` and `deny` change one server at a time.
- Official catalog agents cannot be renamed. The CLI says so instead of showing a raw HTTP 409.
- `targets` lists detected harnesses.
- `connect <target>` creates or reuses the target's agent. For runnable CLI targets the daemon runs the client's command without a shell. Other targets print their configuration snippet.

## Credentials

For two GitHub credentials, label each in Credentials (for example, `personal` and `work`). Ask with `hypergate login github --agent editor --profile personal`, or pass `profile` to `login_request` or `credential_request`. A profile is a local label, not proof of repository access. An existing token needs an agent grant; missing profiles start a separate sign-in request. Ambiguous matches require a profile or an exact credential ID. Retry after approval and use the returned ID with `hypergate run --agent editor --with ID -- gh ...`.

`cred` manages the vault. Values live in the OS keychain and the CLI never prints one. See the [credential vault](hub/credentials.md) and [lockdown](hub/lockdown.md) pages.

- `cred set` and `cred update` read the value from hidden input at a terminal, or from a pipe. Never from an argument, because any process can read argv.
- `<key>` for `cred set` is an existing id (replaced in place), a guide service (`fly`, `github`, ...), or a name for a new credential.
- `cred update` refuses an unknown id.
- `cred allow` and `cred deny` grant or revoke one credential for one agent. Credentials are deny-by-default.
- `cred programs` sets which programs `run` may inject a credential into under lockdown.

`run` resolves the caller's allowed credentials and starts the command directly (no shell) with them in its environment.

- `--agent` limits credentials to that agent's grants and attributes the use to it. Without it, every credential is eligible.
- `--with` picks specific ids.
- The exit code is the command's.
- Two credentials that set the same env var are an error.
- When the command gets a GitHub token (`GH_TOKEN` or `GITHUB_TOKEN`), plain `git` gets it too, for HTTPS to github.com and gist.github.com. `run` adds a credential helper (`hypergate git-credential`) through `GIT_CONFIG_*` variables on that process only, so `hypergate run -- git push` works without `gh auth setup-git` and nothing is written to your git config.
- Lockdown on or off, `run` refuses commands that would save a login outside the vault after they end: `gh auth setup-git`, `gh auth login`, `git config --global` or `--system` setting a `credential.*` key, `git credential approve`, `npm login`, `fly auth login`, `vercel login`, `gcloud auth login` and `docker login`. Run one yourself, without Hypergate, if you do want the saved login.

`profile rule` maps a folder (`.`, `~/code/acme`) or git remote prefix (`github.com/acme`) to a profile. `run` uses it to choose between credentials for the same service. A path rule beats a remote rule. The longest pattern wins.

`lockdown off` and `authorize` ask the OS to confirm a person is present. `authorize` exits 0 when confirmed, 1 when not, and 3 when this machine cannot ask.

## Agent instruction files

`instructions` puts a short Hypergate block into each harness's global instruction file:

- Claude Code: `~/.claude/CLAUDE.md` (or under `CLAUDE_CONFIG_DIR`)
- Codex: `~/.codex/AGENTS.md` (or under `CODEX_HOME`)
- Gemini CLI and Antigravity: `~/.gemini/GEMINI.md`
- OpenCode: `~/.config/opencode/AGENTS.md` (or the Claude Code file it falls back to)
- Devin Desktop: `~/.devin/global_rules.md`

The block tells every session, whichever model the harness runs, that credentials come from the vault through `hypergate run`, that they are never written down or pasted, and that a missing credential, CLI or server is requested, not worked around.

- The block sits between `<!-- hypergate:begin vN -->` and `<!-- hypergate:end -->`. Nothing outside the markers changes.
- `install` is idempotent and upgrades an older block in place.
- `--all` installs for every harness whose config directory exists, and removes from every file that has a block.
- Before first changing an existing file, Hypergate copies the original to `~/.hypergate/instructions-backup/`.
- A file with a begin marker and no end marker is reported and left alone.
- `hypergate start` suggests `instructions install --all` when it finds harnesses with no block. It never writes on its own.
- `install` and `remove` exit 1 if any file could not be written.

## Logins outside the vault

`cred sweep` lists logins that tools keep outside the vault:

- CLI config files: GitHub CLI, Fly.io, Vercel, Supabase, npm, the Git credential store.
- A git credential helper in your global git config that hands out the GitHub CLI's token (what `gh auth setup-git` writes). It has no value to import, so the finding names the `git config --global --unset-all` command that removes it.
- Model-provider keys exported from shell startup files or stored by agent tools (Codex, Gemini CLI, aider).
- Report-only entries: AWS, Google Cloud, Azure, Docker, netrc.

Output is masked. No value is printed.

- `--import ID` moves one finding into the vault, then removes it at the source. The file is first backed up under `~/.hypergate/ambient-backup/` for seven days.
- `--all` does that for every finding Hypergate can remove.

`notify` shows one OS notification. It exits 0 when shown, 1 when the platform mechanism failed, and 3 when this machine cannot show one. The daemon's watcher uses it.

## Curated CLI installation

`cli install` accepts curated catalog ids only.

- Without `--run` or `--yes`, it prints the curated install instruction and does not run it.
- With either flag, only a plain argv-like instruction is run directly. URLs, prose and shell syntax are reported as manual instructions.
- No shell is invoked and no argument is built from user input.

## JSON examples

The envelope is the same when the daemon reports an error:

```json
{"ok":true,"data":{"running":true,"version":"1.0.2","servers":2,"port":7777}}
{"ok":false,"error":"GET /api/servers failed (503): daemon unavailable"}
```

`agent ls`, `cli ls`, `cli search`, and `cli check` return their corresponding
daemon rows in `data`; `tools` returns tool rows; `call` returns the MCP result;
`logs` returns `{ "logs": [...] }`; `list` returns server rows; `catalog` and
`search` return registry rows; and `gateway` returns URL/token/stdio fields.
`agent add`, `allow`, `deny`, `rename`, `rotate`, and `connect` return the
daemon's resulting agent or connection object. `agent rm` and `rm` return the
removed id. `mcp-headers` returns the parsed headers object.
