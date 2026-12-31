### Bug fixes

- **Check the installed tool before reporting success.** After an install, repair or upgrade from the curated CLI list, Hypergate refreshes executable locations and checks the tool’s version. Windows now runs vendor PowerShell scripts without a second shell and picks up new user and machine PATH directories.
