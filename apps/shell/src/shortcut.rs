//! Desktop launchers: a Start Menu entry, an optional desktop icon, or the
//! platform equivalent, so turning Hypergate on is a click and not a command.
//!
//! This is deliberately *not* an installer. An installer's job is to put files
//! on a machine that has nothing; these entries point at a binary that is
//! already installed and on `PATH`, which is what `npm install -g hypergated`
//! leaves behind. A real MSI/`.dmg`/`.deb` would call the same code to create
//! the same launcher, so the two are complementary rather than alternatives.
//!
//! Everything here is per-user. No elevation, no shared registry keys, nothing
//! another account can see, matching the per-user logon agent the tray already
//! is.

use std::path::PathBuf;

/// A launcher we manage: what to call it, and where it lives.
pub struct Entry {
    pub label: &'static str,
    pub path: PathBuf,
}

impl Entry {
    pub fn exists(&self) -> bool {
        self.path.exists() || self.path.symlink_metadata().is_ok()
    }
}

/// The binary a launcher should run. `current_exe` rather than a `PATH` lookup:
/// a launcher must keep pointing at the build that created it, even if another
/// copy later shows up earlier on `PATH`.
fn target_exe() -> Result<PathBuf, String> {
    std::env::current_exe().map_err(|e| format!("could not resolve this executable: {e}"))
}

pub fn install(desktop: bool) -> Result<Vec<PathBuf>, String> {
    platform::install(desktop)
}

/// A stamp recording that the launchers have been created once already.
///
/// Existence of the launcher itself is the wrong test: someone who ran
/// `shortcut uninstall`, or dragged the icon to the bin, has expressed a
/// preference, and `hypergate start` putting it back every time would be a bug.
fn first_run_stamp() -> PathBuf {
    crate::paths::data_dir().join("launcher.stamp")
}

/// Create the launchers the first time only, and report what was created.
/// Returns an empty list, not an error, when it has run before.
pub fn install_once(desktop: bool) -> Result<Vec<PathBuf>, String> {
    let stamp = first_run_stamp();
    if stamp.exists() {
        return Ok(Vec::new());
    }
    // Written before the attempt, deliberately: a platform where this cannot
    // work (no COM, a read-only home) must not retry on every single start.
    let _ = std::fs::create_dir_all(crate::paths::data_dir());
    let _ = std::fs::write(&stamp, "created by `hypergate start`\n");
    install(desktop)
}

/// Put `bytes` at `path`, unless it already holds exactly them. The new copy is
/// written beside it and renamed over it, so Explorer or an icon theme reading
/// the file mid-install sees the old icon or the new one, never half of one.
/// (Explorer that read a truncated `.ico` cached the generic image-file icon in
/// its place.) Returns whether anything was written.
#[cfg(any(windows, all(unix, not(target_os = "macos")), test))]
fn write_if_changed(path: &std::path::Path, bytes: &[u8]) -> std::io::Result<bool> {
    if std::fs::read(path).is_ok_and(|current| current == bytes) {
        return Ok(false);
    }
    let mut tmp = path.as_os_str().to_owned();
    tmp.push(format!(".{}.tmp", std::process::id()));
    let tmp = PathBuf::from(tmp);
    std::fs::write(&tmp, bytes)?;
    std::fs::rename(&tmp, path).inspect_err(|_| {
        let _ = std::fs::remove_file(&tmp);
    })?;
    Ok(true)
}

pub fn uninstall() -> Result<Vec<PathBuf>, String> {
    let mut removed = Vec::new();
    for entry in platform::entries(true)? {
        if entry.exists() {
            platform::remove(&entry)?;
            removed.push(entry.path);
        }
    }
    Ok(removed)
}

/// Give launchers made by older versions the app id the window now has.
#[cfg(windows)]
pub fn adopt_existing() {
    platform::adopt_existing();
}

pub fn status() -> Result<Vec<Entry>, String> {
    platform::entries(true)
}

#[cfg(target_os = "macos")]
pub fn path_notice() -> Option<String> {
    let local = dirs::home_dir()?.join(".local").join("bin");
    if PathBuf::from("/usr/local/bin/hypergate").symlink_metadata().is_ok() {
        return None;
    }
    let path = std::env::var_os("PATH").unwrap_or_default();
    if !std::env::split_paths(&path).any(|item| item == local) {
        Some(format!(
            "{} is not on PATH; add `export PATH=\"$HOME/.local/bin:$PATH\"` to your shell profile.",
            local.display()
        ))
    } else {
        None
    }
}

