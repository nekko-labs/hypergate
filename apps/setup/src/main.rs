//! hypergate-setup: the Hypergate installer card (issue #164).
//!
//! ```text
//! hypergate-setup                      install the NSIS installer this .exe carries, on the card
//! hypergate-setup /S [/D=<dir>]        the same with no window, NSIS switches passed through
//! hypergate-setup --headless [--open]  no window, progress on stdout (CI)
//! hypergate-setup --from <setup.exe>   install from another setup file (testing)
//! hypergate-setup pack --installer <exe> --version <v> --installed-bytes <n> --out <file> [--stub <exe>]
//!                                      build hypergate-<v>-windows-<arch>-setup.exe from this binary
//!                                      and the NSIS installer
//! hypergate-setup inspect <setup.exe>  print what a setup file carries, as JSON
//! hypergate-setup snapshot <dir>       render every card state to PNG, at 2x
//! hypergate-setup motion <dir>         film a made-up install (bursty progress, the
//!                                      turning gate) to PNG frames, installing nothing
//! hypergate-setup film <dir> --from <setup.exe>
//!                                      install from a setup file with no window, saving
//!                                      every frame the card would draw (for a recording)
//! ```
//!
//! Ported from Nekko Agent's `crates/nekko-setup` (MIT, Copyright (c) 2026
//! Nekko Labs). Design: nekko-designs/installer-card-design.html.

#![cfg_attr(windows, windows_subsystem = "windows")]
// Off Windows only pack, inspect and snapshot run (so a release host can build
// and check a setup file); the install machinery is compiled but unused there.
#![cfg_attr(not(windows), allow(dead_code))]

mod backdrop;
mod card;
mod install;
mod log;
mod payload;
mod scene;
#[cfg(windows)]
mod ui;
#[cfg(windows)]
mod windows;

use std::path::{Path, PathBuf};
use std::process::ExitCode;

use install::{Msg, Sink};

/// Hypergate's license, shown by the card's "MIT license" link, followed by the
/// notices for the fonts the card bundles.
pub const LICENSE: &str = concat!(
    include_str!("../../../LICENSE"),
    "\n\n---------------------------------------------------------------\n",
    "This installer draws its text with Space Grotesk and Inter.\n\n",
    "Space Grotesk\n\n",
    include_str!("../assets/Space-Grotesk-OFL.txt"),
    "\n\n---------------------------------------------------------------\n",
    "Inter\n\n",
    include_str!("../assets/Inter-OFL.txt"),
);

struct Args {
    rest: Vec<String>,
}

impl Args {
    fn flag(&mut self, name: &str) -> bool {
        let before = self.rest.len();
        self.rest.retain(|a| a != name);
        before != self.rest.len()
    }

    fn value(&mut self, name: &str) -> Option<String> {
        let i = self.rest.iter().position(|a| a == name)?;
        let value = self.rest.get(i + 1).cloned();
        self.rest.drain(i..(i + 2).min(self.rest.len()));
        value
    }
}

fn fail(what: &str, err: anyhow::Error) -> ExitCode {
    log::write(&format!("{what}: {err:#}"));
    eprintln!("hypergate-setup {what}: {err:#}");
    ExitCode::FAILURE
}

fn main() -> ExitCode {
    let mut args = Args {
        rest: std::env::args().skip(1).collect(),
    };
    match args.rest.first().map(String::as_str) {
        Some("pack") => {
            args.rest.remove(0);
            return pack(&mut args)
                .map(|()| ExitCode::SUCCESS)
                .unwrap_or_else(|e| fail("pack", e));
        }
        Some("inspect") => {
            let path = PathBuf::from(args.rest.get(1).cloned().unwrap_or_default());
            return match std::fs::File::open(&path)
                .map_err(anyhow::Error::from)
                .and_then(|mut f| payload::locate(&mut f))
            {
                Ok(Some(at)) => {
                    println!(
                        "{}",
                        serde_json::json!({ "offset": at.offset, "len": at.len, "manifest": at.manifest })
                    );
                    ExitCode::SUCCESS
                }
                Ok(None) => fail("inspect", anyhow::anyhow!("{} carries no installer", path.display())),
                Err(err) => fail("inspect", err),
            };
        }
        Some("snapshot") => {
            let dir = PathBuf::from(args.rest.get(1).cloned().unwrap_or_else(|| ".".into()));
            return snapshot(&dir)
                .map(|()| ExitCode::SUCCESS)
                .unwrap_or_else(|e| fail("snapshot", e));
        }
        Some("motion") => {
            let dir = PathBuf::from(args.rest.get(1).cloned().unwrap_or_else(|| ".".into()));
            return motion(&dir)
                .map(|()| ExitCode::SUCCESS)
                .unwrap_or_else(|e| fail("motion", e));
        }
        #[cfg(windows)]
        Some("film") => {
            args.rest.remove(0);
            let dir = PathBuf::from(args.rest.first().cloned().unwrap_or_else(|| ".".into()));
            let from = args.value("--from").map(PathBuf::from);
            return film(&dir, from)
                .map(|()| ExitCode::SUCCESS)
                .unwrap_or_else(|e| fail("film", e));
        }
        _ => {}
    }
    run(args)
}

