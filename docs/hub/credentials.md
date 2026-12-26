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

## Keys agents ask for

An agent that needs a key you have not stored calls `hypergate__credential_request` with a service (`fly`), or a name and environment variable for a service without a guide. Hypergate comes to the front with a form that says which agent is asking and why. Paste the key there, not in the chat.

- **Save and allow** stores the key and lets that agent use it. Your computer asks you to confirm once.
- **Save only** stores it without allowing the agent.
- **Dismiss** tells the agent no. Hypergate won't come forward for the same request again for an hour.

Closing the form keeps the request waiting under **Credentials**. The **Get it** link always comes from Hypergate's guide, never from the agent. With lockdown on, a key with no guide also needs the name of the program that may use it.

The form takes one-line keys. It refuses key files such as a `.p8`, and names that change how programs run, such as `PATH` or `NODE_OPTIONS`.

## Sign-ins agents ask for

An agent that needs npm or GitHub signed in asks Hypergate instead of running `npm login` or `gh auth login`: it calls `hypergate__login_request`, or runs `hypergate login npm --agent <id>`. Hypergate brings its window to the front with a prompt naming the agent and what the sign-in is for. If the CLI is missing, the prompt installs it first.

**Sign in** asks your computer to confirm the grant, then runs the CLI's own login in a throwaway config folder. You finish on npmjs.com or github.com with your own passkey or 2FA. The session goes into the vault and is allowed for the agents that asked. It never lands in `~/.npmrc` or gh's config.

An npm sign-in is a two-hour session, the way npm issues them, and Hypergate keeps it on a short leash:

- `hypergate run` hands it only to npm, and only for `publish`, `stage`, `trust`, `whoami`, `view`, `pack` and `dist-tag`. `npm token create`, `owner`, `access` and `profile` never get it, so it cannot be turned into a long-lived token.
- Package scripts are off while npm holds it (`npm_config_ignore_scripts`).
- `credential_env` never returns its value.
- When it expires, Hypergate ends it at the registry and removes it from the vault.

npm wants releases published from CI with trusted publishing, so this is for the steps that need a person: a package's first publish and `npm trust`.

### Approve a first publish

If a piped command stops with `EOTP`, use `--npm-approval` with one granted npm session, not a saved token. From the directory containing the reviewed tarball, replace the example agent, session ID, filename and tag:

```sh
hypergate run --agent example --with npm-sign-in --npm-approval -- npm publish package.tgz --access public --tag bootstrap --ignore-scripts
```

Check the folder, filename and tag in the new Windows console (on Unix, the controlling terminal). Press Enter to cancel or type `approve` and press Enter to proceed. This may publish immediately. If challenged, open the npmjs.com link shown by npm in your browser and complete verification there. Keep the terminal open until npm finishes. Never send the link or a code to an agent. With no controlling terminal on Unix, run the same command from your own terminal.

The same option supports `npm trust list PACKAGE` and `npm trust github PACKAGE --repo OWNER/REPO --file release.yml --allow-publish`. Use the exact argument order shown. It does not change normal `run` behavior.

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
