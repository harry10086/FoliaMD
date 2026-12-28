pub mod commands;
pub mod config;
pub mod error;
pub mod fs;
pub mod git;
pub mod history;
pub mod protocol;
pub mod search;
pub mod snap_layout;
pub mod terminal;
pub mod watcher;

use commands::{AppRuntimeState, TrayBehavior};
use parking_lot::RwLock;
use search::SearchManager;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Emitter, Manager, WindowEvent};
use terminal::TerminalManager;
use watcher::{SelfWriteGuard, WatcherService};

static RESTORING_WINDOW: AtomicBool = AtomicBool::new(false);
static INITIAL_WINDOW_SHOWN: AtomicBool = AtomicBool::new(false);

/// Guard against a known Windows 11 + frameless (`decorations: false`) Tao quirk where
/// restoring from tray/DPI switch/maximize leaves the window collapsed to a tiny top-left strip.
fn repair_corrupted_window_size(window: &tauri::WebviewWindow) {
    if window.is_minimized().unwrap_or(false) || window.is_maximized().unwrap_or(false) {
        return;
    }
    let scale = window.scale_factor().unwrap_or(1.0).max(0.5);
    if let Ok(phys) = window.inner_size() {
        let log_w = phys.width as f64 / scale;
        let log_h = phys.height as f64 / scale;
        if log_w < 240.0 || log_h < 180.0 {
            let _ = window.set_size(tauri::LogicalSize::new(1280.0, 820.0));
            let _ = window.center();
        }
    }
}

pub fn show_main_window_ready(window: &tauri::WebviewWindow, should_maximize: bool) {
    if INITIAL_WINDOW_SHOWN.swap(true, Ordering::SeqCst) {
        return;
    }
    RESTORING_WINDOW.store(true, Ordering::SeqCst);
    // Show first before maximizing on Windows 11 so `WINDOWPLACEMENT.rcNormalPosition`
    // is never corrupted into a tiny top-left strip.
    repair_corrupted_window_size(window);
    let _ = window.show();
    if should_maximize {
        let _ = window.maximize();
    }
    let _ = window.set_focus();
    std::thread::spawn(|| {
        std::thread::sleep(std::time::Duration::from_millis(200));
        RESTORING_WINDOW.store(false, Ordering::SeqCst);
    });
}

fn force_focus_window(window: &tauri::WebviewWindow) {
    let _ = window.set_always_on_top(true);
    let _ = window.set_focus();
    let _ = window.set_always_on_top(false);
}

