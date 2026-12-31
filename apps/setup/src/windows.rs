//! Windows: run the NSIS installer this file carries, silently, and draw its
//! progress on the card.
//!
//! NSIS keeps doing the real work (the per-user folder, stopping a running
//! copy, the uninstaller and its Add/Remove Programs entry, the Start menu
//! launcher, PATH and the login item), so upgrades and the uninstaller behave
//! exactly as they did under the wizard. Progress is the bytes the installer
//! process has written (GetProcessIoCounters) against what this release
//! unpacks to, both known at build time, so nothing needs guessing while it runs.

use std::ffi::{OsStr, OsString};
use std::fs::File;
use std::os::windows::ffi::{OsStrExt, OsStringExt};
use std::os::windows::io::AsRawHandle;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, ExitStatus, Stdio};
use std::time::{Duration, Instant};

use anyhow::{Context, bail};
use windows_sys::Win32::Foundation::{HANDLE, HWND};
use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
use windows_sys::Win32::System::Com::CoTaskMemFree;
use windows_sys::Win32::System::Registry::{
    HKEY, HKEY_CURRENT_USER, KEY_READ, KEY_SET_VALUE, REG_EXPAND_SZ, REG_SZ, REG_VALUE_TYPE, RRF_NOEXPAND, RRF_RT_ANY,
    RRF_RT_REG_EXPAND_SZ, RRF_RT_REG_SZ, RegCloseKey, RegGetValueW, RegOpenKeyExW, RegSetValueExW,
};
use windows_sys::Win32::System::Threading::{GetProcessIoCounters, IO_COUNTERS};
use windows_sys::Win32::UI::Shell::{FOLDERID_Desktop, KF_FLAG_DEFAULT, SHGetKnownFolderPath};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    HWND_BROADCAST, SMTO_ABORTIFHUNG, SendMessageTimeoutW, WM_SETTINGCHANGE,
};

use crate::card::Texts;
use crate::install::{Choice, Choices, Failure, Installer, Outcome, Progress, Step};
use crate::payload::{self, Located};

const APP_EXE: &str = "hypergate.exe";
/// Where the NSIS script records the install (hypergate.nsi, `InstallDirRegKey`).
const APP_KEY: &str = r"Software\Hypergate";
const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
/// The login item's value name (apps/shell/src/autostart.rs).
const RUN_VALUE: &str = "Hypergate";
/// The launcher's file name (apps/shell/src/shortcut.rs).
const LINK_NAME: &str = "Hypergate.lnk";
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const DETACHED_PROCESS: u32 = 0x0000_0008;
const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;

pub fn texts() -> Texts {
    Texts {
        preparing: "Getting ready…",
        copying: "Copying files…",
        finishing: "Adding to the Start menu…",
    }
}

pub struct Windows {
    setup: PathBuf,
    payload: Option<Located>,
    work: PathBuf,
    installed: Option<PathBuf>,
}

impl Windows {
    /// The installer carried by `setup` (normally this very .exe).
    pub fn new(setup: PathBuf) -> anyhow::Result<Self> {
        let payload =
            payload::locate(&mut File::open(&setup).with_context(|| format!("opening {}", setup.display()))?)?;
        let work = std::env::temp_dir().join(format!("hypergate-setup-{}", std::process::id()));
        // A card closed mid-install leaves its copy of the installer behind;
        // one still in use fails to delete and stays.
        if let Ok(entries) = std::fs::read_dir(std::env::temp_dir()) {
            for entry in entries.flatten() {
                if entry.file_name().to_string_lossy().starts_with("hypergate-setup-")
                    && entry.path() != work
                    && entry.path().is_dir()
                {
                    let _ = std::fs::remove_dir_all(entry.path());
                }
            }
        }
        Ok(Self {
            setup,
            payload,
            work,
            installed: None,
        })
    }

    fn located(&self) -> Result<Located, Failure> {
        self.payload.clone().ok_or_else(|| {
            Failure::new(
                "This installer is incomplete.",
                "Download it again from hypergate.app.",
                format!("{} carries no installer", self.setup.display()),
            )
        })
    }

