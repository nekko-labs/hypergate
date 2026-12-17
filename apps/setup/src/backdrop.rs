//! The card's full-bleed background: hypergate.app's hero gate, alive.
//!
//! The site draws its liquid warp ring in a WebGL shader (apps/site/src/main.ts,
//! `FRAG`). Evaluating that per pixel per frame on the CPU would be too slow for
//! an old laptop, so the installer splits it into what is costly and what is cheap:
//!
//! - The costly part, the ring's liquid (three domain-warped noise fields), is
//!   evaluated once into a polar texture, angle by radius, holding the shader's
//!   raw values (ring, halo, core, liquid) rather than colours. A second texture,
//!   taken later in the shader's time, is computed on a background thread once
//!   the window is up.
//! - Each frame turns the two textures slowly in opposite directions and
//!   cross-fades between them, so the liquid churns; colours them through a
//!   lookup table whose phase drifts the way the site's violet-to-cyan band does;
//!   and twinkles the stars. That is a handful of table reads per pixel.
//!
//! At rest (`Pose::default()`) this is the site's static pose (`staticGateTime`),
//! the frame nekko-designs/installer-card-design.html draws.
//!
//! The gate doubles as the progress bar: lit clockwise from the top as far as the
//! install has got, an unlit track beyond. The arc is measured on the screen, not
//! in the turning texture, so progress never moves with the liquid.

use std::f64::consts::PI;
use std::sync::{Arc, OnceLock};

use resvg::tiny_skia::{ColorU8, Pixmap};

use crate::scene::{H, W};

pub const CX: f64 = 320.0;
pub const CY: f64 = 176.0;
/// One unit of the shader's coordinates, in logical pixels.
pub const U: f64 = 330.0;
/// The ring's radius, in units.
pub const R: f64 = 0.34;
/// The site's static pose (`staticGateTime` 1800 ms, times the shader's 0.00016).
const T: f64 = 1800.0 * 0.00016;
/// The second texture's moment: far enough on that its liquid is unrelated.
const T_LATER: f64 = T + 1.7;
/// How soft the arc's ends are, as a share of the full turn.
const EDGE: f64 = 0.02;

/// Angle bins in the polar texture (a power of two, so turning wraps with a mask).
const NA: usize = 1024;
/// Radius bins, one logical pixel each: out to 0.70 units, past where the halo fades to nothing.
const NR: usize = 234;
/// Radius (logical pixels) inside which a pixel samples the texture.
const R_LIMIT: f32 = (NR - 1) as f32;

/// How fast each texture turns, radians a second (clockwise positive), and how
/// long one cross-fade from the first to the second and back takes.
const SPIN_A: f64 = 0.11;
const SPIN_B: f64 = -0.075;
const BLEND_PERIOD: f64 = 9.0;
/// How fast the violet-to-cyan band moves round the ring, radians a second.
/// The site's is 0.96 (`t * 6`); a little calmer suits a window you watch.
const HUE_RATE: f64 = 0.6;

const VIOLET: [f64; 3] = [0.427, 0.369, 0.988];
const CYAN: [f64; 3] = [0.133, 0.827, 0.933];
const ICE: [f64; 3] = [0.647, 0.953, 0.988];

