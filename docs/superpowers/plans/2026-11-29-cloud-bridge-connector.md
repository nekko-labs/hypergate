# Cloud Bridge Connector Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Claude, ChatGPT and (later) the Nekko Agent iOS app reach every connector on a user's Mac through `https://mcp.hypergate.app/mcp`, with the Mac's Hypergate dialling out to Nekko Cloud.

**Architecture:** The Nekko Cloud API (Fastify, `nekko-agent/apps/nekko-agent-api`) gains an OAuth 2.1 authorization server, a public `POST /mcp` and a WebSocket hub, all on host `mcp.hypergate.app`. The Hypergate daemon keeps one outbound WebSocket to that hub and forwards each call to its own `POST http://127.0.0.1:<port>/mcp` with a per-app `kind: 'remote'` agent token, so every existing check (scope, tool policy, secret guard, analytics) applies unchanged.

**Tech Stack:** Hypergate: Node ≥22 daemon (`node --experimental-strip-types`), the global `WebSocket` client (no new dependency), vitest, React web UI. Nekko Cloud API: Fastify 5, `@fastify/websocket` (MIT, add `^11.3.3`), PGlite in tests, vitest.

**Spec:** [docs/superpowers/specs/2026-11-29-cloud-bridge-connector-design.md](../specs/2026-11-29-cloud-bridge-connector-design.md)

Tasks H1–H5 are in `/Users/gomi/code/hypergate` (branch `feat/cloud-bridge-connector`). Tasks C1–C5 are in `/Users/gomi/code/nekko-agent` (new branch `feat/hypergate-bridge`, from `main`). The two tracks only share the wire protocol below and can run in parallel; E1 needs both.

## Global Constraints

- **No AI attribution** in commits, PRs, code comments or docs (hypergate `AGENTS.md`). Check the license of anything added; `@fastify/websocket` and `ws` are MIT.
- **Public host:** `mcp.hypergate.app`. Resource URL `https://mcp.hypergate.app/mcp`. Bridge socket `wss://mcp.hypergate.app/v1/hypergate/bridge`.
- **Turn-on copy (verbatim):** "Nekko Cloud passes your tool calls and results between your apps and this Mac and can read them while the bridge is on. Keys stay on this Mac."
- **Offline copy (verbatim):** "Your Mac's Hypergate is offline. Open Hypergate on your Mac and try again."
- **Remote agents** get no built-in tools (no vault, installs, server requests, audit), exactly like `person`. They are never accepted by the team listener.
- **No MCP body is logged or stored** in Nekko Cloud; only account, app, time, status, byte counts.
- **Caps:** 4 MB request body on `/mcp`, 5 MB WebSocket frame, 120 s per call.
- **Gate:** the staff / `@nekkolabs.com` check `hypergate.ts` already uses (403 `coming-soon`). No new feature flag yet (deviation from the spec: the existing gate is the switch; a flag comes with opening to Pro/Team).
- **CIMD deferred** (deviation): neither Claude nor ChatGPT needs it when the server does not advertise it (both fall back to DCR), and fetching arbitrary client URLs adds an SSRF surface.

### Wire protocol (both repos; keep in step)

JSON text frames over the bridge socket:

| Direction | Frame |
| --- | --- |
| Mac → cloud, first frame within 5 s | `{"t":"auth","token":"nk_…","machine":"<label>"}` |
| cloud → Mac | `{"t":"hello","email":"<account email>"}` |
| cloud → Mac | `{"t":"call","id":"<uuid>","app":{"key":"<app key>","name":"<app name>"},"protocol":"<mcp-protocol-version>"\|null,"body":"<raw JSON-RPC text>"}` |
| Mac → cloud | `{"t":"result","id":"<uuid>","status":<http status>,"body":"<raw response text>"}` |
| cloud → Mac | `{"t":"revoked","app":{"key":"<app key>"}}` |
| Mac → cloud | `{"t":"revoke","app":{"key":"<app key>"}}` (sent after `hello`; one deleted while the bridge is down waits in `cloud.json` `pendingRevokes`) |
| cloud → Mac, every 25 s | `{"t":"ping"}` (no reply; the Mac reconnects through the normal backoff after 60 s with no frame of any kind) |

Close codes: `4401` bad or revoked token (do not reconnect), `4403` account not allowed (do not reconnect), `4409` replaced by a newer connection for the same account (do not reconnect), anything else → reconnect with backoff `[1000, 2000, 5000, 10000, 30000]` ms, last value repeating.

App keys: an OAuth client's redirect-URI origin (`https://claude.ai`, `https://chatgpt.com`); the iOS app is `nekko-agent-ios`, named "Nekko Agent (iPhone)".