#[cfg(target_os = "windows")]
fn trim_app_and_webview_working_set() {
    use std::collections::{HashMap, HashSet};
    use std::ffi::c_void;

    const TH32CS_SNAPPROCESS: u32 = 0x0000_0002;
    const PROCESS_SET_QUOTA: u32 = 0x0100;
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const INVALID_HANDLE_VALUE: *mut c_void = -1isize as *mut c_void;

    #[repr(C)]
    struct ProcessEntry32W {
        dw_size: u32,
        cnt_usage: u32,
        th32_process_id: u32,
        th32_default_heap_id: usize,
        th32_module_id: u32,
        cnt_threads: u32,
        th32_parent_process_id: u32,
        pc_pri_class_base: i32,
        dw_flags: u32,
        sz_exe_file: [u16; 260],
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn GetCurrentProcess() -> *mut c_void;
        fn SetProcessWorkingSetSize(h_process: *mut c_void, min_size: usize, max_size: usize) -> i32;
        fn CreateToolhelp32Snapshot(dw_flags: u32, th32_process_id: u32) -> *mut c_void;
        fn Process32FirstW(h_snapshot: *mut c_void, lppe: *mut ProcessEntry32W) -> i32;
        fn Process32NextW(h_snapshot: *mut c_void, lppe: *mut ProcessEntry32W) -> i32;
        fn OpenProcess(dw_desired_access: u32, b_inherit_handle: i32, dw_process_id: u32) -> *mut c_void;
        fn CloseHandle(h_object: *mut c_void) -> i32;
    }

    unsafe {
        // Trim current Rust host process working set
        let _ = SetProcessWorkingSetSize(GetCurrentProcess(), usize::MAX, usize::MAX);

        // Find all descendant WebView2 processes of this FoliaMD process and trim them too
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap.is_null() || snap == INVALID_HANDLE_VALUE {
            return;
        }
        let mut children_map: HashMap<u32, Vec<u32>> = HashMap::new();
        let mut entry: ProcessEntry32W = std::mem::zeroed();
        entry.dw_size = std::mem::size_of::<ProcessEntry32W>() as u32;
        if Process32FirstW(snap, &mut entry) != 0 {
            loop {
                children_map
                    .entry(entry.th32_parent_process_id)
                    .or_default()
                    .push(entry.th32_process_id);
                if Process32NextW(snap, &mut entry) == 0 {
                    break;
                }
            }
        }
        CloseHandle(snap);

        let root_pid = std::process::id();
        let mut visited = HashSet::new();
        let mut stack = vec![root_pid];
        let mut descendants = Vec::new();
        while let Some(pid) = stack.pop() {
            if let Some(kids) = children_map.get(&pid) {
                for &kid in kids {
                    if visited.insert(kid) {
                        descendants.push(kid);
                        stack.push(kid);
                    }
                }
            }
        }

        for pid in descendants {
            let h = OpenProcess(PROCESS_SET_QUOTA | PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if !h.is_null() {
                let _ = SetProcessWorkingSetSize(h, usize::MAX, usize::MAX);
                CloseHandle(h);
            }
        }
    }
}

pub(crate) fn hide_window_to_tray(window: &tauri::WebviewWindow) {
    let _ = window.hide();
    #[cfg(target_os = "windows")]
    {
        // Safety net: if tao's queued `set_window_flags` ever drops SW_HIDE after a
        // native modal loop (save dialog / print preview), force-hide the HWND directly.
        if let Ok(hwnd) = window.hwnd() {
            let hwnd_ptr = hwnd.0 as *mut std::ffi::c_void;
            const SW_HIDE: i32 = 0;
            #[link(name = "user32")]
            extern "system" {
                fn IsWindowVisible(hwnd: *mut std::ffi::c_void) -> i32;
                fn ShowWindow(hwnd: *mut std::ffi::c_void, n_cmd_show: i32) -> i32;
            }
            unsafe {
                if IsWindowVisible(hwnd_ptr) != 0 {
                    let _ = ShowWindow(hwnd_ptr, SW_HIDE);
                }
            }
        }
        std::thread::spawn(|| {
            std::thread::sleep(std::time::Duration::from_millis(250));
            trim_app_and_webview_working_set();
        });
    }
}

#[cfg(target_os = "windows")]
fn apply_native_exe_window_icon(window: &tauri::WebviewWindow) {
    use std::ffi::c_void;

    const IMAGE_ICON: u32 = 1;
    const LR_SHARED: u32 = 0x8000;
    const WM_SETICON: u32 = 0x0080;
    const ICON_SMALL: usize = 0;
    const ICON_BIG: usize = 1;
    const SM_CXICON: i32 = 11;
    const SM_CYICON: i32 = 12;
    const SM_CXSMICON: i32 = 49;
    const SM_CYSMICON: i32 = 50;
    const IDI_APPLICATION_RES: usize = 32512;

    #[link(name = "kernel32")]
    extern "system" {
        fn GetModuleHandleW(lp_module_name: *const u16) -> *mut c_void;
    }
    #[link(name = "user32")]
    extern "system" {
        fn GetSystemMetrics(n_index: i32) -> i32;
        fn LoadImageW(
            h_inst: *mut c_void,
            name: *const u16,
            r#type: u32,
            cx: i32,
            cy: i32,
            fu_load: u32,
        ) -> *mut c_void;
        fn SendMessageW(hwnd: *mut c_void, msg: u32, wparam: usize, lparam: isize) -> isize;
    }

    let Ok(hwnd) = window.hwnd() else {
        return;
    };
    let hwnd_ptr = hwnd.0 as *mut c_void;
    unsafe {
        let h_inst = GetModuleHandleW(std::ptr::null());
        if h_inst.is_null() {
            return;
        }
        let sm_cx = GetSystemMetrics(SM_CXSMICON).max(16);
        let sm_cy = GetSystemMetrics(SM_CYSMICON).max(16);
        let big_cx = GetSystemMetrics(SM_CXICON).max(32);
        let big_cy = GetSystemMetrics(SM_CYICON).max(32);

        let load_res = |cx: i32, cy: i32| -> *mut c_void {
            let icon = LoadImageW(
                h_inst,
                IDI_APPLICATION_RES as *const u16,
                IMAGE_ICON,
                cx,
                cy,
                LR_SHARED,
            );
            if !icon.is_null() {
                return icon;
            }
            LoadImageW(h_inst, 1usize as *const u16, IMAGE_ICON, cx, cy, LR_SHARED)
        };

        let small_icon = load_res(sm_cx, sm_cy);
        if !small_icon.is_null() {
            SendMessageW(hwnd_ptr, WM_SETICON, ICON_SMALL, small_icon as isize);
        }
        let big_icon = load_res(big_cx, big_cy);
        if !big_icon.is_null() {
            SendMessageW(hwnd_ptr, WM_SETICON, ICON_BIG, big_icon as isize);
        }
    }
}

fn restore_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let should_maximize = app
            .try_state::<AppRuntimeState>()
            .map(|s| s.was_maximized.load(Ordering::SeqCst))
            .unwrap_or(false);

        RESTORING_WINDOW.store(true, Ordering::SeqCst);

        // Only call unminimize when actually minimized; on Windows calling unminimize()
        // on a hidden-but-maximized window invokes SW_RESTORE and shrinks it back!
        if window.is_minimized().unwrap_or(false) {
            let _ = window.unminimize();
        }
        let _ = window.show();
        if should_maximize && !window.is_maximized().unwrap_or(false) {
            let _ = window.maximize();
        } else {
            repair_corrupted_window_size(&window);
        }
        force_focus_window(&window);

        if let Some(state) = app.try_state::<AppRuntimeState>() {
            state.was_maximized.store(should_maximize, Ordering::SeqCst);
        }

        // Re-assert foreground focus after a short delay in case the exiting second
        // single-instance process or Windows taskbar briefly reclaimed focus.
        let app_handle = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(120));
            let inner = app_handle.clone();
            let _ = app_handle.run_on_main_thread(move || {
                if let Some(win) = inner.get_webview_window("main") {
                    if win.is_visible().unwrap_or(false) && !win.is_focused().unwrap_or(false) {
                        force_focus_window(&win);
                    }
                }
                RESTORING_WINDOW.store(false, Ordering::SeqCst);
            });
        });
    }
}

