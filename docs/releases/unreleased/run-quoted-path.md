# Quoted program paths in `hypergate run`

### Bug fixes

- **A quoted Windows program path after `--` no longer fails.** `hypergate run -- "C:\Program Files\GitHub CLI\gh.exe" ...` used to die with ``could not find `"C:\Program` on PATH`` when the caller's shell left the quotes in the argument; the quotes are now stripped before the program is resolved, and the error names the file actually attempted when it can't be found.