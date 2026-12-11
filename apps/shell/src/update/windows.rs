//! Updating a copy installed by the Windows setup, from the Windows setup.
//!
//! The release's own signed `setup.exe` is the only thing that knows how to lay
//! out an install (files, the uninstaller, the Add/Remove Programs entry, the
//! launcher), so the update runs exactly that, silently, rather than copying
//! files in by hand. What this module adds is everything a person clicking
//! through the installer would have checked or chosen themselves:
//!
//! 1. **It is the file the release published**: the SHA-256 the daemon verified
//!    on download is checked again here, immediately before it runs.
//! 2. **It is from the same publisher**: Authenticode must verify, and the
//!    signer's subject must equal the subject on the installed `hypergate.exe`.
//!    Azure Artifact Signing issues a fresh short-lived certificate for every
//!    signing, so the thumbprint changes each release; the subject does not.
//! 3. **It keeps what the person chose**: a silent NSIS install selects every
//!    component, so the desktop icon, PATH entry and login item that are off now
//!    are passed as `/NODESKTOP`, `/NOPATH`, `/NOAUTOSTART` and stay off.
//! 4. **It can be undone**: the install folder is copied aside first and copied
//!    back if the installer fails or the new `hypergate.exe` does not report the
//!    version it was meant to be.
//!
//! Like the macOS path, the work runs from a temporary copy of this binary: the
//! installer stops every `hypergate.exe` inside the install folder before it
//! overwrites it, and the updater must not be one of them.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use super::{log, record_failure, record_success, safe_version, wait_for_quiet};
use crate::{autostart, paths, shortcut};

/// DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW.
const DETACHED: u32 = 0x0000_0008 | 0x0000_0200 | 0x0800_0000;
/// CREATE_NO_WINDOW: a console child that must not flash a window.
const NO_WINDOW: u32 = 0x0800_0000;
/// Generous: the installer unpacks ~100 MB and runs three small helpers.
const INSTALL_DEADLINE: Duration = Duration::from_secs(5 * 60);
/// What the temporary copies are called, so a later run can sweep them up.
const TEMP_PREFIX: &str = "hypergate-update-";

/// The folder this copy was installed into by the Windows setup, if it was.
///
/// Judged from our own location rather than the daemon's channel, for the same
/// reason as `is_npm_install`: the action is built here, so it is checked here.
/// The uninstaller beside the binaries is what only a setup install has.
pub(super) fn installed_dir() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let dir = exe.parent()?.to_path_buf();
    (dir.join("hypergated.exe").is_file() && dir.join("uninstall.exe").is_file()).then_some(dir)
}

/// The release asset for this architecture, matching `windowsInstallerFromGithub`.
pub(super) fn asset_name(version: &str) -> Option<String> {
    asset_name_for(version, std::env::consts::ARCH)
}

fn asset_name_for(version: &str, arch: &str) -> Option<String> {
    let arch = match arch {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        _ => return None,
    };
    Some(format!("hypergate-{version}-windows-{arch}-setup.exe"))
}

/// The setup the daemon downloaded and verified for `version`, with its hash.
pub(super) fn staged_setup(version: &str) -> Option<(PathBuf, String)> {
    let dir = paths::data_dir().join("updates").join(version);
    let body = std::fs::read_to_string(dir.join("manifest.json")).ok()?;
    let manifest = serde_json::from_str::<serde_json::Value>(&body).ok()?;
    let files = manifest.get("files")?.as_array()?;
    let expected = asset_name(version)?;
    if files.len() != 1 || files[0].as_str()? != expected {
        return None;
    }
    let sha256 = manifest.get("sha256")?.get(&expected)?.as_str()?;
    if sha256.len() != 64 || !sha256.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let setup = dir.join(expected);
    setup.is_file().then(|| (setup, sha256.to_ascii_lowercase()))
}

