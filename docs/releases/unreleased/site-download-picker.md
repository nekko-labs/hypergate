### Improvements

- **Every download is one click from the website's download button.** A caret beside **Download for Windows** (or Mac, or Linux) lists every build: Windows x64 and ARM64, the Apple silicon disk image, and Linux `.deb`, `.rpm` and `.tar.gz` for x64 and ARM64, plus all releases and the release notes.

### Bug fixes

- **The download button keeps showing the latest version.** It used to ask GitHub from your browser, and GitHub stops answering after 60 requests an hour from one address, so on a busy office or VPN connection the version disappeared. The site now serves its own cached copy.