    fn extract(&self, at: &Located, progress: &dyn Fn(f32)) -> Result<PathBuf, Failure> {
        std::fs::create_dir_all(&self.work)
            .map_err(|e| Failure::unexpected(&anyhow::Error::new(e).context("making a temporary folder")))?;
        let installer = self.work.join(&at.manifest.installer_name);
        let mut file = File::open(&self.setup).map_err(|e| Failure::unexpected(&e.into()))?;
        payload::extract(&mut file, at, &installer, progress).map_err(|e| Failure::unexpected(&e))?;
        Ok(installer)
    }

    /// `/S` from a script: no window, NSIS's own switches passed straight
    /// through, and NSIS's exit code returned. The site's one-line install
    /// and the uninstall-then-reinstall scripts people already have keep working.
    pub fn silent(&self, args: &[String]) -> anyhow::Result<i32> {
        let at = self
            .located()
            .map_err(|f| anyhow::anyhow!("{} {}", f.summary, f.detail))?;
        let installer = self
            .extract(&at, &|_| {})
            .map_err(|f| anyhow::anyhow!("{}", f.detail))?;
        let args = with_switches(args, upgrade_switches());
        crate::log::write(&format!("silent install: {} {}", installer.display(), args.join(" ")));
        let status = Command::new(&installer)
            .args(&args)
            .creation_flags(CREATE_NO_WINDOW)
            .status();
        self.cleanup_work();
        let status = status.context("starting the installer")?;
        crate::log::write(&format!("installer exited with {status}"));
        Ok(status.code().unwrap_or(1))
    }

    fn cleanup_work(&self) {
        let _ = std::fs::remove_dir_all(&self.work);
    }

    fn app(&self) -> anyhow::Result<PathBuf> {
        self.installed
            .clone()
            .or_else(installed_exe)
            .context("the installed hypergate.exe was not found")
    }
}

impl Installer for Windows {
    fn version(&self) -> String {
        self.payload
            .as_ref()
            .map(|p| p.manifest.version.clone())
            .unwrap_or_default()
    }

    fn install(&mut self, progress: Progress) -> Result<Outcome, Failure> {
        let at = self.located()?;
        progress(0.0, Step::Preparing);
        check_space(at.manifest.installed_bytes + at.len)?;
        let previous = installed_exe();
        let choices = previous.as_ref().map(|exe| current_choices(exe)).unwrap_or([true; 3]);
        crate::log::write(&format!("previous install: {previous:?}, keeping {choices:?}"));

        // Writing the installer out is the first few percent of the ring.
        let installer = self.extract(&at, &|f| progress(0.04 * f, Step::Preparing))?;
        let mut args = vec!["/S".to_string()];
        for (choice, on) in Choice::ALL.iter().zip(choices) {
            if !on {
                args.push(choice.skip_switch().into());
            }
        }
        crate::log::write(&format!("running {} {}", installer.display(), args.join(" ")));
        let mut child = Command::new(&installer)
            .args(&args)
            .stdin(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| Failure::unexpected(&anyhow::Error::new(e).context("starting the installer")))?;
        let handle = child.as_raw_handle() as HANDLE;
        // NSIS unpacks straight into the install folder, so what it writes is
        // close to the app's size, plus the uninstaller and its helper scripts.
        let expected = (at.manifest.installed_bytes + (2 << 20)).max(1) as f64;
        let mut finishing_from: Option<Instant> = None;
        let status: ExitStatus = loop {
            if let Some(status) = child.try_wait().map_err(|e| Failure::unexpected(&e.into()))? {
                break status;
            }
            let share = (written_bytes(handle) as f64 / expected).min(1.0) as f32;
            if share < 0.97 {
                progress(0.04 + 0.88 * share, Step::Copying);
            } else {
                // The launcher, PATH and the login item: creep toward the end.
                let since = finishing_from.get_or_insert_with(Instant::now);
                let extra = (since.elapsed().as_secs_f32() / 20.0).min(1.0);
                progress(0.92 + 0.07 * extra, Step::Finishing);
            }
            std::thread::sleep(Duration::from_millis(100));
        };
        crate::log::write(&format!("installer exited with {status}"));
        if !status.success() {
            return Err(Failure::new(
                "The installer stopped early.",
                "Try again, or restart your PC first.",
                format!("the NSIS installer exited with {status}"),
            ));
        }
        self.installed = installed_exe();
        crate::log::write(&format!("installed at {:?}", self.installed));
        if self.installed.is_none() {
            return Err(Failure::new(
                "Hypergate was not where the installer put it.",
                "Try again, or download the installer again from hypergate.app.",
                format!("no {APP_EXE} under HKCU\\{APP_KEY} InstallDir after a clean exit"),
            ));
        }
        progress(1.0, Step::Finishing);
        Ok(Outcome {
            updated: previous.is_some(),
            choices,
        })
    }

