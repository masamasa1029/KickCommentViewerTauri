// Windowsでコンソールウィンドウを出さないための指定。
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    kick_comment_viewer_tauri_lib::run()
}
