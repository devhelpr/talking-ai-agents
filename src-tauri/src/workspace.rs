use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use tauri::Manager;
use tempfile::NamedTempFile;

fn workspace_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|dir| dir.join("workspace.json"))
        .map_err(|error| format!("Could not locate the workspace folder: {error}"))
}

fn read_workspace(path: &Path) -> io::Result<Option<String>> {
    match fs::read_to_string(path) {
        Ok(snapshot) => Ok(Some(snapshot)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

fn write_workspace(path: &Path, snapshot: &str) -> io::Result<()> {
    let dir = path.parent().expect("workspace path has a parent");
    fs::create_dir_all(dir)?;
    let mut file = NamedTempFile::new_in(dir)?;
    file.write_all(snapshot.as_bytes())?;
    file.as_file().sync_all()?;
    file.persist(path).map_err(|error| error.error)?;
    Ok(())
}

#[tauri::command(async)]
pub fn load_workspace(app: tauri::AppHandle) -> Result<Option<String>, String> {
    read_workspace(&workspace_path(&app)?)
        .map_err(|error| format!("Could not read the saved workspace: {error}"))
}

#[tauri::command(async)]
pub fn save_workspace(app: tauri::AppHandle, snapshot: String) -> Result<(), String> {
    write_workspace(&workspace_path(&app)?, &snapshot)
        .map_err(|error| format!("Could not save the workspace: {error}"))
}
