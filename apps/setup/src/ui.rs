//! The window: one borderless card, drawn on the CPU with softbuffer and fed
//! by the worker thread through the event loop. The states and motion live
//! in card.rs; this file is input, drawing and the window itself.

use std::num::NonZeroU32;
use std::rc::Rc;
use std::sync::Arc;
use std::sync::mpsc::Sender;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use resvg::tiny_skia::Pixmap;
use winit::application::ApplicationHandler;
use winit::dpi::{LogicalSize, PhysicalPosition};
use winit::event::{ElementState, KeyEvent, MouseButton, WindowEvent};
use winit::event_loop::{ActiveEventLoop, ControlFlow, EventLoop, EventLoopProxy};
use winit::keyboard::{Key, NamedKey};
use winit::window::{CursorIcon, Window, WindowId};

use crate::backdrop::{Ambient, Backdrop, Gate};
use crate::card::{Card, State, Texts};
use crate::install::{Choice, Cmd, Installer, Msg, Sink, spawn_worker};
use crate::scene::{H, Hit, Scene, W};

impl Sink for EventLoopProxy<Msg> {
    fn send(&self, msg: Msg) {
        let _ = self.send_event(msg);
    }
}

/// The fastest the card redraws: the site's gate runs at 30 too.
const FRAME: Duration = Duration::from_millis(33);
/// The share of one core the idle motion may take. A frame that costs more
/// than this allows at `SLOWEST` stops the motion for good (an old or very
/// busy PC): the ring holds still and only progress redraws it.
const DUTY: f32 = 0.2;
const SLOWEST: Duration = Duration::from_millis(66);

struct App {
    scene: Scene,
    card: Card,
    window: Option<Rc<Window>>,
    surface: Option<softbuffer::Surface<Rc<Window>, Rc<Window>>>,
    gate: Option<Arc<Gate>>,
    backdrop: Option<Backdrop>,
    pixmap: Option<Pixmap>,
    ambient: Ambient,
    /// The idle motion runs: off with Windows' "Show animations" off, and
    /// for good once frames prove too costly.
    animate: bool,
    /// Minimised or covered: nothing to draw.
    hidden: bool,
    /// What a frame costs, in seconds, averaged.
    cost: Option<f32>,
    last_motion: Option<Instant>,
    next_frame: Instant,
    cursor: (f32, f32),
    /// The install, until the window is up: it starts only once there is a
    /// card to show it, and goes back to the caller if no window can be made.
    pending: Option<Box<dyn Installer>>,
    proxy: EventLoopProxy<Msg>,
    cmd: Option<Sender<Cmd>>,
    worker: Option<JoinHandle<()>>,
    window_failed: bool,
}

/// Shows the card and runs the install. Hands the installer back, unstarted,
/// when no window can be made, so the caller can install without one.
pub fn run(installer: Box<dyn Installer>, texts: Texts) -> Option<Box<dyn Installer>> {
    let event_loop = match EventLoop::<Msg>::with_user_event().build() {
        Ok(l) => l,
        Err(err) => {
            crate::log::write(&format!("no event loop: {err}"));
            return Some(installer);
        }
    };
    let proxy = event_loop.create_proxy();
    let mut app = App {
        scene: Scene::new(),
        card: Card::new(installer.version(), texts, Instant::now()),
        window: None,
        surface: None,
        gate: None,
        backdrop: None,
        pixmap: None,
        ambient: Ambient::default(),
        animate: animations_on(),
        hidden: false,
        cost: None,
        last_motion: None,
        next_frame: Instant::now(),
        cursor: (-1.0, -1.0),
        pending: Some(installer),
        proxy,
        cmd: None,
        worker: None,
        window_failed: false,
    };
    if let Err(err) = event_loop.run_app(&mut app) {
        crate::log::write(&format!("event loop ended: {err}"));
    }
    if app.window_failed { app.pending.take() } else { None }
}

