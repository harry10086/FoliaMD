//! Native Windows 11 Snap Layouts overlay for the custom frameless Maximize button.
//!
//! Because WebView2 covers the client area of a `decorations: false` Tauri window and
//! intercepts `WM_NCHITTEST`, we place a transparent non-layered Win32 child window
//! (`dwExStyle = 0`, `WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS`, `NULL_BRUSH`) strictly
//! over the HTML Maximize button. Returning `HTMAXBUTTON` from that child window
//! triggers the native Windows 11 Snap Layouts flyout on hover while keeping the custom
//! HTML button visuals intact.
//!
//! Note: Do NOT use `WS_EX_LAYERED` on this child HWND — on Windows 11 it alters DWM
//! composition/hit-testing against WebView2 siblings and prevents `HTMAXBUTTON` from
//! reliably triggering Snap Layouts.

#[cfg(target_os = "windows")]
mod win {
    use parking_lot::Mutex;
    use std::ffi::c_void;
    use std::sync::OnceLock;
    use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

    const WS_CHILD: u32 = 0x4000_0000;
    const WS_VISIBLE: u32 = 0x1000_0000;
    const WS_CLIPSIBLINGS: u32 = 0x0400_0000;
    const HWND_TOP: *mut c_void = std::ptr::null_mut();
    const SWP_NOACTIVATE: u32 = 0x0010;
    const SWP_SHOWWINDOW: u32 = 0x0040;
    const SW_HIDE: i32 = 0;

    const NULL_BRUSH: i32 = 5;

    const WM_ERASEBKGND: u32 = 0x0014;
    const WM_PAINT: u32 = 0x000F;
    const WM_SETCURSOR: u32 = 0x0020;
    const WM_NCHITTEST: u32 = 0x0084;
    const WM_NCMOUSEMOVE: u32 = 0x00A0;
    const WM_NCLBUTTONDOWN: u32 = 0x00A1;
    const WM_NCLBUTTONUP: u32 = 0x00A2;
    const WM_NCMOUSELEAVE: u32 = 0x02A2;
    const WM_SYSCOMMAND: u32 = 0x0112;

    const SC_MAXIMIZE: usize = 0xF030;
    const SC_RESTORE: usize = 0xF120;

    const HTMAXBUTTON: isize = 9;
    const TME_LEAVE: u32 = 0x0000_0002;
    const TME_NONCLIENT: u32 = 0x0000_0010;
    const IDC_ARROW: usize = 32512;

    #[repr(C)]
    struct PaintStruct {
        hdc: *mut c_void,
        f_erase: i32,
        rc_paint: [i32; 4],
        f_restore: i32,
        f_inc_update: i32,
        rgb_reserved: [u8; 32],
    }

    #[repr(C)]
    struct TrackMouseEventStruct {
        cb_size: u32,
        dw_flags: u32,
        hwnd_track: *mut c_void,
        dw_hover_time: u32,
    }

    #[repr(C)]
    struct WndClassExW {
        cb_size: u32,
        style: u32,
        lpfn_wnd_proc: Option<unsafe extern "system" fn(*mut c_void, u32, usize, isize) -> isize>,
        cb_cls_extra: i32,
        cb_wnd_extra: i32,
        h_instance: *mut c_void,
        h_icon: *mut c_void,
        h_cursor: *mut c_void,
        hbr_background: *mut c_void,
        lpsz_menu_name: *const u16,
        lpsz_class_name: *const u16,
        h_icon_sm: *mut c_void,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn GetModuleHandleW(lp_module_name: *const u16) -> *mut c_void;
    }

    #[link(name = "gdi32")]
    extern "system" {
        fn GetStockObject(i: i32) -> *mut c_void;
    }

