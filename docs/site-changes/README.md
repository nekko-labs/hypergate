# Site changes

A visual log of hypergate.app, one folder per change, newest at the bottom of the list.

Each folder holds the `before-*` and `after-*` screenshots for a single change, so the
site's history is reviewable without checking out old commits. **Nothing here is ever
overwritten or deleted** — a new change gets a new dated folder, and the older shots stay
put as the record of how the site looked at the time.

This is separate from `apps/site/public/demos/`, which holds the product screenshots the
live site actually serves. Those are also kept rather than replaced, so the app's own
visual history stays intact.

| Date | Change | Folder |
| --- | --- | --- |
| 2026-08-03 | First feature section reframed around security; three hero stats removed | [`2026-08-03-security-first-feature`](2026-08-03-security-first-feature) |
| 2026-08-04 | Hero headline `One gate.` → `One secure gate.`, subhead rewritten around safely connecting agents to real services | [`2026-08-04-secure-gate-hero`](2026-08-04-secure-gate-hero) |
| 2026-08-04 | Title, social and structured-data copy realigned to the new hero; subhead comma splice fixed | [`2026-08-04-hero-metadata`](2026-08-04-hero-metadata) |
| 2026-11-09 | Headline `Connect everything once. For All.`, new Connect once section (hub + four pillars), features reordered around setup, permissions and visibility; Midnight `#0a0c16` background | [`2026-11-09-connect-once`](2026-11-09-connect-once) |
| 2026-11-24 | Starry Midnight tile and a softer violet-to-cyan gate for the site favicon and consent/extension icons | [`2026-11-24-midnight-icons`](2026-11-24-midnight-icons) |
| 2026-12-31 | Headline `For All.` → `For Everyone.`, with the title, social cards and `llms.txt` to match | [`2026-12-31-for-everyone`](2026-12-31-for-everyone) |

| 2027-01-01 | Docker MCP comparison and security guides for Claude Code and other clients | [`2027-01-01-mcp-security`](2027-01-01-mcp-security) |

Two notes on reading the table. Each pair is captured against the base the change
landed on, so consecutive folders can differ by more than the change they document:
the two 2026-08-04 folders sit either side of the theme work, which is why the hero
is darker in the first pair than in the second. And a change can be mostly invisible
here (the metadata pass shows only a one-word subhead fix), which is the point of
keeping the written entry in `TASKS.md` as the real record.

## Capturing shots

Run the site (`npm --prefix apps/site run dev`, port 4390) and screenshot the sections you
changed at 1440x980 for desktop and 390x844 for mobile. Downscale 2x captures to 1x before
committing so this folder stays small as it grows.

Drive the capture through CDP (`Emulation.setDeviceMetricsOverride`), not a bare
`msedge --headless --screenshot --window-size=390,844`: the window size alone leaves the
layout viewport desktop-wide and merely crops the image, so a "mobile" shot taken that way
shows the desktop layout with its right side cut off. Two more things the hero needs, or the
shot comes out blank: give the page ~4s of settle time for the fonts, the WebGL gate and the
1.1s `.fly` hero animation, and add `.in` to every `.reveal` element before capturing
anything below the fold.
