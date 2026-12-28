// Kyro island — shell minimalista. El webview no tiene fs: el token del
// daemon lo lee Rust y lo entrega por comando. El archivo lo escribe el
// daemon con permisos solo-usuario; la isla corre como el mismo usuario.

use serde::Serialize;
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
        .invoke_handler(tauri::generate_handler![daemon_auth])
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
                    win.set_position(tauri::PhysicalPosition { x, y: 12 }).ok();
                }
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error al correr kyro island");
}
