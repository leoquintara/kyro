// Kyro island — shell minimalista. El webview no tiene fs: el token del
// daemon lo lee Rust y lo entrega por comando. El archivo lo escribe el
// daemon con permisos solo-usuario; la isla corre como el mismo usuario.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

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

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![daemon_auth])
        .run(tauri::generate_context!())
        .expect("error al correr kyro island");
}
