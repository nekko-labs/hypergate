# Verify a download

Release artifacts are signed by **Nekko Labs LLC**.

## Windows

```powershell
Get-AuthenticodeSignature .\hypergate-windows-x64-setup.exe
```

Expect `Valid` and `CN=Nekko Labs LLC`. Releases up to v1.38.6 were unsigned.

## macOS

The app and disk image are signed with Developer ID and notarized (Team ID `3HM5598S99`).

```bash
spctl --assess --type execute -vv /Applications/Hypergate.app
codesign --verify --deep --strict -vv /Applications/Hypergate.app
```

Expect `accepted` and `source=Notarized Developer ID`.

## Linux and checksums

Every release has `SHA256SUMS` and a GPG signature, `SHA256SUMS.asc`.

- Key: `Nekko Labs Release Signing <releases@nekkolabs.com>`, ed25519
- Fingerprint: `94C9E438A4DD9E1A5752105696C248A969F7B919`
- Public key: [release-signing-key.asc](../release-signing-key.asc)

```bash
gpg --import release-signing-key.asc
gpg --verify SHA256SUMS.asc SHA256SUMS
sha256sum -c SHA256SUMS --ignore-missing
```

## npm

Packages are published with provenance (a Sigstore attestation tied to the GitHub build).

```bash
npm audit signatures
```

## In-app updates

Updates check the download against its published checksum. On macOS and Windows, the new build must also be signed by the same publisher as the installed one.

Maintainer details: [Release signing](../signing.md).
