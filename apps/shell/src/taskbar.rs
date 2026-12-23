//! Who Hypergate is to the Windows taskbar.
//!
//! Without an Application User Model ID, Explorer makes one up from the path of
//! the exe and draws the button from whatever it cached for that path. An update
//! or a rebuild replaces the exe underneath it, and a read that lands in between
//! is cached as a blank button or the generic image tile until Explorer
//! restarts. Naming the app, on the window and on every launcher, ties the
//! button to a launcher and an icon that can be read again.

use std::ffi::OsStr;
use std::os::windows::ffi::OsStrExt;
use std::path::{Path, PathBuf};

use windows::Win32::Foundation::{HWND, PROPERTYKEY};
use windows::Win32::Storage::EnhancedStorage::{
    PKEY_AppUserModel_ID, PKEY_AppUserModel_RelaunchCommand, PKEY_AppUserModel_RelaunchDisplayNameResource,
    PKEY_AppUserModel_RelaunchIconResource,
};
use windows::Win32::System::Com::StructuredStorage::PROPVARIANT;
use windows::Win32::System::Com::{CLSCTX_INPROC_SERVER, CoCreateInstance, IPersistFile, STGM_READWRITE};
use windows::Win32::UI::Shell::PropertiesSystem::{IPropertyStore, SHGetPropertyStoreForWindow};
use windows::Win32::UI::Shell::{IShellLinkW, ShellLink};
use windows::core::{Interface, PCWSTR};

/// Never change this: pins and launchers people already have carry it.
pub const APP_ID: &str = "app.hypergate.Hypergate";

fn set(store: &IPropertyStore, key: &PROPERTYKEY, value: &str) -> windows::core::Result<()> {
    unsafe { store.SetValue(key, &PROPVARIANT::from(value)) }
}

/// Give a window its identity: what groups it, and what a pin made from it runs
/// and shows. The id goes last, because setting it is what makes Explorer look.
pub fn identify_window(hwnd: isize, exe: &Path) -> Result<(), String> {
    let exe = exe.to_string_lossy();
    let store: IPropertyStore =
        unsafe { SHGetPropertyStoreForWindow(HWND(hwnd as *mut _)) }.map_err(|e| format!("window properties: {e}"))?;
    set(&store, &PKEY_AppUserModel_RelaunchCommand, &format!("\"{exe}\" app"))
        .and_then(|_| set(&store, &PKEY_AppUserModel_RelaunchDisplayNameResource, "Hypergate"))
        .and_then(|_| set(&store, &PKEY_AppUserModel_RelaunchIconResource, &format!("{exe},0")))
        .and_then(|_| set(&store, &PKEY_AppUserModel_ID, APP_ID))
        .map_err(|e| format!("window identity: {e}"))
}

/// Give a launcher the same identity, before it is saved.
pub fn identify_link(link: &IShellLinkW) -> windows::core::Result<()> {
    let store: IPropertyStore = link.cast()?;
    set(&store, &PKEY_AppUserModel_ID, APP_ID)?;
    unsafe { store.Commit() }
}

fn wide(path: &Path) -> Vec<u16> {
    OsStr::new(path).encode_wide().chain(std::iter::once(0)).collect()
}

/// Launchers from before the id existed, a taskbar pin above all, would sit
/// beside the running window as a second button. Give each one in `dir` that
/// runs `exe` the id, and leave every other shortcut alone. Returns the ones it
/// changed. COM must be initialised.
pub fn adopt_links(dir: &Path, exe: &Path) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    entries
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("lnk")))
        .filter(|path| adopt_link(path, exe).unwrap_or(false))
        .collect()
}

