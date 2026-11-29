---
status: draft
created: 2026-11-29
owner: Philip
type: design
repos: nekko-labs/hypergate, nekko-labs/nekko-agent
---

# Cloud bridge: Hypergate as a remote connector

## Intent

A Hypergate user should be able to reach every connector their Mac's Hypergate runs from their phone, through whichever agent they like: Claude (custom connector, with the Hypergate icon), ChatGPT (developer-mode connector) and the Nekko Agent iOS app. The path runs through Nekko Cloud, because the daemon only listens on `127.0.0.1` and the phone-side agents (Claude's and OpenAI's servers) need a public `https://` endpoint they can dial.

## Decided with Philip

- **Opt-in bridge.** Off by default. While it is on, Nekko Cloud sees tool calls and their results in plaintext; it never holds a key. This reverses the rejection in `SPEC.md` §3.5 ("Not a claude.ai custom connector") and amends the TASKS decision "Rejected: billing, accounts, and a hosted control plane" for this one feature. Hypergate stays fully usable with no account; the bridge is the only thing that needs one.
- **Approach A:** the bridge lives in the Nekko Cloud API (`nekko-agent/apps/nekko-agent-api`), and the Hypergate daemon dials out to it.

## Goals

1. Paste one URL (`https://mcp.hypergate.app/mcp`) into claude.ai or ChatGPT, sign in with a Nekko account, approve, and see the Mac's Hypergate tools.
2. The connector shows the Hypergate icon in Claude.
3. The Nekko Agent iOS app can use the same tools without the desktop app in between (phase 2).
4. Remote callers get connectors only. The vault, installs, server requests and the audit log never reach them.
5. Turning the bridge off, or revoking one app, takes effect immediately.

## Non-goals

- Hosting MCP servers in the cloud: tools always run on the Mac, so the Mac must be awake and online.
- Several Macs per account in v1 (the newest connection replaces the older one).
- Listing in Anthropic's Connectors Directory (a later submission once this works; `docs/listing-submissions.md` gets updated).
- Pushing the vault or `~/.hypergate` config to the cloud.

## Anti-goals (it fails even if it works)

- A key or token from the vault appears in Nekko Cloud, in a log, or in a Claude/ChatGPT conversation.
- The bridge turns itself on, or turning it on is a quiet toggle that does not say Nekko Cloud reads the traffic.
- Hypergate requires an account for anything outside the bridge.
- Nekko Agent's relay ("the relay never sees content") gets weakened or mixed with this traffic.

## Constraints found during research

- **Claude custom connectors** need a public `https://` Streamable HTTP endpoint and OAuth 2.1 with PKCE, a `401` carrying `WWW-Authenticate: Bearer resource_metadata=…`, protected-resource and authorization-server metadata, and client registration by DCR (dynamic client registration) or a client ID metadata document. Anthropic's servers dial in; the phone never talks to us directly.
- **Claude's connector icon** is Google's indexed favicon for the connector URL's domain (`https://www.google.com/s2/favicons?domain=<host>&sz=64`). User reports say the `icons` Hypergate already sends in `initialize` are ignored by claude.ai. So the endpoint must sit on a host whose favicon *is* Hypergate's (`mcp.hypergate.app`), not `nekko-agent-api.fly.dev`, and Google has to index it, which takes time.
- **ChatGPT developer mode** takes Streamable HTTP plus OAuth with PKCE, registering by CIMD (client ID metadata documents), DCR or a predefined client. It prefers CIMD.
- The daemon's gateway is stateless (a fresh transport per POST, JSON responses, no SSE), so the bridge only needs to pass whole request/response bodies.
- Teammate (`kind: 'person'`) tokens already get "servers and tools only, no vault/install/request/audit built-ins" (`apps/daemon/src/index.ts:2533`). That is exactly what a remote caller should get.
- The secret guard refuses vault values in arguments and redacts them in *successful* `tools/call` results. A thrown server error is rethrown unredacted (`packages/core/src/gateway.ts:283-287`); that gap has to close before the bridge ships (Part 1).
- The Cloud API is one 256 MB Fly machine (iad), with `concurrency type = "requests"` and `hard_limit = 100` and a stated ceiling of about $2/month (`fly.toml`). Held sockets and long calls count against that limit, and the socket map is single-machine state, the same limit as the relay's in-memory rooms.
- The API has no browser sign-in pages and no cookie sessions ("Console calls use explicit bearers, never cookies", `server.ts:173`). Sign-in runs on the client: `GET /v1/auth/config` hands out the Supabase settings, the client gets a Supabase token, and `POST /v1/auth/session` trades it for an `nk_` token. Hypergate already does this with an email code in `apps/web/src/components/CloudSetup.tsx`, and revokes the token when the panel closes.
- `nk_` tokens are per-device sessions with no scope (`auth.ts`, `api_tokens`), so "has an `nk_` token" must not mean "may use the Mac's tools".
- `AGENTS.md`: check the license of any added package (`@fastify/websocket` and `ws` are MIT).