## Review Focus

1. **Claude/ChatGPT reconnect** registers a new DCR client: the Mac must land on the same remote agent and keep a narrowed scope (H2 test `reuses the agent for a re-registered app`; C4 test `same redirect origin gives the same app key`).
2. **A key echoed in a tool's error** must come back redacted to Nekko Cloud (H1 test).
3. **An ordinary Nekko device token** (desktop, console, the Mac's own bridge token) must get 401 on `/mcp` (C1, C3 tests).
4. **Mac asleep while the user adds the connector**: `initialize` succeeds and `tools/list` returns the offline copy as a JSON-RPC error, not an HTTP 5xx (C3 test).
5. **Two Macs on one account**: the newer replaces the older, and the older stops reconnecting instead of flapping (H3 test `stops on 4409`; C2 test `replaces the older socket`).

---

## Hypergate track (`/Users/gomi/code/hypergate`)

### Task H1: Secret guard redacts tool errors

**Files:**
- Modify: `packages/core/src/guard.ts` (add `redactText` to `SecretGuard` and `createSecretGuard`)
- Modify: `packages/core/src/gateway.ts:283-287` (the `catch` around `client.callTool`)
- Test: `packages/core/src/gateway-policy.test.ts`

**Interfaces:**
- Produces: `SecretGuard.redactText(s: string): string`. It replaces each usable vault value with `REDACTED`.

- [ ] **Step 1: Write the failing test** `redacts a vault value in a thrown tool error`. Use a guard over `[{ label: 'token', value: 'hello-secret-world' }]` and a server whose tool throws `new Error('upstream said hello-secret-world')`. Assert that the call rejects with a message containing `REDACTED` and not containing `hello-secret-world`. Follow the file's existing gateway setup.
- [ ] **Step 2:** Run `npm test -w @hypergate/core -- gateway-policy`. Expected: FAIL, because the message contains the secret.
- [ ] **Step 3:** Implement `redactText` in `guard.ts`. In the gateway `catch`, rethrow `new Error(opts.guard ? opts.guard.redactText(msg) : msg)` and record the redacted `msg` with `done(false, 0, …)`.
- [ ] **Step 4:** Run `npm test -w @hypergate/core`. Expected: PASS.
- [ ] **Step 5:** Commit: `fix(core): redact vault values in tool error messages`.

### Task H2: `remote` agents, one per app

**Files:**
- Modify: `packages/shared/src/index.ts:1151` (`AgentClient.kind` becomes `'agent' | 'person' | 'remote'`, and add `remoteApp?: string`). Also add the bridge types below.
- Create: `apps/daemon/src/remote-apps.ts`
- Modify: `apps/daemon/src/index.ts:2533` (the builtins become `[]` when `kind === 'person' || kind === 'remote'`). Leave the team-listener check at `:2478` requiring `person`.
- Test: `apps/daemon/src/remote-apps.test.ts`

**Interfaces:**
- Produces, in `@hypergate/shared`:
  ```ts
  export type BridgeFrame =
    | { t: 'auth'; token: string; machine: string }
    | { t: 'hello'; email: string }
    | { t: 'call'; id: string; app: { key: string; name: string }; protocol: string | null; body: string }
    | { t: 'result'; id: string; status: number; body: string }
    | { t: 'revoked'; app: { key: string } }
    | { t: 'revoke'; app: { key: string } };
  export type BridgeState = 'off' | 'connecting' | 'connected' | 'error';
  export interface CloudBridgeSettings { enabled: boolean; email?: string; remoteDefault: 'all' | 'none' }
  export interface CloudBridgeInfo extends CloudBridgeSettings { signedIn: boolean; state: BridgeState; error?: string; endpoint: string; machine: string }
  ```
- Produces, in `remote-apps.ts`: `agentForApp(clients: AgentClient[], app: { key: string; name: string }, defaultServers: '*' | string[], mint: { id: (name: string) => string; token: () => string }, now: Date): { agent: AgentClient; created: boolean }`. A new agent is pushed onto `clients`, named `` `${app.name} (via Nekko Cloud)` ``, with `kind: 'remote'`, `remoteApp: app.key`, `servers: defaultServers`, and no `credentials`.

- [ ] **Step 1: Write failing tests:**
  - `creates a remote agent for a new app`: checks `created === true`, `kind === 'remote'`, `remoteApp === 'https://claude.ai'`, `servers === '*'`, `credentials === undefined`, and the name `'Claude (via Nekko Cloud)'`.
  - `reuses the agent for a re-registered app`: narrow `servers` to `['github']`, call again with the same key, and check `created === false` and that `servers` is still `['github']`.
  - `different app gets a different agent`.
- [ ] **Step 2:** Run `npm test -w @hypergate/daemon -- remote-apps`. Expected: FAIL (module missing).
- [ ] **Step 3:** Implement `agentForApp`. Change the builtins condition in `index.ts`. Run `npm run typecheck -w @hypergate/daemon` and `-w @hypergate/web`, and fix any exhaustive `kind` handling (`App.tsx:501-502` should keep remote agents in `machineAgents`).
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(daemon): remote agents for apps reached through Nekko Cloud`.

### Task H3: Bridge client

**Files:**
- Create: `apps/daemon/src/cloud-bridge.ts`
- Test: `apps/daemon/src/cloud-bridge.test.ts` (with a `FakeWebSocket` class in the test that records `sent` and exposes `open()`, `message(frame)` and `close(code)`)

**Interfaces:**
- Consumes: `BridgeFrame` and `BridgeState` (H2).
- Produces:
  ```ts
  export interface BridgeOptions {
    url: string; token: string; machine: string;
    onCall: (f: Extract<BridgeFrame, { t: 'call' }>) => Promise<{ status: number; body: string }>;
    onRevoked: (appKey: string) => void;
    onStatus: (s: { state: BridgeState; email?: string; error?: string }) => void;
    WebSocketImpl?: typeof WebSocket; backoffMs?: readonly number[];
  }
  export interface BridgeHandle { revoke(appKey: string): void; close(): void }
  export function startBridge(o: BridgeOptions): BridgeHandle
  ```
- Error copy for `onStatus`:
  - 4401: "Signed out of Nekko Cloud. Sign in again."
  - 4403: "The cloud bridge isn't available for this account yet."
  - 4409: "Another Mac took over this account's bridge."

- [ ] **Step 1: Write failing tests:**
  - `sends auth first`.
  - `reports connected with the email on hello`.
  - `answers a call with its result frame`.
  - `a throwing onCall answers status 502`: the body is JSON-RPC `{"jsonrpc":"2.0","id":null,"error":{"code":-32603,"message":"Hypergate could not run this call."}}`.
  - `revoked frame calls onRevoked`.
  - `revoke() sends a revoke frame`.
  - `reconnects after 1006 with the first backoff`: use vitest fake timers.
  - `stops on 4401`, `stops on 4403` and `stops on 4409`: each checks no new socket and the error copy.
  - `close() stops reconnecting`.
- [ ] **Step 2:** Run `npm test -w @hypergate/daemon -- cloud-bridge`. Expected: FAIL.
- [ ] **Step 3:** Implement with the global `WebSocket` (default `WebSocketImpl`). Ignore frames that don't parse. Never log a frame body.
- [ ] **Step 4:** Run the test again. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(daemon): outbound bridge client for Nekko Cloud`.

### Task H4: Daemon wiring and API

**Files:**
- Modify: `apps/daemon/src/index.ts`. Put the new code beside the team listener block (around `:3970`), and add the routes beside `/api/team` (around `:3929`).
- Modify: `apps/web/src/api.ts` (`cloudBridge()`, `setCloudBridge(token, patch)`, `cloudBridgeSignIn(token, {token, email})` and `cloudBridgeSignOut(token)`).

**Interfaces:**
- Consumes: `startBridge` (H3), `agentForApp` (H2), `CloudBridgeInfo` (H2).
- Produces these HTTP routes. Every one except `GET` needs the master token, like `PUT /api/team`.
  - `GET /api/cloud-bridge` returns a `CloudBridgeInfo`.
  - `PUT /api/cloud-bridge` takes `Partial<Pick<CloudBridgeSettings, 'enabled' | 'remoteDefault'>>`. Enabling while signed out answers 400 `{error:'sign in to Nekko Cloud first'}`.
  - `POST /api/cloud-bridge/session` takes `{ token: string; email: string }`. The token must match `/^nk_[A-Za-z0-9_-]{43}$/`, else 400.
  - `DELETE /api/cloud-bridge/session` closes the bridge and best-effort calls `DELETE ${CLOUD_API}/v1/auth/session` with the token. It then deletes the stored token and sets `enabled: false`.
- Constants:
  - `CLOUD_API = process.env.HYPERGATE_CLOUD_API ?? 'https://nekko-agent-api.fly.dev'`
  - `BRIDGE_URL = process.env.HYPERGATE_BRIDGE_URL ?? 'wss://mcp.hypergate.app/v1/hypergate/bridge'`
  - `endpoint` is `https://<BRIDGE_URL host>/mcp`, or `http://` when `BRIDGE_URL` is `ws://`.
  - `machine` is `os.hostname()` without a trailing `.local`.
- Storage:
  - Settings go in `join(DATA_DIR, 'cloud.json')`, using the `loadTeam`/`saveTeam` pattern. The default is `{ enabled: false, remoteDefault: 'all' }`.
  - The token goes in the keychain under `cloud-bridge-token` via `shell.secretSet`/`secretGet`/`secretDelete` when `shell.hasShell()`. Otherwise it goes in `join(DATA_DIR, 'cloud-token')`, written with mode `0o600`. Follow `loadToken` (`index.ts:293`).
- Behavior:
  - **`onCall`:** call `agentForApp(clients, f.app, remoteDefault === 'all' ? '*' : [], …)` and `persistClients()` when the agent is new. Then send `fetch('http://127.0.0.1:${PORT}/mcp', { method: 'POST', headers: { Authorization: 'Bearer ' + agent.token, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...(f.protocol ? { 'mcp-protocol-version': f.protocol } : {}) }, body: f.body })` and return `{ status, body: await res.text() }`.
  - **`onRevoked(key)`:** remove the agent with `remoteApp === key`, then `persistClients()`.
  - **Deleting a remote agent** through the existing clients DELETE route calls `bridge?.revoke(agent.remoteApp)`.
  - **Startup:** start the bridge when `enabled` is true and a token is stored. Stop it whenever either becomes false.

- [ ] **Step 1:** Implement the routes and wiring.
- [ ] **Step 2:** Run `npm run typecheck` from the repo root. Expected: no errors.
- [ ] **Step 3:** Start `npm run dev -w @hypergate/daemon`, then check:
  - `curl -s localhost:7777/api/cloud-bridge` shows `"enabled":false`, `"signedIn":false`, `"state":"off"`.
  - A `PUT` with `{"enabled":true}` and the master token answers 400 with the sign-in message.
- [ ] **Step 4:** Commit: `feat(daemon): cloud bridge settings, sign-in storage and call forwarding`.

### Task H5: Settings card, docs

**Files:**
- Create: `apps/web/src/components/cloud-auth.ts`, moving the email-code sign-in out of `CloudSetup.tsx`:
  - `sendCode(email: string): Promise<{ origin: string; key: string }>`
  - `verifyCode(p: { origin: string; key: string }, email: string, code: string, label: string, purpose?: 'hypergate-bridge'): Promise<{ token: string; account: { email: string } }>`

  `CloudSetup.tsx` switches to them, with no behavior change.
- Create: `apps/web/src/components/CloudBridge.tsx`. Render it in `SettingsView` (`App.tsx:2788`) right after `<TeamAccessSettings>`.
- Modify: `SPEC.md` §3.5. The rejected "Not a claude.ai custom connector" row becomes "Cloud bridge (remote connector)", status `in progress`. Add a short subsection on what passes through Nekko Cloud and what never does.
- Modify: `TASKS.md`. Amend the "Rejected: billing, accounts, and a hosted control plane" decision so the opt-in bridge is the one account-needing feature. Add an epic listing H1–H5 and C1–C5.
- Modify: `PRIVACY.md`, `docs/listing-submissions.md`.

**Card behavior:**
- **Signed out:** show the email and code fields. On verify, call `verifyCode(…, 'Hypergate bridge (<machine>)', 'hypergate-bridge')`, then `cloudBridgeSignIn`.
- **Signed in:** show "Connected as <email>", the state dot (reuse `team-status` styles), a "Turn on the cloud bridge" toggle, and the turn-on copy shown above the toggle. The toggle is disabled until the user is signed in.
- **New apps get:** a select with "Every server" (`all`) and "No servers until I allow them" (`none`).
- **When connected:** the endpoint with a Copy button, and the line "Paste this into Claude (Settings → Connectors → Add custom connector) or ChatGPT (developer mode)."
- **Sign out** button.
- Remote agents appear in Connected agents with no change to that list.

- [ ] **Step 1:** Implement. Run `npm run typecheck` and `npm test`. Expected: PASS.
- [ ] **Step 2:** Take before and after screenshots of Settings, desktop and mobile widths, light and dark, under `screenshots/` (`AGENTS.md`: the PR description needs them, pinned by SHA).
- [ ] **Step 3:** Commit: `feat(web): cloud bridge settings card` and `docs: cloud bridge in spec, tasks, privacy`.

---

## Nekko Cloud track (`/Users/gomi/code/nekko-agent/apps/nekko-agent-api`)

### Task C1: Token purpose

**Files:**
- Create: `migrations/0022_hypergate_bridge.sql`. It adds the `api_tokens.purpose` column:
  ```sql
  alter table api_tokens add column purpose text check (purpose in ('hypergate-bridge','hypergate-mcp'));
  ```
  It also creates the OAuth tables used in C4:
  ```sql
  create table hypergate_oauth_clients (client_id text primary key, client_secret_hash bytea, client_name text not null check (length(client_name) between 1 and 60), redirect_uris text[] not null, app_key text not null, created_at timestamptz not null default now());
  create table hypergate_oauth_grants (id uuid primary key default gen_random_uuid(), user_id uuid not null references users (id) on delete cascade, app_key text not null, app_name text not null, created_at timestamptz not null default now(), last_used_at timestamptz, revoked_at timestamptz);
  create unique index hypergate_oauth_grants_live on hypergate_oauth_grants (user_id, app_key) where revoked_at is null;
  create table hypergate_oauth_tokens (token_hash bytea primary key check (octet_length(token_hash) = 32), kind text not null check (kind in ('code','access','refresh')), grant_id uuid not null references hypergate_oauth_grants (id) on delete cascade, client_id text not null references hypergate_oauth_clients (client_id) on delete cascade, redirect_uri text, code_challenge text, expires_at timestamptz not null, used_at timestamptz);
  ```
- Modify: `src/auth.ts`:
  - `issueToken(db, userId, label = null, purpose: 'hypergate-bridge' | 'hypergate-mcp' | null = null)`.
  - `authenticate(db, req, purpose: string | null | '*' = null)`, which matches `purpose is not distinct from $n` unless `'*'`. `Caller` gains `purpose: string | null`.
- Modify: `src/account.ts:207-231`. `POST /v1/auth/session` accepts an optional `purpose` from that set, and anything else answers 400 `{error:"bad purpose"}`. `DELETE /v1/auth/session` authenticates with `'*'`.
- Modify: `src/api.test.ts:36`, adding the three new tables.
- Test: `src/hypergate-bridge.test.ts` (new).

- [ ] **Step 1: Write failing tests:**
  - `a purposed token is refused by ordinary routes`: a `hypergate-bridge` token on `GET /v1/hypergate/setup` answers 401.
  - `session accepts purpose`: answers 201, and the row has that purpose.
  - `bad purpose is 400`.
  - `DELETE /v1/auth/session revokes a purposed token`.
- [ ] **Step 2:** Run `npm test -- hypergate-bridge api`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test`. Expected: PASS, with no other test changed.
- [ ] **Step 5:** Commit: `feat(api): token purpose for the Hypergate bridge`.

### Task C2: Host, icon, bridge hub and socket

**Files:**
- Modify: `package.json`, adding `@fastify/websocket` `^11.3.3`.
- Create: `src/hypergate-bridge-hub.ts`
- Create: `src/hypergate-bridge.ts`, with `registerHypergateBridge`. It is registered from `server.ts` only when `opts.hypergateBridge` is set.
- Create: `public/hypergate/` holding `favicon.svg`, `icon-512.png` (from `hypergate/apps/site/public`) and `favicon.ico` (from `hypergate/apps/web/public`). Add it to the Docker image.
- Modify: `src/server.ts`. `ServerOptions` gains `hypergateBridge?: { host: string; baseUrl: string; oauthSecret: string; hub?: BridgeHub }`. `src/index.ts` sets it from `HYPERGATE_MCP_HOST` (default `mcp.hypergate.app`), `HYPERGATE_MCP_BASE_URL` (default `https://${host}`) and the secret `HYPERGATE_OAUTH_SECRET`, and only when that secret is set. Move the staff check out of `hypergate.ts` into an exported `hypergateAllowed(db, features, userId): Promise<boolean>` used by both modules.
- Test: `src/hypergate-bridge.test.ts`. Use `app.listen({ port: 0 })` and the `ws` client for socket tests.

**Interfaces:**
- Produces, in `hypergate-bridge-hub.ts`:
  ```ts
  export class OfflineError extends Error {}
  export class CallTimeoutError extends Error {}
  export class BridgeHub {
    constructor(opts?: { timeoutMs?: number });              // default 120_000
    attach(userId: string, socket: WebSocket, machine: string): void; // closes an existing one with 4409
    online(userId: string): { machine: string } | null;
    call(userId: string, app: { key: string; name: string }, protocol: string | null, body: string): Promise<{ status: number; body: string }>;
    revoked(userId: string, appKey: string): void;           // sends {t:'revoked'}
    onRevoke?: (userId: string, appKey: string) => Promise<void>; // set by the module: revoke grant + tokens
  }
  ```
- Every route in this module uses `constraints: { host: opts.hypergateBridge.host }`, so other hosts get 404.
- Routes:
  - `GET /` serves a page titled "Hypergate" that links `/favicon.svg` and hypergate.app.
  - `GET /favicon.svg`, `/favicon.ico` and `/icon-512.png` serve the icon files with long cache.
  - `GET /v1/hypergate/bridge` is the WebSocket route, with `maxPayload: 5 * 1024 * 1024`:
    1. The first frame must be `auth` within 5 s, else close 4401.
    2. Authenticate the token with purpose `hypergate-bridge`. A bad or revoked token closes with 4401, and a failed `hypergateAllowed` closes with 4403.
    3. `hub.attach` the socket, then send `hello`.
    4. Ping every 25 s and terminate the socket after 55 s of silence.
    5. A `revoke` frame calls `onRevoke`.
- Fly: `fly.toml` `[http_service.concurrency]` becomes `type = "connections"`, `soft_limit = 400`, `hard_limit = 500`. Add a comment that the bridge moves to its own process group before it opens beyond staff.

- [ ] **Step 1: Write failing tests:**
  - `serves the icon only on the mcp host`.
  - `socket without auth closes 4401`.
  - `ordinary nk_ token closes 4401`.
  - `non-staff closes 4403`.
  - `staff gets hello with email`.
  - `replaces the older socket`: the first socket gets 4409.
  - `call round-trips a result`.
  - `call to an offline account throws OfflineError`.
  - `call times out`: use `timeoutMs: 50`.
- [ ] **Step 2:** Run `npm test -- hypergate-bridge`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(api): Hypergate bridge socket and host on mcp.hypergate.app`.

### Task C3: `POST /mcp`

**Files:**
- Modify: `src/hypergate-bridge.ts`
- Test: `src/hypergate-bridge.test.ts`

**Interfaces:**
- Consumes: `BridgeHub.call` (C2), and the OAuth access-token lookup `accessCaller(db, token): Promise<{ userId: string; grantId: string; app: { key: string; name: string } } | null>` from C4. Stub it in C3's tests by inserting rows directly.
- Route: `POST /mcp` with `bodyLimit: 4 * 1024 * 1024`, rate-limited at 300 per minute keyed by the bearer's SHA-256 (not IP, because Claude's and OpenAI's egress IPs are shared). `GET` and `DELETE /mcp` answer 405.
- **Auth:** an `hga_` access token is checked with `accessCaller`. An `nk_` token is checked with `authenticate(db, req, 'hypergate-mcp')` and becomes app `{ key: 'nekko-agent-ios', name: 'Nekko Agent (iPhone)' }`. Anything else answers 401 with `WWW-Authenticate: Bearer resource_metadata="<baseUrl>/.well-known/oauth-protected-resource"` and body `{error:"unauthorized"}`. A failed `hypergateAllowed` answers 403 `{error:"coming-soon"}`.
- **Answered in the cloud:**
  - `initialize` returns `{ protocolVersion, capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'hypergate-gateway', title: 'Hypergate', version: 'bridge', websiteUrl: 'https://hypergate.app', icons: [{ src: '<baseUrl>/icon-512.png', mimeType: 'image/png', sizes: ['512x512'] }] }, instructions: 'Tools from the Hypergate gateway on your Mac, reached through Nekko Cloud.' }`. `protocolVersion` is the client's requested version when it is one of `['2025-11-25', '2025-06-18', '2025-03-26']`, else `'2025-11-25'`.
  - `ping` returns `{}`.
  - A JSON-RPC notification (no `id`) answers 202 with an empty body and is not forwarded.
- **Forwarding:** everything else goes to `hub.call(userId, app, req.headers['mcp-protocol-version'] ?? null, rawBody)`. The reply's status and body are passed through with `content-type: application/json`. A batch array is forwarded as is.
- **Errors:**
  - `OfflineError` answers 200 `{"jsonrpc":"2.0","id":<id>,"error":{"code":-32001,"message":"<offline copy>"}}`.
  - `CallTimeoutError` answers 200 with code `-32002`, message "Your Mac didn't answer in time."
- Update the grant's `last_used_at` at most once a minute. Log only status, app key and byte counts.

- [ ] **Step 1: Write failing tests:**
  - `no token is 401 with resource_metadata`.
  - `ordinary nk_ token is 401`.
  - `hypergate-mcp nk_ token is accepted as nekko-agent-ios`.
  - `initialize answered while offline with negotiated version`.
  - `tools/list while offline returns the offline JSON-RPC error`.
  - `tools/list forwards to the socket and returns its body`: the call frame carries the protocol header.
  - `notification is 202`.
  - `GET is 405`.
  - `5 MB body is 413`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(api): public MCP endpoint for the Hypergate bridge`.

