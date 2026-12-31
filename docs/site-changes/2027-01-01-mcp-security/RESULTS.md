# Local MCP gateway security proof

From the repository root, run `npm ci`, `npm run build:packages`, then `node docs/site-changes/2027-01-01-mcp-security/proof.mjs`.

## Redacted output

```text
PASS: both independently scoped clients list and call the same read-only tool; writes hidden and denied
PASS: live scope revocation hides and denies client A; client B still reads and no write ran
PASS: stop removes tool; restart restores B access without restoring A access
Audit excerpt (caller, tool, outcome):
a read allowed
a write policy
b read allowed
b write policy
b read allowed
b read allowed
```

## Environment

- Repository HEAD: `9ab6e7050b675d5781762aa75e2e1ecc45f0016c` (unchanged gateway source; built in a fresh checkout with `npm run build:packages`).
- Hypergate root 1.38.0; `@hypergate/core` 1.0.1; MCP SDK 1.32.3; Zod 4.6.7; TypeScript 5.9.3.
- Node 26.8.1; npm 11.19.0; macOS 27.2.1 (26B131).
- Fixture server 1.0.0, synthetic credential only. No external provider, login, or paid service is used.

## Scope and limitations

This runs the actual built core `Supervisor`, process runtime, and `createGateway`, with two separate MCP client connections over in-memory transports and a local stdio subprocess. The fixture has a genuine state-changing write tool; read-only policy hides and denies it, and the read result confirms zero writes. A per-client in-memory `allowServer` callback is changed while both sessions remain connected. A supervisor stop and restart tests tool disappearance and return. The denied direct call is a normal policy assertion, not an attempt to bypass protections.

This is a core integration proof, not a daemon HTTP authentication, persistent grants, real vault, UI, or real-provider test. The synthetic credential is supplied directly through the managed server configuration, not through the vault. The process runtime scrubs environment variables but is not an OS network sandbox; this fixture contains no networking code, but network denial was not enforced or tested. Revocation here demonstrates the live callback behavior, not persistence across a daemon restart. Server removal from stored configuration was not tested. The audit excerpt includes only caller, tool and outcome. In this core path the server-grant refusal happens before recording, so the revocation result is verified by discovery and call assertions, not by an audit row. No secret values are printed.

## Website evidence

The 20 screenshots pair five routes from the unchanged #241 base and updated production builds at 1440×980 and 390×844 in Chromium 159.0.8154.6. Both used a fresh browser context per width, the same dark site theme, 1× scale, and loopback-only requests. In the browser, both widths fit without page-level horizontal overflow, comparison cards stacked on mobile, and the checklist, setup CTA, and comparison backlinks reached the intended routes and headings.
