### Improvements

- **Agents are pointed at a sign-in before a key.** Asking for something Google, GitHub, npm or another sign-in server covers no longer opens a key form: the agent is told to connect it in Hypergate instead, and a script that names a missing Gmail key is told how to connect Google.
- **Agent instructions say the order.** Browser sign-in first, a CLI's own login next, a pasted key almost never, and what exit codes 78 and 77 mean. Run `hypergate instructions install` to refresh the block in your agents' files.
