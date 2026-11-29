### Features

- **Cloud bridge (employee preview).** Settings → Cloud bridge lets an eligible Nekko account reach this Mac's connectors from Claude, ChatGPT and the phone through one URL, `https://mcp.hypergate.app/mcp`. It is off by default. While it is on, Nekko Cloud passes tool calls and results between those apps and the Mac and can read them; keys stay on the Mac. Each app shows up under Connected agents as "<app> (via Nekko Cloud)", and deleting that agent cuts the app off.

### Bug fixes

- **Tool errors no longer echo vault values.** A tool that failed with a message containing a stored key now has that key redacted before the error reaches the agent.