fn clean_quit(app: &tauri::AppHandle) {
    if let Some(state) = app.try_state::<AppRuntimeState>() {
        if let Some(window) = app.get_webview_window("main") {
            if window.is_visible().unwrap_or(false) && !window.is_minimized().unwrap_or(false) {
                let is_max = window.is_maximized().unwrap_or(false);
                state.was_maximized.store(is_max, Ordering::SeqCst);
            }
        }
        config::save_window_state(
            &state.app_data_dir,
            &config::WindowState {
                maximized: state.was_maximized.load(Ordering::SeqCst),
            },
        );
    }
    // Explicitly remove tray icon before exit so Windows doesn't leave a stale icon.
    if let Some(tray) = app.remove_tray_by_id("folia-tray") {
        drop(tray);
    }
    app.exit(0);
}

fn load_initial_tray_behavior(app_data_dir: &std::path::Path) -> TrayBehavior {
    if let Ok(Some(cfg)) = config::load_config_json(app_data_dir) {
        if let Some(settings) = cfg.get("settings").and_then(|v| v.as_object()) {
            let minimize_to_tray = settings
                .get("minimizeToTray")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let close_to_tray = settings
                .get("closeToTray")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            return TrayBehavior {
                minimize_to_tray,
                close_to_tray,
            };
        }
    }
    TrayBehavior::default()
}