    #[link(name = "user32")]
    extern "system" {
        fn RegisterClassExW(lpwcx: *const WndClassExW) -> u16;
        fn CreateWindowExW(
            dw_ex_style: u32,
            lp_class_name: *const u16,
            lp_window_name: *const u16,
            dw_style: u32,
            x: i32,
            y: i32,
            n_width: i32,
            n_height: i32,
            hwnd_parent: *mut c_void,
            h_menu: *mut c_void,
            h_instance: *mut c_void,
            lp_param: *mut c_void,
        ) -> *mut c_void;
        fn DefWindowProcW(hwnd: *mut c_void, msg: u32, wparam: usize, lparam: isize) -> isize;
        fn BeginPaint(hwnd: *mut c_void, lp_paint: *mut PaintStruct) -> *mut c_void;
        fn EndPaint(hwnd: *mut c_void, lp_paint: *const PaintStruct) -> i32;
        fn SetWindowPos(
            hwnd: *mut c_void,
            hwnd_insert_after: *mut c_void,
            x: i32,
            y: i32,
            cx: i32,
            cy: i32,
            u_flags: u32,
        ) -> i32;
        fn ShowWindow(hwnd: *mut c_void, n_cmd_show: i32) -> i32;
        fn TrackMouseEvent(lp_event_track: *mut TrackMouseEventStruct) -> i32;
        fn LoadCursorW(h_instance: *mut c_void, lp_cursor_name: *const u16) -> *mut c_void;
        fn SetCursor(h_cursor: *mut c_void) -> *mut c_void;
        fn IsWindow(hwnd: *mut c_void) -> i32;
        fn IsZoomed(hwnd: *mut c_void) -> i32;
        fn SendMessageW(hwnd: *mut c_void, msg: u32, wparam: usize, lparam: isize) -> isize;
    }

    struct SnapOverlayState {
        overlay_hwnd: usize,
        parent_hwnd: usize,
        app: AppHandle,
        hover_tracked: bool,
        pressed: bool,
    }

    static SNAP_STATE: OnceLock<Mutex<Option<SnapOverlayState>>> = OnceLock::new();

