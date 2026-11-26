use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::{BTreeMap, HashSet},
    env, fs,
    path::{Path, PathBuf},
    process::Stdio,
    sync::Mutex,
    time::Duration,
};
use tauri::{ipc::Channel, State};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::{Child, Command},
    sync::oneshot,
};

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Provider {
    Codex,
    Claude,
}

impl Provider {
    fn executable(self) -> &'static str {
        match self {
            Self::Codex => "codex",
            Self::Claude => "claude",
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Agent {
    provider: Provider,
    executable: String,
    config_dir: String,
    profile: String,
    settings_file: String,
    model: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Discovery {
    executable: Option<String>,
    config_dir: Option<String>,
    profiles: Vec<String>,
    models: Vec<String>,
    settings_files: Vec<String>,
}

fn home() -> Option<PathBuf> {
    env::var_os("HOME")
        .or_else(|| env::var_os("USERPROFILE"))
        .map(PathBuf::from)
}

fn expand(value: &str) -> PathBuf {
    if let Some(relative) = value.strip_prefix("~/") {
        if let Some(home) = home() {
            return home.join(relative);
        }
    }
    PathBuf::from(value)
}

fn vite_bin() -> Option<PathBuf> {
    env::var_os("VP_HOME")
        .map(PathBuf::from)
        .or_else(|| home().map(|dir| dir.join(".vite-plus")))
        .map(|dir| dir.join("bin"))
}

fn search_path() -> Vec<PathBuf> {
    let mut paths = Vec::new();
    paths.extend(vite_bin());
    if let Some(home) = home() {
        paths.extend([home.join(".local/bin"), home.join(".cargo/bin")]);
    }
    #[cfg(unix)]
    paths.extend(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"].map(PathBuf::from));
    if let Some(path) = env::var_os("PATH") {
        paths.extend(env::split_paths(&path).filter(|path| path.is_absolute()));
    }
    paths
}

fn is_executable(path: &Path) -> bool {
    let Ok(metadata) = path.metadata() else {
        return false;
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        metadata.is_file() && metadata.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    metadata.is_file()
}

fn executable(provider: Provider, override_path: &str) -> Result<PathBuf, String> {
    let name = provider.executable();
    if !override_path.trim().is_empty() {
        let path = expand(override_path.trim());
        return (path.is_absolute() && is_executable(&path))
            .then_some(path)
            .ok_or_else(|| {
                format!("Choose an executable file for {name} using an absolute path or ~/…")
            });
    }

    for directory in search_path() {
        let path = directory.join(name);
        if is_executable(&path) {
            return Ok(path);
        }
        #[cfg(windows)]
        {
            let path = path.with_extension("exe");
            if is_executable(&path) {
                return Ok(path);
            }
        }
    }
    Err(format!(
        "Could not find {name}. Install its CLI or set the executable in Local configuration."
    ))
}

fn default_config(provider: Provider) -> Option<PathBuf> {
    let (variable, directory) = match provider {
        Provider::Codex => ("CODEX_HOME", ".codex"),
        Provider::Claude => ("CLAUDE_CONFIG_DIR", ".claude"),
    };
    env::var_os(variable)
        .filter(|path| !path.is_empty())
        .map(PathBuf::from)
        .or_else(|| home().map(|home| home.join(directory)))
}

fn local_path(value: &str, is_directory: bool) -> Result<Option<PathBuf>, String> {
    if value.trim().is_empty() {
        return Ok(None);
    }
    let path = expand(value.trim());
    let exists = if is_directory {
        path.is_dir()
    } else {
        path.is_file()
    };
    if path.is_absolute() && exists {
        Ok(Some(path))
    } else {
        let kind = if is_directory { "directory" } else { "file" };
        Err(format!(
            "Could not find the configuration {kind} at {}. Use an absolute path or ~/…",
            path.display()
        ))
    }
}

fn model_catalog(directory: &Path) -> Vec<String> {
    let Ok(bytes) = fs::read(directory.join("models_cache.json")) else {
        return Vec::new();
    };
    let Ok(index) = serde_json::from_slice::<Value>(&bytes) else {
        return Vec::new();
    };
    let Some(models) = index["models"].as_array() else {
        return Vec::new();
    };
    let mut seen = HashSet::new();
    models
        .iter()
        .filter(|model| {
            model["visibility"]
                .as_str()
                .is_none_or(|visibility| visibility == "list")
        })
        .filter_map(|model| model["slug"].as_str())
        .filter(|slug| seen.insert(*slug))
        .map(str::to_owned)
        .collect()
}

#[tauri::command]
pub fn discover(provider: String, config_dir: String) -> Result<Discovery, String> {
    let provider = match provider.as_str() {
        "codex" => Provider::Codex,
        "claude" => Provider::Claude,
        _ => return Err("Unknown provider.".into()),
    };
    let directory = local_path(&config_dir, true)?.or_else(|| default_config(provider));
    let mut result = Discovery {
        executable: executable(provider, "")
            .ok()
            .map(|path| path.display().to_string()),
        config_dir: directory.as_ref().map(|path| path.display().to_string()),
        profiles: Vec::new(),
        models: Vec::new(),
        settings_files: Vec::new(),
    };
    match provider {
        Provider::Codex => {
            if let Some(directory) = directory {
                result.models = model_catalog(&directory);
                for entry in fs::read_dir(directory).into_iter().flatten().flatten() {
                    if let Some(name) = entry
                        .file_name()
                        .to_str()
                        .and_then(|name| name.strip_suffix(".config.toml"))
                    {
                        result.profiles.push(name.to_owned());
                    }
                }
                result.profiles.sort();
            }
        }
        Provider::Claude => {
            result.models = ["sonnet", "opus", "haiku"].map(str::to_owned).to_vec();
            if let Some(directory) = directory {
                for entry in fs::read_dir(directory).into_iter().flatten().flatten() {
                    let name = entry.file_name();
                    if name
                        .to_str()
                        .is_some_and(|name| name.starts_with("settings") && name.ends_with(".json"))
                        && entry.path().is_file()
                    {
                        result
                            .settings_files
                            .push(entry.path().display().to_string());
                    }
                }
                result.settings_files.sort();
            }
        }
    }

    Ok(result)
}

fn codex_mcp_override(config_dir: Option<&Path>, profile: &str) -> Result<Option<String>, String> {
    let mut paths = vec![PathBuf::from("/etc/codex/config.toml")];
    if let Some(directory) = config_dir {
        paths.push(directory.join("config.toml"));
        if !profile.is_empty() {
            paths.push(directory.join(format!("{profile}.config.toml")));
        }
    }
    let mut servers = BTreeMap::new();
    for path in paths {
        let source = match fs::read_to_string(&path) {
            Ok(source) => source,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => continue,
            Err(err) => return Err(format!("Could not read {}: {err}", path.display())),
        };
        let config = source
            .parse::<toml::Table>()
            .map_err(|_| format!("Invalid Codex TOML at {}.", path.display()))?;
        for config in [
            Some(&config),
            config
                .get("profiles")
                .and_then(|value| value.get(profile))
                .and_then(toml::Value::as_table),
        ] {
            if let Some(names) = config
                .and_then(|table| table.get("mcp_servers"))
                .and_then(toml::Value::as_table)
            {
                for name in names.keys() {
                    servers.insert(name.to_owned(), BTreeMap::from([("enabled", false)]));
                }
            }
        }
    }
    if servers.is_empty() {
        return Ok(None);
    }
    let table = toml::Value::try_from(servers).map_err(|err| err.to_string())?;
    // An empty table is merged with the user config. Disable each named server explicitly.
    Ok(Some(format!("mcp_servers={table}")))
}

fn claude_settings(file: Option<&Path>, directory: &Path) -> Result<PathBuf, String> {
    let mut settings = match file {
        None => serde_json::Map::new(),
        Some(path) => {
            let source = fs::read(path)
                .map_err(|err| format!("Could not read {}: {err}", path.display()))?;
            serde_json::from_slice(&source)
                .map_err(|_| format!("Invalid Claude settings JSON at {}.", path.display()))?
        }
    };
    settings.insert("disableAllHooks".into(), Value::Bool(true));
    settings.insert("disableClaudeAiConnectors".into(), Value::Bool(true));
    let path = directory.join("claude-settings.json");
    let data = serde_json::to_vec(&settings).map_err(|err| err.to_string())?;
    fs::write(&path, data).map_err(|err| format!("Could not prepare Claude settings: {err}"))?;
    Ok(path)
}

fn command(agent: &Agent, directory: &Path) -> Result<Command, String> {
    let binary = executable(agent.provider, &agent.executable)?;
    let mut command = Command::new(binary);
    command
        .current_dir(directory)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .env_remove("CLAUDECODE")
        .env_remove("CLAUDE_CODE_ENTRYPOINT");
    #[cfg(unix)]
    command.process_group(0);
    if let Ok(path) = env::join_paths(search_path()) {
        command.env("PATH", path);
    }
    let config_dir = local_path(&agent.config_dir, true)?;
    match agent.provider {
        Provider::Codex => {
            if let Some(path) = &config_dir {
                command.env("CODEX_HOME", path);
            }
            command.args([
                "--ask-for-approval",
                "never",
                "exec",
                "--json",
                "--ephemeral",
                "--skip-git-repo-check",
                "--sandbox",
                "read-only",
                "-c",
                "web_search=\"disabled\"",
                "--disable",
                "shell_tool",
                "--disable",
                "unified_exec",
                "--disable",
                "hooks",
                "--disable",
                "plugins",
                "--disable",
                "apps",
                "--disable",
                "multi_agent",
                "--disable",
                "multi_agent_v2",
            ]);
            let profile = agent.profile.trim();
            if !profile.is_empty() {
                if profile.starts_with('-')
                    || !profile
                        .chars()
                        .all(|ch| ch.is_ascii_alphanumeric() || "_-.".contains(ch))
                    || matches!(profile, "." | "..")
                {
                    return Err("Use a Codex profile name containing letters, numbers, dots, hyphens, or underscores.".into());
                }
                command.arg("--profile").arg(profile);
            }
            let config_dir = config_dir.or_else(|| default_config(agent.provider));
            if let Some(value) = codex_mcp_override(config_dir.as_deref(), profile)? {
                command.arg("-c").arg(value);
            }
        }
        Provider::Claude => {
            if let Some(path) = config_dir {
                command.env("CLAUDE_CONFIG_DIR", path);
            }
            command.args([
                "--print",
                "--verbose",
                "--output-format",
                "stream-json",
                "--include-partial-messages",
                "--no-session-persistence",
                "--strict-mcp-config",
                "--tools",
                "",
                "--disable-slash-commands",
                "--no-chrome",
                "--permission-mode",
                "dontAsk",
                "--permission-prompts",
                "none",
            ]);
            let settings = local_path(&agent.settings_file, false)?;
            command
                .arg("--setting-sources")
                .arg(if settings.is_some() { "" } else { "user" });
            command
                .arg("--settings")
                .arg(claude_settings(settings.as_deref(), directory)?);
            command
                .env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1")
                .env("CLAUDE_CODE_DISABLE_AUTO_MEMORY", "1")
                .env("CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY", "1");
        }
    }
    let model = agent.model.trim();
    if !model.is_empty() {
        if model.starts_with('-') {
            return Err("Enter a model ID or alias.".into());
        }
        command.arg("--model").arg(model);
    }
    if matches!(agent.provider, Provider::Codex) {
        command.arg("-");
    }

    Ok(command)
}

#[derive(Default)]
pub struct Runs {
    state: Mutex<RunState>,
}

#[derive(Default)]
struct RunState {
    active: Option<ActiveRun>,
    early_cancel: Option<String>,
    exiting: bool,
}

struct ActiveRun {
    id: String,
    cancel: Option<oneshot::Sender<()>>,
    pid: Option<u32>,
}

impl Runs {
    pub fn cancel_all(&self) {
        let mut state = self.state.lock().unwrap();
        state.exiting = true;
        if let Some(run) = state.active.as_mut() {
            #[cfg(unix)]
            if let Some(pid) = run.pid {
                kill_group(pid);
            }
            if let Some(cancel) = run.cancel.take() {
                let _ = cancel.send(());
            }
        }
    }
}

struct RunGuard<'a>(&'a Runs);

impl Drop for RunGuard<'_> {
    fn drop(&mut self) {
        self.0.state.lock().unwrap().active.take();
    }
}

#[cfg(unix)]
fn kill_group(pid: u32) {
    // The spawned CLI is the group leader, including any processes started by a shim.
    unsafe { libc::kill(-(pid as libc::pid_t), libc::SIGKILL) };
}

async fn stop(child: &mut Child) {
    #[cfg(unix)]
    if let Some(pid) = child.id() {
        kill_group(pid);
    }
    let _ = child.kill().await;
}

#[tauri::command]
pub fn cancel_turn(runs: State<'_, Runs>, id: String) {
    runs.cancel(id);
}

impl Runs {
    fn cancel(&self, id: String) {
        let mut state = self.state.lock().unwrap();
        if let Some(run) = state.active.as_mut().filter(|run| run.id == id) {
            if let Some(cancel) = run.cancel.take() {
                let _ = cancel.send(());
            }
        } else {
            state.early_cancel = Some(id);
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum TurnResult {
    Done { text: String, model: Option<String> },
    Cancelled,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    text: String,
    model: Option<String>,
}

#[derive(Default)]
struct Output {
    progress: Option<Progress>,
    answer: Option<String>,
    model: Option<String>,
    streamed: String,
    error: Option<String>,
}

impl Output {
    fn ingest(&mut self, provider: Provider, line: &str) {
        let Ok(event) = serde_json::from_str::<Value>(line) else {
            return;
        };
        match (provider, event["type"].as_str().unwrap_or_default()) {
            (Provider::Codex, "item.completed") if event["item"]["type"] == "agent_message" => {
                if let Some(text) = event["item"]["text"].as_str() {
                    self.answer = Some(text.to_owned());
                    self.update(text.to_owned());
                }
            }
            (Provider::Codex, "turn.failed") => {
                self.error = event["error"]["message"].as_str().map(str::to_owned);
            }
            (Provider::Claude, "system") if event["subtype"] == "init" => {
                self.model = event["model"].as_str().map(str::to_owned);
                self.update(self.streamed.clone());
            }
            (Provider::Claude, "stream_event") if event["parent_tool_use_id"].is_null() => {
                let inner = &event["event"];
                if inner["type"] == "content_block_delta" && inner["delta"]["type"] == "text_delta"
                {
                    if let Some(text) = inner["delta"]["text"].as_str() {
                        self.streamed.push_str(text);
                        self.update(self.streamed.clone());
                    }
                }
            }
            (Provider::Claude, "result") if event["is_error"] == true => {
                self.error = event["result"].as_str().map(str::to_owned).or_else(|| {
                    let errors: Vec<_> = event["errors"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(Value::as_str)
                        .collect();
                    Some(if errors.is_empty() {
                        "Claude did not complete the turn.".into()
                    } else {
                        errors.join("\n")
                    })
                });
            }
            (Provider::Claude, "result") => {
                self.answer = event["result"].as_str().map(str::to_owned);
            }
            _ => {}
        }
    }

    fn update(&mut self, text: String) {
        self.progress = Some(Progress {
            text,
            model: self.model.clone(),
        });
    }
}

#[tauri::command]
pub async fn run_turn(
    runs: State<'_, Runs>,
    id: String,
    agent: Agent,
    prompt: String,
    progress: Channel<Progress>,
) -> Result<TurnResult, String> {
    process_turn(runs.inner(), id, agent, prompt, |update| {
        let _ = progress.send(update);
    })
    .await
}

async fn process_turn(
    runs: &Runs,
    id: String,
    agent: Agent,
    prompt: String,
    mut progress: impl FnMut(Progress) + Send,
) -> Result<TurnResult, String> {
    if prompt.len() > 1_000_000 {
        return Err(
            "The transcript is too long for a single turn. Start a new conversation.".into(),
        );
    }
    let (cancel, mut cancelled) = oneshot::channel();
    {
        let mut state = runs.state.lock().unwrap();
        if state.exiting
            || state
                .early_cancel
                .take()
                .is_some_and(|cancelled_id| cancelled_id == id)
        {
            return Ok(TurnResult::Cancelled);
        }
        if state.active.is_some() {
            return Err("Another agent is still running.".into());
        }
        state.active = Some(ActiveRun {
            id,
            cancel: Some(cancel),
            pid: None,
        });
    }
    let _guard = RunGuard(runs);
    let directory =
        tempfile::tempdir().map_err(|err| format!("Could not create a turn directory: {err}"))?;
    let mut command = command(&agent, directory.path())?;
    let mut child = {
        let mut state = runs.state.lock().unwrap();
        let run = state.active.as_mut().expect("current turn is registered");
        if run.cancel.is_none() {
            return Ok(TurnResult::Cancelled);
        }
        let child = command
            .spawn()
            .map_err(|err| format!("Could not start {}: {err}", agent.provider.executable()))?;
        run.pid = child.id();
        child
    };

    let mut stdin = child.stdin.take().expect("piped stdin");
    let mut stdout = BufReader::new(child.stdout.take().expect("piped stdout")).lines();
    let mut stderr = child.stderr.take().expect("piped stderr");
    let mut diagnostics = Vec::new();
    let mut output = Output::default();
    let write_prompt = async move {
        if let Err(err) = stdin.write_all(prompt.as_bytes()).await {
            if err.kind() != std::io::ErrorKind::BrokenPipe {
                return Err(err);
            }
        }
        Ok(())
    };
    let read_events = async {
        while let Some(line) = stdout.next_line().await? {
            output.ingest(agent.provider, &line);
            if let Some(update) = output.progress.take() {
                progress(update);
            }
        }
        Ok::<(), std::io::Error>(())
    };
    let read_diagnostics = async {
        let mut buffer = [0u8; 4096];
        loop {
            let count = stderr.read(&mut buffer).await?;
            if count == 0 {
                break;
            }
            diagnostics.extend_from_slice(&buffer[..count]);
            if diagnostics.len() > 8192 {
                diagnostics.drain(..diagnostics.len() - 8192);
            }
        }
        Ok::<(), std::io::Error>(())
    };
    let collect = async {
        tokio::try_join!(write_prompt, read_events, read_diagnostics)?;
        child.wait().await
    };
    let status = tokio::select! {
        biased;
        _ = &mut cancelled => {
            stop(&mut child).await;
            return Ok(TurnResult::Cancelled);
        }
        _ = tokio::time::sleep(Duration::from_secs(300)) => {
            stop(&mut child).await;
            return Err("The agent timed out after five minutes. Resume to retry this turn.".into());
        }
        result = collect => match result {
            Ok(status) => status,
            Err(err) => {
                stop(&mut child).await;
                return Err(format!("Could not read the agent response: {err}"));
            }
        },
    };

    let label = agent.provider.executable();
    if let Some(error) = output.error {
        return Err(format!("{label}: {error}"));
    }
    if !status.success() {
        let details = String::from_utf8_lossy(&diagnostics);
        let details = details.trim();
        return Err(if details.is_empty() {
            format!("{label} exited with {status}. Check the CLI login and local configuration.")
        } else {
            format!("{label} exited with {status}.\n{details}")
        });
    }
    let text = output
        .answer
        .filter(|text| !text.trim().is_empty())
        .ok_or_else(|| format!("{label} returned no reply. Check the CLI login and model."))?;
    Ok(TurnResult::Done {
        text,
        model: output.model,
    })
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    fn fixture(directory: &Path, provider: Provider, script: &str) -> Agent {
        let binary = directory.join(provider.executable());
        fs::write(&binary, format!("#!/bin/sh\n{script}")).unwrap();
        fs::set_permissions(&binary, fs::Permissions::from_mode(0o700)).unwrap();
        Agent {
            provider,
            executable: binary.display().to_string(),
            config_dir: directory.display().to_string(),
            profile: String::new(),
            settings_file: String::new(),
            model: "test-model".into(),
        }
    }

    #[tokio::test]
    async fn codex_reads_the_prompt_and_forwards_only_reply_text() {
        let directory = tempfile::tempdir().unwrap();
        let agent = fixture(
            directory.path(),
            Provider::Codex,
            r#"
            [ "$(cat)" = "hello there" ] || exit 2
            printf '%s\n' '{"type":"item.completed","item":{"type":"reasoning","text":"ignored"}}'
            printf '%s\n' '{"type":"item.completed","item":{"type":"agent_message","text":"Codex reply"}}'
        "#,
        );
        let mut progress = Vec::new();
        let result = process_turn(
            &Runs::default(),
            "test".into(),
            agent,
            "hello there".into(),
            |update| {
                progress.push(update.text);
            },
        )
        .await
        .unwrap();
        assert_eq!(progress, ["Codex reply"]);
        assert!(matches!(result, TurnResult::Done { text, .. } if text == "Codex reply"));
    }

    #[tokio::test]
    async fn claude_streams_partial_text_and_reports_the_final_result() {
        let directory = tempfile::tempdir().unwrap();
        let agent = fixture(
            directory.path(),
            Provider::Claude,
            r#"
            cat >/dev/null
            printf '%s\n' '{"type":"system","subtype":"init","model":"test-model"}'
            printf '%s\n' '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"Hello"}}}'
            printf '%s\n' '{"type":"result","is_error":false,"result":"Hello, partner."}'
        "#,
        );
        let mut progress = Vec::new();
        let result = process_turn(
            &Runs::default(),
            "test".into(),
            agent,
            "hello".into(),
            |update| {
                progress.push(update.text);
            },
        )
        .await
        .unwrap();
        assert_eq!(progress, ["", "Hello"]);
        assert!(
            matches!(result, TurnResult::Done { text, model: Some(model) } if text == "Hello, partner." && model == "test-model")
        );
    }

    #[tokio::test]
    async fn pause_cancels_a_running_turn_and_releases_the_run_slot() {
        let directory = tempfile::tempdir().unwrap();
        let agent = fixture(
            directory.path(),
            Provider::Codex,
            r#"
            cat >/dev/null
            printf '%s\n' '{"type":"item.completed","item":{"type":"agent_message","text":"unfinished"}}'
            sleep 30 & wait
        "#,
        );
        let runs = Runs::default();
        let turn = process_turn(&runs, "test".into(), agent, "hello".into(), |_| {
            runs.cancel("test".into())
        });
        let result = tokio::time::timeout(Duration::from_secs(3), turn)
            .await
            .unwrap()
            .unwrap();
        assert!(matches!(result, TurnResult::Cancelled));
        assert!(runs.state.lock().unwrap().active.is_none());
    }

    #[test]
    fn codex_mcp_overrides_cover_base_and_named_profiles() {
        let directory = tempfile::tempdir().unwrap();
        fs::write(
            directory.path().join("config.toml"),
            "[mcp_servers.base]\ncommand='echo'",
        )
        .unwrap();
        fs::write(
            directory.path().join("demo.config.toml"),
            "[mcp_servers.profile]\ncommand='echo'",
        )
        .unwrap();
        let flag = codex_mcp_override(Some(directory.path()), "demo")
            .unwrap()
            .unwrap();
        let flags: toml::Table = flag.parse().unwrap();
        assert_eq!(
            flags["mcp_servers"]["base"]["enabled"].as_bool(),
            Some(false)
        );
        assert_eq!(
            flags["mcp_servers"]["profile"]["enabled"].as_bool(),
            Some(false)
        );
    }
}