/// Start the updater from a temporary copy of this binary, detached, so it
/// outlives the tray and daemon it is about to replace.
pub(super) fn spawn(version: &str, sha256: &str, setup: &Path, dir: &Path) -> Result<(), String> {
    use std::os::windows::process::CommandExt;

    sweep_old_copies();
    let source = std::env::current_exe().map_err(|e| format!("could not find the updater binary: {e}"))?;
    let updater = std::env::temp_dir().join(format!("{TEMP_PREFIX}{}-{}.exe", std::process::id(), nonce()));
    if let Err(error) = std::fs::copy(&source, &updater) {
        let _ = std::fs::remove_file(&updater);
        return Err(format!("could not copy the updater to a temporary path: {error}"));
    }
    let mut cmd = Command::new(&updater);
    cmd.arg("internal-apply-windows")
        .arg(version)
        .arg(sha256)
        .arg(setup)
        .arg(dir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(DETACHED);
    cmd.spawn().map_err(|e| {
        let _ = std::fs::remove_file(&updater);
        let error = format!("could not start the Windows updater: {e}");
        log(&error);
        record_failure(version, &error);
        error
    })?;
    Ok(())
}

/// A running program cannot delete itself on Windows, so each updater copy is
/// left behind when it exits. The next update removes the ones that are done.
fn sweep_old_copies() {
    let Ok(entries) = std::fs::read_dir(std::env::temp_dir()) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if name.starts_with(TEMP_PREFIX) && name.ends_with(".exe") {
            // One still running is locked, and the error is the point.
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

fn nonce() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|t| t.as_nanos())
        .unwrap_or_default()
}

/// `hypergate internal-apply-windows`: the detached half of the update.
pub fn apply_detached(version: &str, sha256: &str, setup: &str, dir: &str) -> Result<(), String> {
    let setup = PathBuf::from(setup);
    let dir = PathBuf::from(dir);
    log(&format!("Windows update starting: v{version}"));
    let result = (|| {
        if !safe_version(version) {
            return Err("the requested update version is invalid".to_string());
        }
        if !wait_for_quiet() {
            return Err("Hypergate was still running after 30 seconds, so nothing was installed".to_string());
        }
        verify_sha256(&setup, sha256)?;
        let installed = dir.join("hypergate.exe");
        let expected = signer::subject(&installed, false)
            .map_err(|e| format!("could not read the installed copy's signature, so there is no publisher to compare the update with: {e}"))?;
        let actual =
            signer::subject(&setup, true).map_err(|e| format!("the installer failed signature verification: {e}"))?;
        if actual != expected {
            return Err(format!(
                "the installer was signed by a different publisher ({actual}, expected {expected})"
            ));
        }
        log(&format!("installer verified: SHA-256 and signature ({actual})"));
        install(&setup, &dir, version)
    })();

    match &result {
        Ok(()) => {
            record_success(version);
            let staged = paths::data_dir().join("updates").join(version);
            if setup.parent() == Some(staged.as_path()) {
                let _ = std::fs::remove_dir_all(staged);
            }
            log(&format!("Windows update finished: v{version}"));
        }
        Err(error) => {
            record_failure(version, error);
            log(&format!("Windows update failed: {error}"));
        }
    }

    if std::env::var("HYPERGATE_UPDATE_RELAUNCH").as_deref() != Ok("0") {
        relaunch(&dir.join("hypergate.exe"));
    }
    result
}

/// What the setup puts in the install folder, and so what an update replaces:
/// the same list its uninstaller removes. The folder also holds the manager's
/// WebView2 profile (`hypergate.exe.WebView2`), which the setup never touches,
/// is large, and can still be locked by a WebView2 process winding down, so
/// copying the whole folder would make the backup slow and fragile for nothing.
const INSTALLED: &[&str] = &[
    "hypergate.exe",
    "hypergated.exe",
    "uninstall.exe",
    "LICENSE",
    "README.md",
    "web",
];

/// Copy `INSTALLED` from one folder to another, skipping any that are absent.
fn copy_installed(from: &Path, to: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(to)?;
    for name in INSTALLED {
        let source = from.join(name);
        if source.is_dir() {
            copy_dir(&source, &to.join(name))?;
        } else if source.is_file() {
            std::fs::copy(&source, to.join(name))?;
        }
    }
    Ok(())
}

/// Copy the install aside, run the setup, and put the copy back if it did not
/// produce a working `version`.
fn install(setup: &Path, dir: &Path, version: &str) -> Result<(), String> {
    let backup = std::env::temp_dir().join(format!("{TEMP_PREFIX}backup-{}", nonce()));
    copy_installed(dir, &backup).map_err(|e| {
        let _ = std::fs::remove_dir_all(&backup);
        format!("could not back up the current install, so nothing was changed: {e}")
    })?;

    let outcome = run_setup(setup, dir).and_then(|()| check_version(&dir.join("hypergate.exe"), version));
    match outcome {
        Ok(()) => {
            if let Err(e) = std::fs::remove_dir_all(&backup) {
                log(&format!(
                    "the update installed, but its backup could not be removed: {e}"
                ));
            }
            Ok(())
        }
        // Restoring writes the old files back over whatever the failed setup
        // left. (The setup's registry entries may already name the new version;
        // the next successful update rewrites them.)
        Err(error) => match copy_installed(&backup, dir) {
            Ok(()) => {
                let _ = std::fs::remove_dir_all(&backup);
                Err(format!("{error}; the previous version was put back"))
            }
            Err(e) => Err(format!(
                "{error}; restoring the previous version also failed ({e}), its files are in {}",
                backup.display()
            )),
        },
    }
}

/// The setup's command line: silent, the components to leave out, and the
/// folder this copy lives in.
fn setup_args(skip: &[&str]) -> Vec<String> {
    let mut args = vec!["/S".to_string()];
    args.extend(skip.iter().map(|s| s.to_string()));
    args
}

/// What the existing install has turned off, as the setup's skip switches.
///
/// Unknown counts as on, which is the setup's own default: failing to read the
/// desktop folder must not silently take an icon away.
fn skip_switches(dir: &Path) -> Vec<&'static str> {
    let mut skip = Vec::new();
    let desktop = shortcut::status()
        .ok()
        .and_then(|entries| entries.into_iter().find(|e| e.label == "Desktop"))
        .is_none_or(|e| e.exists());
    if !desktop {
        skip.push("/NODESKTOP");
    }
    if !registry::user_path().is_none_or(|p| path_has(&p, dir)) {
        skip.push("/NOPATH");
    }
    if !autostart::is_enabled() {
        skip.push("/NOAUTOSTART");
    }
    skip
}

