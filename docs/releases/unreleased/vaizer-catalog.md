### Features

- **The server catalog now updates without a Hypergate release.** The curated list comes from [vaizer.app/mcp](https://vaizer.app/mcp): Hypergate fetches it when the manager first asks for the catalog (never at startup), keeps it for six hours, and falls back to the copy built into the app when you are offline. Every entry is checked before it can be added, and a broken one is skipped without hiding the rest.
- **Floop is in the catalog.** Nekko Labs' work tracker for people and agents, with browser sign-in.
