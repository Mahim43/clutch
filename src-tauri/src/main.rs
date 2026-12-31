#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod library;
mod update;

use clutch_engine::{
    config::{write_atomic, Settings},
    engine::{Engine, Event, Status, What},
    ff, sys,
};
use serde::Serialize;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering::Relaxed};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, State, WebviewUrl, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

struct App {
    engine: Engine,
    library: Arc<library::Library>,
    config: PathBuf,
    hotkey_errors: Mutex<Vec<String>>,
    update: Mutex<Option<update::Update>>,
    /// An edit is being written, and whether it should stop.
    editing: AtomicBool,
    stop_edit: AtomicBool,
}

type Res<T> = Result<T, String>;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Snapshot {
    #[serde(flatten)]
    status: Status,
    hotkey_errors: Vec<String>,
}

#[tauri::command]
fn status(app: State<App>) -> Snapshot {
    Snapshot { status: app.engine.status(), hotkey_errors: app.hotkey_errors.lock().unwrap().clone() }
}

#[tauri::command]
fn settings(app: State<App>) -> Settings {
    app.engine.settings()
}

#[tauri::command(async)]
fn save_settings(handle: AppHandle, window: tauri::WebviewWindow, app: State<App>, settings: Settings) -> Res<Settings> {
    let old = app.engine.settings();
    for d in [&settings.output_dir, &settings.buffer_dir] {
        if !d.is_absolute() {
            return Err("Pick a full folder path".into());
        }
        std::fs::create_dir_all(d).map_err(|e| format!("Cannot use {}: {e}", d.display()))?;
    }
    app.engine.set_settings(settings);
    let now = app.engine.settings();
    now.save(&app.config).map_err(|e| format!("Settings could not be saved: {e}"))?;
    let keys = |s: &Settings| [s.hotkey_clip.clone(), s.hotkey_record.clone(), s.hotkey_replay.clone(), s.hotkey_overlay.clone()];
    if keys(&old) != keys(&now) {
        register_hotkeys(&handle);
    }
    if old.start_with_windows != now.start_with_windows {
        let a = handle.autolaunch();
        let r = if now.start_with_windows { a.enable() } else { a.disable() };
        r.map_err(|e| format!("Start with Windows could not be changed: {e}"))?;
    }
    if old.output_dir != now.output_dir {
        let _ = handle.asset_protocol_scope().allow_directory(&now.output_dir, true);
        let _ = handle.emit("library", ());
    }
    // The main window and the overlay both show these. The sender knows already.
    let _ = handle.emit("settings", window.label());
    Ok(now)
}

#[tauri::command(async)]
fn monitors() -> Vec<sys::Monitor> {
    sys::monitors()
}

#[tauri::command(async)]
fn mics() -> Vec<sys::Device> {
    sys::mics()
}

#[tauri::command]
fn mic_test(app: State<App>, on: bool) {
    app.engine.set_mic_test(on);
}

/// Hotkeys are switched off while the settings page listens for a new one.
#[tauri::command(async)]
fn pause_hotkeys(handle: AppHandle, paused: bool) {
    if paused {
        let _ = handle.global_shortcut().unregister_all();
    } else {
        register_hotkeys(&handle);
    }
}

#[tauri::command(async)]
fn save_clip(app: State<App>) -> Res<()> {
    app.engine.save_clip()
}

#[tauri::command(async)]
fn toggle_recording(app: State<App>) -> Res<()> {
    if app.engine.is_recording() { app.engine.stop_recording() } else { app.engine.start_recording() }
}

#[tauri::command(async)]
fn pick_folder(handle: AppHandle, from: PathBuf) -> Option<PathBuf> {
    handle.dialog().file().set_directory(from).blocking_pick_folder()?.into_path().ok()
}

#[tauri::command(async)]
fn library_list(handle: AppHandle, app: State<App>) -> Vec<library::Item> {
    app.library.list(&app.engine.settings().output_dir, move || {
        let _ = handle.emit("library", ());
    })
}