/// Whether a PATH value names `dir`, the way the installer's path.ps1 compares:
/// case-insensitive, surrounding space and trailing backslashes ignored.
fn path_has(path: &str, dir: &Path) -> bool {
    let norm = |p: &str| p.trim().trim_end_matches('\\').to_lowercase();
    let target = norm(&dir.to_string_lossy());
    path.split(';').any(|p| !p.trim().is_empty() && norm(p) == target)
}

fn run_setup(setup: &Path, dir: &Path) -> Result<(), String> {
    use std::os::windows::process::CommandExt;

    let skip = skip_switches(dir);
    let args = setup_args(&skip);
    log(&format!(
        "running {} {} /D={}",
        setup.display(),
        args.join(" "),
        dir.display()
    ));
    let mut cmd = Command::new(setup);
    cmd.args(&args)
        // NSIS reads `/D=` raw: it must be last and must not be quoted, even
        // with spaces in the path, so it bypasses Rust's argument quoting.
        .raw_arg(format!("/D={}", dir.display()))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(NO_WINDOW);
    let mut child = cmd.spawn().map_err(|e| format!("could not start the installer: {e}"))?;
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => return Ok(()),
            Ok(Some(status)) => return Err(format!("the installer exited with {status}")),
            Ok(None) if started.elapsed() > INSTALL_DEADLINE => {
                let _ = child.kill();
                return Err("the installer did not finish within five minutes".to_string());
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(250)),
            Err(e) => return Err(format!("could not wait for the installer: {e}")),
        }
    }
}

fn check_version(exe: &Path, version: &str) -> Result<(), String> {
    use std::os::windows::process::CommandExt;

    let output = Command::new(exe)
        .arg("--version")
        .stdin(Stdio::null())
        .creation_flags(NO_WINDOW)
        .output()
        .map_err(|e| format!("the new hypergate.exe would not run: {e}"))?;
    let reported = String::from_utf8_lossy(&output.stdout);
    if output.status.success() && reported.split_whitespace().any(|part| part == version) {
        Ok(())
    } else {
        Err(format!(
            "the new hypergate.exe did not report version {version} ({})",
            reported.trim()
        ))
    }
}

