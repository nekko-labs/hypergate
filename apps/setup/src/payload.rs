//! The Windows setup .exe carries the NSIS installer inside itself, appended
//! after the program (an "overlay", the way NSIS carries its own archive):
//!
//! ```text
//! [hypergate-setup.exe][installer bytes][manifest JSON][u64 installer len][u64 manifest len][MAGIC]
//! ```
//!
//! Signing appends an Authenticode certificate table after all of that (padded
//! to 8 bytes), so the footer is looked for just before the table when the PE
//! header names one, and at the end of the file otherwise.

use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::Path;

use anyhow::{Context, bail};
use serde::{Deserialize, Serialize};

pub const MAGIC: &[u8; 16] = b"HYPERGATE-SETUP1";
const FOOTER: u64 = 8 + 8 + 16;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    /// The version being installed (the tag's, stamped by the release).
    pub version: String,
    /// The file name the installer is written out under (hypergate-<version>-windows-<arch>-nsis.exe).
    pub installer_name: String,
    /// What the install writes to disk (dist-standalone), for the progress bar.
    pub installed_bytes: u64,
}

/// Where the installer sits inside a setup file.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Located {
    pub offset: u64,
    pub len: u64,
    pub manifest: Manifest,
}

/// Writes `stub` + `installer` + manifest + footer to `out`.
pub fn pack(stub: &Path, installer: &Path, manifest: &Manifest, out: &Path) -> anyhow::Result<()> {
    let mut dst = File::create(out).with_context(|| format!("creating {}", out.display()))?;
    io::copy(
        &mut File::open(stub).with_context(|| format!("reading {}", stub.display()))?,
        &mut dst,
    )?;
    let installer_len = io::copy(
        &mut File::open(installer).with_context(|| format!("reading {}", installer.display()))?,
        &mut dst,
    )?;
    let json = serde_json::to_vec(manifest)?;
    dst.write_all(&json)?;
    dst.write_all(&installer_len.to_le_bytes())?;
    dst.write_all(&(json.len() as u64).to_le_bytes())?;
    dst.write_all(MAGIC)?;
    dst.flush()?;
    Ok(())
}

/// Finds the installer in a setup file, or `None` if it carries none.
pub fn locate(file: &mut File) -> anyhow::Result<Option<Located>> {
    let file_len = file.seek(SeekFrom::End(0))?;
    let end = match certificate_table(file)? {
        Some(start) if start <= file_len => start,
        _ => file_len,
    };
    // The certificate table starts on an 8-byte boundary, so up to 7 bytes of
    // padding can sit between the footer and it.
    for pad in 0..8u64 {
        let Some(footer_at) = end.checked_sub(FOOTER + pad) else {
            break;
        };
        let mut footer = [0u8; FOOTER as usize];
        file.seek(SeekFrom::Start(footer_at))?;
        file.read_exact(&mut footer)?;
        if &footer[16..] != MAGIC {
            continue;
        }
        let installer_len = u64::from_le_bytes(footer[0..8].try_into().expect("8 bytes"));
        let manifest_len = u64::from_le_bytes(footer[8..16].try_into().expect("8 bytes"));
        let Some(manifest_at) = footer_at.checked_sub(manifest_len) else {
            bail!("setup footer names a manifest larger than the file")
        };
        let Some(offset) = manifest_at.checked_sub(installer_len) else {
            bail!("setup footer names an installer larger than the file")
        };
        let mut json = vec![0u8; manifest_len as usize];
        file.seek(SeekFrom::Start(manifest_at))?;
        file.read_exact(&mut json)?;
        let manifest = serde_json::from_slice(&json).context("reading the setup manifest")?;
        return Ok(Some(Located {
            offset,
            len: installer_len,
            manifest,
        }));
    }
    Ok(None)
}

/// Copies the installer out to `dest`, calling `progress` with the fraction copied.
#[cfg(any(windows, test))]
pub fn extract(file: &mut File, at: &Located, dest: &Path, progress: &dyn Fn(f32)) -> anyhow::Result<()> {
    file.seek(SeekFrom::Start(at.offset))?;
    let mut src = file.take(at.len);
    let mut dst = File::create(dest).with_context(|| format!("creating {}", dest.display()))?;
    let mut buf = vec![0u8; 1 << 20];
    let mut done = 0u64;
    loop {
        let n = src.read(&mut buf)?;
        if n == 0 {
            break;
        }
        dst.write_all(&buf[..n])?;
        done += n as u64;
        progress(done as f32 / at.len.max(1) as f32);
    }
    if done != at.len {
        bail!("the setup file is cut short ({done} of {} bytes)", at.len);
    }
    dst.sync_all()?;
    Ok(())
}