### Task C4: OAuth authorization server

**Files:**
- Create: `src/hypergate-oauth.ts`, registered by `registerHypergateBridge`.
- Test: `src/hypergate-oauth.test.ts`. Use `fakeGoTrue` (`src/dev/fake-gotrue.ts`, which serves `/auth/v1/otp` and `/auth/v1/verify`) and a `fetch` injected into `SignInConfig`-backed calls.

**Interfaces:**
- Produces:
  - `accessCaller` (C3).
  - `appKeyFor(redirectUris: string[]): string | null`. It returns the shared origin, and `null` when the origins differ or a URI is neither `https:` nor `http://localhost|127.0.0.1`.
  - `revokeApp(db, userId, appKey): Promise<void>`. It revokes the grant and deletes its tokens. When `appKey === 'nekko-agent-ios'`, it revokes that user's `hypergate-mcp` `api_tokens` instead. It is wired to `hub.onRevoke`, and it calls `hub.revoked` when the revoke started in the cloud.
- **Token formats:** `hga_` + 43 base64url characters for access tokens (1 h), and `hgr_` + 43 for refresh tokens (60 days, rotated on every use, and the old one marked `used_at`). Codes are 43 base64url characters and live 5 min. All three are stored as SHA-256 hashes.
- **Metadata:**
  - `GET /.well-known/oauth-protected-resource`, also served at `/.well-known/oauth-protected-resource/mcp`, returns `{ resource: '<baseUrl>/mcp', authorization_servers: ['<baseUrl>'], bearer_methods_supported: ['header'], resource_name: 'Hypergate' }`.
  - `GET /.well-known/oauth-authorization-server` returns `{ issuer: '<baseUrl>', authorization_endpoint: '<baseUrl>/oauth/authorize', token_endpoint: '<baseUrl>/oauth/token', registration_endpoint: '<baseUrl>/oauth/register', response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none', 'client_secret_post'], scopes_supported: ['mcp'] }`.
