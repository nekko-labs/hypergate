# Licenses and credits

Hypergate is open source under the [MIT License](../../LICENSE). Copyright Nekko Labs.

## Fonts

Used by the manager and hypergate.app. Each license ships beside its font file.

| Font | License | Source |
| --- | --- | --- |
| Inter | SIL OFL 1.1 ([text](https://hypergate.app/fonts/Inter-OFL.txt)) | [rsms/inter](https://github.com/rsms/inter) |
| Space Grotesk | SIL OFL 1.1 ([text](https://hypergate.app/fonts/Space-Grotesk-OFL.txt)) | [floriankarsten/space-grotesk](https://github.com/floriankarsten/space-grotesk) |
| JetBrains Mono | SIL OFL 1.1 ([text](https://hypergate.app/fonts/JetBrains-Mono-OFL.txt)) | [JetBrains/JetBrainsMono](https://github.com/JetBrains/JetBrainsMono) |

## Icons and marks

| Asset | Used for | License | Notice |
| --- | --- | --- | --- |
| Gentleface toolbar icons (`x`, `chevron-down`) | Manager controls | MIT | [Gentleface-MIT.txt](../../apps/web/public/icons/Gentleface-MIT.txt) |
| DeepSeek Harness icon | Agent list | MIT | [NOTICE.txt](../../apps/web/public/marks/NOTICE.txt) |
| Orca icon | Agent list | MIT | [NOTICE.txt](../../apps/web/public/marks/NOTICE.txt) |
| Herdr icon (background removed) | Agent list | Apache-2.0 | [NOTICE.txt](../../apps/web/public/marks/NOTICE.txt) |
| App logos from Simple Icons 16.42.0 | Map and Apps | CC0 1.0 | [Simple-Icons-CC0.txt](../../apps/web/public/marks/Simple-Icons-CC0.txt) |
| Nekko Agent marks | Agent list | Nekko Labs trademark license | [NEKKO-TRADEMARKS.md](../../apps/web/public/marks/NEKKO-TRADEMARKS.md) |

Product names and logos belong to their owners. They identify compatible tools and do not imply endorsement.

## Libraries

Bundled into the shipped builds.

| Library | Used in | Version | License |
| --- | --- | --- | --- |
| [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) | Daemon, gateway | 1.30.0 | MIT |
| [Zod](https://github.com/colinhacks/zod) | Daemon | 4.4.3 | MIT |
| [React](https://github.com/facebook/react) and React DOM | Manager | 19.2.7 | MIT |
| [Lenis](https://github.com/darkroomengineering/lenis) | hypergate.app scrolling | 1.3.25 | MIT |

The desktop app and CLI (`hypergate`) are Rust. Direct dependencies:

| Crate | License |
| --- | --- |
| [tao](https://github.com/tauri-apps/tao) (windows), [wry](https://github.com/tauri-apps/wry) (webview), [tray-icon](https://github.com/tauri-apps/tray-icon), [muda](https://github.com/tauri-apps/muda) (menus) | Apache-2.0 (tao); MIT or Apache-2.0 (others) |
| [clap](https://github.com/clap-rs/clap), [serde](https://github.com/serde-rs/serde), [serde_json](https://github.com/serde-rs/json), [ureq](https://github.com/algesten/ureq), [keyring](https://github.com/open-source-cooperative/keyring-rs), [dirs](https://github.com/dirs-dev/dirs-rs), [libc](https://github.com/rust-lang/libc), [windows](https://github.com/microsoft/windows-rs) | MIT or Apache-2.0 |
| [open](https://github.com/Byron/open-rs), [objc2](https://github.com/madsmtm/objc2) and its framework crates | MIT |

Full dependency trees: `package-lock.json` and `apps/shell/Cargo.lock` in the [repository](https://github.com/nekko-labs/hypergate).

## Runtimes and build tools

| Tool | Role | License |
| --- | --- | --- |
| [Node.js](https://nodejs.org) | Embedded in the standalone daemon (single executable application) | MIT, with bundled third-party notices ([LICENSE](https://github.com/nodejs/node/blob/main/LICENSE)) |
| [NSIS](https://nsis.sourceforge.io) | Windows installer | zlib/libpng |
| [esbuild](https://esbuild.github.io), [Vite](https://vite.dev), [marked](https://marked.js.org) | Build only, not shipped | MIT |

## Report a problem

Missing or wrong attribution? [Open an issue](https://github.com/nekko-labs/hypergate/issues) or email hello@nekkoagent.com.
