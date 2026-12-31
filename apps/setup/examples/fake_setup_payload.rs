//! A stand-in for the NSIS installer, for trying the card without installing
//! anything: writes and deletes 120 MB of scratch data over about five
//! seconds, then exits 0 (or 2 with HYPERGATE_FAKE_FAIL set). It ignores the
//! switches the card passes (/S, /NODESKTOP and friends), and logs them to
//! %TEMP%\hypergate-fake-setup-args.txt so a test can check them.
//!
//! ```text
//! cargo build --release --example fake_setup_payload
//! hypergate-setup pack --installer target/release/examples/fake_setup_payload.exe --version 1.40.0 --installed-bytes 120000000 --out fake-setup.exe
//! hypergate-setup film frames --from fake-setup.exe
//! ```

use std::io::Write;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let _ = std::fs::write(
        std::env::temp_dir().join("hypergate-fake-setup-args.txt"),
        args.join(" "),
    );
    let path = std::env::temp_dir().join(format!("hypergate-fake-install-{}.bin", std::process::id()));
    let chunk = vec![0u8; 1_500_000];
    if let Ok(mut f) = std::fs::File::create(&path) {
        for i in 0..80 {
            let _ = f.write_all(&chunk);
            let _ = f.flush();
            if std::env::var_os("HYPERGATE_FAKE_FAIL").is_some() && i == 40 {
                drop(f);
                let _ = std::fs::remove_file(&path);
                std::process::exit(2);
            }
            std::thread::sleep(std::time::Duration::from_millis(55));
        }
    }
    let _ = std::fs::remove_file(&path);
    // The launcher, PATH and the login item, after the files.
    std::thread::sleep(std::time::Duration::from_millis(1200));
}
