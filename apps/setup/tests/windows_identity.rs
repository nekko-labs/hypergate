//! The setup file names itself ("Hypergate Setup") and carries its version as
//! a FileVersion string, which some readers (.NET's FileVersionInfo,
//! PowerShell's Get-Item) need before they read any other string. Its
//! manifest keeps it from being elevated for having "setup" in its name.
#![cfg(windows)]

fn utf16(s: &str) -> Vec<u8> {
    s.encode_utf16().flat_map(u16::to_le_bytes).collect()
}

fn contains(hay: &[u8], needle: &[u8]) -> bool {
    hay.windows(needle.len()).any(|w| w == needle)
}

#[test]
fn the_exe_names_itself_hypergate_setup_and_runs_as_invoker() {
    let exe = std::fs::read(env!("CARGO_BIN_EXE_hypergate-setup")).expect("reading hypergate-setup.exe");
    assert!(contains(&exe, &utf16("Hypergate Setup")), "FileDescription is missing");
    assert!(
        contains(&exe, &utf16("FileVersion")),
        "the FileVersion string is missing"
    );
    assert!(
        contains(&exe, &utf16(env!("CARGO_PKG_VERSION"))),
        "the version is not the crate's"
    );
    assert!(
        contains(&exe, br#"level="asInvoker""#),
        "the asInvoker manifest is missing"
    );
}
