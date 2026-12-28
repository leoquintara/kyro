// Kyro island — shell minimalista. El webview no tiene fs: el token del
// daemon lo lee Rust y lo entrega por comando. El archivo lo escribe el
// daemon con permisos solo-usuario; la isla corre como el mismo usuario.

use serde::Serialize;
use tauri::Manager;
use std::fs;

#[derive(Serialize)]
struct DaemonAuth {
    port: u16,
    token: String,
}

fn data_dir() -> std::path::PathBuf {
    // misma convención que el daemon: KYRO_DATA_DIR o ~/.kyro
    if let Ok(dir) = std::env::var("KYRO_DATA_DIR") {
        return std::path::PathBuf::from(dir);
    }
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .unwrap_or_else(|_| ".".to_string());
    std::path::PathBuf::from(home).join(".kyro")
}

/// Redimensionar la ventana al tamaño del contenido — la capa invisible de
/// una ventana transparente captura clicks aunque el contenido visual sea
/// una pill pequeña. La única cura real: la ventana OS ES del tamaño de lo
/// visible. Re-centra horizontal manteniendo y fija (top-center estilo isla).
#[tauri::command]
fn open_config_window(app: tauri::AppHandle) -> Result<(), String> {
    // una sola ventana de config — si ya existe, se enfoca
    if let Some(win) = app.get_webview_window("config") {
        win.set_focus().map_err(|e| e.to_string())?;
        return Ok(());
    }
    tauri::WebviewWindowBuilder::new(&app, "config", tauri::WebviewUrl::App("/config.html".into()))
        .resizable(true)
        .visible(true)
        .transparent(false)
        .title("kyro — configuración")
        .inner_size(500.0, 660.0)
        .center()
        .build()
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn resize_island(window: tauri::WebviewWindow, width: u32, height: u32) -> Result<(), String> {
    let scale = window.scale_factor().map_err(|e| e.to_string())?;
    let phys_w = (width as f64 * scale) as i32;
    let phys_h = (height as f64 * scale) as i32;
    if let Ok(Some(monitor)) = window.primary_monitor() {
        let screen_w = monitor.size().width as i32;
        let x = (screen_w - phys_w) / 2;
        window
            .set_size(tauri::PhysicalSize {
                width: phys_w.max(1) as u32,
                height: phys_h.max(1) as u32,
            })
            .map_err(|e| e.to_string())?;
        window
            .set_position(tauri::PhysicalPosition { x, y: 6 })
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn daemon_auth() -> Result<DaemonAuth, String> {
    let dir = data_dir();
    let token = fs::read_to_string(dir.join("daemon-token"))
        .map_err(|e| format!("daemon-token ilegible — ¿corre el daemon? {e}"))?
        .trim()
        .to_string();
    let port = fs::read_to_string(dir.join("daemon-port"))
        .ok()
        .and_then(|p| p.trim().parse::<u16>().ok())
        .unwrap_or(7477);
    Ok(DaemonAuth { port, token })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![daemon_auth, resize_island, open_config_window])
        .setup(|app| {
            // top-center horizontal — estilo Dynamic Island. La ventana flota
            // centrada arriba; el usuario puede arrastrarla desde la cabecera.
            use tauri::Manager;
            if let Some(win) = app.get_webview_window("main") {
                if let Ok(Some(monitor)) = win.primary_monitor() {
                    let screen = monitor.size();
                    let win_size = win.outer_size().unwrap_or(tauri::PhysicalSize {
                        width: 480,
                        height: 320,
                    });
                    let x = (screen.width as i32 - win_size.width as i32) / 2;
                    win.set_position(tauri::PhysicalPosition { x, y: 6 }).ok();

                }
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error al correr kyro island");
}
