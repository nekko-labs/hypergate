# Install and update

Install Hypergate with a standalone download for Windows, macOS (Apple silicon), or Linux, or use npm if you already have Node.js. Then [connect your AI client](connect.md) to the running gateway.

## Installer

Download from the [latest release](https://github.com/nekko-labs/hypergate/releases/latest) or [hypergate.app](https://hypergate.app). No other dependencies (Node is not needed).

| Platform | Files |
| --- | --- |
| Windows (x64, Arm64) | `-setup.exe` |
| macOS (Apple silicon) | `.dmg`. Drag `Hypergate.app` to Applications. Intel Macs are not supported. |
| Linux (x64, arm64) | `.deb`, `.rpm`, tarball |

Releases are signed. See [Verify a download](verify.md).

## npm

Requires Node 20+. Node 22.5+ is recommended: older versions keep usage history in memory only.

```bash
npm install -g hypergated
hypergate start
```

`hypergate start` starts the daemon, creates a launcher (Start Menu, Launchpad or app menu) and opens the manager. Rerunning it is safe.

| Flag | Effect |
| --- | --- |
| `--no-open` | Don't open the manager. |
| `--no-shortcut` | Don't create a launcher. |
| `--desktop` | Also add a desktop icon. |

On CI, over SSH and on Linux without a display, opening the manager and creating a launcher are skipped automatically. Set `HYPERGATE_HEADLESS=1` or `0` to override.

The npm package is `hypergated` (`hypergate` on npm is an unrelated project). Try it without installing: `npx hypergated`.

## Two commands

| Command | What it is |
| --- | --- |
| `hypergate` | CLI, tray icon and desktop app (native binary). |
| `hypergated` | The daemon alone, for headless machines, WSL and containers. |

## Start, stop, check

```bash
hypergate start      # daemon + launcher + manager
hypergate status     # daemon, servers, keychain, autostart, updates
hypergate doctor     # is this install healthy?
hypergate stop
```

The manager runs at `http://localhost:7777`. To start at login: `hypergate autostart on`, or **Settings → Run on startup**.

## Update

```bash
hypergate update           # what's installed and what's available
hypergate update --apply   # install and restart (npm installs)
```

In the manager, hover the version in the top bar and choose **Check for updates**. When an update is ready, choose install now, download only, or skip.

Updates install in place for npm installs, the macOS app and the Windows installer. Each download is checked against its published checksum. macOS and Windows builds must also be signed by the same publisher as the installed copy. Linux packages need root, so `hypergate update` prints the command to run instead. Log: `~/.hypergate/update.log`.

## Uninstall

Uninstalling keeps `~/.hypergate` (servers, usage history, sign-ins). Delete that folder to remove everything.

On macOS, run `/Applications/Hypergate.app/Contents/Resources/uninstall.sh` first (removes the login item and CLI links), then drag the app to the Trash.