#[tauri::command(async)]
fn library_rename(app: State<App>, path: PathBuf, name: String) -> Res<PathBuf> {
    app.library.rename(&app.engine.settings().output_dir, &path, &name)
}

#[tauri::command(async)]
fn library_delete(app: State<App>, paths: Vec<PathBuf>) -> Res<()> {
    let root = app.engine.settings().output_dir;
    for p in &paths {
        library::owned(&root, p)?;
    }
    sys::recycle(&paths)
}

#[tauri::command(async)]
fn library_favorite(app: State<App>, path: PathBuf, on: bool) -> Res<()> {
    library::owned(&app.engine.settings().output_dir, &path)?;
    app.library.favorite(&path, on)
}

#[tauri::command(async)]
fn library_strip(app: State<App>, path: PathBuf) -> Res<Vec<PathBuf>> {
    app.library.strip(&app.engine.settings().output_dir, &path)
}

#[tauri::command(async)]
fn library_edit(handle: AppHandle, app: State<App>, path: PathBuf, parts: Vec<(f64, f64)>, replace: bool) -> Res<PathBuf> {
    if app.editing.swap(true, Relaxed) {
        return Err("Another edit is still being saved".into());
    }
    app.stop_edit.store(false, Relaxed);
    let mut shown = 0;
    let r = app.library.edit(&app.engine.settings().output_dir, &path, &parts, replace, &app.engine.status().encoders, &app.stop_edit, &mut |p| {
        let pct = (p * 100.0) as u32;
        if pct != shown {
            shown = pct;
            let _ = handle.emit("edit-progress", pct);
        }
    });
    app.editing.store(false, Relaxed);
    let _ = handle.emit("library", ());
    // Nobody is looking, so say it in the corner.
    if !["main", "overlay"].iter().any(|w| handle.get_webview_window(w).is_some_and(|w| w.is_visible().unwrap_or(false))) {
        match &r {
            Ok(_) => toast(&handle, "good", "Edited clip saved", ""),
            Err(e) => toast(&handle, "error", "Edited clip not saved", e),
        }
    }
    r
}

#[tauri::command]
fn library_edit_stop(app: State<App>) {
    app.stop_edit.store(true, Relaxed);
}

/// Show a file in Explorer, or open it in the default player.
#[tauri::command(async)]
fn library_open(app: State<App>, path: PathBuf, reveal: bool) -> Res<()> {
    library::owned(&app.engine.settings().output_dir, &path)?;
    if reveal { sys::reveal(&path) } else { sys::open(&path) }
}

#[tauri::command(async)]
fn open_output(app: State<App>) -> Res<()> {
    let d = app.engine.settings().output_dir;
    let _ = std::fs::create_dir_all(&d);
    sys::open(&d)
}

#[tauri::command]
fn version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

#[tauri::command(async)]
fn report(app: State<App>) -> String {
    format!("Clutch {}\nside menu: {}\n{}", version(), OVER_GAME.lock().unwrap(), app.engine.report())
}

/// The update found earlier, without asking GitHub again.
#[tauri::command]
fn update_found(app: State<App>) -> Option<update::Update> {
    app.update.lock().unwrap().clone()
}

#[tauri::command(async)]
fn update_check(app: State<App>) -> Res<Option<update::Update>> {
    let u = update::check(version())?;
    *app.update.lock().unwrap() = u.clone();
    Ok(u)
}

/// Download, finish any recording, then hand over to the installer.
#[tauri::command(async)]
fn update_install(handle: AppHandle, app: State<App>) -> Res<()> {
    let u = app.update.lock().unwrap().clone().ok_or("There is no update to install")?;
    let setup = update::download(&u, &std::env::temp_dir().join("clutch-update"), |p| {
        let _ = handle.emit("update-progress", p);
    })?;
    app.engine.shutdown();
    if update::install(&setup).is_err() {
        // The engine is already stopped, so start over rather than sit there dead.
        handle.restart();
    }
    handle.exit(0);
    Ok(())
}

