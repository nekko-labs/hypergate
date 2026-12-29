### Improvements

- **A missing key no longer says "not permitted".** When a command or agent asks Hypergate for a key that was never set up, it now says so ("is not set up on this machine") instead of blaming permissions, and says "not allowed" only when the key exists and that agent has no grant.
- **Scripts can tell the two apart.** `hypergate run` exits 78 when something it was asked for is not set up and 77 when it is not allowed, and ends with a one-line `hypergate: needs-setup id=... name="..."` or `needs-access` on stderr. A command's own exit code is never changed.
- **`hypergate run --check --with <id>`** answers whether a run would be allowed without running anything or printing a value.
