//! The card's full-bleed background: hypergate.app's hero gate.
//!
//! The site draws its liquid warp ring in a WebGL shader (apps/site/src/main.ts,
//! `FRAG`); this is the same function at the site's static pose, evaluated on the
//! CPU, over the DMG's deep-space gradient, the favicon's two corner pools and a
//! fixed starfield. nekko-designs/installer-card-design.html runs the identical
//! math in JavaScript, so the design and the installer draw the same pixels.
//!
//! The gate doubles as the progress bar. It is computed once as two layers, lit
//! (the site's hero ring) and dim (an unlit track), and every frame mixes them
//! by how far round the ring the install has got. Mixing is cheap; the field is
//! not, so it is evaluated on a logical-pixel grid (it is soft everywhere) and
//! sampled bilinearly, on every core.

use std::f64::consts::PI;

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
/// How soft the arc's ends are, as a share of the full turn.
const EDGE: f64 = 0.02;

const VIOLET: [f64; 3] = [0.427, 0.369, 0.988];
const CYAN: [f64; 3] = [0.133, 0.827, 0.933];
const ICE: [f64; 3] = [0.647, 0.953, 0.988];

fn smooth(e0: f64, e1: f64, x: f64) -> f64 {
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

/// The gate at logical (x, y) as two premultiplied layers, `[lit, dim]`, each
/// `[r, g, b, alpha]`: composite as `rgb + base * (1 - alpha)`.
fn gate(x: f64, y: f64) -> [[f64; 4]; 2] {
    let (ux, uy) = ((x - CX) / U, (CY - y) / U);
    let r = ux.hypot(uy);
    let ang = uy.atan2(ux);
    let s = smooth(0.12, 0.28, r);
    let (ox, oy) = (ang.cos() * (1.0 + r * 1.8), ang.sin() * (1.0 + r * 1.8));
    let (px, py) = (ux * 4.0 * (1.0 - s) + ox * s, uy * 4.0 * (1.0 - s) + oy * s);
    let w1 = fbm(px * 2.2 + T * 2.4, py * 2.2 - T * 1.1);
    let w2 = fbm(px * 3.6 - T * 1.7 + w1 * 1.8, py * 3.6 - T * 2.2 + w1 * 1.8);
    let liquid = fbm(px * 2.8 + w2 * 2.2, py * 2.8 + w1 * 1.6 - T * 3.0);
    let d = (r - R - (liquid - 0.5) * 0.045).abs();
    let ring = smooth(0.075, 0.0, d);
    let halo = smooth(0.34, 0.0, d) * 0.32;
    // The site's event horizon, at 0.34 rather than 0.55 so the percentage
    // standing in it stays legible.
    let core = smooth(0.26, 0.0, r) * (0.5 + 0.5 * liquid) * 0.34;
    let neb = fbm(ux * 2.4 + T * 0.8, uy * 2.4 - T * 0.5) * smooth(1.0, 0.35, r) * 0.1;
    let ring_col = mix3(VIOLET, CYAN, 0.5 + 0.5 * (ang + liquid * 4.0 + T * 6.0).sin());
    let crest = mix3(ring_col, ICE, liquid.powi(3));
    let core_col = mix3(CYAN, ICE, liquid);
    let layer = |kr: f64, kh: f64, kc: f64| {
        let a = (ring * kr + halo * kh + core * kc * 0.9 + neb).min(1.0) * 0.92;
        let mut out = [0.0; 4];
        for i in 0..3 {
            let col = ring * kr * crest[i] * 1.15 + halo * kh * ring_col[i] + core * kc * core_col[i] + neb * VIOLET[i];
            out[i] = col * a;
        }
        out[3] = a;
        out
    };
    [layer(1.0, 1.0, 1.0), layer(0.2, 0.42, 0.55)]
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

/// A fixed scatter, so every launch draws the same sky (the design's LCG).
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

/// Both layers at one device scale, ready to mix.
pub struct Backdrop {
    pub width: u32,
    pub height: u32,
    scale: f64,
    /// lit and dim RGB, 0..65535, interleaved per pixel: [lr, lg, lb, dr, dg, db].
    layers: Vec<u16>,
    /// `sweep`, 0..65535.
    frac: Vec<u16>,
    /// `near`, 0..255.
    prox: Vec<u8>,
}

impl Backdrop {
    pub fn new(scale: f32) -> Self {
        let scale = f64::from(scale);
        let (width, height) = crate::scene::device_size(scale as f32);
        let (gw, gh) = (W as usize + 1, H as usize + 1);

        // The gate on a logical-pixel grid, one band of rows per core.
        let mut grid = vec![[[0.0f64; 4]; 2]; gw * gh];
        let threads = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(4)
            .clamp(1, 16);
        let rows_per = gh.div_ceil(threads);
        std::thread::scope(|scope| {
            for (band, chunk) in grid.chunks_mut(rows_per * gw).enumerate() {
                scope.spawn(move || {
                    for (i, cell) in chunk.iter_mut().enumerate() {
                        let (gx, gy) = (i % gw, band * rows_per + i / gw);
                        *cell = gate(gx as f64, gy as f64);
                    }
                });
            }
        });

        // The base and the stars per device pixel, the gate sampled over them.
        let n = (width * height) as usize;
        let mut base_px = vec![[0.0f64; 3]; n];
        for (j, px) in base_px.iter_mut().enumerate() {
            let (dx, dy) = ((j as u32 % width) as f64 + 0.5, (j as u32 / width) as f64 + 0.5);
            *px = base(dx / scale, dy / scale);
        }
        let star = rgb(0xcdd8ff);
        for (sx, sy, sr, sa) in stars() {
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
                    let k = ((sr + 0.5 / scale - d) * scale).clamp(0.0, 1.0) * sa;
                    if k > 0.0 {
                        let px = &mut base_px[(dy * width + dx) as usize];
                        *px = mix3(*px, star, k);
                    }
                }
            }
        }

        let mut layers = vec![0u16; n * 6];
        let mut frac = vec![0u16; n];
        let mut prox = vec![0u8; n];
        for j in 0..n {
            let (x, y) = (
                ((j as u32 % width) as f64 + 0.5) / scale,
                ((j as u32 / width) as f64 + 0.5) / scale,
            );
            let (fx, fy) = (x.clamp(0.0, W as f64), y.clamp(0.0, H as f64));
            let (x0, y0) = ((fx.floor() as usize).min(gw - 2), (fy.floor() as usize).min(gh - 2));
            let (tx, ty) = (fx - x0 as f64, fy - y0 as f64);
            let at = |gx: usize, gy: usize| &grid[gy * gw + gx];
            let b = base_px[j];
            for layer in 0..2 {
                let mut v = [0.0f64; 4];
                for (k, item) in v.iter_mut().enumerate() {
                    let top = at(x0, y0)[layer][k] * (1.0 - tx) + at(x0 + 1, y0)[layer][k] * tx;
                    let bot = at(x0, y0 + 1)[layer][k] * (1.0 - tx) + at(x0 + 1, y0 + 1)[layer][k] * tx;
                    *item = top * (1.0 - ty) + bot * ty;
                }
                for i in 0..3 {
                    let c = (v[i] + b[i] * (1.0 - v[3])).clamp(0.0, 1.0);
                    layers[j * 6 + layer * 3 + i] = (c * 65535.0).round() as u16;
                }
            }
            frac[j] = (sweep(x, y) * 65535.0).round() as u16;
            prox[j] = (near(x, y) * 255.0).round() as u8;
        }
        Self {
            width,
            height,
            scale,
            layers,
            frac,
            prox,
        }
    }

    /// The background for a progress `q` (0 to 1) into `pixmap`, which must be
    /// this backdrop's size. `failed` shows the dark track only.
    pub fn paint(&self, q: f32, failed: bool, pixmap: &mut Pixmap) {
        let q = if failed { 0.0 } else { f64::from(q).clamp(0.0, 1.0) };
        let reach = reach(q);
        let width = self.width;
        // The leading spark, in device pixels, and the box it can touch.
        let spark = (q > 0.004 && q < 0.999).then(|| {
            let a = reach * 2.0 * PI;
            let (sx, sy) = ((CX + a.sin() * R * U) * self.scale, (CY - a.cos() * R * U) * self.scale);
            (sx, sy)
        });
        for (j, px) in pixmap.pixels_mut().iter_mut().enumerate() {
            let f = f64::from(self.frac[j]) / 65535.0;
            let start = if q >= 1.0 { 1.0 } else { smooth(0.0, 1.5 * EDGE, f) };
            let arc = ((reach - f) / EDGE + 0.5).clamp(0.0, 1.0) * start;
            let m = q + (arc - q) * (f64::from(self.prox[j]) / 255.0);
            let (dx, dy) = (j as u32 % width, j as u32 / width);
            let glint = match spark {
                Some((sx, sy)) => {
                    let d2 = ((f64::from(dx) + 0.5 - sx).powi(2) + (f64::from(dy) + 0.5 - sy).powi(2))
                        / (self.scale * self.scale);
                    if d2 < 60.0 * 60.0 {
                        ((-d2 / (2.0 * 11.0 * 11.0)).exp() * 0.45 + (-d2 / (2.0 * 3.2 * 3.2)).exp() * 0.7).min(1.0)
                    } else {
                        0.0
                    }
                }
                None => 0.0,
            };
            // Ordered dither, so 8-bit steps never show as rings in the glow.
            let dither = (f64::from((dx * 7 + dy * 13) % 16) / 16.0 - 0.5) / 255.0;
            let mut c = [0u8; 3];
            for (i, out) in c.iter_mut().enumerate() {
                let lit = f64::from(self.layers[j * 6 + i]) / 65535.0;
                let dim = f64::from(self.layers[j * 6 + 3 + i]) / 65535.0;
                let v = dim + (lit - dim) * m;
                let v = v + (ICE[i] - v) * glint + dither;
                *out = (v.clamp(0.0, 1.0) * 255.0).round() as u8;
            }
            *px = ColorU8::from_rgba(c[0], c[1], c[2], 255).premultiply();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_noise_matches_the_design_page() {
        // Reference values from the design page's JavaScript (node, f64). The
        // hash multiplies a sine by 43758, so a different sine rounds here first.
        assert!((hash(3.0, 4.0) - 0.408_637_011_390_965_2).abs() < 1e-8);
        assert!((noise(1.25, 2.5) - 0.460_003_371_791_771_1).abs() < 1e-8);
        assert!((fbm(0.3, 0.7) - 0.475_070_931_412_780_7).abs() < 1e-8);
    }

    #[test]
    fn progress_lights_the_ring_clockwise_from_the_top() {
        let b = Backdrop::new(1.0);
        let mut p = Pixmap::new(b.width, b.height).unwrap();
        let ring = |p: &Pixmap, deg: f64| {
            let a = deg.to_radians();
            let (x, y) = ((CX + a.sin() * R * U) as u32, (CY - a.cos() * R * U) as u32);
            let c = p.pixel(x, y).unwrap();
            u32::from(c.red()) + u32::from(c.green()) + u32::from(c.blue())
        };
        b.paint(0.5, false, &mut p);
        let (right, left) = (ring(&p, 90.0), ring(&p, 270.0));
        assert!(right > left + 120, "the lit half is the right one: {right} vs {left}");
        b.paint(1.0, false, &mut p);
        assert!(ring(&p, 270.0) > left + 120, "a full ring lights the left too");
        b.paint(1.0, true, &mut p);
        assert!(ring(&p, 90.0) < right, "a failure goes dark");
        // The corners stay deep space whatever the progress.
        let corner = p.pixel(3, H as u32 - 3).unwrap();
        assert!(corner.red() < 40 && corner.green() < 60, "corner: {corner:?}");
    }
}