/// Look for updates at startup and a few times a day after that.
fn watch_updates(h: AppHandle) {
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(3));
        let mut told = String::new();
        loop {
            let app = h.state::<App>();
            // No internet, or no release: say nothing and try again later.
            if let Ok(Some(u)) = update::check(version()) {
                let new = u.version != told;
                told = u.version.clone();
                *app.update.lock().unwrap() = Some(u.clone());
                if new {
                    let _ = h.emit("update", &u);
                    if h.get_webview_window("main").is_some_and(|w| !w.is_visible().unwrap_or(true)) {
                        toast(&h, "info", &format!("Clutch {} is ready", u.version), "Open Clutch to update");
                    }
                }
            }
            std::thread::sleep(Duration::from_secs(6 * 3600));
        }
    });
}

fn register_hotkeys(handle: &AppHandle) {
    let app = handle.state::<App>();
    let s = app.engine.settings();
    let gs = handle.global_shortcut();
    let _ = gs.unregister_all();
    let mut errors = vec![];
    for (id, keys) in [("clip", s.hotkey_clip), ("record", s.hotkey_record), ("replay", s.hotkey_replay), ("overlay", s.hotkey_overlay)] {
        if keys.is_empty() {
            continue;
        }
        let r = gs.on_shortcut(keys.as_str(), move |h, _, ev| {
            if ev.state == ShortcutState::Pressed {
                // Never do work on the hotkey thread.
                let h = h.clone();
                std::thread::spawn(move || hotkey(&h, id));
            }
        });
        if let Err(e) = r {
            eprintln!("hotkey {id} ({keys}): {e}");
            errors.push(id.to_string());
        }
    }
    *app.hotkey_errors.lock().unwrap() = errors;
}

fn hotkey(h: &AppHandle, id: &str) {
    if id == "overlay" {
        return toggle_overlay(h);
    }
    let app = h.state::<App>();
    let r = match id {
        "clip" => app.engine.save_clip(),
        "record" if app.engine.is_recording() => app.engine.stop_recording(),
        "record" => app.engine.start_recording(),
        _ => {
            let mut s = app.engine.settings();
            s.replay_on = !s.replay_on;
            let on = s.replay_on;
            app.engine.set_settings(s);
            let _ = app.engine.settings().save(&app.config);
            let _ = h.emit("settings", ());
            toast(h, "info", if on { "Instant replay is on" } else { "Instant replay is off" }, "");
            Ok(())
        }
    };
    if let Err(e) = r {
        if e == clutch_engine::engine::ALREADY_CLIPPED {
            toast(h, "info", "Already clipped", &e);
        } else {
            toast(h, "error", if id == "clip" { "Clip not saved" } else { "Recording not started" }, &e);
        }
    }
}

#[derive(Clone, Serialize)]
struct Toast<'a> {
    tone: &'a str,
    title: &'a str,
    detail: &'a str,
}

/// Small card in the corner of the captured screen. It never takes focus and is
/// left out of the recording itself.
fn toast(h: &AppHandle, tone: &str, title: &str, detail: &str) {
    static TURN: AtomicU32 = AtomicU32::new(0);
    let app = h.state::<App>();
    let s = app.engine.settings();
    if !s.notify && tone != "error" {
        return;
    }
    let Some(w) = h.get_webview_window("toast") else { return };
    let turn = TURN.fetch_add(1, Relaxed) + 1;
    let _ = w.emit("toast", Toast { tone, title, detail });
    let mons = sys::monitors();
    if let (Some(m), Ok(size)) = (mons.iter().find(|m| m.id == s.monitor).or(mons.first()), w.outer_size()) {
        let _ = w.set_position(PhysicalPosition::new(m.x + m.width as i32 - size.width as i32 - 16, m.y + 16));
    }
    let _ = w.show();
    std::thread::spawn(move || {
        // A full screen game also asks to be on top, so keep asking.
        for _ in 0..16 {
            if TURN.load(Relaxed) != turn {
                return;
            }
            sys::raise(window(&w));
            std::thread::sleep(Duration::from_millis(200));
        }
        if TURN.load(Relaxed) == turn {
            let _ = w.hide();
        }
    });
}