fn relaunch(exe: &Path) {
    use std::os::windows::process::CommandExt;

    let mut cmd = Command::new(exe);
    cmd.arg("app")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        // Detached without CREATE_NO_WINDOW: the app opens its own window.
        .creation_flags(0x0000_0008 | 0x0000_0200);
    match cmd.spawn() {
        Ok(_) => log(&format!("relaunched {} app", exe.display())),
        Err(e) => log(&format!("could not relaunch: {e}")),
    }
}

fn verify_sha256(path: &Path, expected: &str) -> Result<(), String> {
    use sha2::{Digest, Sha256};

    if expected.len() != 64 || !expected.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("the staged installer has no valid expected SHA-256".to_string());
    }
    let mut file = std::fs::File::open(path).map_err(|e| format!("could not open the staged installer: {e}"))?;
    let mut hasher = Sha256::new();
    std::io::copy(&mut file, &mut hasher).map_err(|e| format!("could not hash the staged installer: {e}"))?;
    let actual: String = hasher.finalize().iter().map(|b| format!("{b:02x}")).collect();
    if actual != expected.to_ascii_lowercase() {
        return Err("the staged installer changed after it was downloaded".to_string());
    }
    Ok(())
}

/// Recursive copy, overwriting what is there. Used both ways: install → backup,
/// and backup → install when the update has to be undone.
fn copy_dir(from: &Path, to: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(to)?;
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let target = to.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_dir(&entry.path(), &target)?;
        } else {
            std::fs::copy(entry.path(), &target)?;
        }
    }
    Ok(())
}

/// The current user's PATH, as stored (variables unexpanded).
mod registry {
    use windows::Win32::Foundation::ERROR_SUCCESS;
    use windows::Win32::System::Registry::{
        HKEY_CURRENT_USER, REG_VALUE_TYPE, RRF_NOEXPAND, RRF_RT_REG_EXPAND_SZ, RRF_RT_REG_SZ, RegGetValueW,
    };
    use windows::core::HSTRING;

    pub fn user_path() -> Option<String> {
        let key = HSTRING::from("Environment");
        let name = HSTRING::from("Path");
        let flags = RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ | RRF_NOEXPAND;
        unsafe {
            let mut kind = REG_VALUE_TYPE::default();
            let mut bytes = 0u32;
            if RegGetValueW(
                HKEY_CURRENT_USER,
                &key,
                &name,
                flags,
                Some(&mut kind),
                None,
                Some(&mut bytes),
            ) != ERROR_SUCCESS
            {
                return None;
            }
            let mut buf = vec![0u16; (bytes as usize).div_ceil(2) + 1];
            let mut size = (buf.len() * 2) as u32;
            if RegGetValueW(
                HKEY_CURRENT_USER,
                &key,
                &name,
                flags,
                Some(&mut kind),
                Some(buf.as_mut_ptr().cast()),
                Some(&mut size),
            ) != ERROR_SUCCESS
            {
                return None;
            }
            let len = (size as usize / 2).saturating_sub(1);
            Some(String::from_utf16_lossy(&buf[..len]))
        }
    }
}

/// Authenticode: does a file's signature verify, and who signed it?
mod signer {
    use std::path::Path;

    use windows::Win32::Foundation::HWND;
    use windows::Win32::Security::Cryptography::{CERT_NAME_RDN_TYPE, CERT_X500_NAME_STR, CertGetNameStringW};
    use windows::Win32::Security::WinTrust::{
        WINTRUST_ACTION_GENERIC_VERIFY_V2, WINTRUST_DATA, WINTRUST_DATA_0, WINTRUST_FILE_INFO, WTD_CHOICE_FILE,
        WTD_REVOCATION_CHECK_CHAIN_EXCLUDE_ROOT, WTD_REVOKE_NONE, WTD_REVOKE_WHOLECHAIN, WTD_STATEACTION_CLOSE,
        WTD_STATEACTION_VERIFY, WTD_UI_NONE, WTHelperGetProvSignerFromChain, WTHelperProvDataFromStateData,
        WinVerifyTrust,
    };
    use windows::core::HSTRING;

