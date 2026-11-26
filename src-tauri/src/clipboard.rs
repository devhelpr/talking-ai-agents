#[tauri::command]
pub async fn copy_text(text: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        use std::process::Stdio;
        use tokio::{io::AsyncWriteExt, process::Command};

        let mut pasteboard = Command::new("/usr/bin/pbcopy")
            .env("LC_CTYPE", "en_US.UTF-8")
            .stdin(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .map_err(|error| format!("Could not open the clipboard: {error}"))?;
        let mut stdin = pasteboard
            .stdin
            .take()
            .ok_or("Clipboard input is unavailable.")?;
        stdin
            .write_all(text.as_bytes())
            .await
            .map_err(|error| format!("Could not write to the clipboard: {error}"))?;
        drop(stdin);
        if pasteboard.wait().await.is_ok_and(|status| status.success()) {
            Ok(())
        } else {
            Err("Could not write to the clipboard.".into())
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = text;
        Err("The desktop clipboard fallback is available on macOS.".into())
    }
}
