//! The card, in the design's own coordinates (640 by 440 logical pixels;
//! nekko-designs/installer-card-design.html). The background is the gate
//! (backdrop.rs), which turns slowly as the site's does; everything over it (the lockup, the words, the button) is SVG
//! drawn with resvg each frame.

use std::fmt::Write as _;
use std::sync::Arc;

use resvg::{tiny_skia, usvg};

use crate::backdrop::{Backdrop, Pose};

pub const W: f32 = 640.0;
pub const H: f32 = 440.0;

const INK: &str = "#eef1ff";
const MUT: &str = "#99a3c8";
const DIM: &str = "#7c87b0";
const ICE: &str = "#a5f3fc";
const DANGER: &str = "#fb7185";
const ON_GRAD: &str = "#04060e";
const CONTROL: &str = "#aab3d8";

static SPACE_GROTESK: &[u8] = include_bytes!("../assets/SpaceGrotesk-wght.ttf");
static INTER: &[u8] = include_bytes!("../assets/Inter-opsz-wght.ttf");
const DISPLAY: &str = "Space Grotesk";
const BODY: &str = "Inter";

/// The site's gate mark (apps/shell/assets/hypergate-mark.svg), the ring only.
const MARK_RING: &str = "M50 4a46 46 0 1 0 0 92a46 46 0 1 0 0-92zM50 20a30 30 0 1 1 0 60a30 30 0 1 1 0-60z";