#[cfg(not(target_os = "macos"))]
pub fn path_notice() -> Option<String> {
    None
}

// ── Windows: .lnk shortcuts in the Start Menu and on the desktop ─────────────
#[cfg(target_os = "windows")]
mod platform {
    use super::*;
    use std::ffi::{OsStr, c_void};
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;

    use windows::Win32::System::Com::{
        CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx, CoTaskMemFree,
        CoUninitialize, IPersistFile,
    };
    use windows::Win32::UI::Shell::{
        FOLDERID_Desktop, FOLDERID_Programs, IShellLinkW, KF_FLAG_CREATE, SHCNE_ASSOCCHANGED, SHCNE_DELETE, SHCNE_ID,
        SHCNE_UPDATEITEM, SHCNF_FLUSHNOWAIT, SHCNF_IDLIST, SHCNF_PATHW, SHChangeNotify, SHGetKnownFolderPath,
        ShellLink,
    };
    use windows::core::{GUID, Interface, PCWSTR};

    const LINK_NAME: &str = "Hypergate.lnk";
    const DESCRIPTION: &str = "Local-first runtime and gateway for MCP servers";

    fn wide(s: &str) -> Vec<u16> {
        OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
    }

    /// Resolve a known folder by id rather than composing `%APPDATA%\…` by hand.
    /// On a machine with OneDrive folder redirection (the default on a lot of
    /// Windows 11 installs) the real Desktop is not under the user profile, and
    /// a hand-built path would drop the icon somewhere the user never looks.
    fn known_folder(id: *const GUID) -> Result<PathBuf, String> {
        unsafe {
            let raw = SHGetKnownFolderPath(id, KF_FLAG_CREATE, None)
                .map_err(|e| format!("could not resolve a known folder: {e}"))?;
            let path = raw
                .to_string()
                .map_err(|e| format!("known folder path was not valid UTF-16: {e}"))?;
            CoTaskMemFree(Some(raw.0 as *const c_void));
            Ok(PathBuf::from(path))
        }
    }

    /// COM, initialised for as long as the guard lives. `Drop` rather than a
    /// bare call so an early `?` return can't leave the apartment initialised.
    struct Com;
    impl Com {
        fn init() -> Result<Self, String> {
            unsafe {
                CoInitializeEx(None, COINIT_APARTMENTTHREADED)
                    .ok()
                    .map_err(|e| format!("could not initialise COM: {e}"))?;
            }
            Ok(Com)
        }
    }
    impl Drop for Com {
        fn drop(&mut self) {
            unsafe { CoUninitialize() };
        }
    }

    pub fn entries(_include_optional: bool) -> Result<Vec<Entry>, String> {
        Ok(vec![
            Entry {
                label: "Start Menu",
                path: known_folder(&FOLDERID_Programs)?.join(LINK_NAME),
            },
            Entry {
                label: "Desktop",
                path: known_folder(&FOLDERID_Desktop)?.join(LINK_NAME),
            },
        ])
    }

    /// Keep `~/.hypergate/hypergate.ico` current for launchers made by older
    /// versions, which point at it rather than at the binary. New launchers use
    /// the icon resource embedded in `hypergate.exe` (build.rs), so this is best
    /// effort: a locked or read-only file must not fail the install.
    fn refresh_legacy_icon() {
        let dir = crate::paths::data_dir();
        let path = dir.join("hypergate.ico");
        if let Err(e) = std::fs::create_dir_all(&dir).and_then(|_| write_if_changed(&path, &crate::icon::ico_bytes())) {
            eprintln!("[hypergate] could not refresh {}: {e}", path.display());
        }
    }

    /// Tell Explorer a launcher changed, so it drops whatever icon it cached for
    /// it. Without this a desktop or Start Menu entry can keep showing a stale
    /// (or generic) icon until the icon cache happens to be rebuilt.
    fn notify_shell(event: SHCNE_ID, path: &Path) {
        let path_w = wide(&path.to_string_lossy());
        unsafe {
            SHChangeNotify(
                event,
                SHCNF_PATHW | SHCNF_FLUSHNOWAIT,
                Some(path_w.as_ptr().cast()),
                None,
            )
        };
    }