fn extract_file_args(args: &[String], cwd: Option<&str>) -> Vec<String> {
    let base_dir = cwd
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .or_else(|| std::env::current_dir().ok());

    let mut out = Vec::new();
    for raw in args.iter().skip(1) {
        let trimmed = raw.trim();
        if trimmed.is_empty() || trimmed.starts_with('-') {
            continue;
        }
        let mut p = PathBuf::from(trimmed);
        if p.is_relative() {
            if let Some(ref base) = base_dir {
                p = base.join(&p);
            }
        }
        if p.is_file() {
            if let Ok(canon) = fs::canonicalize_clean(&p) {
                let s = fs::path_to_string(&canon);
                if !out.contains(&s) {
                    out.push(s);
                }
            }
        }
    }
    out
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let workspace_roots: Arc<RwLock<Vec<PathBuf>>> = Arc::new(RwLock::new(Vec::new()));
    let standalone_roots: Arc<RwLock<Vec<PathBuf>>> = Arc::new(RwLock::new(Vec::new()));
    let cli_args: Vec<String> = std::env::args().collect();
    let initial_open_files = extract_file_args(&cli_args, None);
    let pending_open_files: Arc<RwLock<Vec<String>>> = Arc::new(RwLock::new(initial_open_files));
    let protocol_roots = Arc::clone(&workspace_roots);
    let protocol_standalone_roots = Arc::clone(&standalone_roots);

    // Support true portable mode: if `portable.txt` exists next to the executable,
    // store app config, history, recovery drafts, AND WebView2 data in `<exe_dir>/data`
    // instead of system AppData (100% zero C:\Users\...\AppData footprint).
    let portable_dir = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|p| p.to_path_buf()))
        .and_then(|dir| {
            if dir.join("portable.txt").exists() {
                Some(dir.join("data"))
            } else {
                None
            }
        });

    let portable_webview_dir = portable_dir.as_ref().map(|d| d.join("webview"));

    let app_data_dir = portable_dir.unwrap_or_else(|| {
        dirs::data_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join("FoliaMD")
    });

    let initial_tray_behavior = load_initial_tray_behavior(&app_data_dir);
    let tray_behavior = Arc::new(RwLock::new(initial_tray_behavior));
    let initial_window_state = config::load_window_state(&app_data_dir);
    let was_maximized = Arc::new(AtomicBool::new(initial_window_state.maximized));

    let guard = Arc::new(SelfWriteGuard::default());
    let runtime_state = AppRuntimeState {
        workspace_roots,
        standalone_roots,
        pending_open_files: Arc::clone(&pending_open_files),
        watcher: WatcherService::new(guard),
        search: SearchManager::default(),
        terminal: TerminalManager::default(),
        app_data_dir: app_data_dir.clone(),
        tray_behavior: Arc::clone(&tray_behavior),
        was_maximized: Arc::clone(&was_maximized),
    };

    let window_tray_behavior = Arc::clone(&tray_behavior);
    let window_was_maximized = Arc::clone(&was_maximized);
    let window_data_dir = app_data_dir.clone();

    let mut builder = tauri::Builder::default();

    // Must be registered first so a second launch wakes the existing window
    // and forwards any file arguments (OS "Open with Folia" / CLI) before exiting.
    #[cfg(desktop)]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            let files = extract_file_args(&args, if cwd.is_empty() { None } else { Some(&cwd) });
            if !files.is_empty() {
                if let Some(state) = app.try_state::<AppRuntimeState>() {
                    let mut pending = state.pending_open_files.write();
                    for f in &files {
                        if !pending.contains(f) {
                            pending.push(f.clone());
                        }
                    }
                }
                let _ = app.emit("folia://open-files", files);
            }
            restore_main_window(app);
        }));
    }

    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .register_uri_scheme_protocol("folia-asset", move |_ctx, request| {
            protocol::handle_asset_request(request, &protocol_roots, &protocol_standalone_roots)
        })
        .manage(runtime_state)
        .setup(move |app| {
            // Create the main window from tauri.conf.json so portable mode can redirect
            // WebView2's UserDataFolder into `<exe_dir>/data/webview` while installer mode
            // keeps the default `%LOCALAPPDATA%\com.folia.notes`.
            if let Some(mut win_cfg) = app.config().app.windows.first().cloned() {
                win_cfg.create = true;
                #[cfg(target_os = "macos")]
                {
                    // Use native macOS overlay titlebar so native traffic lights,
                    // native fullscreen Space, green-button tile menu, and window shadows work.
                    win_cfg.decorations = true;
                }
                let mut wb = tauri::WebviewWindowBuilder::from_config(app.handle(), &win_cfg)?;
                #[cfg(target_os = "macos")]
                {
                    wb = wb
                        .title_bar_style(tauri::TitleBarStyle::Overlay)
                        .hidden_title(true);
                }
                if let Some(ref webview_dir) = portable_webview_dir {
                    let _ = std::fs::create_dir_all(webview_dir);
                    wb = wb.data_directory(webview_dir.clone());
                }
                #[cfg(target_os = "windows")]
                {
                    // Disable unused Edge/Chromium features to trim idle WebView2 memory and background threads.
                    // Preserve any user/benchmark `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` because setting
                    // `additional_browser_args` overrides the environment variable in WebView2.
                    let mut browser_args = String::from(
                        "--disable-features=msWebOOUI,msPdfOOUI,Translate,OptimizationHints,MediaRouter --disable-background-networking --disable-component-update --disable-sync",
                    );
                    if let Ok(extra) = std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS") {
                        let extra = extra.trim();
                        if !extra.is_empty() {
                            browser_args.push(' ');
                            browser_args.push_str(extra);
                        }
                    }
                    wb = wb.additional_browser_args(&browser_args);
                }
                let win = wb.build()?;
                #[cfg(target_os = "windows")]
                apply_native_exe_window_icon(&win);
            }

            let state = app.state::<AppRuntimeState>();
            let _ = state.watcher.init(app.handle().clone());

            // Keep window hidden until the frontend finishes hydrating theme & layout,
            // with a safety fallback so the window always appears even if JS stalls.
            let fallback_handle = app.handle().clone();
            let should_max_fallback = state.was_maximized.load(Ordering::SeqCst);
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(1500));
                if !INITIAL_WINDOW_SHOWN.load(Ordering::SeqCst) {
                    let h = fallback_handle.clone();
                    let _ = fallback_handle.run_on_main_thread(move || {
                        if let Some(win) = h.get_webview_window("main") {
                            show_main_window_ready(&win, should_max_fallback);
                        }
                    });
                }
            });

            let show_item = MenuItem::with_id(app, "tray_show", "显示 FoliaMD", true, None::<&str>)?;
            let settings_item = MenuItem::with_id(app, "tray_settings", "设置", true, None::<&str>)?;
            let separator = PredefinedMenuItem::separator(app)?;
            let quit_item = MenuItem::with_id(app, "tray_quit", "退出 FoliaMD", true, None::<&str>)?;
            let tray_menu = Menu::with_items(app, &[&show_item, &settings_item, &separator, &quit_item])?;

            let mut tray_builder = TrayIconBuilder::with_id("folia-tray")
                .menu(&tray_menu)
                .tooltip("FoliaMD")
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "tray_show" => restore_main_window(app),
                    "tray_settings" => {
                        restore_main_window(app);
                        let _ = app.emit("folia://open-settings", ());
                    }
                    "tray_quit" => clean_quit(app),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        restore_main_window(tray.app_handle());
                    }
                });

            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }

            let _ = tray_builder.build(app)?;
            Ok(())
        })
        .on_window_event(move |window, event| {
            if window.label() != "main" {
                return;
            }
            match event {
                WindowEvent::CloseRequested { api, .. } => {
                    if window.is_visible().unwrap_or(false) && !window.is_minimized().unwrap_or(false) {
                        let is_max = window.is_maximized().unwrap_or(false);
                        window_was_maximized.store(is_max, Ordering::SeqCst);
                        config::save_window_state(
                            &window_data_dir,
                            &config::WindowState { maximized: is_max },
                        );
                    }
                    if window_tray_behavior.read().close_to_tray {
                        api.prevent_close();
                        if let Some(wv) = window.app_handle().get_webview_window("main") {
                            hide_window_to_tray(&wv);
                        } else {
                            let _ = window.hide();
                        }
                    } else if let Some(tray) = window.app_handle().remove_tray_by_id("folia-tray") {
                        drop(tray);
                    }
                }
                WindowEvent::Resized(_) => {
                    if RESTORING_WINDOW.load(Ordering::SeqCst) {
                        return;
                    }
                    if window.is_minimized().unwrap_or(false) {
                        if window_tray_behavior.read().minimize_to_tray {
                            if let Some(wv) = window.app_handle().get_webview_window("main") {
                                hide_window_to_tray(&wv);
                            } else {
                                let _ = window.hide();
                            }
                        }
                    } else if window.is_visible().unwrap_or(false) {
                        if let Some(wv) = window.app_handle().get_webview_window("main") {
                            repair_corrupted_window_size(&wv);
                        }
                        let is_max = window.is_maximized().unwrap_or(false);
                        let prev = window_was_maximized.swap(is_max, Ordering::SeqCst);
                        if prev != is_max {
                            config::save_window_state(
                                &window_data_dir,
                                &config::WindowState { maximized: is_max },
                            );
                        }
                    }
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::register_workspaces,
            commands::register_standalone_files,
            commands::take_pending_open_files,
            commands::scan_workspace,
            commands::read_file,
            commands::save_file,
            commands::create_file,
            commands::create_folder,
            commands::rename_path,
            commands::move_path,
            commands::copy_path,
            commands::delete_to_trash,
            commands::list_attachments,
            commands::save_pasted_image,
            commands::download_remote_image,
            commands::copy_dropped_asset,
            commands::compute_relative_link,
            commands::resolve_relative_path,
            commands::search_files_content,
            commands::cancel_search,
            commands::load_app_config,
            commands::save_app_config,
            commands::save_recovery_draft,
            commands::delete_recovery_draft,
            commands::list_recovery_drafts,
            commands::export_html_file,
            commands::save_binary_file,
            commands::read_binary_base64,
            commands::reveal_in_file_manager,
            commands::terminal_spawn,
            commands::terminal_write,
            commands::terminal_resize,
            commands::terminal_kill,
            commands::terminal_list_shells,
            commands::set_tray_behavior,
            commands::hide_to_tray,
            commands::show_main_window,
            commands::set_max_button_rect,
            commands::quit_app,
            commands::history_save_snapshot,
            commands::history_list,
            commands::history_read,
            commands::history_delete_entry,
            commands::history_stats,
            commands::history_clear_all,
            commands::list_system_fonts,
            commands::list_note_templates,
            commands::read_note_template,
            commands::create_note_template,
            commands::delete_note_template,
            commands::open_templates_dir,
            commands::fetch_latest_github_release_fallback,
            commands::get_update_runtime_info,
            commands::download_and_install_update,
            commands::find_note_exclusive_images,
            commands::find_workspace_unused_images,
            commands::delete_paths_to_trash,
            commands::git_get_status,
            commands::git_diff_file,
            commands::git_commit_all,
            commands::git_pull,
            commands::git_push,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Folia application");
}