fn smooth(e0: f64, e1: f64, x: f64) -> f64 {
    let t = ((x - e0) / (e1 - e0)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

fn smoothf(e0: f32, e1: f32, x: f32) -> f32 {
    let t = ((x - e0) / (e1 - e0)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

fn hash(x: f64, y: f64) -> f64 {
    let s = (x * 127.1 + y * 311.7).sin() * 43758.5453123;
    s - s.floor()
}

fn noise(x: f64, y: f64) -> f64 {
    let (ix, iy) = (x.floor(), y.floor());
    let (fx, fy) = (x - ix, y - iy);
    let (ux, uy) = (fx * fx * (3.0 - 2.0 * fx), fy * fy * (3.0 - 2.0 * fy));
    let (a, b, c, d) = (
        hash(ix, iy),
        hash(ix + 1.0, iy),
        hash(ix, iy + 1.0),
        hash(ix + 1.0, iy + 1.0),
    );
    let top = a + (b - a) * ux;
    let bot = c + (d - c) * ux;
    top + (bot - top) * uy
}

fn fbm(mut x: f64, mut y: f64) -> f64 {
    let (mut v, mut a) = (0.0, 0.5);
    for _ in 0..4 {
        v += a * noise(x, y);
        x = x * 2.03 + 17.0;
        y = y * 2.03 + 9.2;
        a *= 0.55;
    }
    v
}

fn mix3(a: [f64; 3], b: [f64; 3], k: f64) -> [f64; 3] {
    [
        a[0] + (b[0] - a[0]) * k,
        a[1] + (b[1] - a[1]) * k,
        a[2] + (b[2] - a[2]) * k,
    ]
}

fn rgb(hex: u32) -> [f64; 3] {
    [
        ((hex >> 16) & 255) as f64 / 255.0,
        ((hex >> 8) & 255) as f64 / 255.0,
        (hex & 255) as f64 / 255.0,
    ]
}

fn f32x3(c: [f64; 3]) -> [f32; 3] {
    [c[0] as f32, c[1] as f32, c[2] as f32]
}

/// The shader's raw values at logical (x, y) and shader time `t`:
/// `[ring, halo, core, liquid]`, each 0 to 1.
fn field(x: f64, y: f64, t: f64) -> [f64; 4] {
    let (ux, uy) = ((x - CX) / U, (CY - y) / U);
    let r = ux.hypot(uy);
    let ang = uy.atan2(ux);
    let s = smooth(0.12, 0.28, r);
    let (ox, oy) = (ang.cos() * (1.0 + r * 1.8), ang.sin() * (1.0 + r * 1.8));
    let (px, py) = (ux * 4.0 * (1.0 - s) + ox * s, uy * 4.0 * (1.0 - s) + oy * s);
    let w1 = fbm(px * 2.2 + t * 2.4, py * 2.2 - t * 1.1);
    let w2 = fbm(px * 3.6 - t * 1.7 + w1 * 1.8, py * 3.6 - t * 2.2 + w1 * 1.8);
    let liquid = fbm(px * 2.8 + w2 * 2.2, py * 2.8 + w1 * 1.6 - t * 3.0);
    let d = (r - R - (liquid - 0.5) * 0.045).abs();
    let ring = smooth(0.075, 0.0, d);
    let halo = smooth(0.34, 0.0, d) * 0.32;
    // The site's event horizon, at 0.34 rather than 0.55 so the percentage
    // standing in it stays legible.
    let core = smooth(0.26, 0.0, r) * (0.5 + 0.5 * liquid) * 0.34;
    [ring, halo, core, liquid]
}

/// The faint nebula wash around the gate, premultiplied `[r, g, b, alpha]`.
/// It barely moves on the site, so here it stays put, under the turning ring.
fn nebula(x: f64, y: f64) -> [f64; 4] {
    let (ux, uy) = ((x - CX) / U, (CY - y) / U);
    let r = ux.hypot(uy);
    let neb = fbm(ux * 2.4 + T * 0.8, uy * 2.4 - T * 0.5) * smooth(1.0, 0.35, r) * 0.1;
    let a = neb.min(1.0) * 0.92;
    [neb * VIOLET[0] * a, neb * VIOLET[1] * a, neb * VIOLET[2] * a, a]
}

/// The deep-space base: the DMG's diagonal gradient and the favicon's pools.
fn base(x: f64, y: f64) -> [f64; 3] {
    let (bg0, bg1, bg2) = (rgb(0x060917), rgb(0x0e0e29), rgb(0x061a28));
    let t = ((x / W as f64) * 0.78 + (y / H as f64) * 0.22).clamp(0.0, 1.0);
    let mut c = if t < 0.5 {
        mix3(bg0, bg1, t / 0.5)
    } else {
        mix3(bg1, bg2, (t - 0.5) / 0.5)
    };
    let mut pool = |px: f64, py: f64, rad: f64, col: [f64; 3], alpha: f64| {
        let d = (x - px).hypot(y - py) / rad;
        let s = (1.0 - d).max(0.0).powi(2) * alpha;
        c = mix3(c, col, s);
    };
    let (w, h) = (W as f64, H as f64);
    pool(w * 0.88, h * 0.04, w * 0.62, rgb(0x6d5efc), 0.30);
    pool(w * 0.06, h * 0.98, w * 0.56, rgb(0x22d3ee), 0.16);
    c
}

/// A fixed scatter, so every launch draws the same sky (the design's LCG):
/// `(x, y, radius, alpha)`.
fn stars() -> Vec<(f64, f64, f64, f64)> {
    let mut s: u32 = 0x2f6e2b1;
    let mut rnd = || {
        s = s.wrapping_mul(1664525).wrapping_add(1013904223);
        s as f64 / 4294967296.0
    };
    (0..74)
        .map(|_| {
            let x = rnd() * W as f64;
            let y = rnd() * H as f64;
            let r = 0.35 + rnd() * 0.95;
            let a = 0.22 + rnd() * 0.55;
            (x, y, r, a)
        })
        .collect()
}

/// How fast each star twinkles, radians a second (the site's 0.6 times 0.2 to 1).
/// Drawn from its own stream so the sky above stays the design's.
fn twinkle_rates(n: usize) -> Vec<f32> {
    let mut s: u32 = 0x51f15e;
    (0..n)
        .map(|_| {
            s = s.wrapping_mul(1664525).wrapping_add(1013904223);
            (0.6 * (0.2 + 0.8 * (s as f64 / 4294967296.0))) as f32
        })
        .collect()
}

/// Where (x, y) sits around the ring: 0 at the top, clockwise to 1.
fn sweep(x: f64, y: f64) -> f64 {
    ((x - CX).atan2(-(y - CY)) / (2.0 * PI) + 1.0) % 1.0
}

/// How much the arc's edge applies at (x, y): all of it on the ring, fading
/// into the halo, where the glow brightens with the overall progress instead,
/// so the lit arc never reads as a pie wedge cut through the sky.
fn near(x: f64, y: f64) -> f64 {
    smooth(0.17, 0.05, ((x - CX).hypot(y - CY) / U - R).abs())
}

/// The sweep position where the arc is half lit, for a progress `q`.
pub fn reach(q: f64) -> f64 {
    if q >= 1.0 { 2.0 } else { q * (1.0 + 2.0 * EDGE) - EDGE }
}

/// One polar texture: `[ring, halo, core, liquid]`, radius-major (4 MB).
type Texture = Vec<[f32; 4]>;

fn texture(t: f64) -> Texture {
    let mut tex = vec![[0f32; 4]; NA * NR];
    let threads = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4)
        .clamp(1, 16);
    let rows_per = NR.div_ceil(threads);
    std::thread::scope(|scope| {
        for (band, chunk) in tex.chunks_mut(rows_per * NA).enumerate() {
            scope.spawn(move || {
                for (i, texel) in chunk.iter_mut().enumerate() {
                    let (a, k) = (i % NA, band * rows_per + i / NA);
                    let s = a as f64 / NA as f64 * 2.0 * PI;
                    let rho = k as f64;
                    let v = field(CX + s.sin() * rho, CY - s.cos() * rho, t);
                    *texel = v.map(|c| c as f32);
                }
            });
        }
    });
    tex
}

/// The gate's liquid, the same at every scale: the site's pose, and a later
/// one that arrives from a background thread to churn against it.
pub struct Gate {
    first: Texture,
    second: OnceLock<Texture>,
}

impl Gate {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            first: texture(T),
            second: OnceLock::new(),
        })
    }

    /// Computes the second texture on its own thread, at low priority in
    /// spirit: the card shows and animates without it, and blends it in once ready.
    pub fn churn_later(self: &Arc<Self>) {
        let gate = Arc::clone(self);
        std::thread::spawn(move || gate.churn_now());
    }

    pub fn churn_now(&self) {
        let _ = self.second.get_or_init(|| texture(T_LATER));
    }

    pub fn churning(&self) -> bool {
        self.second.get().is_some()
    }
}