    /// The broad version: file associations and icons changed, so the shell
    /// re-reads them everywhere, including a taskbar pin's cached icon.
    fn notify_icons_changed() {
        unsafe { SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST | SHCNF_FLUSHNOWAIT, None, None) };
    }

    /// `exe,0`: the launcher shows the icon resource compiled into the binary
    /// it runs, so the two can never disagree and there is no separate file to
    /// go missing or be read half-written.
    fn create_link(target: &Entry, exe: &Path) -> Result<(), String> {
        if let Some(dir) = target.path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| format!("could not create {}: {e}", dir.display()))?;
        }
        unsafe {
            let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)
                .map_err(|e| format!("could not create a shell link: {e}"))?;

            let exe_w = wide(&exe.to_string_lossy());
            // `app`, not `tray`: clicking a launcher means "show me the app",
            // so the manager window opens. The login item stays on `tray`.
            let args_w = wide("app");
            let desc_w = wide(DESCRIPTION);
            // Working directory: the user's home, not wherever this ran from.
            // A launcher must not pin a directory that may later be deleted.
            let cwd = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
            let cwd_w = wide(&cwd.to_string_lossy());

            link.SetPath(PCWSTR(exe_w.as_ptr()))
                .map_err(|e| format!("SetPath: {e}"))?;
            link.SetArguments(PCWSTR(args_w.as_ptr()))
                .map_err(|e| format!("SetArguments: {e}"))?;
            link.SetDescription(PCWSTR(desc_w.as_ptr()))
                .map_err(|e| format!("SetDescription: {e}"))?;
            link.SetIconLocation(PCWSTR(exe_w.as_ptr()), 0)
                .map_err(|e| format!("SetIconLocation: {e}"))?;
            link.SetWorkingDirectory(PCWSTR(cwd_w.as_ptr()))
                .map_err(|e| format!("SetWorkingDirectory: {e}"))?;
            // The window carries the same id, so the two share one taskbar button.
            crate::taskbar::identify_link(&link).map_err(|e| format!("could not set the app id: {e}"))?;

            let persist: IPersistFile = link.cast().map_err(|e| format!("IPersistFile: {e}"))?;
            let path_w = wide(&target.path.to_string_lossy());
            persist
                .Save(PCWSTR(path_w.as_ptr()), true)
                .map_err(|e| format!("could not save {}: {e}", target.path.display()))?;
        }
        Ok(())
    }

    pub fn install(desktop: bool) -> Result<Vec<PathBuf>, String> {
        let _com = Com::init()?;
        let exe = target_exe()?;
        refresh_legacy_icon();
        let all = entries(true)?;
        let wanted: Vec<&Entry> = all.iter().filter(|e| desktop || e.label != "Desktop").collect();
        let mut made = Vec::new();
        for entry in wanted {
            create_link(entry, &exe)?;
            notify_shell(SHCNE_UPDATEITEM, &entry.path);
            made.push(entry.path.clone());
        }
        notify_icons_changed();
        Ok(made)
    }

    /// Launchers and pins from before the app had an id, brought up to date.
    pub fn adopt_existing() {
        let (Ok(_com), Ok(exe)) = (Com::init(), target_exe()) else {
            return;
        };
        let dirs = [
            known_folder(&FOLDERID_Programs).ok(),
            known_folder(&FOLDERID_Desktop).ok(),
            crate::taskbar::pins_dir(),
        ];
        for link in dirs
            .iter()
            .flatten()
            .flat_map(|dir| crate::taskbar::adopt_links(dir, &exe))
        {
            notify_shell(SHCNE_UPDATEITEM, &link);
        }
    }

    pub fn remove(entry: &Entry) -> Result<(), String> {
        std::fs::remove_file(&entry.path).map_err(|e| format!("could not remove {}: {e}", entry.path.display()))?;
        notify_shell(SHCNE_DELETE, &entry.path);
        Ok(())
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use windows::Win32::System::Com::STGM_READ;

        /// A launcher written into a scratch folder (never the real Start Menu)
        /// reads back with the binary as its icon source, ordinal 0.
        #[test]
        fn link_takes_its_icon_from_the_exe() {
            let dir = std::env::temp_dir().join(format!("hypergate-shortcut-link-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            let entry = Entry {
                label: "Start Menu",
                path: dir.join(LINK_NAME),
            };
            let exe = std::env::current_exe().unwrap();

            let _com = Com::init().unwrap();
            create_link(&entry, &exe).unwrap();

            let (icon, index) = unsafe {
                let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).unwrap();
                let persist: IPersistFile = link.cast().unwrap();
                let path_w = wide(&entry.path.to_string_lossy());
                persist.Load(PCWSTR(path_w.as_ptr()), STGM_READ).unwrap();
                let mut buf = [0u16; 512];
                let mut index = -1;
                link.GetIconLocation(&mut buf, &mut index).unwrap();
                let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
                (String::from_utf16_lossy(&buf[..len]), index)
            };
            std::fs::remove_dir_all(&dir).unwrap();

            assert_eq!(icon, exe.to_string_lossy());
            assert_eq!(index, 0);
        }
    }
}

