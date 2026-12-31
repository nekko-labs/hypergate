### Features

- **Connect Gmail with a browser sign-in.** Gmail is now in the catalog as Google's own server. It connects read-only; creating drafts and sending mail is a separate switch you turn on afterwards, and Google asks again for just that.
- **Use a sign-in from a script.** `hypergate run --with gmail -- <command>` gives the command a fresh, short-lived Google access token as `GOOGLE_ACCESS_TOKEN`. The same grants, lockdown and audit as a key apply, and the long-lived sign-in never leaves Hypergate. If you are signed out, it exits 78 and says to sign in again.

### Improvements

- **Builds without a Google client say so.** Where Google sign-in is not set up in the build you are running, Hypergate says "Google sign-in isn't set up in this build" and keeps the one-time setup.