- **`POST /oauth/register` (RFC 7591):**
  - It requires `redirect_uris` (1 to 5 entries, with an `appKeyFor` result that is not null). `client_name` is cleaned to 60 characters and defaults to the app key's host.
  - `token_endpoint_auth_method` must be `none` or `client_secret_post`. A secret is issued only for the latter.
  - It answers 201 with the RFC response, and 400 `{error:'invalid_redirect_uri'|'invalid_client_metadata'}` on a bad request.
  - Rate limit: 30 per minute per IP.
- **Authorize flow:** server-rendered pages, each with `content-security-policy: default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; form-action 'self' <redirect origin>; frame-ancestors 'none'`. Forms post `application/x-www-form-urlencoded`; the server already parses that body to a string, so read it with `URLSearchParams`. Rate limit: 30 per minute per IP.
  1. `GET /oauth/authorize` validates `response_type=code`, a known `client_id`, an exact `redirect_uri` match and `code_challenge_method=S256`. If the client or redirect URI is bad, it shows an error page and never redirects. Otherwise it renders the email form with a hidden `req`: an HMAC-SHA256 (`oauthSecret`) signed blob of the OAuth params with `exp` = now + 10 min.
  2. `POST /oauth/authorize/email` takes `req` and `email`. It sends Supabase `POST {supabaseUrl}/auth/v1/otp {email, create_user:false}` with `apikey`, then renders the code form.
  3. `POST /oauth/authorize/code` takes `req`, `email` and `code`. It calls Supabase `/auth/v1/verify`, then `signIn.verify`, `userForIdentity`, the account gate and `hypergateAllowed`. It then renders a consent page with a signed `consent` blob that adds `userId`. The page reads "<client_name> wants to use Hypergate on <machine>". It shows the Mac's online state from `hub.online`, or "Your Mac is offline right now; you can still connect." It offers Allow and Deny buttons.
  4. `POST /oauth/authorize/consent` takes `consent` and `decision`.
     - Allow: upsert the live grant for `(userId, app_key)` and update `app_name`. Mint a code, then answer 302 to `redirect_uri?code=…&state=…`.
     - Deny: answer 302 with `error=access_denied&state=…`.
  - An expired or tampered blob renders "This sign-in expired. Start again from the app."