fn adopt_link(path: &Path, exe: &Path) -> windows::core::Result<bool> {
    unsafe {
        let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
        let file: IPersistFile = link.cast()?;
        let name = wide(path);
        file.Load(PCWSTR(name.as_ptr()), STGM_READWRITE)?;
        let mut target = [0u16; 1024];
        link.GetPath(&mut target, std::ptr::null_mut(), 0)?;
        let len = target.iter().position(|&c| c == 0).unwrap_or(target.len());
        if !String::from_utf16_lossy(&target[..len]).eq_ignore_ascii_case(&exe.to_string_lossy()) {
            return Ok(false);
        }
        if link_id(&link).as_deref() == Some(APP_ID) {
            return Ok(false);
        }
        identify_link(&link)?;
        file.Save(PCWSTR(name.as_ptr()), true)?;
        Ok(true)
    }
}

fn link_id(link: &IShellLinkW) -> Option<String> {
    let store: IPropertyStore = link.cast().ok()?;
    let id = unsafe { store.GetValue(&PKEY_AppUserModel_ID) }.ok()?.to_string();
    (!id.is_empty()).then_some(id)
}

/// Where Explorer keeps the user's taskbar pins.
pub fn pins_dir() -> Option<PathBuf> {
    Some(dirs::config_dir()?.join(r"Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx, CoUninitialize};

    fn save_link(path: &Path, target: &Path) {
        unsafe {
            let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).unwrap();
            let target = wide(target);
            link.SetPath(PCWSTR(target.as_ptr())).unwrap();
            let name = wide(path);
            link.cast::<IPersistFile>()
                .unwrap()
                .Save(PCWSTR(name.as_ptr()), true)
                .unwrap();
        }
    }

    fn read_id(path: &Path) -> Option<String> {
        unsafe {
            let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).unwrap();
            let name = wide(path);
            link.cast::<IPersistFile>()
                .unwrap()
                .Load(PCWSTR(name.as_ptr()), windows::Win32::System::Com::STGM_READ)
                .unwrap();
            link_id(&link)
        }
    }

    #[test]
    fn a_window_carries_the_id_and_the_exe_icon() {
        use windows::Win32::UI::WindowsAndMessaging::{CreateWindowExW, DestroyWindow, WINDOW_EX_STYLE, WS_OVERLAPPED};
        unsafe {
            CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok().unwrap();
            // Never shown: no WS_VISIBLE.
            let hwnd = CreateWindowExW(
                WINDOW_EX_STYLE(0),
                windows::core::w!("STATIC"),
                windows::core::w!("Hypergate"),
                WS_OVERLAPPED,
                0,
                0,
                10,
                10,
                None,
                None,
                None,
                None,
            )
            .unwrap();
            identify_window(hwnd.0 as isize, Path::new(r"C:\Some Folder\hypergate.exe")).unwrap();
            let store: IPropertyStore = SHGetPropertyStoreForWindow(hwnd).unwrap();
            let read = |key| store.GetValue(key).unwrap().to_string();
            assert_eq!(read(&PKEY_AppUserModel_ID), APP_ID);
            assert_eq!(
                read(&PKEY_AppUserModel_RelaunchIconResource),
                r"C:\Some Folder\hypergate.exe,0"
            );
            assert_eq!(
                read(&PKEY_AppUserModel_RelaunchCommand),
                r#""C:\Some Folder\hypergate.exe" app"#
            );
            drop(store);
            DestroyWindow(hwnd).unwrap();
            CoUninitialize();
        }
    }

    /// In a scratch folder, never the real pins.
    #[test]
    fn adopts_our_old_pins_once_and_nobody_elses() {
        let dir = std::env::temp_dir().join(format!("hypergate-pins-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let exe = std::env::current_exe().unwrap();
        let (ours, other) = (dir.join("Hypergate.lnk"), dir.join("Other.lnk"));
        unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok().unwrap() };
        save_link(&ours, &exe);
        save_link(&other, &PathBuf::from(r"C:\Windows\notepad.exe"));
        assert_eq!(read_id(&ours), None);

        assert_eq!(adopt_links(&dir, &exe), vec![ours.clone()]);
        assert_eq!(read_id(&ours).as_deref(), Some(APP_ID));
        assert_eq!(read_id(&other), None);
        assert!(adopt_links(&dir, &exe).is_empty(), "a second start writes nothing");

        unsafe { CoUninitialize() };
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
