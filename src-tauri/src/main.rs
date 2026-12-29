//! The ODIX Studio window. Only what needs Tauri is here; everything else is in `studio-core`.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod commands;

use tauri::http::{header, Request, Response};
use tauri::{Manager, RunEvent, Theme, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};

use studio_core::{Studio, CLICKS, PREVIEW_CSP};

/// Where previews are served, away from the editor's own address.
const PREVIEW: &str = "http://odixpage.localhost";

/// Runs in every frame before its own scripts. A Content Security Policy can't stop WebRTC, so it is
/// removed from all of them, also from frames a page makes itself; the editor doesn't use it.
const NO_WEBRTC: &str = "delete window.RTCPeerConnection;delete window.webkitRTCPeerConnection";

fn serve(studio: &Studio, request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    let path = request.uri().path();
    let p = studio.serve(path);
    // The page has no origin of its own in its sandbox, so its fonts and scripts count as foreign.
    let mut r = Response::builder().status(p.status).header(header::CONTENT_TYPE, p.content_type).header(header::CACHE_CONTROL, "no-store").header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*").header(header::X_CONTENT_TYPE_OPTIONS, "nosniff");
    // Media get the policy too: an SVG or HTML file could be opened as a page of its own.
    let project = path.split('/').nth(1).unwrap_or_default();
    r = r.header(header::CONTENT_SECURITY_POLICY, PREVIEW_CSP.replace("{base}", &format!("{PREVIEW}/{project}/")));
    r.body(p.body).expect("the headers are valid")
}

/// Gives the title bar the ground of the window (`--ground` in `styles.css`). It stays the system's
/// own, with all it can do. Windows 10 refuses, and keeps its colour.
#[cfg(windows)]
fn colour_title_bar(w: &WebviewWindow, theme: Theme) {
    use windows::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_CAPTION_COLOR};
    // 0x00BBGGRR
    let ground: u32 = if theme == Theme::Dark { 0x1b_1612 } else { 0xf1_eae4 };
    if let Ok(h) = w.hwnd() {
        let _ = unsafe { DwmSetWindowAttribute(h, DWMWA_CAPTION_COLOR, (&raw const ground).cast(), size_of::<u32>() as u32) };
    }
}
#[cfg(not(windows))]
fn colour_title_bar(_: &WebviewWindow, _: Theme) {}

fn main() {
    // One thread less than there are, so that the window stays quick during a build.
    let threads = std::thread::available_parallelism().map_or(1, |n| n.get().saturating_sub(1).max(1));
    let _ = rayon::ThreadPoolBuilder::new().num_threads(threads).build_global();

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Studio::default())
        .manage(commands::Jobs::default())
        .register_asynchronous_uri_scheme_protocol("odixpage", |ctx, request, answer| {
            let app = ctx.app_handle().clone();
            tauri::async_runtime::spawn_blocking(move || answer.respond(serve(&app.state::<Studio>(), &request)));
        })
        .invoke_handler(commands::handler())
        .setup(|app| {
            let mut w = WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
                .title("ODIX Studio")
                .inner_size(1360.0, 860.0)
                .min_inner_size(900.0, 560.0)
                .initialization_script_for_all_frames(NO_WEBRTC)
                .initialization_script_for_all_frames(CLICKS)
                // The window itself never leaves the editor.
                .on_navigation(|url| url.host_str() == Some("tauri.localhost") || cfg!(debug_assertions) && url.host_str() == Some("localhost"))
                .on_download(|_, _| false);
            // Tests give the window a profile of its own and drive it through its debugging port.
            if let Some(dir) = std::env::var_os("ODIX_STUDIO_PROFILE") {
                w = w.data_directory(dir.into());
            }
            let w = w.build()?;
            colour_title_bar(&w, w.theme()?);
            w.clone().on_window_event(move |e| {
                if let WindowEvent::ThemeChanged(theme) = e {
                    colour_title_bar(&w, *theme);
                }
            });
            Ok(())
        })
        .build(tauri::generate_context!());
    match app {
        Ok(app) => app.run(|app, event| {
            // The process ends without dropping what is open.
            if let RunEvent::Exit = event {
                app.state::<Studio>().close();
            }
        }),
        Err(e) => {
            eprintln!("ODIX Studio could not start: {e}");
            std::process::exit(1);
        }
    }
}