- **`POST /oauth/token`** accepts form or JSON bodies.
  - `authorization_code` checks the code is unused and unexpired, matches the `client_id` and `redirect_uri`, and that `S256(code_verifier)` equals the stored challenge. It also checks the secret when the client has one. It marks the code used and answers `{ access_token, token_type: 'Bearer', expires_in: 3600, refresh_token, scope: 'mcp' }`.
  - `refresh_token` rotates the refresh token.
  - Errors are RFC 6749 JSON (`invalid_grant`, `invalid_client`, `unsupported_grant_type`) with status 400. A revoked grant gives `invalid_grant`.

- [ ] **Step 1: Write failing tests:**
  - `metadata documents point at baseUrl`.
  - `register rejects mixed-origin redirect_uris`.
  - `same redirect origin gives the same app key`: two registrations give one grant row after two authorizations.
  - `full flow: register → authorize → email → code → consent → token → POST /mcp initialize with the access token`.
  - `wrong code_verifier is invalid_grant`.
  - `code reuse is invalid_grant`.
  - `refresh rotates and the old refresh token fails`.
  - `deny redirects with access_denied`.
  - `tampered req blob renders the expired page`.
  - `non-staff email stops at consent with coming soon`.
  - `revokeApp makes the access token 401 and sends revoked to the socket`.
  - `revoke frame from the Mac revokes the grant`.
