# Tool update awareness

Hypergate now checks whether the CLIs and MCP servers it manages have newer versions available, and shows an update badge when they do.

### Features

- **Update badges on CLI and server rows.** When a newer stable version is available, the row shows a chip with the latest version number. CLIs are checked against npm or GitHub Releases; MCP servers pinned as `npx @pkg@version` or `uvx pkg==version` are checked against npm or PyPI.
- **Nav count badge.** The CLI tools and MCP servers sections show a count badge in the sidebar navigation when updates are waiting so you spot them without opening each section.
- **Agents see update status.** The `hypergate__clis_list` builtin tool now returns `latestVersion` and `updateAvailable` fields, so an agent can flag out-of-date tools without leaving your machine.
- **Settings toggle.** A new "Check for updates to tools and servers" toggle in Settings lets you turn the daily lookup off if you prefer not to reach external registries.

### Improvements

- **24-hour cache.** Version lookups run at most once a day per item and store the results in `~/.hypergate/tool-updates.json`. Subsequent page loads and daemon restarts answer from cache with no network round-trips.
