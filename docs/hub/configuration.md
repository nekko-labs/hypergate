# Configuration

## Files

Everything lives in `~/.hypergate/` (set `HYPERGATE_DIR` to move it).

| File | Contents |
| --- | --- |
| `servers.json` | Server configs |
| `clients.json` | Agents, their tokens and scopes |
| `settings.json` | Settings, including lockdown |
| `credentials.json` | Credential metadata (no values) |
| `hypergate.db` | Usage history and server logs (SQLite) |
| `hypergate.log` | Desktop and daemon diagnostics (about 1 MB cap) |
| `update.log` | Update steps |
| `watch.json` | Ambient-login watcher baseline |

Credential values, the gateway token and OAuth sign-ins are stored in the OS keychain. Without a keychain, they fall back to files in this folder.

## Network

| Default | Value |
| --- | --- |
| Address | `127.0.0.1` only |
| Port | `7777` (`HYPERGATE_PORT`) |
| Manager | `http://localhost:7777/` |
| MCP gateway | `POST /mcp`, bearer token |
| Health | `GET /health` |
| Management API | `/api/*` |

Hypergate rejects non-loopback `Host` headers, sends no CORS headers for the management API, and checks the origin of every change. Changes also require the master token.

Set `HYPERGATE_ALLOWED_HOSTS` (comma-separated) to allow extra hosts, for a reverse proxy or forwarded port.

For other machines, use [team access](permissions.md#team-access), which exposes only `/mcp`.

## Environment variables

| Variable | Effect |
| --- | --- |
| `HYPERGATE_DIR` | Data folder. Default `~/.hypergate`. |
| `HYPERGATE_PORT` | Daemon port. Default `7777`. |
| `HYPERGATE_ALLOWED_HOSTS` | Extra allowed `Host` names. |
| `HYPERGATE_HEADLESS` | `1` or `0`: override headless detection for `hypergate start`. |
| `HYPERGATE_STDIO_AGENT` | Run `hypergated --stdio` as this agent instead of with the master token. |
| `HYPERGATE_STDIO_PROXY` | `0`: stdio starts its own servers instead of attaching to the daemon. |
| `HYPERGATE_RETAIN_USAGE_DAYS` | Usage history retention. Default `90`; `0` keeps forever. |
| `HYPERGATE_RETAIN_LOG_DAYS` | Server log retention. Default `14`; `0` keeps forever. |
| `HYPERGATE_NO_KEYCHAIN` | `1`: store secrets in files, not the keychain. |
| `HYPERGATE_KEYCHAIN_NAMESPACE` | Separate keychain entries for a second install. |
| `HYPERGATE_NO_WATCH` | `1`: turn off the ambient-login watcher. |
| `HYPERGATE_WATCH_INTERVAL_MS` | Watcher interval. Default `30000`. |
| `HYPERGATE_NO_NOTIFY` | `1`: no OS notifications. |
| `HYPERGATE_NO_REMOTE_CATALOG` | `1`: use only the catalog built into this version. |
| `HYPERGATE_UPDATE_RELAUNCH` | `0`: don't relaunch after an update. |

`HYPERGATE_NO_AUTH=1` turns off authentication entirely. Use it only for local testing.

## A second, isolated daemon

```bash
HYPERGATE_PORT=7899 HYPERGATE_DIR="$(mktemp -d)" HYPERGATE_NO_KEYCHAIN=1 hypergated
```
