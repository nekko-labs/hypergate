# Audit log and analytics

Hypergate records every call that goes through the gateway. Nothing leaves your machine.

## What's recorded

Per call: time, server, tool, caller (agent name), success or error, latency, bytes in and out, and whether it was blocked (`policy` or `secret`) or could change something (`destructive`). Argument and result contents are not stored.

Vault events are recorded too: credential fetches, `hypergate run` injections, grants, reveals and refusals. A key is counted by how it was handed over:

| Tool name in the log | What happened |
| --- | --- |
| `credential_value` | The value was returned to an agent. |
| `credential_run` | `hypergate run` put the key into one command, without showing it to the agent. |
| `credential_env_line` | The agent asked for a key and got the `hypergate run` line instead (lockdown, or a browser sign-in). |

A refused request keeps the name `credential_env`. So do events from before this split, which mix all three, and Analytics leaves them out of both counts.

## Where

| What | Where | Kept |
| --- | --- | --- |
| Usage events | `~/.hypergate/hypergate.db` (SQLite) | 90 days (`HYPERGATE_RETAIN_USAGE_DAYS`) |
| Server logs | same database | 14 days (`HYPERGATE_RETAIN_LOG_DAYS`) |

`0` keeps data forever.

## Views

- **Analytics** in the manager: totals, a 24-hour call chart, usage by server and by caller, and a live feed.
- `hypergate usage` in the terminal.
- API: `GET /api/analytics`, `GET /api/usage/events`.

## Security insights

Fixed rules over the log (no model), shown in **Analytics → Security** and at `GET /api/insights`:

| Severity | Rule |
| --- | --- |
| High | A vault value was blocked in a tool call. |
| High | One caller hit repeated policy refusals. |
| Medium | A caller's first calls to tools that can change things. |
| Medium | 60+ calls in a minute. |
| Medium | 50%+ errors over 10+ calls. |
| Low | A caller not seen before. |

An agent with access to every server and no tool limits can read the same report with `hypergate__audit_review`. The manager has a ready prompt for this.

## Not the same as usage reports

The audit log stays local. Hypergate's optional product usage reports (off by default) are separate. See the [privacy policy](https://hypergate.app/privacy/).