    /// The signer's full subject (`CN=…, O=…, C=…`) once the signature verifies.
    ///
    /// `check_revocation` is on for the download and off for the installed copy:
    /// the installed one is only the reference for *who* should have signed the
    /// update, and an offline revocation server must not block reading that.
    pub fn subject(file: &Path, check_revocation: bool) -> Result<String, String> {
        let path = HSTRING::from(file.as_os_str());
        let mut info = WINTRUST_FILE_INFO {
            cbStruct: size_of::<WINTRUST_FILE_INFO>() as u32,
            pcwszFilePath: windows::core::PCWSTR(path.as_ptr()),
            ..Default::default()
        };
        let mut data = WINTRUST_DATA {
            cbStruct: size_of::<WINTRUST_DATA>() as u32,
            dwUIChoice: WTD_UI_NONE,
            fdwRevocationChecks: if check_revocation {
                WTD_REVOKE_WHOLECHAIN
            } else {
                WTD_REVOKE_NONE
            },
            dwUnionChoice: WTD_CHOICE_FILE,
            Anonymous: WINTRUST_DATA_0 { pFile: &mut info },
            dwStateAction: WTD_STATEACTION_VERIFY,
            dwProvFlags: if check_revocation {
                WTD_REVOCATION_CHECK_CHAIN_EXCLUDE_ROOT
            } else {
                Default::default()
            },
            ..Default::default()
        };
        let mut action = WINTRUST_ACTION_GENERIC_VERIFY_V2;
        let status = unsafe { WinVerifyTrust(HWND::default(), &mut action, (&mut data as *mut WINTRUST_DATA).cast()) };
        let subject = if status == 0 {
            unsafe { signer_subject(&data) }
        } else {
            Err(format!("WinVerifyTrust returned 0x{:08X}", status as u32))
        };
        data.dwStateAction = WTD_STATEACTION_CLOSE;
        unsafe {
            WinVerifyTrust(HWND::default(), &mut action, (&mut data as *mut WINTRUST_DATA).cast());
        }
        subject
    }