impl App {
    fn make_window(&mut self, event_loop: &ActiveEventLoop) -> anyhow::Result<()> {
        use winit::platform::windows::{IconExtWindows, WindowAttributesExtWindows};
        use winit::window::Icon;
        let mut attrs = Window::default_attributes()
            .with_title("Hypergate Setup")
            .with_inner_size(LogicalSize::new(W as f64, H as f64))
            .with_resizable(false)
            .with_visible(false)
            .with_decorations(false)
            .with_undecorated_shadow(true);
        if let Ok(icon) = Icon::from_resource(1, None) {
            attrs = attrs.with_window_icon(Some(icon.clone())).with_taskbar_icon(Some(icon));
        }
        if let Some(monitor) = event_loop
            .primary_monitor()
            .or_else(|| event_loop.available_monitors().next())
        {
            let scale = monitor.scale_factor();
            let (mw, mh) = (monitor.size().width as f64, monitor.size().height as f64);
            let pos = monitor.position();
            attrs = attrs.with_position(PhysicalPosition::new(
                pos.x as f64 + (mw - W as f64 * scale) / 2.0,
                pos.y as f64 + (mh - H as f64 * scale) / 2.0 - 24.0 * scale,
            ));
        }
        let window = Rc::new(event_loop.create_window(attrs)?);
        round_corners(&window);
        let context = softbuffer::Context::new(window.clone()).map_err(|e| anyhow::anyhow!("{e}"))?;
        let surface = softbuffer::Surface::new(&context, window.clone()).map_err(|e| anyhow::anyhow!("{e}"))?;
        self.surface = Some(surface);
        self.window = Some(window.clone());
        // Paint before showing, so the card never flashes an empty frame.
        self.draw();
        window.set_visible(true);
        window.focus_window();
        if let Some(installer) = self.pending.take() {
            let (cmd, worker) = spawn_worker(installer, self.proxy.clone());
            self.cmd = Some(cmd);
            self.worker = Some(worker);
        }
        Ok(())
    }

    fn send(&self, cmd: Cmd) {
        if let Some(tx) = &self.cmd {
            let _ = tx.send(cmd);
        }
    }

    fn redraw(&self) {
        if let Some(w) = &self.window {
            w.request_redraw();
        }
    }

    fn scale(&self) -> f32 {
        let Some(window) = &self.window else { return 1.0 };
        window.inner_size().width as f32 / W
    }

    fn draw(&mut self) {
        let Some(window) = self.window.clone() else { return };
        let size = window.inner_size();
        let (Some(w), Some(h)) = (NonZeroU32::new(size.width), NonZeroU32::new(size.height)) else {
            return;
        };
        let scale = size.width as f32 / W;
        if self.backdrop.as_ref().is_none_or(|b| b.width != size.width) {
            let started = Instant::now();
            let gate = match &self.gate {
                Some(gate) => gate.clone(),
                None => {
                    let gate = Gate::new();
                    if self.animate {
                        // The second texture only churns the motion: compute it
                        // once the card is up, not before.
                        gate.churn_later();
                    }
                    self.gate = Some(gate.clone());
                    gate
                }
            };
            let backdrop = Backdrop::new(scale, gate);
            crate::log::write(&format!("backdrop at {scale}x in {:?}", started.elapsed()));
            self.pixmap = Pixmap::new(backdrop.width, backdrop.height);
            self.backdrop = Some(backdrop);
        }
        let (Some(backdrop), Some(pixmap)) = (&self.backdrop, self.pixmap.as_mut()) else {
            return;
        };
        let started = Instant::now();
        self.scene.render(backdrop, &self.card.frame, pixmap);
        let Some(surface) = self.surface.as_mut() else { return };
        if surface.resize(w, h).is_err() {
            return;
        }
        let Ok(mut buffer) = surface.buffer_mut() else { return };
        let (pw, ph) = (pixmap.width() as usize, pixmap.height() as usize);
        let (bw, bh) = (size.width as usize, size.height as usize);
        let pixels = pixmap.pixels();
        for y in 0..bh {
            for x in 0..bw {
                // The card is opaque, so premultiplied channels are the colour.
                let px = pixels[y.min(ph - 1) * pw + x.min(pw - 1)];
                buffer[y * bw + x] = (u32::from(px.red()) << 16) | (u32::from(px.green()) << 8) | u32::from(px.blue());
            }
        }
        let _ = buffer.present();
        let spent = started.elapsed().as_secs_f32();
        self.cost = Some(self.cost.map_or(spent, |c| c * 0.8 + spent * 0.2));
    }