## Approaches considered

| | How | Trade-off | Verdict |
| --- | --- | --- | --- |
| **A. Bridge in the Cloud API** | API serves `/mcp` and OAuth on `mcp.hypergate.app`; Hypergate keeps one outbound WebSocket to it; calls are forwarded down it | Uses the existing accounts, Supabase sign-in and Postgres; no Nekko Agent install needed; in-memory socket map ties it to one machine | **Picked** |
| B. Bridge in the relay server | Add HTTP MCP and OAuth in front of the relay | The relay's promise is "never sees content"; mixing plaintext in muddies Nekko Agent's privacy story; Hypergate would have to learn the relay's pairing crypto; auth lives in the API anyway | Dropped |
| C. Through Nekko Agent desktop (`nekkod`) | The cloud reaches Hypergate through the app's existing relay link | Shuts out Hypergate users without Nekko Agent; reverses the deliberate `mcp:*` deny for paired phones | Dropped |
| Per-user tunnels (Cloudflare Tunnel, Tailscale Funnel) | The Mac exposes itself directly | Skips Nekko Cloud; every user needs their own domain and OAuth server; no shared icon | Dropped |

## Design

### Request path

```
Claude / ChatGPT servers ──https POST /mcp──▶ mcp.hypergate.app (Nekko Cloud API, Fly)
                                               │ checks the OAuth access token → account + app
                                               │ finds the account's live bridge socket
                                               ▼
                         wss (dialled out by the Mac) ──▶ Hypergate daemon
                                               │ runs the body through the normal gateway
                                               │ as that app's remote agent (servers only)
                                               ▼
                                         MCP servers on the Mac
```

### Part 1: Hypergate daemon (this repo)

