#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod clipboard;
mod runner;
mod workspace;

fn main() {
    tauri::Builder::default()
        .manage(runner::Runs::default())
        .invoke_handler(tauri::generate_handler![
            runner::discover,
            runner::run_turn,
            runner::cancel_turn,
            clipboard::copy_text,
            workspace::load_workspace,
            workspace::save_workspace
        ])
        .build(tauri::generate_context!())
        .expect("could not initialize Colloquy")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                use tauri::Manager;
                app.state::<runner::Runs>().cancel_all();
            }
        });
}
