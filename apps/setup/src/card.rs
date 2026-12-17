//! The card's states and motion, apart from any window: the window (ui.rs)
//! and the headless film (main.rs, `film`) drive the same [`Card`], so a
//! recording shows exactly what the window does.

use std::time::{Duration, Instant};

use crate::backdrop::Pose;
use crate::install::{Choice, Choices, Failure, Msg, Outcome, Step};
use crate::scene::{Below, Frame, Middle, View};

/// The words one platform puts on the card while it installs.
#[derive(Clone, Debug)]
pub struct Texts {
    pub preparing: &'static str,
    pub copying: &'static str,
    pub finishing: &'static str,
}

impl Texts {
    fn label(&self, step: Step) -> &'static str {
        match step {
            Step::Preparing => self.preparing,
            Step::Copying => self.copying,
            Step::Finishing => self.finishing,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum State {
    Installing,
    /// Done: the ring fills, holds, then the words fold into Open.
    Ready,
    Failed,
}

/// The cross-fade between two sets of words, and the check's entrance.
const REVEAL: Duration = Duration::from_millis(380);
/// Hold a full ring this long before the words change.
const HOLD_FULL: Duration = Duration::from_millis(350);
/// The progress spring's natural frequency, per second: a jump is about 90%
/// covered in 0.65 s.
const SPRING: f32 = 6.0;

pub const OPEN: &str = "Open Hypergate";
pub const RETRY: &str = "Try again";

pub struct Card {
    pub frame: Frame,
    pub state: State,
    texts: Texts,
    shown: f32,
    /// How fast `shown` is moving, per second.
    velocity: f32,
    target: f32,
    step: Step,
    reveal_from: Option<Instant>,
    done_at: Option<Instant>,
    ready: Option<View>,
    pub choices: Choices,
    last_tick: Instant,
}

impl Card {
    pub fn new(version: String, texts: Texts, now: Instant) -> Self {
        let mut card = Self {
            frame: Frame {
                hover: None,
                pressed: None,
                ring: 0.0,
                failed: false,
                pose: Pose::default(),
                view: installing_view(0, texts.preparing),
                next: None,
                reveal: 0.0,
                version,
            },
            state: State::Installing,
            texts,
            shown: 0.0,
            velocity: 0.0,
            target: 0.0,
            step: Step::Preparing,
            reveal_from: None,
            done_at: None,
            ready: None,
            choices: [true; 3],
            last_tick: now,
        };
        card.frame.view = card.installing();
        card
    }

    fn installing(&self) -> View {
        installing_view((self.shown * 100.0).floor() as u32, self.texts.label(self.step))
    }

    /// Advances the motion to `now`; true while something is still moving.
    pub fn tick(&mut self, now: Instant) -> bool {
        let dt = now.saturating_duration_since(self.last_tick).as_secs_f32().min(0.1);
        self.last_tick = now;
        let mut moving = false;

        if self.follow(dt) {
            moving = true;
        }
        if !self.frame.failed {
            self.frame.ring = self.shown;
        }
        if self.frame.next.is_none() && self.state != State::Failed {
            let view = self.installing();
            if matches!(self.frame.view.middle, Middle::Percent(_)) && self.frame.view != view {
                self.frame.view = view;
                moving = true;
            }
        }

        if self.state == State::Ready && self.reveal_from.is_none() {
            let done_at = *self.done_at.get_or_insert(now);
            if self.shown >= 0.995 && now.saturating_duration_since(done_at) >= HOLD_FULL {
                self.frame.next = self.ready.take();
                self.reveal_from = Some(now);
            }
            moving = true;
        }

        if let Some(from) = self.reveal_from {
            let t = (now.saturating_duration_since(from).as_secs_f32() / REVEAL.as_secs_f32()).min(1.0);
            self.frame.reveal = t;
            moving = true;
            if t >= 1.0 {
                // Settled: the new words are now simply the words.
                if let Some(next) = self.frame.next.take() {
                    self.frame.view = next;
                }
                self.frame.reveal = 0.0;
                self.reveal_from = None;
            }
        }
        moving
    }

    /// Moves the ring toward the install's figure on a critically damped
    /// spring: the installer reports in bursts (a big file lands, then
    /// nothing), and the spring turns each burst into one glide that speeds up
    /// and settles, instead of a snap. It never overshoots or runs backwards.
    /// True while it moves.
    fn follow(&mut self, dt: f32) -> bool {
        let gap = self.shown - self.target;
        if gap.abs() < 0.0005 && self.velocity.abs() < 0.002 {
            let moved = self.shown != self.target;
            self.shown = self.target;
            self.velocity = 0.0;
            return moved;
        }
        // The exact step of x'' = -w^2 (x - target) - 2w x', for any dt.
        let w = SPRING;
        let decay = (-w * dt).exp();
        let j = self.velocity + w * gap;
        let next = (gap + j * dt) * decay;
        self.velocity = (self.velocity - w * j * dt) * decay;
        let shown = (self.target + next).min(self.target);
        if shown < self.shown {
            // A late, smaller figure: hold still rather than go back.
            self.velocity = 0.0;
        } else {
            self.shown = shown;
        }
        if self.shown >= self.target {
            self.velocity = 0.0;
        }
        true
    }

    pub fn on_msg(&mut self, msg: Msg, now: Instant) {
        match msg {
            Msg::Progress(fraction, step) => {
                if self.state == State::Installing {
                    self.target = self.target.max(fraction);
                    self.step = step;
                }
            }
            Msg::Done(outcome) => {
                self.state = State::Ready;
                self.target = 1.0;
                self.step = Step::Finishing;
                self.choices = outcome.choices;
                self.ready = Some(self.ready_view(&outcome));
            }
            Msg::Failed(failure) => {
                self.state = State::Failed;
                self.frame.failed = true;
                self.frame.ring = 0.0;
                self.frame.next = Some(failed_view(&failure));
                self.reveal_from = Some(now);
            }
            Msg::ChoiceFailed(choice, restored) => self.set_choice(choice, restored),
        }
    }

    fn ready_view(&self, outcome: &Outcome) -> View {
        let title = if outcome.updated {
            format!("Hypergate is updated to {}", self.frame.version)
        } else {
            "Hypergate is ready".to_string()
        };
        View {
            middle: Middle::Check,
            title,
            below: options(&outcome.choices),
            button: Some(OPEN.into()),
        }
    }

    /// Ticks or unticks a choice on the card (the worker applies it).
    pub fn set_choice(&mut self, choice: Choice, on: bool) {
        let i = Choice::ALL.iter().position(|c| *c == choice).expect("a known choice");
        self.choices[i] = on;
        let below = options(&self.choices);
        for view in [Some(&mut self.frame.view), self.frame.next.as_mut()]
            .into_iter()
            .flatten()
        {
            if matches!(view.below, Below::Options(_)) {
                view.below = below.clone();
            }
        }
    }

    /// After Try again: back to an empty ring.
    pub fn restart(&mut self) {
        self.state = State::Installing;
        self.shown = 0.0;
        self.velocity = 0.0;
        self.target = 0.0;
        self.step = Step::Preparing;
        self.done_at = None;
        self.reveal_from = None;
        self.ready = None;
        self.frame.failed = false;
        self.frame.ring = 0.0;
        self.frame.reveal = 0.0;
        self.frame.next = None;
        self.frame.view = self.installing();
    }

    /// Whether the words have settled into something with a button.
    pub fn actionable(&self) -> bool {
        self.frame.next.is_none() && self.frame.view.button.is_some()
    }
}

fn installing_view(percent: u32, step: &str) -> View {
    View {
        middle: Middle::Percent(percent),
        title: "Installing Hypergate".into(),
        below: Below::Plain(step.into()),
        button: None,
    }
}

pub fn failed_view(failure: &Failure) -> View {
    View {
        middle: Middle::Problem,
        title: "Hypergate could not be installed".into(),
        below: Below::Error {
            summary: failure.summary.clone(),
            hint: failure.hint.clone(),
        },
        button: Some(RETRY.into()),
    }
}

pub fn options(choices: &Choices) -> Below {
    Below::Options(
        Choice::ALL
            .iter()
            .zip(choices)
            .map(|(c, on)| (c.label().to_string(), *on))
            .collect(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn texts() -> Texts {
        Texts {
            preparing: "Getting ready…",
            copying: "Copying files…",
            finishing: "Adding to the Start menu…",
        }
    }

    #[test]
    fn a_finished_install_holds_the_full_ring_then_offers_open() {
        let t0 = Instant::now();
        let mut card = Card::new("1.40.0".into(), texts(), t0);
        card.on_msg(Msg::Progress(0.5, Step::Copying), t0);
        let mut now = t0;
        for _ in 0..60 {
            now += Duration::from_millis(16);
            card.tick(now);
        }
        assert!(
            card.frame.ring > 0.45,
            "the ring follows the install: {}",
            card.frame.ring
        );
        assert_eq!(card.frame.view.below, Below::Plain("Copying files…".into()));
        card.on_msg(
            Msg::Done(Outcome {
                updated: false,
                choices: [true, false, true],
            }),
            now,
        );
        for _ in 0..120 {
            now += Duration::from_millis(16);
            card.tick(now);
        }
        assert!(card.actionable());
        assert_eq!(card.frame.view.button.as_deref(), Some(OPEN));
        assert_eq!(card.frame.view.title, "Hypergate is ready");
        card.set_choice(Choice::DesktopIcon, true);
        assert_eq!(card.choices, [true, true, true]);
    }

    #[test]
    fn the_ring_never_runs_backwards() {
        let t0 = Instant::now();
        let mut card = Card::new("1.40.0".into(), texts(), t0);
        card.on_msg(Msg::Progress(0.6, Step::Copying), t0);
        card.on_msg(Msg::Progress(0.3, Step::Copying), t0);
        let mut now = t0;
        for _ in 0..200 {
            now += Duration::from_millis(16);
            card.tick(now);
        }
        assert!((card.frame.ring - 0.6).abs() < 0.01);
    }

    #[test]
    fn a_burst_of_progress_glides_in_without_a_snap() {
        let t0 = Instant::now();
        let mut card = Card::new("1.40.0".into(), texts(), t0);
        card.on_msg(Msg::Progress(0.3, Step::Copying), t0);
        let mut now = t0;
        let mut last = 0.0;
        let mut steps = Vec::new();
        for _ in 0..90 {
            now += Duration::from_millis(16);
            card.tick(now);
            assert!(card.frame.ring >= last, "never backwards");
            assert!(card.frame.ring <= 0.3, "never past the figure");
            steps.push(card.frame.ring - last);
            last = card.frame.ring;
        }
        assert!(steps[0] < 0.3 * 0.03, "the first frame barely moves: {}", steps[0]);
        let fastest = steps
            .iter()
            .position(|s| *s == steps.iter().cloned().fold(0.0, f32::max))
            .unwrap();
        assert!(
            fastest > 3,
            "it speeds up before it slows down (peak at frame {fastest})"
        );
        assert!((card.frame.ring - 0.3).abs() < 0.005, "settled: {}", card.frame.ring);
    }

    #[test]
    fn a_failure_darkens_the_ring_and_retry_starts_over() {
        let t0 = Instant::now();
        let mut card = Card::new("1.40.0".into(), texts(), t0);
        card.on_msg(Msg::Progress(0.4, Step::Copying), t0);
        card.on_msg(
            Msg::Failed(Failure::new("Not enough space on C:.", "Free up 150 MB.", "")),
            t0,
        );
        card.tick(t0 + Duration::from_secs(1));
        assert!(card.frame.failed);
        assert_eq!(card.frame.view.button.as_deref(), Some(RETRY));
        card.restart();
        assert!(!card.frame.failed && card.frame.ring == 0.0);
        assert!(matches!(card.frame.view.middle, Middle::Percent(0)));
    }
}