/// Where the gate's idle motion stands. The default is the site's static pose.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Pose {
    /// Seconds of motion so far.
    pub t: f32,
    /// How much of the second texture shows, 0 to 1.
    pub blend: f32,
}

/// The idle motion's clock. It only runs while the card animates, so a pause
/// (minimised, reduced motion) picks up where it left off.
#[derive(Clone, Debug, Default)]
pub struct Ambient {
    t: f64,
    /// When the second texture joined, on this clock.
    churn_from: Option<f64>,
}

impl Ambient {
    pub fn advance(&mut self, dt: f64, gate: &Gate) {
        self.t += dt;
        if self.churn_from.is_none() && gate.churning() {
            self.churn_from = Some(self.t);
        }
    }

    pub fn pose(&self) -> Pose {
        // Starts at 0 whenever the second texture joins, so it fades in.
        let blend = self.churn_from.map_or(0.0, |from| {
            0.5 - 0.5 * (2.0 * PI * (self.t - from) / BLEND_PERIOD).cos()
        });
        Pose {
            t: self.t as f32,
            blend: blend as f32,
        }
    }
}

/// What one device pixel needs each frame, worked out once.
#[derive(Clone, Copy, Default)]
struct Px {
    /// Its place around the ring in angle bins: 0 at the top, clockwise.
    ang: f32,
    /// The texture row just inside its radius (as an index, rows times `NA`),
    /// or `OUTSIDE` beyond the gate; and how far it sits toward the next row.
    row: u32,
    fr: f32,
    /// The sky under the gate (base and nebula, no stars), 0..65535 RGB.
    under: [u16; 3],
    /// The star over it: index in the high byte, coverage (0 for none) in the low.
    star: u16,
    /// `near`, 0..255.
    prox: u8,
}