fn on_event(h: &AppHandle, ev: Event) {
    let _ = h.emit("engine", &ev);
    let app = h.state::<App>();
    match ev {
        Event::Saving { what: What::Recording } => toast(h, "info", "Recording stopped", "Saving the file"),
        Event::Saving { .. } => {}
        Event::Saved { what, path, secs } => {
            app.library.remember(&path);
            if what == What::Clip {
                let s = app.engine.settings();
                app.library.enforce_limit(&s.output_dir, s.clips_limit_gb);
            }
            let title = if what == What::Clip { "Clip saved" } else { "Recording saved" };
            toast(h, "good", title, &format!("{}:{:02} long", secs / 60, secs % 60));
            let _ = h.emit("library", ());
        }
        Event::Failed { what, message } => {
            let title = if what == What::Clip { "Clip not saved" } else { "Recording not saved" };
            toast(h, "error", title, &message);
            let _ = h.emit("library", ());
        }
        Event::RecordingStarted => toast(h, "record", "Recording started", ""),
        Event::Problem { message } => toast(h, "error", "Clutch needs attention", &message),
    }
}

#[cfg(windows)]
fn window(w: &tauri::WebviewWindow) -> isize {
    w.hwnd().map_or(0, |h| h.0 as isize)
}
#[cfg(not(windows))]
fn window(_: &tauri::WebviewWindow) -> isize {
    0
}

/// The browser inside our windows stops drawing a window that it thinks is covered, and
/// it only looks again when another window becomes active. Over a full screen game that
/// never happens, so the menu and the notes were there but stayed invisible. All windows
/// need the same arguments. The first features and the last switch are Tauri's own.
const BROWSER: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,CalculateNativeWinOcclusion --disable-backgrounding-occluded-windows --disable-renderer-backgrounding --autoplay-policy=no-user-gesture-required";

/// Games that turned out to minimize themselves when the menu became active.
static LEAVERS: Mutex<Vec<String>> = Mutex::new(vec![]);
/// How the menu last opened over a game, for the report.
static OVER_GAME: Mutex<String> = Mutex::new(String::new());

/// Sent by the menu: how often it was drawn in its first second.
#[tauri::command]
fn overlay_drawn(frames: u32, seen: bool) {
    *OVER_GAME.lock().unwrap() += &format!(", drawn {frames} times in the first second, page visible: {seen}");
}

/// The side menu over the game. It fills the captured screen, see-through, so a
/// click next to the menu can close it. Screen sharing and screenshots show it:
/// hiding a window from them turns the whole picture black on some PCs.
fn toggle_overlay(h: &AppHandle) {
    let Some(w) = h.get_webview_window("overlay") else { return };
    if w.is_visible().unwrap_or(false) {
        // It slides out first and then calls `overlay_hide`.
        let _ = w.emit_to("overlay", "overlay", false);
        return;
    }
    let s = h.state::<App>().engine.settings();
    let mons = sys::monitors();
    let mon = mons.iter().find(|m| m.id == s.monitor).or(mons.first());
    sys::remember_front();
    // Becoming active would throw such a game back to the desktop. The menu then only
    // lies on top, and the game keeps the keyboard.
    let game = sys::foreground_app().unwrap_or_default();
    let passive = sys::exclusive_game() || !game.is_empty() && LEAVERS.lock().unwrap().contains(&game);
    *OVER_GAME.lock().unwrap() = format!("game stays active: {passive}, {}", sys::full_screen_report());
    let _ = w.emit_to("overlay", "overlay-passive", passive);
    match mon {
        Some(m) if passive => {
            sys::show_passive(window(&w), m);
            let h = h.clone();
            let r = h.clone().global_shortcut().on_shortcut("Escape", move |_, _, ev| {
                if ev.state == ShortcutState::Pressed {
                    let _ = h.emit_to("overlay", "overlay-escape", ());
                }
            });
            if let Err(e) = r {
                eprintln!("escape: {e}");
            }
        }
        m => {
            if let Some(m) = m {
                let _ = w.set_position(PhysicalPosition::new(m.x, m.y));
                let _ = w.set_size(PhysicalSize::new(m.width, m.height));
            }
            sys::passive(window(&w), false);
            let _ = w.show();
            let _ = w.set_focus();
        }
    }
    let _ = w.emit_to("overlay", "overlay", true);
    std::thread::spawn(move || watch_overlay(&w, passive, game));
}

