// Kyro island — binario thin; la lógica vive en lib.rs (patrón Tauri 2 mobile-ready).
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    kyro_island_lib::run();
}