    fn state_lock() -> &'static Mutex<Option<SnapOverlayState>> {
        SNAP_STATE.get_or_init(|| Mutex::new(None))
    }

    fn emit_state(app: &AppHandle, state: &str) {
        let _ = app.emit("folia://max-btn-state", state);
    }

    unsafe extern "system" fn overlay_wndproc(
        hwnd: *mut c_void,
        msg: u32,
        wparam: usize,
        lparam: isize,
    ) -> isize {
        match msg {
            WM_ERASEBKGND => 1,
            WM_PAINT => {
                let mut ps: PaintStruct = std::mem::zeroed();
                BeginPaint(hwnd, &mut ps);
                EndPaint(hwnd, &ps);
                0
            }
            WM_SETCURSOR => {
                SetCursor(LoadCursorW(std::ptr::null_mut(), IDC_ARROW as *const u16));
                1
            }
            WM_NCHITTEST => HTMAXBUTTON,
            WM_NCMOUSEMOVE => {
                let mut emit_app = None;
                if let Some(st) = state_lock().lock().as_mut() {
                    if !st.hover_tracked {
                        st.hover_tracked = true;
                        let mut tme = TrackMouseEventStruct {
                            cb_size: std::mem::size_of::<TrackMouseEventStruct>() as u32,
                            dw_flags: TME_LEAVE | TME_NONCLIENT,
                            hwnd_track: hwnd,
                            dw_hover_time: 0,
                        };
                        TrackMouseEvent(&mut tme);
                        if !st.pressed {
                            emit_app = Some(st.app.clone());
                        }
                    }
                }
                if let Some(app) = emit_app {
                    emit_state(&app, "hover");
                }
                0
            }
            WM_NCMOUSELEAVE => {
                let mut emit_app = None;
                if let Some(st) = state_lock().lock().as_mut() {
                    st.hover_tracked = false;
                    st.pressed = false;
                    emit_app = Some(st.app.clone());
                }
                if let Some(app) = emit_app {
                    emit_state(&app, "normal");
                }
                0
            }
            WM_NCLBUTTONDOWN if wparam as isize == HTMAXBUTTON => {
                let mut emit_app = None;
                if let Some(st) = state_lock().lock().as_mut() {
                    st.pressed = true;
                    emit_app = Some(st.app.clone());
                }
                if let Some(app) = emit_app {
                    emit_state(&app, "active");
                }
                // Return 0 so Windows does not draw a legacy classic button frame
                0
            }
            WM_NCLBUTTONUP if wparam as isize == HTMAXBUTTON => {
                let mut action = None;
                if let Some(st) = state_lock().lock().as_mut() {
                    let was_pressed = st.pressed;
                    st.pressed = false;
                    if was_pressed {
                        action = Some((st.app.clone(), st.parent_hwnd as *mut c_void));
                    }
                }
                if let Some((app, parent_hwnd)) = action {
                    emit_state(&app, "normal");
                    if !parent_hwnd.is_null() && IsWindow(parent_hwnd) != 0 {
                        let cmd = if IsZoomed(parent_hwnd) != 0 {
                            SC_RESTORE
                        } else {
                            SC_MAXIMIZE
                        };
                        SendMessageW(parent_hwnd, WM_SYSCOMMAND, cmd, 0);
                    }
                }
                0
            }
            _ => DefWindowProcW(hwnd, msg, wparam, lparam),
        }
    }

    fn ensure_overlay(window: &WebviewWindow) -> Option<*mut c_void> {
        {
            let guard = state_lock().lock();
            if let Some(ref st) = *guard {
                if st.overlay_hwnd != 0 && unsafe { IsWindow(st.overlay_hwnd as *mut c_void) != 0 } {
                    return Some(st.overlay_hwnd as *mut c_void);
                }
            }
        }

        let parent_hwnd = window.hwnd().ok()?.0 as *mut c_void;
        let class_name: Vec<u16> = "FoliaSnapMaxOverlay\0".encode_utf16().collect();
        let empty_title: [u16; 1] = [0];

        unsafe {
            let h_instance = GetModuleHandleW(std::ptr::null());
            let wc = WndClassExW {
                cb_size: std::mem::size_of::<WndClassExW>() as u32,
                style: 0,
                lpfn_wnd_proc: Some(overlay_wndproc),
                cb_cls_extra: 0,
                cb_wnd_extra: 0,
                h_instance,
                h_icon: std::ptr::null_mut(),
                h_cursor: LoadCursorW(std::ptr::null_mut(), IDC_ARROW as *const u16),
                hbr_background: GetStockObject(NULL_BRUSH),
                lpsz_menu_name: std::ptr::null(),
                lpsz_class_name: class_name.as_ptr(),
                h_icon_sm: std::ptr::null_mut(),
            };
            let _ = RegisterClassExW(&wc);

            let hwnd = CreateWindowExW(
                0,
                class_name.as_ptr(),
                empty_title.as_ptr(),
                WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
                0,
                0,
                1,
                1,
                parent_hwnd,
                std::ptr::null_mut(),
                h_instance,
                std::ptr::null_mut(),
            );
            if hwnd.is_null() {
                return None;
            }

            let mut guard = state_lock().lock();
            *guard = Some(SnapOverlayState {
                overlay_hwnd: hwnd as usize,
                parent_hwnd: parent_hwnd as usize,
                app: window.app_handle().clone(),
                hover_tracked: false,
                pressed: false,
            });
            Some(hwnd)
        }
    }

    pub fn sync_rect(window: &WebviewWindow, x: i32, y: i32, w: i32, h: i32, visible: bool) {
        let Some(hwnd) = ensure_overlay(window) else {
            return;
        };
        unsafe {
            if !visible || w <= 0 || h <= 0 {
                let _ = ShowWindow(hwnd, SW_HIDE);
                let emit_app = {
                    let mut guard = state_lock().lock();
                    if let Some(st) = guard.as_mut() {
                        if st.hover_tracked || st.pressed {
                            st.hover_tracked = false;
                            st.pressed = false;
                            Some(st.app.clone())
                        } else {
                            None
                        }
                    } else {
                        None
                    }
                };
                if let Some(app) = emit_app {
                    emit_state(&app, "normal");
                }
                return;
            }
            let _ = SetWindowPos(hwnd, HWND_TOP, x, y, w, h, SWP_NOACTIVATE | SWP_SHOWWINDOW);
        }
    }
}

pub fn sync_max_button_rect(
    window: &tauri::WebviewWindow,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    visible: bool,
) {
    #[cfg(target_os = "windows")]
    {
        win::sync_rect(window, x, y, w, h, visible);
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (window, x, y, w, h, visible);
    }
}