const OUTSIDE: u32 = u32::MAX;

/// The gate laid over the sky at one device scale, ready to paint any frame.
pub struct Backdrop {
    pub width: u32,
    pub height: u32,
    scale: f64,
    gate: Arc<Gate>,
    px: Vec<Px>,
    twinkle: Vec<f32>,
    /// The violet-to-cyan band, one entry per angle bin of its phase.
    hue: Vec<[f32; 3]>,
}

impl Backdrop {
    pub fn new(scale: f32, gate: Arc<Gate>) -> Self {
        let scale = f64::from(scale);
        let (width, height) = crate::scene::device_size(scale as f32);
        let n = (width * height) as usize;

        // The nebula on a logical-pixel grid (it is soft everywhere), sampled bilinearly.
        let (gw, gh) = (W as usize + 1, H as usize + 1);
        let neb: Vec<[f64; 4]> = (0..gw * gh).map(|i| nebula((i % gw) as f64, (i / gw) as f64)).collect();

        let mut px = vec![Px::default(); n];
        for (j, p) in px.iter_mut().enumerate() {
            let (x, y) = (
                ((j as u32 % width) as f64 + 0.5) / scale,
                ((j as u32 / width) as f64 + 0.5) / scale,
            );
            let (fx, fy) = (x.clamp(0.0, W as f64), y.clamp(0.0, H as f64));
            let (x0, y0) = ((fx.floor() as usize).min(gw - 2), (fy.floor() as usize).min(gh - 2));
            let (tx, ty) = (fx - x0 as f64, fy - y0 as f64);
            let at = |gx: usize, gy: usize| &neb[gy * gw + gx];
            let mut v = [0.0f64; 4];
            for (k, item) in v.iter_mut().enumerate() {
                let top = at(x0, y0)[k] * (1.0 - tx) + at(x0 + 1, y0)[k] * tx;
                let bot = at(x0, y0 + 1)[k] * (1.0 - tx) + at(x0 + 1, y0 + 1)[k] * tx;
                *item = top * (1.0 - ty) + bot * ty;
            }
            let b = base(x, y);
            for i in 0..3 {
                p.under[i] = ((v[i] + b[i] * (1.0 - v[3])).clamp(0.0, 1.0) * 65535.0).round() as u16;
            }
            p.ang = (sweep(x, y) * NA as f64) as f32;
            let rho = (x - CX).hypot(y - CY) as f32;
            (p.row, p.fr) = if rho < R_LIMIT {
                ((rho as u32) * NA as u32, rho.fract())
            } else {
                (OUTSIDE, 0.0)
            };
            p.prox = (near(x, y) * 255.0).round() as u8;
        }

        let sky = stars();
        for (id, &(sx, sy, sr, sa)) in sky.iter().enumerate() {
            let reach = sr + 1.0;
            let (x0, x1) = (
                ((sx - reach) * scale).floor().max(0.0) as u32,
                ((sx + reach) * scale).ceil() as u32,
            );
            let (y0, y1) = (
                ((sy - reach) * scale).floor().max(0.0) as u32,
                ((sy + reach) * scale).ceil() as u32,
            );
            for dy in y0..y1.min(height) {
                for dx in x0..x1.min(width) {
                    let (x, y) = ((f64::from(dx) + 0.5) / scale, (f64::from(dy) + 0.5) / scale);
                    let d = (x - sx).hypot(y - sy);
                    let k = (((sr + 0.5 / scale - d) * scale).clamp(0.0, 1.0) * sa * 255.0).round() as u16;
                    let p = &mut px[(dy * width + dx) as usize];
                    if k > p.star & 255 {
                        p.star = ((id as u16) << 8) | k;
                    }
                }
            }
        }

        let hue = (0..NA)
            .map(|i| {
                let s = (i as f64 / NA as f64 * 2.0 * PI).sin();
                f32x3(mix3(VIOLET, CYAN, 0.5 + 0.5 * s))
            })
            .collect();

        Self {
            width,
            height,
            scale,
            gate,
            px,
            twinkle: twinkle_rates(sky.len()),
            hue,
        }
    }