- [ ] **Step 2:** Run `npm test -- hypergate-oauth`. Expected: FAIL.
- [ ] **Step 3:** Implement with `node:crypto` (`createHmac`, `createHash`, `randomBytes`, `timingSafeEqual`). No new dependency.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(api): OAuth authorization server for the Hypergate connector`.

### Task C5: Docs and deploy notes

**Files:**
- Create: `/Users/gomi/code/nekko-agent/spec/platform/hypergate-bridge.md`. It covers what passes through, what is stored, the gate and the routes. Link it from `spec/platform/hypergate-cloud-setup.md`.
- Modify: `apps/nekko-agent-api/README.md`. Add a "Hypergate bridge" section with the env vars (`HYPERGATE_OAUTH_SECRET`, `HYPERGATE_MCP_HOST`, `HYPERGATE_MCP_BASE_URL`) and the deploy steps:
  1. `fly secrets set HYPERGATE_OAUTH_SECRET=$(openssl rand -base64 32)`. Philip runs this; agents never handle the value.
  2. `fly certs add mcp.hypergate.app -a nekko-agent-api`.
  3. Philip adds the DNS record that `fly certs show` asks for, at the `hypergate.app` DNS host.
  4. `fly deploy`.
  5. Check `https://www.google.com/s2/favicons?domain=mcp.hypergate.app&sz=64` over the following days.
