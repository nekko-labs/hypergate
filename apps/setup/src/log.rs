//! A plain-text log beside the system's temporary files, opened by the
//! "Open log" link on the failure card.

use std::io::Write;
use std::path::PathBuf;

pub fn path() -> PathBuf {
    std::env::temp_dir().join("hypergate-setup.log")
}

pub fn write(line: &str) {
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path()) {
        let secs = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let _ = writeln!(f, "[{secs}] {line}");
    }
}