#[cfg(windows)]
fn run(mut args: Args) -> ExitCode {
    log::write(&format!("hypergate-setup {} starting", env!("CARGO_PKG_VERSION")));
    let setup = match args.value("--from") {
        Some(p) => PathBuf::from(p),
        None => match std::env::current_exe() {
            Ok(p) => p,
            Err(err) => return fail("start", err.into()),
        },
    };
    let installer = match windows::Windows::new(setup) {
        Ok(i) => i,
        Err(err) => return fail("start", err),
    };
    // Scripts, the site's one-line install, and anything else that ran the
    // wizard with /S keep their silent install, NSIS switches and all.
    if args.rest.iter().any(|a| a.eq_ignore_ascii_case("/S")) {
        return match installer.silent(&args.rest) {
            Ok(code) => ExitCode::from(u8::try_from(code).unwrap_or(1)),
            Err(err) => fail("silent install", err),
        };
    }
    let headless = args.flag("--headless");
    let open_after = args.flag("--open");
    if headless {
        return headless_run(Box::new(installer), open_after);
    }
    match ui::run(Box::new(installer), windows::texts()) {
        None => ExitCode::SUCCESS,
        // No window could be made: install anyway, and open the app as the button would.
        Some(installer) => headless_run(installer, true),
    }
}

#[cfg(not(windows))]
fn run(_args: Args) -> ExitCode {
    // macOS keeps its drag-to-Applications disk image and Linux its packages
    // for now (#164 follow-ups); this binary only packs and renders there.
    eprintln!("hypergate-setup installs on Windows only; here it can pack, inspect and snapshot.");
    ExitCode::FAILURE
}

#[derive(Clone)]
struct Channel(std::sync::mpsc::Sender<Msg>);

impl Sink for Channel {
    fn send(&self, msg: Msg) {
        let _ = self.0.send(msg);
    }
}

/// Installs with no window, printing each step: CI, and a machine with no display.
#[cfg(windows)]
fn headless_run(installer: Box<dyn install::Installer>, open_after: bool) -> ExitCode {
    use install::{Cmd, Step};
    let (tx, rx) = std::sync::mpsc::channel();
    let (cmd, worker) = install::spawn_worker(installer, Channel(tx));
    let mut last = -1i32;
    let code = loop {
        match rx.recv() {
            Ok(Msg::Progress(f, step)) => {
                let pct = (f * 100.0) as i32;
                if pct / 5 != last / 5 {
                    last = pct;
                    let step = match step {
                        Step::Preparing => "preparing",
                        Step::Copying => "copying",
                        Step::Finishing => "finishing",
                    };
                    println!("{pct:>3}% {step}");
                }
            }
            Ok(Msg::Done(outcome)) => {
                println!(
                    "100% done ({}, choices {:?})",
                    if outcome.updated { "updated" } else { "new install" },
                    outcome.choices
                );
                let _ = cmd.send(if open_after { Cmd::Open } else { Cmd::Quit });
                break ExitCode::SUCCESS;
            }
            Ok(Msg::Failed(f)) => {
                eprintln!("failed: {} {}\n{}", f.summary, f.hint, f.detail);
                let _ = cmd.send(Cmd::Quit);
                break ExitCode::FAILURE;
            }
            Ok(Msg::ChoiceFailed(..)) => {}
            Err(_) => break ExitCode::FAILURE,
        }
    };
    let _ = worker.join();
    code
}

