# Agent guide

For an AI agent on a machine that runs Hypergate. Get credentials, CLIs and servers through Hypergate, and request what is missing.

## Rules

1. **Run commands that need a credential through Hypergate.** Use `hypergate run --agent <your-agent> -- <command>`. Add `--with <credential-id>` to pick one.
2. **Never handle a raw value.** Don't fetch a value to use yourself. Don't write one to a file, `.env`, shell profile, config, commit or chat. Don't `export` one.
3. **Sign-in first, a key almost never.** Browser sign-in (Gmail and any server that signs in with OAuth) is the default; a CLI's own login is next; a pasted key is for what has neither. **Never sign a CLI in yourself** (`gh auth login`, `aws configure`, `vercel login`, ...). Never ask the user to paste a key.
4. **Request what is missing.** Use the request tools below and give the user the URL they return.
5. **Under lockdown, refusals are expected.** File a request and wait. Don't work around it.

`<your-agent>` is the name your harness connected as, such as `claude-code`. It appears in the Hypergate block of your instruction file.

## First commands

```bash
hypergate doctor --json                 # is Hypergate healthy?
hypergate --json tools                  # tools you can call
hypergate --json cred ls                # credential ids (no values)
hypergate --json cli ls                 # installed CLIs
```

`--json` works on most commands. Success is `{"ok":true,"data":...}`. Failure is `{"ok":false,"error":"..."}` with a non-zero exit. See the [CLI reference](../cli.md).

## When something is missing

| Missing | Check | Request |
| --- | --- | --- |
| Access to a stored key | `hypergate__credentials_list` | `hypergate__credential_request` `{id, reason}` |
| A key that is not stored | `hypergate__credentials_list` | `hypergate__credential_request` `{service, reason}`, or `{name, envVar, reason}` with no guide |
| A CLI | `hypergate__clis_list` | `hypergate__cli_install_request` `{id, reason}` |
| An MCP server | `hypergate__server_resolve` `{name}` | `hypergate__server_install_request` `{name, reason}` |

Each request returns a URL. Tell the user to open it and approve. Key requests expire after a day. The others expire after an hour and are lost if the daemon restarts, so file again if needed. Repeated requests for the same item are merged.

Details: [Built-in gateway tools](gateway-tools.md).

## When a call is refused

| Refusal | Meaning | Action |
| --- | --- | --- |
| Server or tool not allowed | Your scope excludes it. | Ask the user to allow it in **Connected agents**. |
| Credential not granted | A request was filed automatically. | Give the user the returned URL. |
| Blocked (`secret`) | Your arguments contained a vault value. | Don't pass credentials as arguments. Use `hypergate run`. |
| Lockdown refusal | The program isn't bound to the credential, or it prints secrets. | Ask the user. Don't try another program. |
