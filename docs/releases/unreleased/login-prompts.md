### Features

- **Agents ask, Hypergate signs in.** When an agent needs npm or GitHub signed in, it asks Hypergate (`hypergate__login_request`, or `hypergate login npm --agent <id>`) instead of telling you to run `npm login`. Hypergate comes to the front with a prompt naming the agent and why, installs the CLI first if it is missing, and runs the sign-in itself. You finish on npmjs.com or github.com with your own passkey. The session lands in the vault for the agents that asked, never in `~/.npmrc` or gh's config.
- **npm sign-ins stay on a short leash.** An npm session is handed only to npm, only for publish, stage, trust, whoami, view, pack and dist-tag, with package scripts off. It is never returned by `credential_env`, and Hypergate ends it at the registry when its two hours are up.
- Agent instructions (block v2) tell agents to request a sign-in rather than run one. Run `hypergate instructions install --all` to update installed blocks.