    /// Whether the gate's idle motion runs now, and what it may cost.
    fn motion_interval(&mut self) -> Option<Duration> {
        if !self.animate || self.hidden {
            return None;
        }
        let Some(cost) = self.cost else {
            return Some(FRAME);
        };
        let interval = Duration::from_secs_f32(cost / DUTY).max(FRAME);
        if interval > SLOWEST {
            crate::log::write(&format!(
                "a frame takes {:.1} ms: the gate holds still from here",
                cost * 1000.0
            ));
            self.animate = false;
            return None;
        }
        Some(interval)
    }

    fn on_msg(&mut self, msg: Msg) {
        self.card.on_msg(msg, Instant::now());
        self.redraw();
    }

    fn activate(&mut self, hit: Hit, event_loop: &ActiveEventLoop) {
        match hit {
            Hit::Minimize => {
                if let Some(w) = &self.window {
                    w.set_minimized(true);
                }
            }
            Hit::Close => self.close(event_loop),
            Hit::Log => open_text(&crate::log::path()),
            Hit::License => {
                let path = std::env::temp_dir().join("hypergate-LICENSE.txt");
                if std::fs::write(&path, crate::LICENSE).is_ok() {
                    open_text(&path);
                }
            }
            Hit::Option(i) => {
                let choice = Choice::ALL[i];
                let on = !self.card.choices[i];
                self.card.set_choice(choice, on);
                self.send(Cmd::Choose(choice, on));
            }
            Hit::Button => match self.card.state {
                State::Failed => {
                    self.send(Cmd::Retry);
                    self.card.restart();
                }
                State::Ready => {
                    self.send(Cmd::Open);
                    if let Some(w) = &self.window {
                        w.set_visible(false);
                    }
                    self.finish(event_loop);
                }
                State::Installing => {}
            },
        }
        self.redraw();
    }

    fn close(&mut self, event_loop: &ActiveEventLoop) {
        if self.card.state == State::Installing {
            // The worker is mid-install and cannot be joined; the NSIS
            // installer carries on by itself and finishes the job.
            crate::log::write("closed while installing");
            event_loop.exit();
            return;
        }
        self.send(Cmd::Quit);
        self.finish(event_loop);
    }

    fn finish(&mut self, event_loop: &ActiveEventLoop) {
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
        event_loop.exit();
    }

    fn update_hover(&mut self) {
        let hover = self.scene.hit(&self.card.frame, self.cursor.0, self.cursor.1);
        if hover != self.card.frame.hover {
            self.card.frame.hover = hover;
            if let Some(w) = &self.window {
                let icon = match hover {
                    Some(Hit::Button | Hit::Log | Hit::License | Hit::Option(_)) => CursorIcon::Pointer,
                    _ => CursorIcon::Default,
                };
                w.set_cursor(icon);
            }
            self.redraw();
        }
    }
}

impl ApplicationHandler<Msg> for App {
    fn resumed(&mut self, event_loop: &ActiveEventLoop) {
        if self.window.is_some() || self.window_failed {
            return;
        }
        if let Err(err) = self.make_window(event_loop) {
            crate::log::write(&format!("no window: {err:#}"));
            self.window_failed = true;
            self.send(Cmd::Quit);
            event_loop.exit();
        }
    }

    fn user_event(&mut self, _event_loop: &ActiveEventLoop, msg: Msg) {
        self.on_msg(msg);
    }

