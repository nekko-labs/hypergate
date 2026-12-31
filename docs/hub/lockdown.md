# Lockdown and ambient logins

## Lockdown

With lockdown on, no agent receives a credential's value. A credential reaches only a program it is bound to, through `hypergate run`. This is the same for every harness and model.

```bash
hypergate lockdown on
hypergate lockdown status
hypergate lockdown off        # asks for OS confirmation
```

Or use the toggle at the top of **Credentials**. Lockdown is off by default.

### What changes

- `hypergate__credential_env` returns the env var names, bound programs and the exact `hypergate run` line, never the value.
- Agents are told never to write a credential to a file, `.env` or shell profile, never to run a vendor login, and to request access instead.
- Each credential reaches only its **bound programs**. The default is the CLI its guide names, plus aliases (`flyctl` and `fly`). The program must resolve to the same file the daemon finds on `PATH`. Renamed copies get nothing.
- Shells, interpreters and wrappers (`sh`, `bash`, `pwsh`, `python`, `node`, `npx`, `env`, `sudo`, ...) are refused unless you bind one by name.
- Lockdown or not, commands that would save a login outside the vault are refused: `gh auth setup-git`, `gh auth login`, `git config --global credential.*`, `npm login`, and similar.
- `git` is not bound to the GitHub token by default, because a repository's hooks and aliases run with it. To let `hypergate run -- git push` use the token under lockdown, bind it: `hypergate cred programs <id> gh git`.
- Commands that print or mint secrets are refused: `gh auth token`, `fly auth token`, `npm token create`, `gcloud auth print-access-token`, `az account get-access-token`, `aws configure get`, `npm run`/`exec`, and similar.

```bash
# Only if you trust Git and the repositories you work in, explicitly bind both tools:
hypergate cred programs <github-id> gh git
hypergate cred programs <id> flyctl fly    # bind
hypergate cred programs <id> --default     # back to the guide's CLIs
hypergate cred programs <id> --none
```

### Needs a person

Under lockdown, these actions ask for OS confirmation (Touch ID, Windows Hello, polkit):

- `hypergate run` without `--agent`
- adding, replacing or deleting a credential
- granting a credential
- changing bindings
- GitHub sign-in
- turning lockdown off

Revoking never asks. Where the OS has no prompt, the master token alone is accepted and the manager says so.

### Limits

Lockdown is not a sandbox. An agent running as your OS user can still:

- read the keychain directly (`hypergate secret get cred:<id>`);
- call the resolve API the same way `hypergate run` does;
- read other agents' tokens from harness configs;
- leak a credential through a bound program that runs arbitrary code (npm scripts, `gh` and `git` aliases).

For a hard boundary, run agents as a different OS user or in a container.

## Ambient logins

Lockdown only helps if credentials are not stored elsewhere. Many tools keep their own logins in files any process can read.

```bash
hypergate cred sweep                 # list them (values masked)
hypergate cred sweep --import <id>   # move one into the vault
hypergate cred sweep --all           # move every one Hypergate can
```

The **Ambient logins** panel in Credentials shows the same list.

| Checked | Examples |
| --- | --- |
| CLI logins | GitHub CLI, Fly.io, Vercel, Supabase, npm, Git credential store, a global git helper that runs `gh auth git-credential` (report only) |
| Model provider keys | `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, ... in shell startup files, `~/.env`, `~/.gemini/.env`, aider config, Codex `auth.json` |
| Report only | AWS, Google Cloud, Azure, Docker, `.netrc` |

Importing stores the value first, backs up the source file to `~/.hypergate/ambient-backup/` (deleted after 7 days), then removes the value at the source.

### Watch and alerts

The daemon checks these locations every 30 seconds and alerts on a new or changed login, or a newly installed CLI. Alerts go to an OS notification and, optionally, a team webhook (JSON or Slack) set in **Settings**. Alerts never contain values. **Auto-quarantine** (off by default) imports new logins as soon as they appear.