// ── macOS: a tiny .app bundle so Launchpad and Spotlight can find it ─────────
#[cfg(target_os = "macos")]
mod platform {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    const BUNDLE: &str = "Hypergate.app";

    fn bundle_path() -> PathBuf {
        // ~/Applications, not /Applications: per-user, so no admin prompt.
        dirs::home_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join("Applications")
            .join(BUNDLE)
    }

    pub fn entries(_include_optional: bool) -> Result<Vec<Entry>, String> {
        let mut entries = vec![Entry {
            label: "Applications",
            path: bundle_path(),
        }];
        for dir in path_dirs() {
            entries.push(Entry {
                label: "CLI",
                path: dir.join("hypergate"),
            });
            entries.push(Entry {
                label: "Daemon CLI",
                path: dir.join("hypergated"),
            });
        }
        Ok(entries)
    }

    pub fn install(_desktop: bool) -> Result<Vec<PathBuf>, String> {
        let original_exe = target_exe()?;
        let exe = original_exe.canonicalize().unwrap_or(original_exe);
        let bundle = bundle_path();
        let in_app_bundle = exe
            .ancestors()
            .any(|path| path.extension().and_then(|ext| ext.to_str()) == Some("app"));
        let mut made = Vec::new();
        if !in_app_bundle {
            let macos = bundle.join("Contents").join("MacOS");
            std::fs::create_dir_all(&macos).map_err(|e| format!("could not create {}: {e}", macos.display()))?;

            // LSUIElement: an agent with a menu bar item and no Dock icon, which is
            // what the tray already behaves like.
            let plist = format!(
                r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Hypergate</string>
  <key>CFBundleDisplayName</key><string>Hypergate</string>
  <key>CFBundleIdentifier</key><string>app.hypergate.tray</string>
  <key>CFBundleVersion</key><string>{version}</string>
  <key>CFBundleShortVersionString</key><string>{version}</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleExecutable</key><string>Hypergate</string>
  <key>LSUIElement</key><true/>
</dict>
</plist>
"#,
                version = env!("CARGO_PKG_VERSION")
            );
            std::fs::write(bundle.join("Contents").join("Info.plist"), plist)
                .map_err(|e| format!("could not write Info.plist: {e}"))?;

            // A stub rather than a copy of the binary: an upgrade in place then
            // needs no re-install, and the bundle can't go stale against it.
            // `app`, not `tray`: opening it from Launchpad means "show me the app".
            let stub = macos.join("Hypergate");
            std::fs::write(
                &stub,
                format!("#!/bin/sh\nexec {} app\n", shell_quote(&exe.to_string_lossy())),
            )
            .map_err(|e| format!("could not write the launcher stub: {e}"))?;
            std::fs::set_permissions(&stub, std::fs::Permissions::from_mode(0o755))
                .map_err(|e| format!("could not make the launcher executable: {e}"))?;

            made.push(bundle);
        }

        let cli_dir = writable_cli_dir();
        std::fs::create_dir_all(&cli_dir).map_err(|e| format!("could not create {}: {e}", cli_dir.display()))?;
        let cli = cli_dir.join("hypergate");
        let daemon = cli_dir.join("hypergated");
        let daemon_target = exe.with_file_name("hypergated");
        for (link, target) in [(&cli, &exe), (&daemon, &daemon_target)] {
            if link.exists() || link.symlink_metadata().is_ok() {
                if std::fs::read_link(link).ok().as_ref() != Some(target) {
                    eprintln!("[hypergate] skipped existing {} (it points elsewhere)", link.display());
                    continue;
                }
                made.push(link.clone());
                continue;
            }
            std::os::unix::fs::symlink(target, link).map_err(|e| format!("could not link {}: {e}", link.display()))?;
            made.push(link.clone());
        }

        Ok(made)
    }

    fn path_dirs() -> Vec<PathBuf> {
        let mut dirs = Vec::new();
        let system = PathBuf::from("/usr/local/bin");
        if system.exists() {
            dirs.push(system);
        }
        if let Some(home) = dirs::home_dir() {
            dirs.push(home.join(".local").join("bin"));
        }
        dirs
    }