- **Settings → Cloud bridge**, off by default. Turning it on needs the master token (like team access, `index.ts:3904`) and shows plainly: "Nekko Cloud passes your tool calls and results between your apps and this Mac and can read them while the bridge is on. Keys stay on this Mac."
- **Sign in** with the same email-code flow `CloudSetup.tsx` uses (`/v1/auth/config` → Supabase OTP → `POST /v1/auth/session`), except the resulting `nk_` token is kept (requested with purpose `hypergate-bridge`, see Part 2) instead of revoked on close. *Builder's call:* reuse that flow; add browser OAuth providers later if wanted. The token is stored the way Hypergate stores other secrets it owns, never in a plain config file. `~/.hypergate/cloud.json` holds only non-secret state (enabled, account email, the remote-default scope).
- **Close the error gap:** the secret guard also redacts the message of a thrown tool error and any `isError` result, for every caller, not only the bridge.
- **Dial out:** one `wss://mcp.hypergate.app/v1/hypergate/bridge` connection with the `nk_` token and a machine label. Reconnect with backoff; answer pings (the API terminates silent sockets, as the relay does).
- **Frames** (JSON, one request at a time per id; many in flight; the plan's wire-protocol table is the full list):
  - cloud → Mac: `{t:'call', id, app:{key, name}, protocol, body}`
  - Mac → cloud: `{t:'result', id, status, body}`
  - cloud → Mac: `{t:'revoked', app:{key}}`; Mac → cloud: `{t:'revoke', app:{key}}`
  - cloud → Mac: `{t:'ping'}` every 25 s. A browser-style WebSocket never sees protocol pings, so the Mac counts any frame as a sign of life and reconnects after 60 s of silence (a sleeping Mac's lost FIN would otherwise leave it "Connected" but dead).
- **One Hypergate agent per connected app** (e.g. "Claude (via Nekko Cloud)"), created on that app's first call with a new `kind: 'remote'`. *Builder's call:* an "app" is keyed by the OAuth client's redirect-URI origin (`https://claude.ai`, `https://chatgpt.com`, …; CIMD clients by their `client_id` URL's origin; the iOS app by a fixed key), not by the DCR `client_id`, because Claude and ChatGPT register again on reconnect. Reconnecting therefore lands on the same agent and keeps any scope the user narrowed; a new agent only appears for a genuinely new app. The gateway treats `remote` like `person`: its allowed servers and tools, no built-ins. It starts from a remote-default scope chosen when the bridge is turned on (default: all servers). It shows up in Connected agents, so the existing per-server/per-tool/read-only controls, analytics, audit and insights all apply with no new UI. Deleting the agent revokes the app in the cloud too.
- The daemon forwards each body to its own `POST http://127.0.0.1:<port>/mcp` with that app's agent token (amended while planning: the handler takes a real `req`/`res`, so a loopback request reuses every check, host, token, scope, guard and analytics included, with no refactor and nothing duplicated).
- The Settings card shows the status (off / connecting / connected as <email> / error), the endpoint URL to paste, and the connected apps.

### Part 2: Nekko Cloud API (`nekko-agent/apps/nekko-agent-api`)

New module `hypergate-bridge.ts`, registered beside `hypergate.ts`.

- **Host:** custom domain `mcp.hypergate.app` on the `nekko-agent-api` Fly app (Fly certificate, plus a DNS record at whoever serves `hypergate.app`; the site is on Vercel). Routes below answer only on that host.
- **Icon:** `GET /` serves a tiny HTML page (title "Hypergate", a link to hypergate.app) and `/favicon.svg`, `/icon-512.png` (copied from `hypergate/apps/site/public`) and `/favicon.ico` (copied from `hypergate/apps/web/public/favicon.ico`; the site has none), so Google indexes the Hypergate favicon for the host.
- **Token purpose:** a migration adds a `purpose` column to `api_tokens` (default `null`, meaning an ordinary device session, so nothing existing changes). `POST /v1/auth/session` accepts an optional `purpose`: `hypergate-bridge` (may open the bridge socket, nothing else on `/mcp`) or `hypergate-mcp` (may call `POST /mcp`; the iOS app mints one explicitly). Ordinary device tokens, the Mac's bridge token and the web console's tokens can never call `POST /mcp`.
- **Bridge socket:** `GET /v1/hypergate/bridge` upgrades to a WebSocket (`@fastify/websocket`), authenticated by an `nk_` token with purpose `hypergate-bridge`, gated by the feature switch. Map `accountId → socket` in memory; a new connection replaces the old one. Ping every 25 s, drop after 55 s of silence.
- **MCP endpoint:** `POST /mcp`. With no or a bad token it returns `401` with `WWW-Authenticate: Bearer resource_metadata="https://mcp.hypergate.app/.well-known/oauth-protected-resource"`. Otherwise it forwards the body to the account's socket and returns the reply's status and body. *Builder's call on offline:* the cloud answers `initialize` and `ping` itself, with static content (Hypergate's name, title, website, icon and `tools` capability; nothing from the user's Mac), so adding or reconnecting a connector works while the Mac sleeps. Every other method, `tools/list` included, is forwarded; when the Mac is offline it returns a JSON-RPC error saying so ("Your Mac's Hypergate is offline. Open Hypergate on your Mac and try again."). No tool list is cached, so "no body is stored" holds. `GET`/`DELETE` return 405, matching the daemon. Caps: 4 MB body, 120 s per call (builder may tune).
- **Capacity:** *Builder's call for the staff preview:* keep the one machine and its cost, and switch `[http_service.concurrency]` to `type = "connections"` with limits sized for idle sockets (for example soft 400 / hard 500), so held bridge sockets cannot starve sign-in and sync. Before opening the bridge to Pro/Team, move it to its own Fly process group or app; that is a cost decision for later.
- **OAuth authorization server** (hand-rolled on Fastify + `jose`, both already dependencies):
  - `/.well-known/oauth-protected-resource` and `/.well-known/oauth-authorization-server`
  - `POST /oauth/register` (DCR). *Amended while planning:* CIMD is deferred. Claude and ChatGPT both use DCR when CIMD isn't advertised, and fetching arbitrary client URLs adds an SSRF surface
  - `GET /oauth/authorize`: requires PKCE `S256`. This is new: the API has no sign-in pages today. *Builder's call:* one server-rendered page that does the email-code sign-in server-side (Supabase OTP send and verify from the API, the same calls `CloudSetup.tsx` makes in the browser). No cookie session: the user signs in on each authorize, which only happens when connecting an app. The page carries a short-lived signed state (`jose`) binding the OAuth request to the sign-in. It sets strict CSP and `frame-ancestors 'none'` and is rate-limited like the auth routes. It then shows a consent screen: "<client name> wants to use Hypergate on <machine label>", with the Mac's online state. Allow or Deny.
  - `POST /oauth/token`: authorization code and refresh token grants. Access tokens are short-lived and refresh tokens rotate, stored hashed (SHA-256), as `nk_` tokens are today.
  - New migration: `hypergate_oauth_clients`, `hypergate_oauth_grants` (account, client, created, last used, revoked), and hashed codes and tokens.
- **Revoke:** revoking a grant (from the Mac via a `revoke` frame, or from the account page) invalidates its tokens.
- **Gating:** *amended while planning:* the staff / @nekkolabs.com check `/v1/hypergate/setup` already uses is the switch for now (a feature flag comes with opening it up); opening it to Pro/Team the way `cloud-relay` is gated is a later product call.
- **Privacy:** no body is logged or stored. Only metadata is kept: account, app, time, status, byte counts.
- **The iOS app** calls `POST /mcp` with an `nk_` token it minted with purpose `hypergate-mcp` (first-party, no OAuth dance); the API treats that as an app named "Nekko Agent (iPhone)".

### Part 3: Nekko Agent iOS (separate plan, after parts 1 and 2 work)

A minimal Streamable HTTP MCP client in NekkoKit (`initialize`, `tools/list`, `tools/call`) pointed at `https://mcp.hypergate.app/mcp` with the app's `nk_` token. Its tools are offered in direct cloud chats, which have "No tools" today (`apps/ios/docs/direct-cloud-chat.md:38`). The paired-phone `mcp:*` deny stays as it is: this path does not go through the desktop. That plan must also update the direct-chat doc's promise that nothing in a direct chat passes through Nekko Cloud. The detailed design comes when we get there.

### Docs and spec changes

- `hypergate/SPEC.md` §3.5: the "Not a claude.ai custom connector" row becomes a "Cloud bridge (remote connector)" row with its status. A new subsection says what passes through Nekko Cloud and what never does.
- `hypergate/TASKS.md`: amend the "hosted control plane" decision and add an epic for this work.
- `hypergate/PRIVACY.md` and `docs/listing-submissions.md`: say what the bridge sends, and that the directory door is now open in principle.
- `nekko-agent/spec/platform/`: a new spec for the bridge, linked from `hypergate-cloud-setup.md`.

## Testing

- **Daemon** (vitest): frame handling, remote agent creation and scoping (a remote caller never sees `credential_env`, `cli_install_request` or `audit_review`), the same app reconnecting under a new DCR `client_id` landing on the same agent, a vault value in a thrown tool error coming back redacted, revoke both ways, reconnect.
- **API** (existing `test-db` harness): the DCR and CIMD → authorize → token → refresh flow with PKCE, the 401 discovery contract, an ordinary `nk_` token refused on `/mcp`, `initialize` answered while offline, forwarding to a fake bridge socket, the offline error, caps, the feature gate, revoke.
- **End to end:** a local API plus a local daemon, driven by a script that registers, authorizes and calls `tools/list` (beside `scripts/smoke-http.mjs`). Then add the real `https://mcp.hypergate.app/mcp` in claude.ai and ChatGPT developer mode, and check the Google favicon URL.

## Left to the builder

The WebSocket library and its wiring, the exact frame schema and error codes, backoff timings, token lifetimes, where the `nk_` token is stored on each OS, the consent page's styling (plain, Hypergate-branded; there are no existing sign-in pages to match), and how the daemon's request handler is factored so the bridge and `POST /mcp` share it.