    fn set_choice(&self, choice: Choice, on: bool) -> anyhow::Result<()> {
        let exe = self.app()?;
        match choice {
            Choice::StartAtLogin => run_app(&exe, &["autostart", if on { "on" } else { "off" }]),
            Choice::DesktopIcon if on => run_app(&exe, &["shortcut", "install", "--desktop"]),
            Choice::DesktopIcon => {
                let link = desktop()?.join(LINK_NAME);
                match std::fs::remove_file(&link) {
                    Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                        Err(anyhow::Error::new(e).context(format!("removing {}", link.display())))
                    }
                    _ => Ok(()),
                }
            }
            Choice::Path => set_on_path(exe.parent().context("the app has a folder")?, on),
        }
    }

    fn open(&self) -> anyhow::Result<()> {
        let exe = self.app()?;
        // The same as the wizard's "Open Hypergate now": the app, detached, with
        // no console to flash (it closes a console made only for it).
        Command::new(&exe)
            .arg("app")
            .current_dir(exe.parent().unwrap_or(Path::new(".")))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW)
            .spawn()
            .with_context(|| format!("starting {}", exe.display()))?;
        Ok(())
    }

    fn cleanup(&self) {
        self.cleanup_work();
    }
}

/// Runs the installed `hypergate.exe` with `args` and waits for it.
fn run_app(exe: &Path, args: &[&str]) -> anyhow::Result<()> {
    let out = Command::new(exe)
        .args(args)
        .stdin(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .with_context(|| format!("running {} {}", exe.display(), args.join(" ")))?;
    crate::log::write(&format!(
        "{} {}: {}{}",
        APP_EXE,
        args.join(" "),
        String::from_utf8_lossy(&out.stdout).trim(),
        String::from_utf8_lossy(&out.stderr).trim()
    ));
    if !out.status.success() {
        bail!("{APP_EXE} {} exited with {}", args.join(" "), out.status);
    }
    Ok(())
}

/// What an existing install has turned on, so an update keeps it: the login
/// item, the desktop icon, and the folder on PATH.
fn current_choices(exe: &Path) -> Choices {
    let dir = exe.parent().unwrap_or(Path::new(""));
    let login = read_value(RUN_KEY, RUN_VALUE).is_some();
    let icon = desktop().map(|d| d.join(LINK_NAME).is_file()).unwrap_or(true);
    let path = read_value("Environment", "Path").is_some_and(|p| path_has(&p, dir));
    [login, icon, path]
}

/// `args` plus any `switches` it lacks, kept ahead of `/D=`, which NSIS reads
/// only as the very last argument.
fn with_switches(args: &[String], switches: Vec<String>) -> Vec<String> {
    let mut args = args.to_vec();
    let at = args
        .iter()
        .position(|a| a.to_ascii_uppercase().starts_with("/D="))
        .unwrap_or(args.len());
    let missing: Vec<String> = switches
        .into_iter()
        .filter(|s| !args.iter().any(|a| a.eq_ignore_ascii_case(s)))
        .collect();
    args.splice(at..at, missing);
    args
}

/// The NSIS switches that keep an existing install's choices, for `/S`.
fn upgrade_switches() -> Vec<String> {
    let Some(exe) = installed_exe() else { return Vec::new() };
    Choice::ALL
        .iter()
        .zip(current_choices(&exe))
        .filter(|(_, on)| !on)
        .map(|(c, _)| c.skip_switch().to_string())
        .collect()
}

fn check_space(needed: u64) -> Result<(), Failure> {
    let root = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    let wide = wide(root.as_os_str());
    let mut free = 0u64;
    let ok = unsafe { GetDiskFreeSpaceExW(wide.as_ptr(), &mut free, std::ptr::null_mut(), std::ptr::null_mut()) };
    // Room for the installer, the unpacked app, and a little to spare.
    let needed = needed + (64 << 20);
    if ok != 0 && free < needed {
        let drive = root
            .components()
            .next()
            .map(|c| c.as_os_str().to_string_lossy().into_owned())
            .unwrap_or_else(|| "this drive".into());
        let short_mb = (needed - free).div_ceil(1 << 20).div_ceil(50) * 50;
        return Err(Failure::new(
            format!("Not enough space on {drive}."),
            format!("Free up {short_mb} MB and try again."),
            format!("{free} bytes free, {needed} needed"),
        ));
    }
    Ok(())
}

fn written_bytes(process: HANDLE) -> u64 {
    let mut counters: IO_COUNTERS = unsafe { std::mem::zeroed() };
    if unsafe { GetProcessIoCounters(process, &mut counters) } != 0 {
        counters.WriteTransferCount
    } else {
        0
    }
}

/// The installed hypergate.exe, from where the NSIS script records it.
fn installed_exe() -> Option<PathBuf> {
    let dir = read_value(APP_KEY, "InstallDir")?;
    let exe = PathBuf::from(dir.trim_matches('"')).join(APP_EXE);
    exe.is_file().then_some(exe)
}

fn desktop() -> anyhow::Result<PathBuf> {
    unsafe {
        let mut raw: *mut u16 = std::ptr::null_mut();
        let hr = SHGetKnownFolderPath(
            &FOLDERID_Desktop,
            KF_FLAG_DEFAULT as u32,
            std::ptr::null_mut(),
            &mut raw,
        );
        if hr < 0 || raw.is_null() {
            bail!("could not find the desktop folder (0x{hr:08x})");
        }
        let len = (0..).take_while(|&i| *raw.add(i) != 0).count();
        let path = PathBuf::from(OsString::from_wide(std::slice::from_raw_parts(raw, len)));
        CoTaskMemFree(raw.cast());
        Ok(path)
    }
}

/// Whether a PATH value names `dir`, compared the way path.ps1 does:
/// case-insensitive, trailing backslashes ignored.
fn path_has(path: &str, dir: &Path) -> bool {
    let target = normalise(&dir.to_string_lossy());
    path.split(';').any(|p| !p.trim().is_empty() && normalise(p) == target)
}

fn normalise(p: &str) -> String {
    p.trim().trim_end_matches('\\').to_lowercase()
}

/// Adds or removes `dir` on the user PATH, the way the installer's path.ps1
/// does: the raw HKCU value (never expanded, so %USERPROFILE% and friends stay
/// variables), its type kept, and a WM_SETTINGCHANGE so new terminals see it.
fn set_on_path(dir: &Path, on: bool) -> anyhow::Result<()> {
    let (current, kind) = read_raw("Environment", "Path").unwrap_or((String::new(), REG_EXPAND_SZ));
    let target = dir.to_string_lossy().trim().trim_end_matches('\\').to_string();
    let mut parts: Vec<String> = current
        .split(';')
        .filter(|p| !p.trim().is_empty() && normalise(p) != normalise(&target))
        .map(str::to_string)
        .collect();
    if on {
        parts.push(target);
    }
    let updated = parts.join(";");
    if updated == current {
        return Ok(());
    }
    let mut data: Vec<u16> = updated.encode_utf16().collect();
    data.push(0);
    unsafe {
        let mut key: HKEY = std::ptr::null_mut();
        let sub = wide(OsStr::new("Environment"));
        if RegOpenKeyExW(HKEY_CURRENT_USER, sub.as_ptr(), 0, KEY_SET_VALUE, &mut key) != 0 {
            bail!("could not open HKCU\\Environment");
        }
        let name = wide(OsStr::new("Path"));
        let r = RegSetValueExW(
            key,
            name.as_ptr(),
            0,
            kind,
            data.as_ptr().cast(),
            (data.len() * 2) as u32,
        );
        RegCloseKey(key);
        if r != 0 {
            bail!("could not write the user PATH (error {r})");
        }
        let env = wide(OsStr::new("Environment"));
        let mut result = 0usize;
        SendMessageTimeoutW(
            HWND_BROADCAST as HWND,
            WM_SETTINGCHANGE,
            0,
            env.as_ptr() as isize,
            SMTO_ABORTIFHUNG,
            5000,
            &mut result,
        );
    }
    Ok(())
}

/// A string value under HKCU, expanded the way the registry stores it.
fn read_value(sub: &str, value: &str) -> Option<String> {
    read_raw(sub, value).map(|(s, _)| s)
}

/// A string value under HKCU exactly as stored (no variable expansion), and its type.
fn read_raw(sub: &str, value: &str) -> Option<(String, REG_VALUE_TYPE)> {
    let sub = wide(OsStr::new(sub));
    let name = wide(OsStr::new(value));
    unsafe {
        let mut key: HKEY = std::ptr::null_mut();
        if RegOpenKeyExW(HKEY_CURRENT_USER, sub.as_ptr(), 0, KEY_READ, &mut key) != 0 {
            return None;
        }
        let flags = RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ | RRF_NOEXPAND;
        let mut kind: REG_VALUE_TYPE = 0;
        let mut bytes = 0u32;
        let mut out = None;
        if RegGetValueW(
            key,
            std::ptr::null(),
            name.as_ptr(),
            flags,
            &mut kind,
            std::ptr::null_mut(),
            &mut bytes,
        ) == 0
        {
            let mut buf = vec![0u16; (bytes as usize).div_ceil(2) + 1];
            let mut size = (buf.len() * 2) as u32;
            if RegGetValueW(
                key,
                std::ptr::null(),
                name.as_ptr(),
                flags,
                &mut kind,
                buf.as_mut_ptr().cast(),
                &mut size,
            ) == 0
            {
                let len = (size as usize / 2).saturating_sub(1);
                out = Some((
                    String::from_utf16_lossy(&buf[..len]),
                    if kind == REG_EXPAND_SZ { REG_EXPAND_SZ } else { REG_SZ },
                ));
            }
        } else if RegGetValueW(
            key,
            std::ptr::null(),
            name.as_ptr(),
            RRF_RT_ANY,
            &mut kind,
            std::ptr::null_mut(),
            &mut bytes,
        ) == 0
        {
            // Present but not a string (a login item someone wrote oddly): it exists.
            out = Some((String::new(), kind));
        }
        RegCloseKey(key);
        out
    }
}

fn wide(s: &OsStr) -> Vec<u16> {
    s.encode_wide().chain(Some(0)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn path_matching_ignores_case_and_trailing_slashes() {
        let dir = Path::new(r"C:\Users\a\AppData\Local\Programs\Hypergate");
        assert!(path_has(
            r"C:\Windows;c:\users\A\AppData\Local\Programs\Hypergate\;D:\x",
            dir
        ));
        assert!(!path_has(
            r"C:\Windows;C:\Users\a\AppData\Local\Programs\Hypergate2",
            dir
        ));
        assert!(!path_has("", dir));
    }

    #[test]
    fn upgrade_switches_go_before_the_install_folder() {
        let s = |v: &[&str]| v.iter().map(|a| a.to_string()).collect::<Vec<_>>();
        let switches = s(&["/NODESKTOP", "/NOPATH"]);
        assert_eq!(
            with_switches(&s(&["/S", r"/D=C:\x y"]), switches.clone()),
            s(&["/S", "/NODESKTOP", "/NOPATH", r"/D=C:\x y"])
        );
        assert_eq!(
            with_switches(&s(&["/S"]), switches.clone()),
            s(&["/S", "/NODESKTOP", "/NOPATH"])
        );
        // Already asked for (in any case): not repeated.
        assert_eq!(
            with_switches(&s(&["/S", "/nodesktop"]), switches),
            s(&["/S", "/nodesktop", "/NOPATH"])
        );
    }
}