/// Keeps the menu usable and on top for as long as it is open.
fn watch_overlay(w: &tauri::WebviewWindow, passive: bool, game: String) {
    static TURN: AtomicU32 = AtomicU32::new(0);
    let turn = TURN.fetch_add(1, Relaxed) + 1;
    let mut restored = 0;
    for n in 0u32.. {
        std::thread::sleep(Duration::from_millis(20));
        if TURN.load(Relaxed) != turn || !w.is_visible().unwrap_or(false) {
            return;
        }
        if passive {
            sys::free_mouse();
        }
        if n % 10 == 0 {
            // Give up on a game that insists on staying minimized.
            if restored < 3 && sys::restore_behind() {
                restored += 1;
                let mut l = LEAVERS.lock().unwrap();
                if !game.is_empty() && !l.contains(&game) {
                    l.push(game.clone());
                }
            }
            sys::raise(window(w));
        }
    }
}

fn hide_overlay(h: &AppHandle) {
    if let Some(w) = h.get_webview_window("overlay") {
        let _ = h.global_shortcut().unregister("Escape");
        let _ = w.hide();
        // Tauri does not know about a window that was shown without it.
        sys::hide(window(&w));
    }
}

#[tauri::command(async)]
fn overlay_hide(handle: AppHandle) {
    sys::give_front_back();
    hide_overlay(&handle);
}

/// From the overlay to a page of the main window.
#[tauri::command(async)]
fn open_main(handle: AppHandle, page: String) {
    hide_overlay(&handle);
    let _ = handle.emit_to("main", "page", page);
    show_main(&handle);
}

/// Hide the window and start its page over: videos stop, and it opens on the
/// first page next time.
fn close_main(h: &AppHandle) {
    if let Some(w) = h.get_webview_window("main") {
        let _ = w.hide();
        let _ = w.eval("location.reload()");
    }
    // The page may have been waiting for a new hotkey.
    let h = h.clone();
    std::thread::spawn(move || register_hotkeys(&h));
}

