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

fn screen_to_window_css(
    screen_x: f64,
    screen_y: f64,
    window_x: f64,
    window_y: f64,
    scale: f64,
) -> [f64; 2] {
    let scale = if scale > 0.0 { scale } else { 1.0 };
    [(screen_x - window_x) / scale, (screen_y - window_y) / scale]
}

fn cursor_moved(last: Option<(i32, i32)>, current: (i32, i32)) -> bool {
    match last {
        None => true,
        Some((last_x, last_y)) => {
            last_x.abs_diff(current.0) > 2 || last_y.abs_diff(current.1) > 2
        }
    }
}

#[cfg(test)]
mod cursor_tracking_tests {
    use super::{cursor_moved, screen_to_window_css};

    #[test]
    fn global_cursor_is_emitted_in_webview_logical_coordinates() {
        assert_eq!(
            screen_to_window_css(1200.0, 700.0, 1000.0, 600.0, 2.0),
            [100.0, 50.0]
        );
    }

    #[test]
    fn zero_scale_falls_back_without_panicking() {
        assert_eq!(
            screen_to_window_css(20.0, 30.0, 5.0, 10.0, 0.0),
            [15.0, 20.0]
        );
    }

    #[test]
    fn first_cursor_position_is_emitted_without_integer_overflow() {
        assert!(cursor_moved(None, (1200, 700)));
    }

    #[test]
    fn cursor_threshold_ignores_jitter_but_keeps_vertical_motion() {
        assert!(!cursor_moved(Some((10, 10)), (12, 11)));
        assert!(cursor_moved(Some((10, 10)), (10, 13)));
    }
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
// el hub de configuracion — playbook coucou: una WebView2 creada en runtime
// sale EN BLANCO en windows (bug que coucou documenta en su lib.rs). la
// ventana que funciona es la que existe desde el arranque: se crea oculta
// en setup, cerrar solo la oculta, y abrir es show()+focus()
pub const HUB_LABEL: &str = "config";

fn config_url(app: &tauri::AppHandle) -> tauri::WebviewUrl {
    #[cfg(dev)]
    if let Some(mut base) = app.config().build.dev_url.clone() {
        base.set_path("/config.html");
        return tauri::WebviewUrl::External(base);
    }
    let _ = app;
    tauri::WebviewUrl::App("config.html".into())
}

fn create_config_window(app: &tauri::AppHandle) {
    let url = config_url(app);
    if let Ok(win) = tauri::WebviewWindowBuilder::new(app, HUB_LABEL, url)
        .title("kyro — configuración")
        .inner_size(520.0, 680.0)
        .min_inner_size(420.0, 480.0)
        .resizable(true)
        .visible(false)
        .center()
        .build()
    {
        let this = win.clone();
        win.on_window_event(move |event| {
            // cerrar = ocultar, NUNCA destruir — destruida no se puede reabrir
            // sin revivir el bug de la ventana en blanco
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = this.hide();
            }
        });
    }
}

#[tauri::command]
fn show_config_window(app: tauri::AppHandle) -> Result<(), String> {
    let win = app
        .get_webview_window(HUB_LABEL)
        .ok_or("hub no existe — debió crearse en el arranque")?;
    win.show().map_err(|e| e.to_string())?;
    win.set_focus().map_err(|e| e.to_string())?;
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
        .invoke_handler(tauri::generate_handler![daemon_auth, resize_island, show_config_window])
        .setup(|app| {
        create_config_window(&app.handle());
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

                // tracking global del cursor — los ojos del guardian siguen al
                // usuario por todo el escritorio. en windows cursor_position()
                // usa GetCursorPos: coordenadas validas incluso fuera de la
                // ventana (limitacion estructural del webview: mousemove solo
                // existe dentro). emite solo cuando hay movimiento real:
                // cursor quieto = cero eventos = consumo cero, la regla global
                // se cumple por construccion y no por vigilancia.
                {
                    use tauri::Emitter;
                    let tracker = win.clone();
                    std::thread::spawn(move || {
                        let mut last = None;
                        loop {
                            if let Ok(pos) = tracker.cursor_position() {
                                let xi = pos.x as i32;
                                let yi = pos.y as i32;
                                if cursor_moved(last, (xi, yi)) {
                                    last = Some((xi, yi));
                                    let origin = tracker
                                        .outer_position()
                                        .unwrap_or(tauri::PhysicalPosition { x: 0, y: 0 });
                                    let scale = tracker.scale_factor().unwrap_or(1.0);
                                    let local = screen_to_window_css(
                                        pos.x,
                                        pos.y,
                                        origin.x as f64,
                                        origin.y as f64,
                                        scale,
                                    );
                                    let _ = tracker.emit("guardian-cursor", local);
                                }
                            }
                            std::thread::sleep(std::time::Duration::from_millis(66));
                        }
                    });
                }
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error al correr kyro island");
}
