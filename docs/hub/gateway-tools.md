# Built-in gateway tools

Every connected agent sees these tools beside its servers' tools. The `hypergate` namespace is reserved. Request tools return a URL that opens the request in the manager.

| Tool | Input | Returns |
| --- | --- | --- |
| `hypergate__credentials_list` | none | Credential metadata, never values: `id`, `name`, `service`, `envVar`, `profile`, `allowed`. Credentials you can't use are listed with a request URL. |
| `hypergate__credential_env` | `id` | Lockdown off: the env var map and value. Lockdown on: env var names, bound programs and the `hypergate run` line to use. Not granted: files a request and returns its URL. |
| `hypergate__credential_request` | `id`, or `service` (such as `fly`), or `name` and `envVar`; `profile?`, `reason?` | A request URL. For a key that is not stored yet, Hypergate opens a form where the user pastes it. `allowed: true` and an `id` when you can already use a match. |
| `hypergate__login_request` | `service` (`npm`, `github`), `reason?` | Opens Hypergate with a sign-in prompt for the user. `allowed: true` when a sign-in is already usable. |
| `hypergate__clis_list` | `query?` | Installed CLIs with version and update status. With `query`, also npm and Homebrew matches. |
| `hypergate__cli_install_request` | `id`, or `channel` (`npm`, `brew`) and `package`; `reason?` | A request URL. Approving runs the install with a visible log. |
| `hypergate__server_resolve` | `name`, `prerelease?` | Registry lookup: pinned version, launch command, and what setup needs (runtimes, keys, sign-ins). Changes nothing. |
| `hypergate__server_install_request` | `name`, `reason?`, `prerelease?` | A request URL. Approving adds and starts exactly what was resolved. |
| `hypergate__audit_review` | `hours?` (1 to 168, default 24) | Totals, [insights](audit.md#security-insights), per-caller stats, and recent blocked and destructive calls. |

`reason` is shown to the user. Keep it to one sentence (200 characters max).

## Who sees them

| Caller | Tools |
| --- | --- |
| Agent token | All, except `audit_review`, which needs access to every server and no tool limits. |
| Master token | All. |
| Team member (person) | None. |
| `hypergated --stdio` with no daemon running | Credential and CLI tools only. |

## Requests

CLI, server and sign-in requests are held in memory for one hour. Credential requests last 24 hours and survive a restart. Each kind holds up to 50 at a time, merged per agent and item. Approve or deny them in the manager. Approving a credential request, or saving a new key and allowing it, always asks for OS confirmation.
