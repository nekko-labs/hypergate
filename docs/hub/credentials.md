# Credential vault

The vault holds the API keys and tokens your CLIs and servers need. An agent can use a credential without seeing its value, and only if you grant it.

## Storage

- Values live in the OS keychain (Keychain, Credential Manager, Secret Service), one entry per credential.
- With no keychain, they fall back to `~/.hypergate/credentials/<id>.json` (mode 0600).
- `~/.hypergate/credentials.json` holds metadata only: name, env var, profile, bound programs, a masked hint, timestamps.

A value leaves the vault in only four ways:

1. Injected into a managed server's environment at start.
2. Injected into a command by `hypergate run`.
3. Returned by the `hypergate__credential_env` tool (never under [lockdown](lockdown.md)).
4. Revealed to you in the manager, after an OS prompt (Touch ID, Windows Hello, polkit).

## Add a credential

In the manager: **Credentials → Add credential**. Guides cover 54 services, each with the env var that tools read and a link to the provider's token page. You can also add your own.

```bash
hypergate cred guide fly            # where to get a Fly.io token
hypergate cred set fly              # prompts for the value (hidden input)
hypergate cred set my-key --env MY_API_KEY
hypergate cred update <id>          # replace a value in place
hypergate cred ls
hypergate cred rm <id>
```

Values are never accepted as arguments, because other processes can read argv. Pipe a value in or type it at the prompt.

The id is a slug of the name, such as `fly-io-api-token`. Find ids with `cred ls` or `hypergate__credentials_list`.

**Sign in with GitHub** (or `hypergate cred github-login`) stores one token that reaches every org and repo your account can see. It uses your installed `gh` in a throwaway config folder.

## Grant credentials to agents

Credentials are deny-by-default: a new agent gets none.

```bash
hypergate cred allow <agent> <id>
hypergate cred deny <agent> <id>
```

Or use the switches on a credential's row. When an agent requests a credential it lacks, the request appears in **Credentials** with its reason. Approving it asks for OS confirmation and flips the same switch.

Deleting a credential removes it from the keychain and from every agent and server that referenced it.

## Run a command with credentials

```bash
hypergate run --agent claude-code -- gh pr list
hypergate run --agent claude-code --with fly-io-api-token -- flyctl deploy
```

- `--agent <name>` limits credentials to that agent's grants and attributes the use to it in the audit log. Without it, every credential is eligible (under [lockdown](lockdown.md), this asks for OS confirmation).
- `--with <id>` (repeatable) injects only those credentials.
- Values go into the child's environment only, never into argv or output.
- The command runs directly, with no shell. The exit code is the command's.
- Two credentials that set the same env var are an error. Use `--with` or profiles.

## Profiles

For several accounts on one service (such as work and personal `GH_TOKEN`), label each credential with a **profile** and add folder rules:

```bash
hypergate cred profile <id> work
hypergate profile rule ~/code/acme work
hypergate profile rule github.com/acme work    # matches the folder's git origin
hypergate profile ls
```

`hypergate run` picks the profile from the current folder. A path rule beats a remote rule; among rules of one kind, the longest match wins. Unlabelled credentials apply to every profile. `--profile <name>` overrides the choice.

## Rotate

Run `hypergate cred update <id>` or choose **Replace value** in the manager. The id, grants and server references stay. Servers that use the credential restart with the new value. Revoke the old value at the provider.

## Secret guard

Applies to every caller. A tool call whose arguments contain a vault value (8+ characters) is blocked before it reaches the server. Vault values in tool results are replaced with `[redacted by Hypergate]`. This stops the plain path a prompt injection would take. It does not catch encoded values.
