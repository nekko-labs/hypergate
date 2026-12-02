//! Colored desktop icons come from `assets/hypergate-mark.svg`: the favicon's
//! gate without its tile, since a taskbar, tray or Start menu draws its own
//! backdrop. The macOS status item keeps its own monochrome, system-tinted ring.

use tray_icon::Icon;

const ICO: &[u8] = include_bytes!("../assets/hypergate.ico");
/// The tray icon off Windows: the macOS template, and what Linux trays scale.
#[cfg(any(not(windows), test))]
const SIZE: u32 = 32;

/// The frames `scripts/gen-icon.mjs` renders, smallest first: every size
/// Windows asks for at 100/125/150/200% scaling, so the system can be handed
/// pixels it draws as-is instead of resampling one large bitmap into a blur.
#[cfg(any(windows, test))]
const SIZES: [u32; 12] = [16, 20, 24, 30, 32, 36, 40, 48, 64, 96, 128, 256];

/// The smallest frame covering `logical` pixels at `scale`. Rounding up means
/// the system only ever shrinks a frame, which stays sharp; enlarging blurs.
#[cfg(any(windows, test))]
fn frame_for(logical: u32, scale: f64) -> u32 {
    let want = (logical as f64 * scale.max(1.0)).round() as u32;
    SIZES.into_iter().find(|&size| size >= want).unwrap_or(256)
}

/// Our generated ICO uses 32-bit uncompressed DIBs. Reuse those frames for
/// native UI icons instead of bundling separate rasters or drawing a second mark.
fn rgba_at(size: u32) -> Vec<u8> {
    let count = u16::from_le_bytes([ICO[4], ICO[5]]) as usize;
    let dimension = (size % 256) as u8;
    let entry = ICO[6..6 + count * 16]
        .as_chunks::<16>()
        .0
        .iter()
        .find(|entry| entry[0] == dimension && entry[1] == dimension)
        .expect("the generated asset includes the requested icon size");
    let start = u32::from_le_bytes(entry[12..16].try_into().unwrap()) as usize + 40;
    let stride = size as usize * 4;
    let pixels = &ICO[start..start + stride * size as usize];
    let mut rgba = Vec::with_capacity(pixels.len());
    for row in pixels.rchunks_exact(stride) {
        for bgra in row.as_chunks::<4>().0 {
            rgba.extend_from_slice(&[bgra[2], bgra[1], bgra[0], bgra[3]]);
        }
    }
    rgba
}

/// Preserve the unbacked ring that AppKit tints for the current menu bar.
#[cfg(any(target_os = "macos", test))]
fn template_rgba() -> Vec<u8> {
    fn smoothstep(start: f32, end: f32, x: f32) -> f32 {
        let t = ((x - start) / (end - start)).clamp(0.0, 1.0);
        t * t * (3.0 - 2.0 * t)
    }
    let mut out = Vec::with_capacity((SIZE * SIZE * 4) as usize);
    for y in 0..SIZE {
        for x in 0..SIZE {
            let mut alpha = 0.0;
            for sy in 0..3 {
                for sx in 0..3 {
                    let dx = x as f32 + (sx as f32 + 0.5) / 3.0 - 16.0;
                    let dy = y as f32 + (sy as f32 + 0.5) / 3.0 - 16.0;
                    let r = (dx * dx + dy * dy).sqrt();
                    alpha += smoothstep(8.8, 9.8, r) * (1.0 - smoothstep(14.2 - 1.0, 14.2, r));
                }
            }
            out.extend_from_slice(&[0, 0, 0, (alpha / 9.0 * 255.0).round() as u8]);
        }
    }
    out
}

/// `scale` is the primary display's scale factor. Windows draws the
/// notification area at its 16px small-icon size times that, so the icon is the
/// exact frame; Linux trays scale whatever they get, and macOS uses the template.
pub fn tray_icon(#[allow(unused)] scale: f64) -> Result<Icon, String> {
    #[cfg(target_os = "macos")]
    let (rgba, size) = (template_rgba(), SIZE);
    #[cfg(windows)]
    let size = frame_for(16, scale);
    #[cfg(not(any(target_os = "macos", windows)))]
    let size = SIZE;
    #[cfg(not(target_os = "macos"))]
    let rgba = rgba_at(size);
    Icon::from_rgba(rgba, size, size).map_err(|e| format!("could not build the tray icon: {e}"))
}

fn native_icon(size: u32) -> Result<tao::window::Icon, String> {
    tao::window::Icon::from_rgba(rgba_at(size), size, size).map_err(|e| format!("could not build the window icon: {e}"))
}

/// The window's own icon (`ICON_SMALL` on Windows: Alt+Tab and the title bar
/// area) at the window's scale. Linux docks scale it, so they get a large one.
pub fn window_icon(#[allow(unused)] scale: f64) -> Result<tao::window::Icon, String> {
    #[cfg(windows)]
    return native_icon(frame_for(16, scale));
    #[cfg(not(windows))]
    native_icon(64)
}