/// Every card state from the design, rendered at 2x for review.
fn snapshot(dir: &Path) -> anyhow::Result<()> {
    use install::Failure;
    use scene::{Below, Frame, Hit, Middle, Scene, View};
    std::fs::create_dir_all(dir)?;
    let scene = Scene::new();
    let backdrop = backdrop::Backdrop::new(2.0, backdrop::Gate::new());
    let installing = |pct: u32, step: &str| View {
        middle: Middle::Percent(pct),
        title: "Installing Hypergate".into(),
        below: Below::Plain(step.into()),
        button: None,
    };
    let base = Frame {
        hover: None,
        pressed: None,
        ring: 0.0,
        failed: false,
        pose: backdrop::Pose::default(),
        view: installing(0, ""),
        next: None,
        reveal: 0.0,
        version: "1.40.0".into(),
    };
    let ready = |title: &str, choices: [bool; 3]| View {
        middle: Middle::Check,
        title: title.into(),
        below: card::options(&choices),
        button: Some(card::OPEN.into()),
    };
    let failure = Failure::new("Not enough space on C:.", "Free up 150 MB and try again.", "");
    let states: Vec<(&str, Frame)> = vec![
        (
            "01-getting-ready",
            Frame {
                ring: 0.03,
                view: installing(3, "Getting ready…"),
                ..base.clone()
            },
        ),
        (
            "02-copying-files",
            Frame {
                ring: 0.64,
                view: installing(64, "Copying files…"),
                ..base.clone()
            },
        ),
        (
            "03-finishing",
            Frame {
                ring: 0.96,
                view: installing(96, "Adding to the Start menu…"),
                ..base.clone()
            },
        ),
        (
            "04-ready-new-install",
            Frame {
                ring: 1.0,
                hover: Some(Hit::Button),
                view: ready("Hypergate is ready", [true; 3]),
                ..base.clone()
            },
        ),
        (
            "05-updated-options-changed",
            Frame {
                ring: 1.0,
                hover: Some(Hit::Option(2)),
                view: ready("Hypergate is updated to 1.40.0", [true, false, true]),
                ..base.clone()
            },
        ),
        (
            "06-could-not-install",
            Frame {
                failed: true,
                hover: Some(Hit::Close),
                view: card::failed_view(&failure),
                ..base.clone()
            },
        ),
        (
            "07-mid-reveal",
            Frame {
                ring: 1.0,
                view: installing(100, "Adding to the Start menu…"),
                next: Some(ready("Hypergate is ready", [true; 3])),
                reveal: 0.45,
                ..base
            },
        ),
    ];
    let mut pixmap = resvg::tiny_skia::Pixmap::new(backdrop.width, backdrop.height).expect("a card-sized pixmap");
    for (name, frame) in states {
        scene.render(&backdrop, &frame, &mut pixmap);
        let path = dir.join(format!("{name}.png"));
        pixmap.save_png(&path)?;
        println!("{}", path.display());
    }
    Ok(())
}

/// A made-up install, filmed: progress arriving in uneven bursts the way the
/// real installer reports it, then the done card. Nothing is installed; this
/// is for reviewing the motion on any machine. 30 frames a second, at 1x.
fn motion(dir: &Path) -> anyhow::Result<()> {
    use install::{Outcome, Step};
    use std::time::{Duration, Instant};
    std::fs::create_dir_all(dir)?;
    let scene = scene::Scene::new();
    let gate = backdrop::Gate::new();
    gate.churn_now();
    let backdrop = backdrop::Backdrop::new(1.0, gate.clone());
    let mut ambient = backdrop::Ambient::default();
    let mut pixmap = resvg::tiny_skia::Pixmap::new(backdrop.width, backdrop.height).expect("a card-sized pixmap");
    let texts = card::Texts {
        preparing: "Getting ready…",
        copying: "Copying files…",
        finishing: "Adding to the Start menu…",
    };
    let t0 = Instant::now();
    let mut card = card::Card::new("1.40.0".into(), texts, t0);
    // (frame, progress): a quiet start, big files landing in jumps, a stall, the tail.
    let script: &[(u32, f32, Step)] = &[
        (8, 0.02, Step::Preparing),
        (16, 0.04, Step::Preparing),
        (24, 0.11, Step::Copying),
        (33, 0.13, Step::Copying),
        (42, 0.31, Step::Copying),
        (60, 0.34, Step::Copying),
        (66, 0.52, Step::Copying),
        (96, 0.55, Step::Copying),
        (102, 0.78, Step::Copying),
        (114, 0.86, Step::Copying),
        (126, 0.93, Step::Finishing),
        (150, 0.96, Step::Finishing),
    ];
    const DONE: u32 = 168;
    let frames = DONE + 150;
    for n in 0..frames {
        let now = t0 + Duration::from_millis(u64::from(n) * 1000 / 30);
        for &(at, f, step) in script {
            if at == n {
                card.on_msg(Msg::Progress(f, step), now);
            }
        }
        if n == DONE {
            card.on_msg(
                Msg::Done(Outcome {
                    updated: false,
                    choices: [true, false, true],
                }),
                now,
            );
        }
        card.tick(now);
        ambient.advance(1.0 / 30.0, &gate);
        card.frame.pose = ambient.pose();
        scene.render(&backdrop, &card.frame, &mut pixmap);
        pixmap.save_png(dir.join(format!("frame-{n:05}.png")))?;
    }
    println!("{frames} frames in {}", dir.display());
    Ok(())
}