// Layout, from the design's CSS.
const CORE_Y: f32 = 176.0;
const TITLE_BASELINE: f32 = 325.0;
const SUB_BASELINE: f32 = 353.0;
const BUTTON_Y: f32 = 374.0;
const BUTTON_H: f32 = 42.0;
const BUTTON_MIN_W: f32 = 196.0;
const META_BASELINE: f32 = 423.0;
const OPTION_GAP: f32 = 20.0;
const BOX: f32 = 14.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Hit {
    Minimize,
    Close,
    Button,
    /// "Open log", on the failure card.
    Log,
    /// "MIT license", in the corner.
    License,
    /// One of the options on the done card, by index.
    Option(usize),
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Rect {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

impl Rect {
    pub fn contains(&self, x: f32, y: f32) -> bool {
        x >= self.x && x < self.x + self.w && y >= self.y && y < self.y + self.h
    }
}

/// What stands in the middle of the ring.
#[derive(Clone, Debug, PartialEq)]
pub enum Middle {
    Percent(u32),
    Check,
    Problem,
}

/// The line under the title.
#[derive(Clone, Debug, PartialEq)]
pub enum Below {
    Plain(String),
    /// The done card's choices: (label, on).
    Options(Vec<(String, bool)>),
    /// A failure, what to do about it, and the log link.
    Error {
        summary: String,
        hint: String,
    },
}

/// One state of the card's words.
#[derive(Clone, Debug, PartialEq)]
pub struct View {
    pub middle: Middle,
    pub title: String,
    pub below: Below,
    pub button: Option<String>,
}

/// Everything that changes between frames.
#[derive(Clone, Debug)]
pub struct Frame {
    pub hover: Option<Hit>,
    pub pressed: Option<Hit>,
    /// How much of the ring is lit, 0 to 1.
    pub ring: f32,
    /// The ring goes dark.
    pub failed: bool,
    /// Where the gate's idle motion stands.
    pub pose: Pose,
    /// The words showing now.
    pub view: View,
    /// The words cross-fading in as `reveal` runs from 0 to 1.
    pub next: Option<View>,
    pub reveal: f32,
    pub version: String,
}

impl Frame {
    /// The view a click lands on.
    pub fn visible(&self) -> &View {
        match &self.next {
            Some(next) if self.reveal >= 0.5 => next,
            _ => &self.view,
        }
    }
}

pub struct Scene {
    options: usvg::Options<'static>,
}

impl Default for Scene {
    fn default() -> Self {
        Self::new()
    }
}

impl Scene {
    pub fn new() -> Self {
        let mut db = usvg::fontdb::Database::new();
        db.load_font_data(SPACE_GROTESK.to_vec());
        db.load_font_data(INTER.to_vec());
        let options = usvg::Options {
            font_family: BODY.into(),
            fontdb: Arc::new(db),
            ..usvg::Options::default()
        };
        Self { options }
    }

    /// Draws one frame: the backdrop at the frame's progress, then the words.
    pub fn render(&self, backdrop: &Backdrop, frame: &Frame, pixmap: &mut tiny_skia::Pixmap) {
        backdrop.paint(frame.ring, frame.failed, frame.pose, pixmap);
        let scale = pixmap.width() as f32 / W;
        self.draw(&self.frame_svg(frame), scale, pixmap);
    }

    fn draw(&self, svg: &str, scale: f32, pixmap: &mut tiny_skia::Pixmap) {
        match usvg::Tree::from_str(svg, &self.options) {
            Ok(tree) => resvg::render(
                &tree,
                tiny_skia::Transform::from_scale(scale, scale),
                &mut pixmap.as_mut(),
            ),
            Err(err) => crate::log::write(&format!("scene did not parse: {err}")),
        }
    }

    /// The width of `text` at `size` in a family, in logical pixels.
    pub fn measure(&self, text: &str, family: &str, size: f32, weight: u16) -> f32 {
        let svg = format!(
            r#"<svg xmlns="http://www.w3.org/2000/svg" width="2000" height="100"><text x="0" y="50" font-family="{family}" font-size="{size}" font-weight="{weight}">{}</text></svg>"#,
            escape(text)
        );
        usvg::Tree::from_str(&svg, &self.options)
            .ok()
            .and_then(|tree| tree.root().abs_bounding_box().map(|r| r.width()))
            .unwrap_or(text.chars().count() as f32 * size * 0.55)
    }

    pub fn button_rect(&self, label: &str) -> Rect {
        let w = (self.measure(label, DISPLAY, 15.0, 600) + 56.0).max(BUTTON_MIN_W);
        Rect {
            x: (W - w) / 2.0,
            y: BUTTON_Y,
            w,
            h: BUTTON_H,
        }
    }

    /// Each option's box-plus-label, laid out as one centred row.
    pub fn option_rects(&self, options: &[(String, bool)]) -> Vec<Rect> {
        let widths: Vec<f32> = options
            .iter()
            .map(|(label, _)| BOX + 7.0 + self.measure(label, BODY, 12.5, 400))
            .collect();
        let total = widths.iter().sum::<f32>() + OPTION_GAP * (widths.len().saturating_sub(1)) as f32;
        let mut x = (W - total) / 2.0;
        widths
            .into_iter()
            .map(|w| {
                let r = Rect {
                    x,
                    y: SUB_BASELINE - 15.0,
                    w,
                    h: 22.0,
                };
                x += w + OPTION_GAP;
                r
            })
            .collect()
    }

    /// Where "Open log" sits in a failure line.
    pub fn log_rect(&self, summary: &str, hint: &str) -> Rect {
        let lead = self.measure(&format!("{summary} {hint} "), BODY, 13.5, 400);
        let link = self.measure(LOG, BODY, 13.5, 400);
        let total = lead + link;
        Rect {
            x: (W - total) / 2.0 + lead,
            y: SUB_BASELINE - 14.0,
            w: link,
            h: 19.0,
        }
    }

    pub fn license_rect(&self) -> Rect {
        let w = self.measure(LICENSE, BODY, 11.0, 400);
        Rect {
            x: W - 22.0 - w,
            y: META_BASELINE - 12.0,
            w,
            h: 16.0,
        }
    }

    pub fn controls(&self) -> [(Hit, Rect); 2] {
        [
            (
                Hit::Minimize,
                Rect {
                    x: W - 6.0 - 92.0,
                    y: 6.0,
                    w: 46.0,
                    h: 32.0,
                },
            ),
            (
                Hit::Close,
                Rect {
                    x: W - 6.0 - 46.0,
                    y: 6.0,
                    w: 46.0,
                    h: 32.0,
                },
            ),
        ]
    }

    /// What is under the pointer, in logical pixels.
    pub fn hit(&self, frame: &Frame, x: f32, y: f32) -> Option<Hit> {
        for (hit, rect) in self.controls() {
            if rect.contains(x, y) {
                return Some(hit);
            }
        }
        if self.license_rect().contains(x, y) {
            return Some(Hit::License);
        }
        // Nothing in the words is clickable mid cross-fade.
        if frame.next.is_some() && frame.reveal < 1.0 {
            return None;
        }
        let view = frame.visible();
        if let Some(label) = &view.button
            && self.button_rect(label).contains(x, y)
        {
            return Some(Hit::Button);
        }
        match &view.below {
            Below::Options(options) => self
                .option_rects(options)
                .iter()
                .position(|r| r.contains(x, y))
                .map(Hit::Option),
            Below::Error { summary, hint } => self.log_rect(summary, hint).contains(x, y).then_some(Hit::Log),
            Below::Plain(_) => None,
        }
    }

    fn frame_svg(&self, f: &Frame) -> String {
        let mut s = String::with_capacity(4096);
        let _ = write!(
            s,
            r##"<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}"><defs>
<linearGradient id="gate" x1="0" y1=".38" x2="1" y2=".62"><stop stop-color="#806fff"/><stop offset=".32" stop-color="#6d5efc"/><stop offset=".59" stop-color="#7197ff"/><stop offset=".81" stop-color="#22d3ee"/><stop offset="1" stop-color="#a5f3fc"/></linearGradient>
<linearGradient id="grad" x1="0" y1="0" x2="1" y2=".18"><stop stop-color="#7c6bff"/><stop offset="1" stop-color="#22d3ee"/></linearGradient>
<filter id="bs" x="-40%" y="-80%" width="180%" height="320%"><feDropShadow dx="0" dy="8" stdDeviation="11" flood-color="#22d3ee" flood-opacity="0.38"/></filter>
<filter id="glow" x="-60%" y="-60%" width="220%" height="220%"><feDropShadow dx="0" dy="0" stdDeviation="7" flood-color="#a5f3fc" flood-opacity="0.65"/></filter>
<filter id="lift" x="-30%" y="-60%" width="160%" height="220%"><feDropShadow dx="0" dy="1" stdDeviation="9" flood-color="#0a0c16" flood-opacity="0.85"/></filter>
</defs>"##
        );
        // The lockup: the gate mark and the word, top left.
        let _ = write!(
            s,
            r##"<path transform="translate(22 17) scale(0.18)" fill="url(#gate)" fill-rule="evenodd" d="{MARK_RING}"/><text x="49" y="30.2" font-family="{DISPLAY}" font-size="12" font-weight="600" letter-spacing="3.2" fill="#c5cdf0">HYPERGATE</text>"##
        );
        self.controls_svg(f, &mut s);
        // The corners: version and license.
        let lic_fill = if f.hover == Some(Hit::License) { INK } else { DIM };
        let _ = write!(
            s,
            r#"<text x="22" y="{META_BASELINE}" font-family="{BODY}" font-size="11" fill="{DIM}">v{}</text><text x="{}" y="{META_BASELINE}" font-family="{BODY}" font-size="11" text-anchor="end" fill="{lic_fill}" text-decoration="underline">{LICENSE}</text>"#,
            escape(&f.version),
            W - 22.0
        );

        let reveal = ease(f.reveal.clamp(0.0, 1.0));
        match &f.next {
            Some(next) if reveal > 0.0 => {
                if reveal < 1.0 {
                    self.view_svg(f, &f.view, 1.0 - reveal, -6.0 * reveal, 1.0, &mut s);
                }
                self.view_svg(f, next, reveal, 8.0 * (1.0 - reveal), f.reveal.clamp(0.0, 1.0), &mut s);
            }
            _ => self.view_svg(f, &f.view, 1.0, 0.0, 1.0, &mut s),
        }
        s.push_str("</svg>");
        s
    }

    /// One set of words at an opacity and vertical offset; `pop` runs the check's entrance.
    fn view_svg(&self, f: &Frame, v: &View, opacity: f32, dy: f32, pop: f32, s: &mut String) {
        let _ = write!(s, r#"<g opacity="{opacity:.3}">"#);
        // The middle of the ring stays put; only the words below move.
        let (cx, cy) = (W / 2.0, CORE_Y);
        match &v.middle {
            Middle::Percent(n) => {
                let _ = write!(
                    s,
                    r##"<text x="{cx}" y="{}" text-anchor="middle" font-family="{DISPLAY}" font-weight="600" fill="#ffffff" filter="url(#lift)"><tspan font-size="38" letter-spacing="-0.5">{n}</tspan><tspan font-size="20" font-weight="500" dx="2" fill="#d4f6ff">%</tspan></text>"##,
                    cy + 13.0
                );
            }
            Middle::Check => {
                let k = back_out(pop);
                let _ = write!(
                    s,
                    r##"<g transform="translate({cx} {cy}) scale({k:.3})" filter="url(#glow)"><path d="M-11 0.5l7.5 7.5L11 -7.5" fill="none" stroke="#e8fbff" stroke-width="4.2" stroke-linecap="round" stroke-linejoin="round"/></g>"##
                );
            }
            Middle::Problem => {
                let _ = write!(
                    s,
                    r#"<circle cx="{cx}" cy="{cy}" r="21.75" fill="none" stroke="{DANGER}" stroke-width="2.5"/><text x="{cx}" y="{}" text-anchor="middle" font-family="{DISPLAY}" font-size="26" font-weight="700" fill="{DANGER}">!</text>"#,
                    cy + 9.5
                );
            }
        }
        let _ = write!(s, r#"<g transform="translate(0 {dy:.2})">"#);
        let _ = write!(
            s,
            r#"<text x="{cx}" y="{TITLE_BASELINE}" text-anchor="middle" font-family="{DISPLAY}" font-size="21" font-weight="600" letter-spacing="-0.2" fill="{INK}">{}</text>"#,
            escape(&v.title)
        );
        match &v.below {
            Below::Plain(text) => {
                let _ = write!(
                    s,
                    r#"<text x="{cx}" y="{SUB_BASELINE}" text-anchor="middle" font-family="{BODY}" font-size="13.5" fill="{MUT}">{}</text>"#,
                    escape(text)
                );
            }
            Below::Options(options) => {
                for (i, ((label, on), r)) in options.iter().zip(self.option_rects(options)).enumerate() {
                    let hot = f.hover == Some(Hit::Option(i));
                    let by = SUB_BASELINE - 11.0;
                    if *on {
                        let _ = write!(
                            s,
                            r#"<rect x="{:.2}" y="{by}" width="{BOX}" height="{BOX}" rx="4" fill="url(#grad)"/><path d="M{:.2} {:.2}l2.6 2.6l5-5" fill="none" stroke="{ON_GRAD}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>"#,
                            r.x,
                            r.x + 3.4,
                            by + 7.2
                        );
                    } else {
                        let edge = if hot { 0.7 } else { 0.38 };
                        let _ = write!(
                            s,
                            r#"<rect x="{:.2}" y="{:.2}" width="{}" height="{}" rx="4" fill="none" stroke="rgb(165,180,255)" stroke-opacity="{edge}" stroke-width="1.2"/>"#,
                            r.x + 0.6,
                            by + 0.6,
                            BOX - 1.2,
                            BOX - 1.2
                        );
                    }
                    let fill = if hot { INK } else { MUT };
                    // The command's name in ice, the way the manager shows values.
                    let text = match label.strip_prefix("hypergate ") {
                        Some(rest) => format!(r#"<tspan fill="{ICE}">hypergate</tspan> {}"#, escape(rest)),
                        None => escape(label),
                    };
                    let _ = write!(
                        s,
                        r#"<text x="{:.2}" y="{SUB_BASELINE}" font-family="{BODY}" font-size="12.5" fill="{fill}">{text}</text>"#,
                        r.x + BOX + 7.0
                    );
                }
            }
            Below::Error { summary, hint } => {
                let link = if f.hover == Some(Hit::Log) { INK } else { MUT };
                let _ = write!(
                    s,
                    r#"<text x="{cx}" y="{SUB_BASELINE}" text-anchor="middle" font-family="{BODY}" font-size="13.5" fill="{MUT}"><tspan fill="{DANGER}">{}</tspan> {} <tspan fill="{link}" text-decoration="underline">{LOG}</tspan></text>"#,
                    escape(summary),
                    escape(hint)
                );
            }
        }
        if let Some(label) = &v.button {
            let r = self.button_rect(label);
            let press = if f.pressed == Some(Hit::Button) { 1.0 } else { 0.0 };
            let lift = if f.hover == Some(Hit::Button) && press == 0.0 {
                -1.0
            } else {
                0.0
            };
            let _ = write!(
                s,
                r#"<rect x="{:.2}" y="{:.2}" width="{:.2}" height="{BUTTON_H}" rx="21" fill="url(#grad)" filter="url(#bs)"/><text x="{cx}" y="{:.2}" text-anchor="middle" font-family="{DISPLAY}" font-size="15" font-weight="600" fill="{ON_GRAD}">{}</text>"#,
                r.x,
                r.y + press + lift,
                r.w,
                r.y + 26.5 + press + lift,
                escape(label)
            );
        }
        s.push_str("</g></g>");
    }

    fn controls_svg(&self, f: &Frame, s: &mut String) {
        for (hit, r) in self.controls() {
            let hovered = f.hover == Some(hit);
            let (bg, ink) = match (hit, hovered) {
                (Hit::Close, true) => ("#c42b1c", "#ffffff"),
                (_, true) => ("rgba(255,255,255,0.07)", CONTROL),
                _ => ("none", CONTROL),
            };
            let _ = write!(
                s,
                r#"<rect x="{}" y="{}" width="{}" height="{}" rx="6" fill="{bg}"/>"#,
                r.x, r.y, r.w, r.h
            );
            let (cx, cy) = (r.x + r.w / 2.0, r.y + r.h / 2.0);
            if hit == Hit::Close {
                let _ = write!(
                    s,
                    r#"<path d="M{} {}l10 10M{} {}l-10 10" stroke="{ink}" stroke-width="1" fill="none"/>"#,
                    cx - 5.0,
                    cy - 5.0,
                    cx + 5.0,
                    cy - 5.0
                );
            } else {
                let _ = write!(
                    s,
                    r#"<path d="M{} {}h10" stroke="{ink}" stroke-width="1" fill="none"/>"#,
                    cx - 5.0,
                    cy + 0.5
                );
            }
        }
    }
}

pub const LOG: &str = "Open log";
pub const LICENSE: &str = "MIT license";

/// The card's size in device pixels.
pub fn device_size(scale: f32) -> (u32, u32) {
    ((W * scale).round().max(1.0) as u32, (H * scale).round().max(1.0) as u32)
}

fn escape(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

pub fn ease(t: f32) -> f32 {
    // ease-out cubic
    1.0 - (1.0 - t).powi(3)
}

/// The CSS curve cubic-bezier(.3,1.6,.5,1): overshoots to about 1.1, then settles.
fn back_out(t: f32) -> f32 {
    let t = t.clamp(0.0, 1.0);
    let (c1, c3) = (1.70158, 2.70158);
    1.0 + c3 * (t - 1.0).powi(3) + c1 * (t - 1.0).powi(2)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn installing() -> View {
        View {
            middle: Middle::Percent(40),
            title: "Installing Hypergate".into(),
            below: Below::Plain("Copying files…".into()),
            button: None,
        }
    }

    fn ready() -> View {
        View {
            middle: Middle::Check,
            title: "Hypergate is ready".into(),
            below: Below::Options(vec![
                ("Start at login".into(), true),
                ("Desktop icon".into(), false),
                ("hypergate in PATH".into(), true),
            ]),
            button: Some("Open Hypergate".into()),
        }
    }

    fn frame(view: View) -> Frame {
        Frame {
            hover: None,
            pressed: None,
            ring: 0.4,
            failed: false,
            pose: Pose::default(),
            view,
            next: None,
            reveal: 0.0,
            version: "1.40.0".into(),
        }
    }

    #[test]
    fn every_state_parses() {
        let scene = Scene::new();
        let mut f = frame(installing());
        assert!(usvg::Tree::from_str(&scene.frame_svg(&f), &scene.options).is_ok());
        f.next = Some(ready());
        f.reveal = 0.5;
        assert!(usvg::Tree::from_str(&scene.frame_svg(&f), &scene.options).is_ok());
        f.view = View {
            middle: Middle::Problem,
            title: "Hypergate could not be installed".into(),
            below: Below::Error {
                summary: "Not enough space on C:.".into(),
                hint: "Free up 150 MB & try <again>.".into(),
            },
            button: Some("Try again".into()),
        };
        f.next = None;
        assert!(usvg::Tree::from_str(&scene.frame_svg(&f), &scene.options).is_ok());
    }

    #[test]
    fn text_is_measured_in_the_bundled_fonts() {
        let scene = Scene::new();
        let open = scene.measure("Open", DISPLAY, 15.0, 600);
        let long = scene.measure("Open Hypergate", DISPLAY, 15.0, 600);
        assert!(open > 25.0 && open < 50.0, "Open is {open}px");
        assert!(long > open * 2.5, "longer text is wider: {long}");
        assert_eq!(scene.button_rect("Open").w, BUTTON_MIN_W);
    }

    #[test]
    fn hits_find_the_words_only_once_they_show() {
        let scene = Scene::new();
        let mut f = frame(installing());
        f.next = Some(ready());
        let b = scene.button_rect("Open Hypergate");
        f.reveal = 0.6;
        assert_eq!(scene.hit(&f, b.x + 10.0, b.y + 10.0), None, "not while it fades in");
        f.reveal = 1.0;
        assert_eq!(scene.hit(&f, b.x + 10.0, b.y + 10.0), Some(Hit::Button));
        let Below::Options(options) = &ready().below else {
            unreachable!()
        };
        let rects = scene.option_rects(options);
        assert_eq!(rects.len(), 3);
        assert!(rects[0].x > 0.0 && rects[2].x + rects[2].w < W, "the row fits the card");
        assert_eq!(scene.hit(&f, rects[1].x + 3.0, rects[1].y + 8.0), Some(Hit::Option(1)));
        assert_eq!(scene.hit(&f, W - 20.0, 20.0), Some(Hit::Close));
        assert_eq!(scene.hit(&f, W - 70.0, 20.0), Some(Hit::Minimize));
        let lic = scene.license_rect();
        assert_eq!(scene.hit(&f, lic.x + 2.0, lic.y + 8.0), Some(Hit::License));
    }
}
