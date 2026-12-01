### Bug fixes

- **OpenCode no longer rewrites Claude Code's instructions.** When OpenCode reads `~/.claude/CLAUDE.md` because it has no file of its own, both rows now share one block that names `--agent claude-code`. Run `hypergate instructions install claude-code` once to repair a file that says `--agent opencode`.