- Modify: `src/dev/local.ts`. When run locally, set `hypergateBridge: { host: '127.0.0.1', baseUrl: base, oauthSecret: 'dev' }` so E1 works.

- [ ] **Step 1:** Write the docs and the local wiring. Run `npm run dev:local` and check:
  - `curl -s http://127.0.0.1:4330/.well-known/oauth-authorization-server` shows `issuer` `http://127.0.0.1:4330`.
- [ ] **Step 2:** Commit: `docs(api): Hypergate bridge spec, env and deploy steps`.

---

## Task E1: End to end, local, then live

**Files:**
- Create: `/Users/gomi/code/hypergate/scripts/smoke-bridge.mjs`

The script expects the local API running (`DEV_CODE=123456 npm run dev:local` in `apps/nekko-agent-api`) and a daemon started with `HYPERGATE_CLOUD_API=http://127.0.0.1:4330` and `HYPERGATE_BRIDGE_URL=ws://127.0.0.1:4330/v1/hypergate/bridge`. The daemon must already be signed in through the Settings card with a `@nekkolabs.com` email and have the bridge on. The script then does the following, printing each step:
1. Runs DCR with `client_name: 'Smoke'` and `redirect_uris: ['http://localhost:9/cb']`.
2. Runs the authorize pages with an email, code `123456` and Allow.
3. Exchanges the code with PKCE.
4. Sends `initialize`, then `tools/list`, to `http://127.0.0.1:4330/mcp`.
5. Asserts the tool list is non-empty and has no `hypergate__credential_env`.
6. Asserts that a remote agent named "Smoke (via Nekko Cloud)" now exists in `GET /api/clients`.

- [ ] **Step 1:** Run `node scripts/smoke-bridge.mjs`. Expected: every step prints `ok`.
- [ ] **Step 2:** Turn the bridge off in Settings, then run `tools/list` again. Expected: the offline copy.
- [ ] **Step 3:** After C5's deploy steps, add `https://mcp.hypergate.app/mcp` in claude.ai (Settings → Connectors → Add custom connector) and in ChatGPT developer mode. Sign in, allow, and ask each to list Hypergate's tools. Record the results in the PR descriptions.
- [ ] **Step 4:** Commit: `test: end-to-end smoke for the cloud bridge`. Open one PR per repo. Each description links the other and says "Floop #<n>" if a task is tracked. No AI attribution.

Part 3, the iOS MCP client, gets its own plan once E1 passes live.
