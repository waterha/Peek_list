// Prevents an extra console window on Windows in release builds.
// Keeping it empty is intentional; the real code lives in lib.rs.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    peek_list_lib::run()
}
