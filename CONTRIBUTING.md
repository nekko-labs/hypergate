# Contributing to Hypergate

Thanks for helping. Contributions from people and from AI agents are both welcome, and both follow the same rules.

**Read [AGENTS.md](AGENTS.md) first.** It is the short list every PR follows: open it ready rather than draft, don't bump the version, include before/after screenshots for visual changes, leave out any AI attribution, and check licenses before adding a dependency. It is written so an agent can follow it as-is; point yours at it.

## Layout

```
packages/shared   types + daemon API contract
packages/core     RuntimeAdapter (Process | Docker | Remote) · Supervisor · aggregating Gateway · registry
apps/daemon       hypergated: one localhost port serving the web UI, the management API,
                  and the streamable-HTTP MCP gateway at /mcp (+ a `--stdio` mode)
apps/web          the management UI (served by the daemon at /)
apps/shell        the Rust tray, CLI and desktop shell
apps/site         hypergate.app and its docs hub (docs/hub/)
```

## Build and test

```bash
npm install
npm run build
npm test            # spawns a real stdio MCP server, aggregates it via the gateway, calls a tool
npm run smoke:http  # boots the daemon, speaks MCP over plain HTTP, checks 401 without the token
```

The Rust shell builds separately and needs a Rust toolchain:

```bash
npm run shell:build   # cargo build --release → apps/shell/target/release/hypergate
npm run shell:test    # tray, CLI and sandbox launcher tests
npm run smoke:shell   # daemon ↔ shell bridge: keychain, autostart, sandbox-exec, CLI
```

## Run it

```bash
npm run dev           # daemon + web UI, opened in the desktop shell with hot reload
npm run dev:browser   # the same, in a browser tab
npm run daemon        # UI + API + /mcp gateway on http://localhost:7777
```

`npm run dev` uses your real `~/.hypergate` on port 7777. For a scratch copy that leaves your real daemon alone:

```bash
HYPERGATE_PORT=7899 HYPERGATE_DIR="$(mktemp -d)" npm run daemon
```

### Rebuild before a live check

The daemon imports `@hypergate/core` and `@hypergate/shared` from their built `dist/` and serves the UI from `apps/web/dist`. Those builds go stale silently, so a daemon started after a `src` edit can run old code while tests pass. Rebuild what you changed first:

```bash
npm run build -w @hypergate/shared && npm run build -w @hypergate/core
npm run build -w @hypergate/web   # for a UI change
```

Old dev daemons on other ports can also answer with old behaviour. Compare `curl -s localhost:<port>/health` against `package.json` before trusting one.

## Packaging

```bash
npm run build:npm          # dist-npm/: hypergated + this host's shell package
npm run smoke:install      # pack it, install into a clean project, drive the CLI
npm run build:standalone   # dist-standalone/: single-executable daemon, no Node needed
npm run build:installers   # dist-installers/: this platform's installer
```

`build:standalone` and `build:installers` need a Node with single-executable support (Homebrew's Node lacks it; the script finds an official build or uses `HYPERGATE_BUILD_NODE`). Installers are built on their own OS, never cross-built; definitions are in [`packaging/installers/`](packaging/installers/). To get test installers for all five platforms without a release, run [`build-artifacts.yml`](.github/workflows/build-artifacts.yml).

## Releases

Releases go out nightly: [`nightly-release.yml`](.github/workflows/nightly-release.yml) tags whatever merged since the last release as the next patch and runs [`release.yml`](.github/workflows/release.yml), which builds every platform and publishes it with no approval step, so anything merged to `main` ships that night. PRs never bump the version; a user-visible change adds a note under `docs/releases/unreleased/` ([docs/releases/README.md](docs/releases/README.md)).

## Docs

User docs live in [`docs/hub/`](docs/hub/) and publish to [hypergate.app/docs](https://hypergate.app/docs/). If your change alters behaviour a user would notice, update the matching page in the same PR.