    /// The background for a progress `q` (0 to 1) at `pose` into `pixmap`, which
    /// must be this backdrop's size. `failed` shows the dark track only.
    pub fn paint(&self, q: f32, failed: bool, pose: Pose, pixmap: &mut Pixmap) {
        let q = if failed { 0.0 } else { f64::from(q).clamp(0.0, 1.0) };
        let reach_at = reach(q);
        let t = f64::from(pose.t);
        let bins = NA as f64 / (2.0 * PI);
        // Each texture's turn, and the band's phase, in angle bins.
        let turn_a = (t * SPIN_A * bins).rem_euclid(NA as f64) as f32;
        let turn_b = (t * SPIN_B * bins).rem_euclid(NA as f64) as f32;
        // The band is sin(ang + 4 liquid + 6 T): ang is a quarter turn less the sweep.
        let hue_at = ((NA as f64 / 4.0 + (T * 6.0 + t * HUE_RATE) * bins).rem_euclid(NA as f64)) as f32;
        let liquid_bins = (4.0 * bins) as f32;
        // Mid cross-fade both textures are read; at either end, only the one showing.
        let blend = pose.blend.clamp(0.0, 1.0);
        let (first, second, blend, turn_a, turn_b) = match self.gate.second.get() {
            Some(second) if blend > 0.998 => (second, None, 0.0, turn_b, turn_b),
            Some(second) if blend > 0.002 => (&self.gate.first, Some(second), blend, turn_a, turn_b),
            _ => (&self.gate.first, None, 0.0, turn_a, turn_b),
        };
        // At rest every star shines as the design draws it; then each dims and
        // returns on its own slow beat.
        let twinkle: Vec<f32> = self
            .twinkle
            .iter()
            .map(|rate| 1.0 - 0.65 * (pose.t * rate).sin().abs())
            .collect();
        let (qf, reach_f, edge) = (q as f32, reach_at as f32, EDGE as f32);
        let full = q >= 1.0;
        let (star_col, ice, cyan) = (f32x3(rgb(0xcdd8ff)), f32x3(ICE), f32x3(CYAN));
        const INV16: f32 = 1.0 / 65535.0;
        let hue_mask = NA as i32 - 1;

        let width = self.width as usize;
        let rows = pixmap.pixels_mut().chunks_mut(width).zip(self.px.chunks(width));
        for (dy, (out_row, px_row)) in rows.enumerate() {
            for (dx, (out, p)) in out_row.iter_mut().zip(px_row).enumerate() {
                let mut c = p.under.map(|v| v as f32 * INV16);
                if p.star & 255 != 0 {
                    let k = (p.star & 255) as f32 / 255.0 * twinkle[(p.star >> 8) as usize];
                    for i in 0..3 {
                        c[i] += (star_col[i] - c[i]) * k;
                    }
                }

                if p.row != OUTSIDE {
                    let sb = p.ang;
                    // How lit this pixel is: the arc on the ring, the overall progress in the halo.
                    let m = if p.prox == 0 {
                        qf
                    } else {
                        let f = sb * (1.0 / NA as f32);
                        let start = if full || f >= 1.5 * edge {
                            1.0
                        } else {
                            smoothf(0.0, 1.5 * edge, f)
                        };
                        let arc = ((reach_f - f) / edge + 0.5).clamp(0.0, 1.0) * start;
                        qf + (arc - qf) * (p.prox as f32 * (1.0 / 255.0))
                    };

                    let mut v = sample(first, sb - turn_a, p.row as usize, p.fr);
                    if let Some(second) = second {
                        let w = sample(second, sb - turn_b, p.row as usize, p.fr);
                        for i in 0..4 {
                            v[i] += (w[i] - v[i]) * blend;
                        }
                    }
                    let [ring, halo, core, liquid] = v;
                    // The lit and dim layers differ only in how much each part shows.
                    let (kr, kh, kc) = (0.2 + 0.8 * m, 0.42 + 0.58 * m, 0.55 + 0.45 * m);
                    let band = &self.hue[((hue_at - sb + liquid * liquid_bins) as i32 & hue_mask) as usize];
                    let crest_k = liquid * liquid * liquid;
                    let a = (ring * kr + halo * kh + core * kc * 0.9).min(1.0) * 0.92;
                    for i in 0..3 {
                        let crest = band[i] + (ice[i] - band[i]) * crest_k;
                        let core_col = cyan[i] + (ice[i] - cyan[i]) * liquid;
                        let col = ring * kr * crest * 1.15 + halo * kh * band[i] + core * kc * core_col;
                        c[i] = col * a + c[i] * (1.0 - a);
                    }
                }

                // Ordered dither, so 8-bit steps never show as rings in the glow.
                let dither = (((dx * 7 + dy * 13) & 15) as f32 * (1.0 / 16.0) - 0.5) * (1.0 / 255.0);
                let o = c.map(|v| ((v + dither).clamp(0.0, 1.0) * 255.0 + 0.5) as u8);
                *out = ColorU8::from_rgba(o[0], o[1], o[2], 255).premultiply();
            }
        }

        // The leading spark, over its own small box.
        if q > 0.004 && q < 0.999 {
            let a = reach_at * 2.0 * PI;
            let (sx, sy) = ((CX + a.sin() * R * U) * self.scale, (CY - a.cos() * R * U) * self.scale);
            let span = 60.0 * self.scale;
            let (x0, x1) = ((sx - span).max(0.0) as usize, ((sx + span) as usize).min(width));
            let (y0, y1) = (
                (sy - span).max(0.0) as usize,
                ((sy + span) as usize).min(self.height as usize),
            );
            let inv_scale2 = 1.0 / (self.scale * self.scale);
            let pixels = pixmap.pixels_mut();
            for dy in y0..y1 {
                for dx in x0..x1 {
                    let d2 = ((dx as f64 + 0.5 - sx).powi(2) + (dy as f64 + 0.5 - sy).powi(2)) * inv_scale2;
                    let glint =
                        ((-d2 / (2.0 * 11.0 * 11.0)).exp() * 0.45 + (-d2 / (2.0 * 3.2 * 3.2)).exp() * 0.7).min(1.0);
                    if glint < 0.002 {
                        continue;
                    }
                    let px = &mut pixels[dy * width + dx];
                    let c = [px.red(), px.green(), px.blue()];
                    let o: [u8; 3] = std::array::from_fn(|i| {
                        let v = f64::from(c[i]) / 255.0;
                        ((v + (f64::from(ice[i]) - v) * glint).clamp(0.0, 1.0) * 255.0).round() as u8
                    });
                    *px = ColorU8::from_rgba(o[0], o[1], o[2], 255).premultiply();
                }
            }
        }
    }
}