/// Installs from a setup file with no window, saving each frame the card would
/// draw, about 30 a second, as PNGs. Never presses Open: the worker is told to
/// quit once the done card has settled.
#[cfg(windows)]
fn film(dir: &Path, from: Option<PathBuf>) -> anyhow::Result<()> {
    use install::Cmd;
    use std::time::{Duration, Instant};
    std::fs::create_dir_all(dir)?;
    let setup = from.ok_or_else(|| anyhow::anyhow!("pass --from <setup.exe>"))?;
    let installer = windows::Windows::new(setup)?;
    let scene = scene::Scene::new();
    let gate = backdrop::Gate::new();
    gate.churn_now();
    let backdrop = backdrop::Backdrop::new(1.0, gate.clone());
    let mut ambient = backdrop::Ambient::default();
    let mut pixmap = resvg::tiny_skia::Pixmap::new(backdrop.width, backdrop.height).expect("a card-sized pixmap");
    let start = Instant::now();
    let mut card = card::Card::new(install::Installer::version(&installer), windows::texts(), start);
    let (tx, rx) = std::sync::mpsc::channel();
    let (cmd, worker) = install::spawn_worker(Box::new(installer), Channel(tx));
    let mut settled_at: Option<Instant> = None;
    for n in 0..20_000u32 {
        let due = start + Duration::from_millis(u64::from(n) * 33);
        if let Some(wait) = due.checked_duration_since(Instant::now()) {
            std::thread::sleep(wait);
        }
        let now = Instant::now();
        while let Ok(msg) = rx.try_recv() {
            card.on_msg(msg, now);
        }
        card.tick(now);
        ambient.advance(0.033, &gate);
        card.frame.pose = ambient.pose();
        scene.render(&backdrop, &card.frame, &mut pixmap);
        pixmap.save_png(dir.join(format!("frame-{n:05}.png")))?;
        if card.actionable() {
            let at = *settled_at.get_or_insert(now);
            if now.duration_since(at) > Duration::from_millis(1200) {
                break;
            }
        }
    }
    let _ = cmd.send(Cmd::Quit);
    let _ = worker.join();
    println!("{} frames in {}", std::fs::read_dir(dir)?.count(), dir.display());
    Ok(())
}

fn pack(args: &mut Args) -> anyhow::Result<()> {
    use anyhow::Context;
    let installer = PathBuf::from(args.value("--installer").context("--installer <nsis.exe>")?);
    let version = args.value("--version").context("--version <x.y.z>")?;
    let installed_bytes: u64 = args
        .value("--installed-bytes")
        .context("--installed-bytes <n>")?
        .parse()
        .context("--installed-bytes is a number")?;
    let out = PathBuf::from(args.value("--out").context("--out <file>")?);
    let stub = match args.value("--stub") {
        Some(p) => PathBuf::from(p),
        None => std::env::current_exe()?,
    };
    let installer_name = installer
        .file_name()
        .context("--installer names a file")?
        .to_string_lossy()
        .into_owned();
    payload::pack(
        &stub,
        &installer,
        &payload::Manifest {
            version,
            installer_name,
            installed_bytes,
        },
        &out,
    )?;
    println!("wrote {}", out.display());
    Ok(())
}
