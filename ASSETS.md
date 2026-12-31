# Third-party assets

Things we ship that no package manager tracks. Add a row before adding the asset (see AGENTS.md, "Check the license before adding anything").

| Asset | Version / source | License | License file | Shipped in |
|---|---|---|---|---|
| Inter (Latin subset, variable 400 to 700) | rsms/inter, https://github.com/rsms/inter | SIL OFL 1.1 | `apps/site/public/fonts/Inter-OFL.txt`, `apps/web/public/fonts/Inter-OFL.txt` | site, manager |
| Space Grotesk (Latin subset, variable 400 to 700) | floriankarsten/space-grotesk, https://github.com/floriankarsten/space-grotesk | SIL OFL 1.1 | `apps/site/public/fonts/Space-Grotesk-OFL.txt`, `apps/web/public/fonts/Space-Grotesk-OFL.txt` | site, manager |
| JetBrains Mono (Latin subset, variable 400 to 500) | JetBrains/JetBrainsMono, https://github.com/JetBrains/JetBrainsMono | SIL OFL 1.1 | `apps/site/public/fonts/JetBrains-Mono-OFL.txt`, `apps/web/public/fonts/JetBrains-Mono-OFL.txt` | site, manager |
| Space Grotesk (full variable font, wght axis) | [google/fonts@00a38a5](https://github.com/google/fonts/tree/00a38a53f92aef923b9353f40128e8f4552ddae4/ofl/spacegrotesk) | SIL OFL 1.1 | `apps/setup/assets/Space-Grotesk-OFL.txt` | Windows setup |
| Inter (full variable font, opsz and wght axes) | [google/fonts@dbfdcd6](https://github.com/google/fonts/tree/dbfdcd6cf817c18d0ea706577a40d9c490f2d821/ofl/inter) | SIL OFL 1.1 | `apps/setup/assets/Inter-OFL.txt` | Windows setup |

| DeepSeek Harness icon | [Upstream favicon.svg](https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/website/public/favicon.svg) | MIT | `apps/web/public/marks/NOTICE.txt` | manager |
| Herdr icon | [Upstream logo.svg](https://github.com/herdrdev/herdr/blob/e8d7d9705a7a2c89cef4dd42079379f05685af87/assets/logo.svg) | Apache-2.0 | `apps/web/public/marks/NOTICE.txt` | manager |
| Orca icon | [Upstream logo.svg](https://github.com/stablyai/orca/blob/5a6b07bc4a34938bae1b77515e3f232ed6482f00/resources/logo.svg) | MIT | `apps/web/public/marks/NOTICE.txt` | manager |
| Nekko Agent light and dark marks | [Nekko Agent brand pack](https://github.com/nekko-labs/nekko-agent/tree/ecfb35034/apps/website/brand) | Nekko Labs trademark license | `apps/web/public/marks/NEKKO-TRADEMARKS.md` | manager |
| App logos (46 single-path marks) | [simple-icons 16.42.0](https://github.com/simple-icons/simple-icons/tree/16.42.0), copied into `apps/web/src/lib/app-marks.ts` | CC0 1.0 | `apps/web/public/marks/Simple-Icons-CC0.txt` | manager |
| Gentleface toolbar icons (`x` and `chevron-down`, line-round, 16px) | [2026 toolbar icon set](https://gentleface.com/gentleface-toolbar-icons.zip) | MIT | `apps/web/public/icons/Gentleface-MIT.txt` | manager |

The manager serves the notices beside the fonts and icons and lists them on `apps/web/public/licenses.html`, linked from its footer. The public list is [hypergate.app/docs/licenses](https://hypergate.app/docs/licenses/) (`docs/hub/licenses.md`); update it with this file. Windows setup appends the font notices to the text behind its MIT license link. Product logos identify compatible tools; they do not imply endorsement.