/// A texture's values at angle `a` (bins, any value: it wraps), between
/// radius row `row` and the next, `fr` of the way, bilinearly.
#[inline]
fn sample(tex: &Texture, a: f32, row: usize, fr: f32) -> [f32; 4] {
    let af = a.floor();
    let fa = a - af;
    let mask = NA as i32 - 1;
    let i0 = (af as i32 & mask) as usize;
    let i1 = ((af as i32 + 1) & mask) as usize;
    let (t00, t01, t10, t11) = (tex[row + i0], tex[row + i1], tex[row + NA + i0], tex[row + NA + i1]);
    let mut out = [0f32; 4];
    for (i, o) in out.iter_mut().enumerate() {
        let top = t00[i] + (t01[i] - t00[i]) * fa;
        let bot = t10[i] + (t11[i] - t10[i]) * fa;
        *o = top + (bot - top) * fr;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sum(p: &Pixmap, x: u32, y: u32) -> u32 {
        let c = p.pixel(x, y).unwrap();
        u32::from(c.red()) + u32::from(c.green()) + u32::from(c.blue())
    }

    fn on_ring(deg: f64) -> (u32, u32) {
        let a = deg.to_radians();
        ((CX + a.sin() * R * U) as u32, (CY - a.cos() * R * U) as u32)
    }

    #[test]
    fn the_noise_matches_the_design_page() {
        // Reference values from the design page's JavaScript (node, f64). The
        // hash multiplies a sine by 43758, so a different sine rounds here first.
        assert!((hash(3.0, 4.0) - 0.408_637_011_390_965_2).abs() < 1e-8);
        assert!((noise(1.25, 2.5) - 0.460_003_371_791_771_1).abs() < 1e-8);
        assert!((fbm(0.3, 0.7) - 0.475_070_931_412_780_7).abs() < 1e-8);
    }

    /// The site's shader at one logical pixel, straight from its formula, over
    /// the sky: the frame the design page draws.
    fn reference(x: f64, y: f64) -> [f64; 3] {
        let [ring, halo, core, liquid] = field(x, y, T);
        let (ux, uy) = ((x - CX) / U, (CY - y) / U);
        let r = ux.hypot(uy);
        let ang = uy.atan2(ux);
        let neb = fbm(ux * 2.4 + T * 0.8, uy * 2.4 - T * 0.5) * smooth(1.0, 0.35, r) * 0.1;
        let ring_col = mix3(VIOLET, CYAN, 0.5 + 0.5 * (ang + liquid * 4.0 + T * 6.0).sin());
        let crest = mix3(ring_col, ICE, liquid.powi(3));
        let core_col = mix3(CYAN, ICE, liquid);
        let a = (ring + halo + core * 0.9 + neb).min(1.0) * 0.92;
        let b = base(x, y);
        let mut out = [0.0; 3];
        for i in 0..3 {
            let col = ring * crest[i] * 1.15 + halo * ring_col[i] + core * core_col[i] + neb * VIOLET[i];
            out[i] = (col * a + b[i] * (1.0 - a)).clamp(0.0, 1.0);
        }
        out
    }

    #[test]
    fn at_rest_it_draws_the_sites_static_gate() {
        let b = Backdrop::new(1.0, Gate::new());
        let mut p = Pixmap::new(b.width, b.height).unwrap();
        b.paint(1.0, false, Pose::default(), &mut p);
        let mut worst = 0.0f64;
        for (x, y) in [
            (320, 176),
            (320, 64),
            (432, 176),
            (250, 260),
            (300, 120),
            (100, 400),
            (560, 60),
        ] {
            if b.px[(y * b.width + x) as usize].star & 255 != 0 {
                continue;
            }
            let want = reference(f64::from(x) + 0.5, f64::from(y) + 0.5);
            let got = p.pixel(x, y).unwrap();
            for (i, g) in [got.red(), got.green(), got.blue()].into_iter().enumerate() {
                worst = worst.max((f64::from(g) / 255.0 - want[i]).abs());
            }
        }
        assert!(worst < 10.0 / 255.0, "off the shader by {:.1} levels", worst * 255.0);
    }

    #[test]
    fn progress_lights_the_ring_clockwise_from_the_top() {
        let b = Backdrop::new(1.0, Gate::new());
        let mut p = Pixmap::new(b.width, b.height).unwrap();
        let ring = |p: &Pixmap, deg: f64| {
            let (x, y) = on_ring(deg);
            sum(p, x, y)
        };
        b.paint(0.5, false, Pose::default(), &mut p);
        let (right, left) = (ring(&p, 90.0), ring(&p, 270.0));
        assert!(right > left + 120, "the lit half is the right one: {right} vs {left}");
        // The liquid turns, the arc does not.
        let moved = Pose { t: 7.0, blend: 0.0 };
        b.paint(0.5, false, moved, &mut p);
        assert!(
            ring(&p, 90.0) > ring(&p, 270.0) + 120,
            "the arc stays put as the ring turns"
        );
        b.paint(1.0, false, Pose::default(), &mut p);
        assert!(ring(&p, 270.0) > left + 120, "a full ring lights the left too");
        b.paint(1.0, true, Pose::default(), &mut p);
        assert!(ring(&p, 90.0) < right, "a failure goes dark");
        // The corners stay deep space whatever the progress.
        let corner = p.pixel(3, H as u32 - 3).unwrap();
        assert!(corner.red() < 40 && corner.green() < 60, "corner: {corner:?}");
    }

    #[test]
    fn the_gate_moves_and_the_far_sky_does_not() {
        let gate = Gate::new();
        gate.churn_now();
        let b = Backdrop::new(1.0, gate.clone());
        let (mut rest, mut later) = (
            Pixmap::new(b.width, b.height).unwrap(),
            Pixmap::new(b.width, b.height).unwrap(),
        );
        b.paint(1.0, false, Pose::default(), &mut rest);
        let mut ambient = Ambient::default();
        ambient.advance(4.0, &gate);
        ambient.advance(2.5, &gate);
        let pose = ambient.pose();
        assert!(
            pose.blend > 0.2 && pose.blend < 0.8,
            "the second texture is fading in: {}",
            pose.blend
        );
        b.paint(1.0, false, pose, &mut later);
        let changed = (0..360)
            .step_by(10)
            .filter(|&deg| {
                let (x, y) = on_ring(f64::from(deg));
                sum(&rest, x, y).abs_diff(sum(&later, x, y)) > 12
            })
            .count();
        assert!(changed > 12, "the ring should move: {changed} of 36 points changed");
        // Beyond the halo nothing but the stars moves.
        let (x, y) = (8, 432);
        assert_eq!(b.px[(y * b.width + x) as usize].star & 255, 0);
        assert_eq!(rest.pixel(x, y), later.pixel(x, y));
    }

    #[test]
    #[ignore]
    fn zz_timing() {
        let t = std::time::Instant::now();
        let gate = Gate::new();
        println!("gate {:?}", t.elapsed());
        let t = std::time::Instant::now();
        gate.churn_now();
        println!("second {:?}", t.elapsed());
        for scale in [1.0f32, 1.5, 2.0] {
            let t = std::time::Instant::now();
            let b = Backdrop::new(scale, gate.clone());
            let build = t.elapsed();
            let mut p = Pixmap::new(b.width, b.height).unwrap();
            let t = std::time::Instant::now();
            for i in 0..30 {
                let pose = Pose {
                    t: i as f32 * 0.033,
                    blend: 0.5,
                };
                b.paint(0.5, false, pose, &mut p);
            }
            println!("scale {scale}: build {build:?}, paint {:?}", t.elapsed() / 30);
        }
    }
}