    fn writable_cli_dir() -> PathBuf {
        let system = PathBuf::from("/usr/local/bin");
        if system.is_dir() {
            let probe = system.join(format!(".hypergate-write-test-{}", std::process::id()));
            if std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&probe)
                .is_ok()
            {
                let _ = std::fs::remove_file(probe);
                return system;
            }
        }
        dirs::home_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join(".local")
            .join("bin")
    }

    /// Single-quote for `/bin/sh`, so a path with a space or a quote in it
    /// cannot turn the stub into something else.
    fn shell_quote(s: &str) -> String {
        format!("'{}'", s.replace('\'', r"'\''"))
    }

    pub fn remove(entry: &Entry) -> Result<(), String> {
        if entry.label == "CLI" || entry.label == "Daemon CLI" {
            let original_exe = target_exe()?;
            let exe = original_exe.canonicalize().unwrap_or(original_exe);
            let expected = if entry.label == "CLI" {
                exe.clone()
            } else {
                exe.with_file_name("hypergated")
            };
            if std::fs::read_link(&entry.path).ok().as_ref() != Some(&expected) {
                return Ok(());
            }
            return std::fs::remove_file(&entry.path)
                .map_err(|e| format!("could not remove {}: {e}", entry.path.display()));
        }
        std::fs::remove_dir_all(&entry.path).map_err(|e| format!("could not remove {}: {e}", entry.path.display()))
    }
}

// ── Linux: an XDG desktop entry plus a themed icon ───────────────────────────
#[cfg(all(unix, not(target_os = "macos")))]
mod platform {
    use super::*;

    fn data_home() -> PathBuf {
        dirs::data_dir().unwrap_or_else(|| PathBuf::from("."))
    }
    fn desktop_entry() -> PathBuf {
        data_home().join("applications").join("hypergate.desktop")
    }
    fn icon_file() -> PathBuf {
        data_home()
            .join("icons")
            .join("hicolor")
            .join("scalable")
            .join("apps")
            .join("hypergate.svg")
    }

    pub fn entries(_include_optional: bool) -> Result<Vec<Entry>, String> {
        Ok(vec![
            Entry {
                label: "Applications",
                path: desktop_entry(),
            },
            Entry {
                label: "Icon",
                path: icon_file(),
            },
        ])
    }

    pub fn install(_desktop: bool) -> Result<Vec<PathBuf>, String> {
        let exe = target_exe()?;

        let icon = icon_file();
        if let Some(dir) = icon.parent() {
            std::fs::create_dir_all(dir).map_err(|e| format!("could not create {}: {e}", dir.display()))?;
        }
        write_if_changed(&icon, crate::icon::svg().as_bytes()).map_err(|e| format!("could not write the icon: {e}"))?;

        let entry = desktop_entry();
        if let Some(dir) = entry.parent() {
            std::fs::create_dir_all(dir).map_err(|e| format!("could not create {}: {e}", dir.display()))?;
        }
        // Exec fields are unquoted-with-escapes per the Desktop Entry spec, the
        // same escaping the autostart entry uses. `app`, not `tray`: launching
        // from an app grid means "show me the app".
        let exec = exe.display().to_string().replace('\\', "\\\\").replace(' ', "\\ ");
        let contents = format!(
            "[Desktop Entry]\n\
             Type=Application\n\
             Name=Hypergate\n\
             Comment=Local-first runtime and gateway for MCP servers\n\
             Exec={exec} app\n\
             Icon=hypergate\n\
             Terminal=false\n\
             Categories=Development;Utility;\n\
             Keywords=MCP;AI;agent;gateway;\n"
        );
        std::fs::write(&entry, contents).map_err(|e| format!("could not write the desktop entry: {e}"))?;

        Ok(vec![entry, icon])
    }

    pub fn remove(entry: &Entry) -> Result<(), String> {
        std::fs::remove_file(&entry.path).map_err(|e| format!("could not remove {}: {e}", entry.path.display()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn write_if_changed_replaces_whole_files_and_skips_identical_ones() {
        let dir = std::env::temp_dir().join(format!("hypergate-shortcut-write-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("hypergate.ico");

        assert!(write_if_changed(&path, b"first").unwrap());
        assert!(
            !write_if_changed(&path, b"first").unwrap(),
            "identical bytes are not rewritten"
        );
        assert!(write_if_changed(&path, b"second, longer").unwrap());
        assert_eq!(std::fs::read(&path).unwrap(), b"second, longer");
        let names: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect();
        assert_eq!(
            names,
            ["hypergate.ico"],
            "the temporary copy is renamed, not left behind"
        );

        std::fs::remove_dir_all(&dir).unwrap();
    }
}
