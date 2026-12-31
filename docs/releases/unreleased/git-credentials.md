### Features

- **Plain git works under `hypergate run`.** When a command gets a GitHub token, `git fetch`, `clone` and `push` over HTTPS use it for that command only, with nothing written to your git config.
- **Commands that would save a login outside the vault are refused.** `hypergate run` turns down `gh auth setup-git`, `gh auth login`, `git config --global credential.*`, `npm login` and similar, whether or not lockdown is on.
- **Ambient logins flag a global git helper that hands out the GitHub CLI's token**, with the command that removes it.
- **The agent instructions block tells agents to run git through `hypergate run`** and never `gh auth setup-git`. Installed blocks show as outdated until you run `hypergate instructions install`.