fn show_main(h: &AppHandle) {
    if let Some(w) = h.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

fn quit(h: &AppHandle) {
    let h = h.clone();
    std::thread::spawn(move || {
        h.state::<App>().engine.shutdown();
        h.exit(0);
    });
}

fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let h = app.handle().clone();
    let config = h.path().app_config_dir()?.join("settings.json");
    let local = h.path().app_local_data_dir()?;
    let mut s = Settings::load(&config).unwrap_or_default();
    if s.output_dir.as_os_str().is_empty() {
        s.output_dir = h.path().video_dir().unwrap_or(local.clone()).join("Clutch");
    }
    if s.buffer_dir.as_os_str().is_empty() {
        s.buffer_dir = local.join("buffer");
    }
    // An unplugged drive must not stop the app from starting.
    if std::fs::create_dir_all(&s.buffer_dir).is_err() {
        s.buffer_dir = local.join("buffer");
    }
    let exe_dir = std::env::current_exe()?.parent().unwrap().to_path_buf();
    let ffmpeg = ff::find_ffmpeg(&exe_dir);
    let _ = write_atomic(&config, &serde_json::to_vec_pretty(&s)?);

    let library = Arc::new(library::Library::new(local.join("library"), ffmpeg.clone()));
    let scope = h.asset_protocol_scope();
    let _ = scope.allow_directory(&s.output_dir, true);
    let _ = scope.allow_directory(library.thumbs(), true);

    // Everything the windows ask for has to exist before the first one opens.
    let h2 = h.clone();
    // The engine can report before `manage` below has run.
    let engine = Engine::start(s, ffmpeg, Arc::new(move |ev| {
        while h2.try_state::<App>().is_none() {
            std::thread::sleep(Duration::from_millis(20));
        }
        on_event(&h2, ev)
    }));
    app.manage(App { engine, library, config, hotkey_errors: Mutex::default(), update: Mutex::default(), editing: Default::default(), stop_edit: Default::default() });

    let hidden = std::env::args().any(|a| a == "--hidden");
    let main = WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
        .title("Clutch")
        .additional_browser_args(BROWSER)
        .inner_size(1120.0, 760.0)
        .min_inner_size(820.0, 600.0)
        .background_color(tauri::window::Color(0x14, 0x14, 0x15, 255))
        .visible(!hidden)
        .center()
        .build()?;
    #[cfg(windows)]
    {
        let last = local.join("last-version");
        let renew = std::fs::read_to_string(&last).ok().as_deref() != Some(version());
        sys::show_icon(main.hwnd()?.0 as isize, renew);
        let _ = std::fs::write(&last, version());
    }
    let _toast = WebviewWindowBuilder::new(app, "toast", WebviewUrl::App("toast.html".into()))
        .title("Clutch notification")
        .additional_browser_args(BROWSER)
        .inner_size(340.0, 92.0)
        .transparent(true)
        .decorations(false)
        .shadow(false)
        .resizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false)
        .focusable(false)
        .content_protected(true)
        .visible(false)
        .build()?;
    #[cfg(windows)]
    _toast.set_ignore_cursor_events(true)?;

    let overlay = WebviewWindowBuilder::new(app, "overlay", WebviewUrl::App("overlay.html".into()))
        .title("Clutch overlay")
        .additional_browser_args(BROWSER)
        .inner_size(1280.0, 720.0)
        .transparent(true)
        .decorations(false)
        .shadow(false)
        .resizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .visible(false)
        .build()?;
    let h4 = h.clone();
    overlay.on_window_event(move |ev| {
        // Alt+F4 only closes the menu.
        if let WindowEvent::CloseRequested { api, .. } = ev {
            api.prevent_close();
            let _ = h4.emit_to("overlay", "overlay", false);
        }
    });

    register_hotkeys(&h);
    watch_updates(h.clone());

    let h3 = h.clone();
    main.on_window_event(move |ev| {
        if let WindowEvent::CloseRequested { api, .. } = ev {
            api.prevent_close();
            h3.state::<App>().engine.set_mic_test(false);
            if h3.state::<App>().engine.settings().close_to_tray {
                close_main(&h3);
            } else {
                quit(&h3);
            }
        }
    });

    let item = |id: &str, text: &str| MenuItem::with_id(app, id, text, true, None::<&str>);
    let menu = Menu::with_items(app, &[&item("open", "Open Clutch")?, &item("overlay", "Open side menu")?, &item("clip", "Save clip")?, &item("record", "Start or stop recording")?, &item("quit", "Quit")?])?;
    TrayIconBuilder::new()
        .icon(app.default_window_icon().unwrap().clone())
        .tooltip("Clutch")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|h, e| match e.id.as_ref() {
            "open" => show_main(h),
            "quit" => quit(h),
            id => {
                let (h, id) = (h.clone(), id.to_string());
                std::thread::spawn(move || hotkey(&h, &id));
            }
        })
        .on_tray_icon_event(|t, e| {
            if let TrayIconEvent::DoubleClick { button: MouseButton::Left, .. } = e {
                show_main(t.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|h, _, _| show_main(h)))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, Some(vec!["--hidden"])))
        .setup(setup)
        .invoke_handler(tauri::generate_handler![
            status, settings, save_settings, monitors, mics, mic_test, pause_hotkeys, save_clip, toggle_recording, pick_folder,
            library_list, library_rename, library_delete, library_favorite, library_open, library_strip, library_edit, library_edit_stop, open_output,
            overlay_hide, overlay_drawn, open_main,
            version, report, update_found, update_check, update_install
        ])
        .run(tauri::generate_context!())
        .expect("Clutch could not start");
}