/// The taskbar button's icon (`ICON_BIG`). Windows 10 and 11 draw taskbar
/// buttons at 24px times the display scale.
#[cfg(windows)]
pub fn taskbar_icon(scale: f64) -> Result<tao::window::Icon, String> {
    native_icon(frame_for(24, scale))
}

#[cfg(target_os = "macos")]
pub fn menu_icon() -> Result<muda::Icon, String> {
    const MENU_SIZE: u32 = 128;
    muda::Icon::from_rgba(rgba_at(MENU_SIZE), MENU_SIZE, MENU_SIZE)
        .map_err(|e| format!("could not build the menu icon: {e}"))
}

pub fn ico_bytes() -> Vec<u8> {
    ICO.to_vec()
}

/// Used by the Linux shortcut and icon theme.
pub fn svg() -> String {
    include_str!("../../site/public/favicon.svg").to_owned()
}

pub fn is_template() -> bool {
    cfg!(target_os = "macos")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_colored_icon_is_a_ring_on_nothing() {
        for size in SIZES {
            let buf = rgba_at(size);
            assert_eq!(buf.len(), (size * size * 4) as usize);
            let px = |x: u32, y: u32| &buf[((y * size + x) * 4) as usize..][..4];
            assert_eq!(px(0, 0), &[0; 4], "transparent corner at {size}px");
            assert_eq!(px(size / 2, size / 2)[3], 0, "open center at {size}px");
            // Due right of center, mid-ring (radius 38 of 100): solid and cyan.
            let ring = px(size / 2 + size * 38 / 100, size / 2);
            assert_eq!(ring[3], 255, "opaque ring at {size}px");
            assert!(ring[1] > 100 && ring[2] > 125, "cyan ring at {size}px");
        }
    }

    #[test]
    fn picks_a_frame_the_system_only_has_to_shrink() {
        assert_eq!(frame_for(16, 1.0), 16);
        assert_eq!(frame_for(16, 1.25), 20);
        assert_eq!(frame_for(24, 1.25), 30);
        assert_eq!(frame_for(24, 1.5), 36);
        assert_eq!(frame_for(24, 1.75), 48, "42px is drawn from the 48px frame");
        assert_eq!(frame_for(24, 2.0), 48);
        assert_eq!(frame_for(16, 0.5), 16, "never below the base size");
        assert_eq!(frame_for(256, 4.0), 256);
    }

    #[test]
    fn the_template_remains_an_unbacked_monochrome_ring() {
        let rgba = template_rgba();
        let alpha = |x, y| rgba[((y * SIZE + x) * 4 + 3) as usize];
        assert!(rgba.as_chunks::<4>().0.iter().all(|rgba| rgba[..3] == [0; 3]));
        assert_eq!(alpha(0, 0), 0);
        assert_eq!(alpha(16, 16), 0);
        assert!(alpha(27, 16) > 200);
    }

    #[test]
    fn linux_uses_the_same_svg_as_the_browser() {
        assert_eq!(svg(), include_str!("../../web/public/favicon.svg"));
    }

    #[test]
    fn writes_a_well_formed_ico() {
        let ico = ico_bytes();
        let u16at = |i: usize| u16::from_le_bytes([ico[i], ico[i + 1]]);
        let u32at = |i: usize| u32::from_le_bytes([ico[i], ico[i + 1], ico[i + 2], ico[i + 3]]);
        let i32at = |i: usize| i32::from_le_bytes([ico[i], ico[i + 1], ico[i + 2], ico[i + 3]]);

        assert_eq!(u16at(0), 0, "reserved");
        assert_eq!(u16at(2), 1, "type 1 = icon");
        let count = u16at(4) as usize;
        assert_eq!(count, SIZES.len());

        for (i, &size) in SIZES.iter().enumerate() {
            let e = 6 + i * 16;
            // 256 does not fit in the one-byte dimension field and is encoded as 0.
            let expected_dim = if size >= 256 { 0 } else { size as u8 };
            assert_eq!(ico[e], expected_dim, "{size}px width field");
            assert_eq!(ico[e + 1], expected_dim, "{size}px height field");
            assert_eq!(u16at(e + 6), 32, "{size}px bit depth");

            let len = u32at(e + 8) as usize;
            let off = u32at(e + 12) as usize;
            assert!(off + len <= ico.len(), "{size}px payload runs past the end");

            // The DIB header: width as-is, height doubled for the AND mask.
            assert_eq!(u32at(off), 40, "{size}px BITMAPINFOHEADER size");
            assert_eq!(i32at(off + 4), size as i32, "{size}px biWidth");
            assert_eq!(i32at(off + 8), size as i32 * 2, "{size}px biHeight");

            let mask_row = size.div_ceil(32) * 4;
            assert_eq!(
                len,
                40 + (size * size * 4 + mask_row * size) as usize,
                "{size}px payload length"
            );
        }
    }
}