    fn window_event(&mut self, event_loop: &ActiveEventLoop, _id: WindowId, event: WindowEvent) {
        match event {
            WindowEvent::CloseRequested => self.close(event_loop),
            WindowEvent::RedrawRequested => self.draw(),
            WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. } => self.redraw(),
            WindowEvent::Occluded(hidden) => {
                self.hidden = hidden;
                if !hidden {
                    self.redraw();
                }
            }
            WindowEvent::CursorMoved { position, .. } => {
                let scale = self.scale();
                self.cursor = (position.x as f32 / scale, position.y as f32 / scale);
                self.update_hover();
            }
            WindowEvent::CursorLeft { .. } => {
                self.cursor = (-1.0, -1.0);
                self.update_hover();
            }
            WindowEvent::MouseInput {
                state: ElementState::Pressed,
                button: MouseButton::Left,
                ..
            } => match self.scene.hit(&self.card.frame, self.cursor.0, self.cursor.1) {
                Some(hit) => {
                    self.card.frame.pressed = Some(hit);
                    self.redraw();
                }
                None => {
                    if let Some(w) = &self.window {
                        let _ = w.drag_window();
                    }
                }
            },
            WindowEvent::MouseInput {
                state: ElementState::Released,
                button: MouseButton::Left,
                ..
            } => {
                let pressed = self.card.frame.pressed.take();
                let hit = self.scene.hit(&self.card.frame, self.cursor.0, self.cursor.1);
                if let Some(hit) = hit
                    && pressed == Some(hit)
                {
                    self.activate(hit, event_loop);
                }
                self.redraw();
            }
            WindowEvent::KeyboardInput {
                event:
                    KeyEvent {
                        logical_key,
                        state: ElementState::Pressed,
                        ..
                    },
                ..
            } => match logical_key {
                Key::Named(NamedKey::Enter) | Key::Named(NamedKey::Space) if self.card.actionable() => {
                    self.activate(Hit::Button, event_loop);
                }
                Key::Named(NamedKey::Escape) if self.card.state != State::Installing => self.close(event_loop),
                _ => {}
            },
            _ => {}
        }
    }

    fn about_to_wait(&mut self, event_loop: &ActiveEventLoop) {
        if self.window.is_none() {
            return;
        }
        let now = Instant::now();
        let moving = self.card.tick(now);
        let motion = self.motion_interval();
        match (motion, &self.gate) {
            (Some(_), Some(gate)) => {
                let dt = self.last_motion.map_or(0.0, |last| (now - last).as_secs_f64().min(0.1));
                self.ambient.advance(dt, gate);
                self.card.frame.pose = self.ambient.pose();
                self.last_motion = Some(now);
            }
            // Paused: pick up from here, not with a jump.
            _ => self.last_motion = None,
        }
        // Progress and the words move at full rate; the idle motion at what it can afford.
        let interval = match (moving, motion) {
            (true, Some(m)) => Some(m.min(FRAME * 2)),
            (true, None) => Some(FRAME),
            (false, m) => m,
        };
        let Some(interval) = interval.filter(|_| !self.hidden) else {
            // Showing again sends an event, and the card picks up from there.
            event_loop.set_control_flow(ControlFlow::Wait);
            return;
        };
        if now >= self.next_frame {
            self.redraw();
            self.next_frame = now + interval;
        }
        event_loop.set_control_flow(ControlFlow::WaitUntil(self.next_frame));
    }
}

/// Windows' "Show animations in Windows" (Settings, Accessibility, Visual
/// effects): off means reduced motion, so the gate holds still.
fn animations_on() -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::{SPI_GETCLIENTAREAANIMATION, SystemParametersInfoW};
    let mut on: i32 = 1;
    let ok = unsafe { SystemParametersInfoW(SPI_GETCLIENTAREAANIMATION, 0, (&mut on as *mut i32).cast(), 0) };
    let on = ok == 0 || on != 0;
    crate::log::write(&format!("animations {}", if on { "on" } else { "off" }));
    on
}

/// Windows 11 rounds the borderless card like any other window; older Windows
/// ignores the attribute and keeps square corners.
fn round_corners(window: &Window) {
    use windows_sys::Win32::Graphics::Dwm::{DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND, DwmSetWindowAttribute};
    use winit::raw_window_handle::{HasWindowHandle, RawWindowHandle};
    if let Ok(handle) = window.window_handle()
        && let RawWindowHandle::Win32(h) = handle.as_raw()
    {
        let preference = DWMWCP_ROUND;
        unsafe {
            DwmSetWindowAttribute(
                h.hwnd.get() as _,
                DWMWA_WINDOW_CORNER_PREFERENCE as u32,
                (&preference as *const i32).cast(),
                std::mem::size_of::<i32>() as u32,
            );
        }
    }
}

/// Opens a text file in Notepad (the log, the license).
fn open_text(path: &std::path::Path) {
    let _ = std::process::Command::new("notepad.exe").arg(path).spawn();
}
