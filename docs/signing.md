# Release signing

How Hypergate's release artifacts get signed, what is already wired, and what
still needs a human with an account.

Everything below is **secret-gated**. On-demand artifact builds may remain
unsigned for local testing, but a tagged release now fails before building the
macOS or Windows jobs when any signing credential is missing. A partially
configured set also fails instead of producing a signed but unnotarized package.
The Linux and macOS secrets live on the `nekko-labs/hypergate` repo
(`gh secret set <NAME>`); the Windows ones are `nekko-labs` org secrets and
variables shared with Nekko Agent (see "Windows" below). The steps
that use them are in `.github/workflows/build-artifacts.yml` and `release.yml`.

## Status at a glance

| Platform | Mechanism | Wired | Blocked on |
| --- | --- | --- | --- |
| Linux | SHA256SUMS + GPG detached signature | ✅ done, active | nothing, the key is set |
| Windows | Authenticode via Azure Artifact Signing | ✅ done, active | nothing, tagged releases require every signing setting |
| macOS | Developer ID codesign + notarization | ✅ done, active | nothing, tagged releases require every signing secret |

## Linux: active now

There is no OS-level code signing on Linux; the convention is a signed checksum
file. Every release now gets:

- `SHA256SUMS`: checksums of every asset (always, no secret needed)
- `SHA256SUMS.asc`: a detached GPG signature (when `GPG_PRIVATE_KEY` is set, and it is)

The signing key was generated for this purpose on 2026-07-28 and exists in
exactly two places: the `GPG_PRIVATE_KEY` repo secret, and its public half at
[docs/release-signing-key.asc](release-signing-key.asc).

- Key: `Nekko Labs Release Signing <releases@nekkolabs.com>`, ed25519
- Fingerprint: `94C9E438A4DD9E1A5752105696C248A969F7B919`

Users verify with:

```bash
gpg --import release-signing-key.asc
gpg --verify SHA256SUMS.asc SHA256SUMS && sha256sum -c SHA256SUMS
```

If the key is ever lost or leaked, rotate: generate a new one the same way,
replace the secret and the public key file, note the change in the release
notes. (The workspace `rotate-keys` skill covers this.)

## Windows: Azure Artifact Signing, shared with Nekko Agent

The workflow signs `hypergate.exe`, `hypergated.exe` and the NSIS installer
with [Azure Artifact Signing](https://azure.microsoft.com/en-us/products/artifact-signing)
(formerly "Trusted Signing") as **Nekko Labs LLC** (a Wyoming LLC, so the
US-only public-trust rule is satisfied). A "Verify the Windows signatures" step
then fails the build unless every exe is `Valid`, signed by that publisher, and
timestamped. Tagged releases (`require_windows_signing: true`) refuse to build
when any setting below is missing.

The signing account, certificate profile and CI service principal are the ones
Nekko Agent uses, stored once at the `nekko-labs` **org** level (visibility:
all repositories), so a rotation covers both products. Do not add repo-level
copies: a repo secret silently overrides the org one.

| Name | Kind | Value |
| --- | --- | --- |
| `AZURE_SIGNING_TENANT_ID` | org secret | Nekko Labs Azure tenant |
| `AZURE_SIGNING_CLIENT_ID` | org secret | app `nekko-agent-release-signing` (role: Artifact Signing Certificate Profile Signer on the account) |
| `AZURE_SIGNING_CLIENT_SECRET` | org secret | that app's client secret (expires 2028-11-22) |
| `AZURE_SIGNING_ENDPOINT` | org variable | `https://eus.codesigning.azure.net` |
| `AZURE_SIGNING_ACCOUNT` | org variable | `nekkolabs-signing` |
| `AZURE_SIGNING_PROFILE` | org variable | `nekko-agent-public` (Public Trust, `CN=Nekko Labs LLC`) |
| `AZURE_SIGNING_PUBLISHER` | org variable | `Nekko Labs LLC` (checked against the signer; never change it) |

Certificates from Artifact Signing live three days and rotate on their own;
the RFC 3161 timestamp keeps each signature valid after its certificate
expires.

### SmartScreen still warns on a signed build

Signing does not by itself clear SmartScreen. Its "Windows protected your PC /
unrecognized app" prompt depends on reputation, and since 2024 no certificate
type, EV included, grants that reputation immediately. v1.38.7, the first signed
installer, still triggered the prompt on 2026-12-06 even though
`Get-AuthenticodeSignature` reported it `Valid`. Reputation builds on the
publisher identity (shared with Nekko Agent's installers) as signed builds are
downloaded and run without problems, so it improves with every signed release
and usually clears within a few weeks.

When a user hits the prompt:

- **More info** should show `Publisher: Nekko Labs LLC`. If it shows
  "Unknown publisher", they have an unsigned build from v1.38.6 or earlier.
- They can click **Run anyway**, or install from the signed release.

To speed it up, submit the signed installer at
<https://www.microsoft.com/en-us/wdsi/filesubmission> as a **Software
developer**, choosing product *Microsoft Defender SmartScreen* and *Incorrectly
detected as malware/malicious*. Submit only signed builds. An unsigned file's
reputation dies with its hash, while a signed one counts toward the publisher.

Check a downloaded build with
`Get-AuthenticodeSignature .\hypergate-windows-x64-setup.exe`, which should
report `Valid` and `CN=Nekko Labs LLC, ...`. Releases up to v1.38.6 shipped
unsigned: until this change the workflow read differently named repo secrets
that were never set, so every signing step was skipped.

## macOS: active Developer ID signing and notarization

The workflow signs both binaries with hardened runtime + timestamp, seals the
`Hypergate.app` bundle, signs the `.dmg`, notarizes it with `notarytool`, and
staples the ticket. The Node/V8 `hypergated` SEA receives
`com.apple.security.cs.allow-jit` and
`com.apple.security.cs.allow-unsigned-executable-memory`; without them,
hardened-runtime startup can fail while V8 reserves its code region. The Rust
`hypergate` shell is signed with the tighter default entitlements because it
does not JIT. The source plist is
`packaging/installers/macos/hypergate-daemon.entitlements.plist`; the
post-signing smoke test mounts the shipped DMG, verifies the app's complete
resource seal with strict deep code-signing checks, checks both daemon
entitlements, asks Gatekeeper to assess the app, and probes `/health`. The
workflow also validates the stapled ticket and assesses the finished disk
image. It needs these secrets:

| Secret | What it is |
| --- | --- |
| `MACOS_SIGNING_CERTS_P12` | base64 of a .p12 containing the Developer ID Application cert |
| `MACOS_CERT_PASSWORD` | the .p12 password |
| `MACOS_SIGN_IDENTITY` | `Developer ID Application: <name> (<TEAMID>)` |
| `APPLE_API_KEY_P8` | App Store Connect API key file contents |
| `APPLE_API_KEY_ID` | its Key ID |
| `APPLE_API_ISSUER` | its Issuer ID |

The credentials are configured for **Nekko Labs LLC** with Apple TeamIdentifier
`3HM5598S99`. Tagged releases require the complete set above and fail before the
Mac build if any value is absent. The shipped v1.7.2 app and disk image both pass
Gatekeeper as `Notarized Developer ID`; the in-app updater compares every new
bundle against that installed TeamIdentifier before replacement.

## What about npm?

`npm publish` in the release workflow already uses `--provenance`, which gives
every package a Sigstore-backed attestation tied to the GitHub build. That's
npm's own signing story and it's active as soon as `NPM_TOKEN` exists (still
pending your `npm login` / token, tracked in TASKS.md Epic 9).
