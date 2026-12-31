//! What the installer does, and the worker thread that runs it.
//!
//! The card (ui.rs) only ever sees [`Msg`]s: the backend reports progress
//! through [`Progress`], and the worker turns the outcome into `Done` or
//! `Failed`.

use std::sync::mpsc;
use std::thread;

/// The phrases that walk the ring: getting ready, the copy, and the last step
/// after the files are in.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Step {
    Preparing,
    Copying,
    Finishing,
}

/// A failure in words a person can act on, plus the detail for a bug report.
#[derive(Clone, Debug)]
pub struct Failure {
    /// One sentence, shown in red: "Not enough space on C:."
    pub summary: String,
    /// What to do about it, shown after the summary.
    pub hint: String,
    /// Everything else, written to the log the "Open log" link opens.
    pub detail: String,
}

impl Failure {
    pub fn new(summary: impl Into<String>, hint: impl Into<String>, detail: impl Into<String>) -> Self {
        Self {
            summary: summary.into(),
            hint: hint.into(),
            detail: detail.into(),
        }
    }

    /// An unexpected error: the generic sentence, and the error chain as detail.
    pub fn unexpected(err: &anyhow::Error) -> Self {
        Self::new(
            "Something went wrong.",
            "Try again, or download the installer again from hypergate.app.",
            format!("{err:#}"),
        )
    }
}

/// The three choices the wizard used to ask before installing, and the done
/// card now shows already applied.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Choice {
    StartAtLogin,
    DesktopIcon,
    Path,
}

impl Choice {
    pub const ALL: [Choice; 3] = [Choice::StartAtLogin, Choice::DesktopIcon, Choice::Path];

    pub fn label(self) -> &'static str {
        match self {
            Choice::StartAtLogin => "Start at login",
            Choice::DesktopIcon => "Desktop icon",
            Choice::Path => "hypergate in PATH",
        }
    }

    /// The NSIS switch that leaves this one out (hypergate.nsi, .onInit).
    pub fn skip_switch(self) -> &'static str {
        match self {
            Choice::StartAtLogin => "/NOAUTOSTART",
            Choice::DesktopIcon => "/NODESKTOP",
            Choice::Path => "/NOPATH",
        }
    }
}

/// Which choices are on, in [`Choice::ALL`] order.
pub type Choices = [bool; 3];

/// How an install ended.
#[derive(Clone, Debug)]
pub struct Outcome {
    /// It replaced an earlier copy.
    pub updated: bool,
    pub choices: Choices,
}

pub type Progress<'a> = &'a dyn Fn(f32, Step);

/// One platform's install. `install` runs on the worker thread and blocks.
pub trait Installer: Send + 'static {
    /// The version being installed.
    fn version(&self) -> String;
    /// Install, reporting progress as a fraction from 0 to 1.
    fn install(&mut self, progress: Progress) -> Result<Outcome, Failure>;
    /// Turn one choice on or off after the install.
    fn set_choice(&self, choice: Choice, on: bool) -> anyhow::Result<()>;
    /// Start the installed app. Called once, from the Open button.
    fn open(&self) -> anyhow::Result<()>;
    /// Last chance to tidy up (the extracted installer).
    fn cleanup(&self) {}
}

#[derive(Clone, Debug)]
pub enum Msg {
    Progress(f32, Step),
    Done(Outcome),
    Failed(Failure),
    /// A choice could not be changed; the card puts the box back.
    ChoiceFailed(Choice, bool),
}

/// Something that takes worker messages: the window's event loop, or a
/// printer in headless mode.
pub trait Sink: Send + Clone + 'static {
    fn send(&self, msg: Msg);
}

/// Commands from the card back to the worker.
pub enum Cmd {
    Retry,
    Choose(Choice, bool),
    Open,
    Quit,
}

/// Runs the installer on its own thread for as long as the card is open:
/// installs, waits for Retry after a failure, applies choices, and opens the
/// app on request. Join the handle after `Open` or `Quit` once the install is
/// over, so the app starts and the cleanup runs before the process exits.
pub fn spawn_worker<S: Sink>(
    mut installer: Box<dyn Installer>,
    sink: S,
) -> (mpsc::Sender<Cmd>, thread::JoinHandle<()>) {
    let (tx, rx) = mpsc::channel::<Cmd>();
    let handle = thread::spawn(move || {
        let mut attempt = true;
        loop {
            if attempt {
                attempt = false;
                let progress_sink = sink.clone();
                let progress = move |f: f32, step: Step| progress_sink.send(Msg::Progress(f.clamp(0.0, 1.0), step));
                match installer.install(&progress) {
                    Ok(outcome) => sink.send(Msg::Done(outcome)),
                    Err(failure) => {
                        crate::log::write(&format!("install failed: {}\n{}", failure.summary, failure.detail));
                        sink.send(Msg::Failed(failure));
                    }
                }
            }
            match rx.recv() {
                Ok(Cmd::Retry) => attempt = true,
                Ok(Cmd::Choose(choice, on)) => {
                    crate::log::write(&format!("{} {}", choice.label(), if on { "on" } else { "off" }));
                    if let Err(err) = installer.set_choice(choice, on) {
                        crate::log::write(&format!("could not change {}: {err:#}", choice.label()));
                        sink.send(Msg::ChoiceFailed(choice, !on));
                    }
                }
                Ok(Cmd::Open) => {
                    if let Err(err) = installer.open() {
                        crate::log::write(&format!("open failed: {err:#}"));
                    }
                    break;
                }
                Ok(Cmd::Quit) | Err(_) => break,
            }
        }
        installer.cleanup();
    });
    (tx, handle)
}