    unsafe fn signer_subject(data: &WINTRUST_DATA) -> Result<String, String> {
        unsafe {
            let provider = WTHelperProvDataFromStateData(data.hWVTStateData);
            if provider.is_null() {
                return Err("no signature data".to_string());
            }
            let signer = WTHelperGetProvSignerFromChain(provider, 0, false, 0);
            if signer.is_null() || (*signer).csCertChain == 0 || (*signer).pasCertChain.is_null() {
                return Err("no signer certificate".to_string());
            }
            let cert = (*(*signer).pasCertChain).pCert;
            if cert.is_null() {
                return Err("no signer certificate".to_string());
            }
            let kind = CERT_X500_NAME_STR;
            let para = Some((&kind as *const _) as *const core::ffi::c_void);
            let len = CertGetNameStringW(cert, CERT_NAME_RDN_TYPE, 0, para, None);
            let mut buf = vec![0u16; len as usize];
            let len = CertGetNameStringW(cert, CERT_NAME_RDN_TYPE, 0, para, Some(&mut buf));
            let name = String::from_utf16_lossy(&buf[..(len as usize).saturating_sub(1)]);
            if name.trim().is_empty() {
                Err("the signer certificate has no subject".to_string())
            } else {
                Ok(name)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_the_versioned_setup_for_each_built_architecture() {
        assert_eq!(
            asset_name_for("1.39.0", "x86_64").as_deref(),
            Some("hypergate-1.39.0-windows-x64-setup.exe")
        );
        assert_eq!(
            asset_name_for("1.39.0", "aarch64").as_deref(),
            Some("hypergate-1.39.0-windows-arm64-setup.exe")
        );
        assert_eq!(asset_name_for("1.39.0", "x86"), None);
    }

    #[test]
    fn path_matching_ignores_case_and_trailing_slashes() {
        let dir = Path::new(r"C:\Users\x\AppData\Local\Programs\Hypergate");
        assert!(path_has(
            r"C:\Windows;c:\users\x\appdata\local\programs\hypergate\;D:\bin",
            dir
        ));
        assert!(!path_has(
            r"C:\Windows;C:\Users\x\AppData\Local\Programs\Hypergate2",
            dir
        ));
        assert!(!path_has("", dir));
    }

    #[test]
    fn the_setup_runs_silently_with_only_the_switches_asked_for() {
        assert_eq!(setup_args(&[]), vec!["/S"]);
        assert_eq!(
            setup_args(&["/NODESKTOP", "/NOAUTOSTART"]),
            vec!["/S", "/NODESKTOP", "/NOAUTOSTART"]
        );
    }

    #[test]
    fn the_backup_holds_the_installed_files_and_restores_over_a_broken_update() {
        let root = std::env::temp_dir().join(format!("hypergate-copy-dir-test-{}", nonce()));
        let install = root.join("install");
        std::fs::create_dir_all(install.join("web/assets")).unwrap();
        std::fs::create_dir_all(install.join("hypergate.exe.WebView2/EBWebView")).unwrap();
        std::fs::write(install.join("hypergate.exe"), b"one").unwrap();
        std::fs::write(install.join("web/assets/app.js"), b"two").unwrap();
        std::fs::write(install.join("hypergate.exe.WebView2/EBWebView/Local State"), b"profile").unwrap();
        let backup = root.join("backup");
        copy_installed(&install, &backup).unwrap();
        assert_eq!(std::fs::read(backup.join("hypergate.exe")).unwrap(), b"one");
        assert_eq!(std::fs::read(backup.join("web/assets/app.js")).unwrap(), b"two");
        // The WebView2 profile is not the setup's, so it is not copied.
        assert!(!backup.join("hypergate.exe.WebView2").exists());
        // Restoring over a half-replaced install overwrites what is there.
        std::fs::write(install.join("hypergate.exe"), b"broken").unwrap();
        std::fs::write(install.join("web/assets/app.js"), b"broken").unwrap();
        copy_installed(&backup, &install).unwrap();
        assert_eq!(std::fs::read(install.join("hypergate.exe")).unwrap(), b"one");
        assert_eq!(std::fs::read(install.join("web/assets/app.js")).unwrap(), b"two");
        assert!(install.join("hypergate.exe.WebView2/EBWebView/Local State").is_file());
        let _ = std::fs::remove_dir_all(root);
    }

    /// Opt-in, because it needs real signed files and a network for revocation:
    /// `HYPERGATE_TEST_SIGNED=<installed hypergate.exe>;<release setup.exe>`.
    #[test]
    fn real_release_files_share_a_publisher() {
        let Ok(files) = std::env::var("HYPERGATE_TEST_SIGNED") else {
            return;
        };
        let (installed, setup) = files.split_once(';').expect("two paths, separated by ';'");
        let expected = signer::subject(Path::new(installed), false).unwrap();
        let actual = signer::subject(Path::new(setup), true).unwrap();
        eprintln!("installed: {expected}\nsetup:     {actual}");
        assert_eq!(expected, actual);
    }

    #[test]
    fn a_tampered_setup_fails_the_hash_check() {
        let file = std::env::temp_dir().join(format!("hypergate-sha-test-{}", nonce()));
        std::fs::write(&file, b"hypergate").unwrap();
        // sha256("hypergate")
        let good = {
            use sha2::{Digest, Sha256};
            Sha256::digest(b"hypergate")
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect::<String>()
        };
        assert!(verify_sha256(&file, &good).is_ok());
        assert!(verify_sha256(&file, &"0".repeat(64)).is_err());
        assert!(verify_sha256(&file, "not-a-hash").is_err());
        let _ = std::fs::remove_file(file);
    }

    #[test]
    fn an_unsigned_file_has_no_publisher() {
        let file = std::env::temp_dir().join(format!("hypergate-unsigned-test-{}.exe", nonce()));
        std::fs::write(&file, b"MZ not really a program").unwrap();
        assert!(signer::subject(&file, false).is_err());
        let _ = std::fs::remove_file(file);
    }
}