/// The file offset of a PE's Authenticode certificate table, if it has one.
fn certificate_table(file: &mut File) -> anyhow::Result<Option<u64>> {
    let mut dos = [0u8; 64];
    file.seek(SeekFrom::Start(0))?;
    if file.read_exact(&mut dos).is_err() || &dos[0..2] != b"MZ" {
        return Ok(None);
    }
    let pe = u64::from(u32::from_le_bytes(dos[0x3c..0x40].try_into().expect("4 bytes")));
    let mut head = [0u8; 4 + 20 + 2];
    file.seek(SeekFrom::Start(pe))?;
    if file.read_exact(&mut head).is_err() || &head[0..4] != b"PE\0\0" {
        return Ok(None);
    }
    let optional = pe + 24;
    let magic = u16::from_le_bytes([head[24], head[25]]);
    // Data directories start 96 bytes into a PE32 optional header, 112 into PE32+.
    let directories = match magic {
        0x10b => optional + 96,
        0x20b => optional + 112,
        _ => return Ok(None),
    };
    // IMAGE_DIRECTORY_ENTRY_SECURITY is the fifth directory; its address is a file offset.
    let mut entry = [0u8; 8];
    file.seek(SeekFrom::Start(directories + 4 * 8))?;
    if file.read_exact(&mut entry).is_err() {
        return Ok(None);
    }
    let address = u32::from_le_bytes(entry[0..4].try_into().expect("4 bytes"));
    let size = u32::from_le_bytes(entry[4..8].try_into().expect("4 bytes"));
    Ok((address != 0 && size != 0).then_some(u64::from(address)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn manifest() -> Manifest {
        Manifest {
            version: "1.40.0".into(),
            installer_name: "hypergate-1.40.0-windows-x64-nsis.exe".into(),
            installed_bytes: 120 << 20,
        }
    }

    /// A minimal PE32+ header whose security directory points at `cert_at`.
    fn fake_pe(len: usize, cert_at: Option<u32>) -> Vec<u8> {
        let mut v = vec![0u8; len];
        v[0..2].copy_from_slice(b"MZ");
        v[0x3c..0x40].copy_from_slice(&0x80u32.to_le_bytes());
        v[0x80..0x84].copy_from_slice(b"PE\0\0");
        v[0x80 + 24..0x80 + 26].copy_from_slice(&0x20bu16.to_le_bytes());
        if let Some(at) = cert_at {
            let dir = 0x80 + 24 + 112 + 32;
            v[dir..dir + 4].copy_from_slice(&at.to_le_bytes());
            v[dir + 4..dir + 8].copy_from_slice(&64u32.to_le_bytes());
        }
        v
    }

    #[test]
    fn packs_and_finds_the_installer() {
        let dir = std::env::temp_dir().join(format!("hypergate-setup-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let stub = dir.join("stub.exe");
        let installer = dir.join("installer.exe");
        let out = dir.join("setup.exe");
        std::fs::write(&stub, fake_pe(4096, None)).unwrap();
        std::fs::write(&installer, b"pretend NSIS".repeat(1000)).unwrap();
        pack(&stub, &installer, &manifest(), &out).unwrap();

        let mut f = File::open(&out).unwrap();
        let at = locate(&mut f).unwrap().expect("a payload");
        assert_eq!(at.offset, 4096);
        assert_eq!(at.len, 12_000);
        assert_eq!(at.manifest, manifest());

        let extracted = dir.join("extracted.exe");
        extract(&mut f, &at, &extracted, &|_| {}).unwrap();
        assert_eq!(std::fs::read(&extracted).unwrap(), std::fs::read(&installer).unwrap());

        // The stub alone carries nothing.
        assert!(locate(&mut File::open(&stub).unwrap()).unwrap().is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn finds_the_footer_before_a_signature() {
        let dir = std::env::temp_dir().join(format!("hypergate-setup-sig-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let stub = dir.join("stub.exe");
        let installer = dir.join("installer.exe");
        let out = dir.join("setup.exe");
        std::fs::write(&stub, fake_pe(4096, None)).unwrap();
        std::fs::write(&installer, vec![7u8; 1001]).unwrap();
        pack(&stub, &installer, &manifest(), &out).unwrap();

        // What signing does: pad to 8 bytes, append a certificate table, and
        // record where it starts in the PE header.
        let mut bytes = std::fs::read(&out).unwrap();
        while !bytes.len().is_multiple_of(8) {
            bytes.push(0);
        }
        let cert_at = bytes.len() as u32;
        bytes.extend_from_slice(&[0xAB; 64]);
        let dir_entry = 0x80 + 24 + 112 + 32;
        bytes[dir_entry..dir_entry + 4].copy_from_slice(&cert_at.to_le_bytes());
        bytes[dir_entry + 4..dir_entry + 8].copy_from_slice(&64u32.to_le_bytes());
        std::fs::write(&out, &bytes).unwrap();

        let at = locate(&mut File::open(&out).unwrap()).unwrap().expect("a payload");
        assert_eq!((at.offset, at.len), (4096, 1001));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
