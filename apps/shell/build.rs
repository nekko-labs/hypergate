//! Windows resources for `hypergate.exe`: the app icon and a version block.
//!
//! Explorer, the taskbar pin, Task Manager, Alt-Tab and Settings > Installed
//! apps (the installer's `DisplayIcon`) all read the icon from the binary
//! itself. Without one they show the generic program glyph, however good the
//! icon the running window sets on itself is.

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed=windows/hypergate.rc");
    println!("cargo:rerun-if-changed=assets/hypergate.ico");
    #[cfg(windows)]
    {
        let version = std::env::var("CARGO_PKG_VERSION").unwrap_or_default();
        let mut parts: Vec<u32> = version
            .split(['.', '-', '+'])
            .filter_map(|part| part.parse().ok())
            .take(3)
            .collect();
        parts.resize(4, 0);
        let numeric = format!(
            "HYPERGATE_VERSION={}",
            parts.iter().map(u32::to_string).collect::<Vec<_>>().join(",")
        );
        let text = format!("HYPERGATE_VERSION_STR=\"{version}\"");
        // Required, not optional: a Windows build that silently lost its icon is
        // exactly the bug this file exists to prevent.
        embed_resource::compile("windows/hypergate.rc", [numeric.as_str(), text.as_str()])
            .manifest_required()
            .expect("embedding the Hypergate icon and version resource");
    }
}
