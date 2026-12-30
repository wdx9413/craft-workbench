use std::{
    io::{BufRead, BufReader},
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::Duration,
};

use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, RunEvent, Url, WebviewUrl, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_dialog::DialogExt;

static ALLOW_EXIT: AtomicBool = AtomicBool::new(false);

struct RuntimeState {
    child: Mutex<Option<Child>>,
    backend: Mutex<Option<runtime_bridge::Backend>>,
    startup_error: Option<String>,
}

mod runtime_bridge;
mod entry_window;
mod system_open;
mod system_permissions;

#[tauri::command]
fn entry_window_mode(window: tauri::WebviewWindow, mode: String) -> Result<(), String> {
    require_main(&window)?;
    let (width, height) = entry_window::dimensions(&mode)?;
    window.set_size(tauri::LogicalSize::new(width, height)).map_err(|error| error.to_string())
}

#[tauri::command]
async fn read_clipboard_paths(window: tauri::WebviewWindow) -> Result<Vec<String>, String> {
    require_main(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "macos")]
        {
            const SCRIPT: &str = r#"
ObjC.import("AppKit");
const pb = $.NSPasteboard.generalPasteboard;
const urls = pb.readObjectsForClassesOptions($([$.NSURL]), $({NSPasteboardURLReadingFileURLsOnlyKey: true}));
const out = [];
if (urls && urls.count) {
  for (let i = 0; i < urls.count; i++) {
    const p = ObjC.unwrap(urls.objectAtIndex(i).path);
    if (p) out.push(p);
  }
}
out.join("\0");
"#;
            let output = Command::new("osascript")
                .args(["-l", "JavaScript", "-e", SCRIPT])
                .stdin(Stdio::null())
                .output()
                .map_err(|error| error.to_string())?;
            if !output.status.success() {
                return Ok(Vec::new());
            }
            let raw = String::from_utf8_lossy(&output.stdout);
            let trimmed = raw.trim_end_matches(['\r', '\n']);
            if trimmed.is_empty() {
                return Ok(Vec::new());
            }
            return Ok(trimmed
                .split('\0')
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned)
                .collect());
        }
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            let mut cmd = Command::new("powershell");
            cmd.args([
                "-NoProfile",
                "-NonInteractive",
                "-STA",
                "-Command",
                "Add-Type -AssemblyName System.Windows.Forms; $l = [System.Windows.Forms.Clipboard]::GetFileDropList(); if ($l) { [Console]::Out.Write(($l -join [char]0)) }",
            ]);
            cmd.creation_flags(0x0800_0000);
            let output = cmd.stdin(Stdio::null()).output().map_err(|error| error.to_string())?;
            if !output.status.success() {
                return Ok(Vec::new());
            }
            let raw = String::from_utf8_lossy(&output.stdout);
            return Ok(raw
                .split('\0')
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned)
                .collect());
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        {
            Ok(Vec::new())
        }
    })
    .await
    .map_err(|_| "无法读取剪贴板路径".to_owned())?
}

#[tauri::command]
async fn choose_project_folder(window: tauri::WebviewWindow) -> Result<Option<String>, String> {
    require_main(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        window.dialog().file().set_title("选择项目文件夹").blocking_pick_folder()
            .map(|path| path.into_path().map_err(|error| error.to_string())
                .and_then(|path| path.into_os_string().into_string().map_err(|_| "文件夹路径无法显示".to_owned())))
            .transpose()
    }).await.map_err(|_| "无法打开文件夹选择器".to_owned())?
}

#[tauri::command]
async fn choose_reference_files(window: tauri::WebviewWindow) -> Result<Vec<String>, String> {
    require_main(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        window.dialog().file().set_title("选择要引用的文件").blocking_pick_files()
            .unwrap_or_default().into_iter().map(|path| path.into_path().map_err(|error| error.to_string())
                .and_then(|path| path.into_os_string().into_string().map_err(|_| "文件路径无法显示".to_owned())))
            .collect()
    }).await.map_err(|_| "无法打开文件选择器".to_owned())?
}

#[derive(serde::Serialize)]
struct WorkbenchResponse { status: u16, body: String }

fn require_main(window: &tauri::WebviewWindow) -> Result<(), String> {
    let url = window.url().map_err(|_| "Window identity unavailable")?;
    let development_url = if cfg!(debug_assertions) { window.app_handle().config().build.dev_url.as_ref() } else { None };
    if !trusted_main(window.label(), &url, development_url) {
        return Err("Command requires the bundled main window".into());
    }
    Ok(())
}

fn trusted_main(label: &str, url: &Url, development_url: Option<&Url>) -> bool {
    let bundled = (url.scheme() == "tauri" && url.host_str() == Some("localhost"))
        || (matches!(url.scheme(), "http" | "https") && url.host_str() == Some("tauri.localhost"));
    let development = development_url.is_some_and(|dev| dev.scheme() == "http" && dev.host_str() == Some("127.0.0.1") && dev.origin() == url.origin());
    label == "main" && (bundled || development)
}

#[cfg(test)]
mod window_identity_tests {
    use super::*;
    #[test]
    fn only_main_and_exact_development_origin_are_allowed() {
        let dev = Url::parse("http://127.0.0.1:1430/").unwrap();
        let other = Url::parse("http://127.0.0.1:1431/").unwrap();
        let remote = Url::parse("https://example.com/").unwrap();
        let bundled = Url::parse("tauri://localhost/index.html").unwrap();
        assert!(trusted_main("main", &dev, Some(&dev)));
        assert!(!trusted_main("main", &dev, None));
        assert!(!trusted_main("main", &other, Some(&dev)));
        assert!(!trusted_main("main", &remote, Some(&remote)));
        assert!(!trusted_main("embedded", &dev, Some(&dev)));
        assert!(trusted_main("main", &bundled, None));
    }

    #[test]
    fn startup_failure_gives_safe_recovery_steps_without_mock_fallback() {
        let message = startup_failure_message();
        assert!(message.contains("检查 Craft 数据目录的访问权限和磁盘空间"));
        assert!(message.contains("不会清空或切换到模拟数据"));
    }

    #[test]
    fn active_job_counter_detects_in_flight_states_only() {
        let json = r#"{"jobs":[{"state":"running"},{"state":"queued"},{"state":"review"},{"state":"accepted"},{"state":"approval"}]}"#;
        assert_eq!(count_active_jobs(json), 3);
        assert_eq!(count_active_jobs(r#"{"jobs":[{"state":"review"}]}"#), 0);
    }
}

#[tauri::command]
async fn workbench_request(window: tauri::WebviewWindow, state: tauri::State<'_, RuntimeState>, method: String, path: String, body: String) -> Result<WorkbenchResponse, String> {
    require_main(&window)?;
    if method != "POST" || path != "/api/desk" { return Err("Unsupported Pilot action".into()); }
    let (port, token) = {
        let backend = state.backend.lock().map_err(|_| "Runtime lock unavailable")?;
        let backend = backend.as_ref().ok_or("Runtime unavailable")?;
        (backend.port, backend.token.clone())
    };
    tauri::async_runtime::spawn_blocking(move || {
        let (status, body) = runtime_bridge::Backend { port, token }.request(&method, &path, &body)?;
        Ok(WorkbenchResponse { status, body })
    }).await.map_err(|_| "Runtime request interrupted".to_owned())?
}

#[tauri::command]
fn workbench_startup_error(window: tauri::WebviewWindow, state: tauri::State<'_, RuntimeState>) -> Result<Option<String>, String> {
    require_main(&window)?;
    Ok(state.startup_error.clone())
}

fn startup_failure_message() -> String {
    "Craft 本地运行时未能启动。请退出 Workbench，检查 Craft 数据目录的访问权限和磁盘空间后重新打开。应用不会清空或切换到模拟数据。".into()
}

fn runtime_paths(app: &AppHandle) -> Result<(PathBuf, PathBuf, bool), String> {
    let root = if cfg!(debug_assertions) {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../dist/runtime/app")
    } else { app
        .path()
        .resource_dir()
        .map_err(|error| error.to_string())?
        .join("app") };
    Ok((
        root.join(if cfg!(target_os = "windows") {
            "node.exe"
        } else {
            "node"
        }),
        root.join("scripts/desktop.mjs"),
        false,
    ))
}

fn start_workbench(app: &AppHandle) -> Result<(Child, Url), String> {
    let (node, cli, typescript) = runtime_paths(app)?;
    let mut command = Command::new(node);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // This window is a GUI subsystem app, so Windows would otherwise give the
        // console-subsystem sidecar a console window of its own — a stray command
        // prompt next to the app. Its stdout and stderr are already piped.
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    // The Node runtime resolves an explicit environment, settings, then ~/.craft_data.
    if typescript { command.arg("--experimental-strip-types"); }
    let cli_argument = cli.to_string_lossy().replace('\\', "/");
    let mut child = command.env_remove("NODE_OPTIONS").env_remove("NODE_PATH").arg(cli_argument)
        .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn()
        .map_err(|error| format!("无法启动 Craft 本地运行时：{error}"))?;
    let stdout = child.stdout.take().ok_or("Craft 本地运行时未提供启动输出")?;
    let stderr = child.stderr.take().ok_or("Craft 本地运行时未提供错误输出")?;
    let (sender, receiver) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            if let Some(url) = line.strip_prefix("Craft API: ") { let _ = sender.send(url.to_owned()); }
        }
    });
    std::thread::spawn(move || { let _ = std::io::copy(&mut BufReader::new(stderr), &mut std::io::sink()); });
    let result = receiver.recv_timeout(std::time::Duration::from_secs(30))
        .map_err(|_| "Craft 本地运行时启动失败：超时或进程退出".to_owned())
        .and_then(|line| Url::parse(line.trim()).map_err(|_| "Craft 返回了无效地址".to_owned()))
        .and_then(|url| {
            let token = url.fragment().and_then(|value| value.strip_prefix("token=")).unwrap_or("");
            if url.scheme() != "http" || url.host_str() != Some("127.0.0.1") || url.port().is_none()
                || !runtime_bridge::valid_token(token) {
                return Err("Craft 返回了未授权的运行时地址".into());
            }
            Ok(url)
        });
    match result {
        Ok(url) => Ok((child, url)),
        Err(error) => { let _ = child.kill(); let _ = child.wait(); Err(error) }
    }
}

fn show_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.set_focus();
        let _ = window.emit("craft-entry-open", ());
    }
}

#[tauri::command]
fn open_embedded_page(window: tauri::WebviewWindow, app: AppHandle, url: String) -> Result<(), String> {
    require_main(&window)?;
    let parsed =
        Url::parse(&url).map_err(|_| "请输入完整的 http:// 或 https:// 地址".to_owned())?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("内嵌网页只接受 http:// 或 https:// 地址".into());
    }
    if let Some(window) = app.get_webview_window("embedded") {
        window.close().map_err(|error| error.to_string())?;
    }
    WebviewWindowBuilder::new(&app, "embedded", WebviewUrl::External(parsed))
        .theme(Some(tauri::Theme::Light))
        .title("网页查看 · Craft Workbench")
        .inner_size(1180.0, 820.0)
        .min_inner_size(760.0, 520.0)
        .build()
        .map_err(|error| error.to_string())?;
    Ok(())
}

#[tauri::command]
async fn open_external_url(window: tauri::WebviewWindow, url: String) -> Result<(), String> {
    require_main(&window)?;
    tauri::async_runtime::spawn_blocking(move || system_open::browser(&url))
        .await.map_err(|_| "无法打开浏览器".to_owned())?
}

#[tauri::command]
async fn open_result_path(window: tauri::WebviewWindow, root: PathBuf, target: String) -> Result<bool, String> {
    require_main(&window)?;
    let downloads = window.path().download_dir().ok();
    let home = window.path().home_dir().ok();
    tauri::async_runtime::spawn_blocking(move || system_open::open(root, target, downloads, home))
        .await.map_err(|_| "无法调用系统应用".to_owned())?
}

#[derive(serde::Serialize)]
struct CliInstallResult {
    provider: String,
    command: String,
    ok: bool,
    code: Option<i32>,
    output: String,
}

/// Only these three packages may be installed from the workbench. The provider
/// id comes from the page, so the mapping must stay an exact allow-list.
fn install_package(provider: &str) -> Result<(&'static str, &'static str, &'static [&'static str]), String> {
    match provider {
        "codex" => Ok(("Codex CLI", "@openai/codex", &["@openai/codex"])),
        "claude" => Ok(("Claude Code", "@anthropic-ai/claude-code", &["@anthropic-ai/claude-code"])),
        // DSH pulls native modules whose install scripts build node-pty/koffi.
        "dsh" => Ok(("DSH", "@deepseek-ai/dsh", &[
            "@deepseek-ai/dsh", "@deepseek-ai/dsh-subprocess-local", "koffi", "node-pty", "@google/genai", "protobufjs",
        ])),
        _ => Err("该工具没有可自动执行的安装命令".into()),
    }
}

fn run_npm(args: &[String]) -> std::io::Result<std::process::Output> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let mut command = Command::new("cmd");
        command.args(["/d", "/s", "/c", "npm"]).args(args);
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        command.stdin(Stdio::null()).output()
    }
    #[cfg(not(windows))]
    {
        Command::new("npm").args(args).stdin(Stdio::null()).output()
    }
}

#[tauri::command]
async fn install_cli(window: tauri::WebviewWindow, provider: String) -> Result<CliInstallResult, String> {
    require_main(&window)?;
    let (label, package, scripts) = install_package(&provider)?;
    let allow = format!("--allow-scripts={}", scripts.join(","));
    let command_label = format!("npm install -g {allow} {package}");
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let with_policy = [String::from("install"), String::from("-g"), allow, String::from(package)];
        let first = run_npm(&with_policy);
        // npm < 11.6 has no --allow-scripts; retry the plain command there.
        let output = match first {
            Ok(out) if !out.status.success() => {
                let stderr = String::from_utf8_lossy(&out.stderr).to_lowercase();
                if stderr.contains("unknown option") || stderr.contains("unknown argument") {
                    run_npm(&[String::from("install"), String::from("-g"), String::from(package)])
                } else {
                    Ok(out)
                }
            }
            other => other,
        };
        let _ = tx.send(output);
    });
    let output = rx
        .recv_timeout(Duration::from_secs(600))
        .map_err(|_| "安装超时（10 分钟）。命令可能仍在后台继续，请稍后点「重新检测」。".to_owned())?
        .map_err(|error| format!("无法启动 npm：{error}。请先安装 Node.js / npm。"))?;
    let mut text = String::from_utf8_lossy(&output.stdout).into_owned();
    let stderr = String::from_utf8_lossy(&output.stderr);
    if !stderr.trim().is_empty() {
        if !text.is_empty() && !text.ends_with('\n') {
            text.push('\n');
        }
        text.push_str(&stderr);
    }
    const LIMIT: usize = 16 * 1024;
    if text.len() > LIMIT {
        text = text.split_off(text.len() - LIMIT);
        text.insert_str(0, "[较早的输出已省略]\n");
    }
    Ok(CliInstallResult {
        provider: label.to_string(),
        command: command_label,
        ok: output.status.success(),
        code: output.status.code(),
        output: text.trim().to_string(),
    })
}

/// Opens a separately profiled, visible local Edge session for the person to complete login.
/// The profile is not copied into the WebView and Craft never reads cookies or credentials.
#[tauri::command]
fn open_managed_browser(window: tauri::WebviewWindow, app: AppHandle, url: String) -> Result<(), String> {
    require_main(&window)?;
    let parsed = Url::parse(&url).map_err(|_| "请输入完整的 http:// 或 https:// 地址".to_owned())?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("受管浏览器只接受 http:// 或 https:// 地址".into());
    }
    let profile = app.path().app_local_data_dir().map_err(|error| error.to_string())?.join("browser-profile");
    std::fs::create_dir_all(&profile).map_err(|error| format!("无法创建本地浏览器资料目录：{error}"))?;
    let edge = [
        PathBuf::from(r"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe"),
        PathBuf::from(r"C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe"),
        PathBuf::from("msedge.exe"),
    ].into_iter().find(|candidate| candidate == &PathBuf::from("msedge.exe") || candidate.is_file())
        .ok_or("未找到 Microsoft Edge；请安装或从已有浏览器开启本地 CDP 后连接")?;
    Command::new(edge)
        .arg("--no-first-run")
        .arg("--remote-debugging-address=127.0.0.1")
        .arg("--remote-debugging-port=9222")
        .arg(format!("--user-data-dir={}", profile.display()))
        .arg(parsed.as_str())
        .spawn()
        .map_err(|error| format!("无法启动受管浏览器：{error}"))?;
    Ok(())
}

#[tauri::command]
fn hide_main_window(window: tauri::WebviewWindow) -> Result<(), String> {
    require_main(&window)?;
    window.hide().map_err(|error| error.to_string())
}

#[tauri::command]
fn window_minimize(window: tauri::WebviewWindow) -> Result<(), String> {
    require_main(&window)?;
    window.minimize().map_err(|error| error.to_string())
}

#[tauri::command]
fn window_toggle_maximize(window: tauri::WebviewWindow) -> Result<(), String> {
    require_main(&window)?;
    if window.is_fullscreen().map_err(|error| error.to_string())? {
        return window.set_fullscreen(false).map_err(|error| error.to_string());
    }
    if window.is_maximized().map_err(|error| error.to_string())? {
        window.unmaximize().map_err(|error| error.to_string())
    } else {
        window.maximize().map_err(|error| error.to_string())
    }
}

#[tauri::command]
fn window_toggle_fullscreen(window: tauri::WebviewWindow) -> Result<(), String> {
    require_main(&window)?;
    let next = !window.is_fullscreen().map_err(|error| error.to_string())?;
    window.set_fullscreen(next).map_err(|error| error.to_string())
}

#[tauri::command]
fn window_close(window: tauri::WebviewWindow) -> Result<(), String> {
    require_main(&window)?;
    // Hiding keeps running AI tasks alive in the background; explicit Quit exits.
    window.hide().map_err(|error| error.to_string())
}

#[tauri::command]
fn window_start_dragging(window: tauri::WebviewWindow) -> Result<(), String> {
    require_main(&window)?;
    window.start_dragging().map_err(|error| error.to_string())
}

#[tauri::command]
fn confirm_app_exit(window: tauri::WebviewWindow, app: AppHandle) -> Result<(), String> {
    require_main(&window)?;
    ALLOW_EXIT.store(true, Ordering::SeqCst);
    app.exit(0);
    Ok(())
}

#[tauri::command]
fn update_tray_status(window: tauri::WebviewWindow, app: AppHandle, active: usize, decisions: usize) -> Result<(), String> {
    require_main(&window)?;
    if let Some(tray) = app.tray_by_id("craft-tray") {
        let title = if decisions > 0 {
            format!(" {decisions} 待决定")
        } else if active > 0 {
            format!(" {active} 进行中")
        } else {
            String::new()
        };
        let _ = tray.set_title(Some(&title));
        let tip = if decisions > 0 {
            format!("Craft · {decisions} 件等你决定")
        } else if active > 0 {
            format!("Craft · {active} 件后台执行中")
        } else {
            "Craft".to_string()
        };
        let _ = tray.set_tooltip(Some(&tip));
    }
    Ok(())
}

fn count_active_jobs(body: &str) -> usize {
    let mut count = 0;
    for marker in [
        "\"state\":\"running\"",
        "\"state\":\"queued\"",
        "\"state\":\"approval\"",
        "\"state\":\"stopping\"",
    ] {
        count += body.matches(marker).count();
    }
    count
}

fn active_job_count(app: &AppHandle) -> usize {
    let Some(state) = app.try_state::<RuntimeState>() else { return 0; };
    let Ok(guard) = state.backend.lock() else { return 0; };
    let Some(backend) = guard.as_ref() else { return 0; };
    let client = runtime_bridge::Backend {
        port: backend.port,
        token: backend.token.clone(),
    };
    drop(guard);
    match client.request("POST", "/api/desk", "{\"action\":\"status\"}") {
        Ok((200, body)) => count_active_jobs(&body),
        _ => 0,
    }
}

#[tauri::command]
fn notify(window: tauri::WebviewWindow, app: AppHandle, title: String, body: String) -> Result<(), String> {
    require_main(&window)?;
    app.notification()
        .builder()
        .title(title)
        .body(body)
        .show()
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn check_system_permissions(
    window: tauri::WebviewWindow,
    app: AppHandle,
) -> Result<system_permissions::PermissionSnapshot, String> {
    require_main(&window)?;
    let notif = app
        .notification()
        .permission_state()
        .ok()
        .map(|state| matches!(state, tauri_plugin_notification::PermissionState::Granted));
    tauri::async_runtime::spawn_blocking(move || system_permissions::snapshot(notif))
        .await
        .map_err(|_| "无法检测系统权限".to_owned())
}

#[tauri::command]
async fn open_system_permission(
    window: tauri::WebviewWindow,
    app: AppHandle,
    key: String,
) -> Result<(), String> {
    require_main(&window)?;
    if key == "notifications" {
        let _ = app.notification().request_permission();
    }
    tauri::async_runtime::spawn_blocking(move || system_permissions::open_settings_pane(&key))
        .await
        .map_err(|_| "无法打开系统设置".to_owned())?
}

pub fn run() {
    tauri::Builder::default()
        // Must be the first plugin: a second launch (for example a second
        // double-click on the desktop shortcut) should surface the window we
        // already have instead of starting a whole new app and sidecar.
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            show_main(app);
        }))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state() == ShortcutState::Pressed {
                        show_main(app);
                    }
                })
                .build(),
        )
        .setup(move |app| {
            app.set_theme(Some(tauri::Theme::Light));
            let (child, backend, startup_error) = match start_workbench(app.handle()) {
                Ok((child, url)) => {
                    let backend = runtime_bridge::Backend {
                        port: url.port().expect("validated runtime port"),
                        token: url.fragment().expect("validated token").trim_start_matches("token=").into(),
                    };
                    (Some(child), Some(backend), None)
                }
                Err(error) => {
                    eprintln!("Craft Workbench runtime startup failed: {error}");
                    (None, None, Some(startup_failure_message()))
                }
            };
            app.manage(RuntimeState { child: Mutex::new(child), backend: Mutex::new(backend), startup_error });
            // Opt-in CDP for automated acceptance. A release launch opens no
            // debugging port; only CRAFT_WORKBENCH_DEVTOOLS=1 exposes one on
            // loopback so Playwright/agent-desktop can drive the shipped build.
            let debug_args = if cfg!(debug_assertions) && std::env::var("CRAFT_WORKBENCH_DEVTOOLS").as_deref() == Ok("1") {
                "--remote-debugging-port=9333 --remote-debugging-address=127.0.0.1"
            } else {
                ""
            };
            let mut window = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .theme(Some(tauri::Theme::Light))
                .background_color(tauri::window::Color(249, 250, 252, 255))
                .decorations(false)
                .title("Craft")
                .inner_size(1200.0, 800.0)
                .min_inner_size(380.0, 400.0);
            if !debug_args.is_empty() {
                window = window.additional_browser_args(debug_args);
            }
            let main_window = window.build()?;
            let win_handle = main_window.clone();
            main_window.on_window_event(move |event| match event {
                WindowEvent::CloseRequested { api, .. } => {
                    // Closing the window hides Craft to the background so running
                    // AI tasks continue uninterrupted. Explicit Quit handles exit.
                    api.prevent_close();
                    let _ = win_handle.hide();
                }
                WindowEvent::DragDrop(drop_event) => match drop_event {
                    tauri::DragDropEvent::Enter { .. } | tauri::DragDropEvent::Over { .. } => {
                        let _ = win_handle.emit("craft-drag-hover", true);
                    }
                    tauri::DragDropEvent::Leave => {
                        let _ = win_handle.emit("craft-drag-hover", false);
                    }
                    tauri::DragDropEvent::Drop { paths, .. } => {
                        let _ = win_handle.emit("craft-drag-hover", false);
                        let list: Vec<String> = paths
                            .iter()
                            .filter_map(|p| p.to_str().map(ToOwned::to_owned))
                            .collect();
                        if !list.is_empty() {
                            let _ = win_handle.emit("craft-files-dropped", list);
                        }
                    }
                    _ => {}
                },
                _ => {}
            });
            // System tray / macOS menu bar icon for quiet background visibility.
            if let Ok(open_item) = MenuItem::with_id(app, "open", "打开 Craft", true, None::<&str>) {
                if let Ok(new_item) = MenuItem::with_id(app, "new", "新建工作", true, None::<&str>) {
                    if let Ok(quit_item) = MenuItem::with_id(app, "quit", "退出 Craft", true, None::<&str>) {
                        if let Ok(menu) = Menu::with_items(app, &[&open_item, &new_item, &quit_item]) {
                            let mut builder = TrayIconBuilder::with_id("craft-tray")
                                .menu(&menu)
                                .tooltip("Craft")
                                .on_menu_event(|app, event| match event.id.as_ref() {
                                    "open" => show_main(app),
                                    "new" => show_main(app),
                                    "quit" => {
                                        let active = active_job_count(app);
                                        if active > 0 {
                                            show_main(app);
                                            if let Some(w) = app.get_webview_window("main") {
                                                let _ = w.emit("craft-quit-requested", active);
                                            }
                                        } else {
                                            ALLOW_EXIT.store(true, Ordering::SeqCst);
                                            app.exit(0);
                                        }
                                    }
                                    _ => {}
                                })
                                .on_tray_icon_event(|tray, event| {
                                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                                        show_main(tray.app_handle());
                                    }
                                });
                            if let Some(icon) = app.default_window_icon() {
                                builder = builder.icon(icon.clone());
                            }
                            let _ = builder.build(app);
                        }
                    }
                }
            }
            let shortcut = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::Space);
            // Another Craft window (or another app) may already own this hotkey. A busy
            // global shortcut must not stop the window from opening, so registration is
            // best-effort rather than part of the setup contract.
            let _ = app.global_shortcut().register(shortcut);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![open_embedded_page, open_external_url, install_cli, open_managed_browser, notify, check_system_permissions, open_system_permission, hide_main_window, window_minimize, window_toggle_maximize, window_toggle_fullscreen, window_close, window_start_dragging, confirm_app_exit, update_tray_status, workbench_request, workbench_startup_error, entry_window_mode, read_clipboard_paths, choose_project_folder, choose_reference_files, open_result_path])
        .build(tauri::generate_context!())
        .expect("error while building Craft Workbench")
        .run(|app, event| {
            match event {
                #[cfg(target_os = "macos")]
                RunEvent::Reopen { has_visible_windows, .. } => {
                    if !has_visible_windows {
                        show_main(app);
                    }
                }
                RunEvent::ExitRequested { api, .. } => {
                    if !ALLOW_EXIT.load(Ordering::SeqCst) {
                        let active = active_job_count(app);
                        if active > 0 {
                            api.prevent_exit();
                            show_main(app);
                            if let Some(window) = app.get_webview_window("main") {
                                let _ = window.emit("craft-quit-requested", active);
                            }
                        }
                    }
                }
                RunEvent::Exit => {
                    if let Some(state) = app.try_state::<RuntimeState>() {
                        if let Some(mut child) = state.child.lock().expect("runtime state").take() {
                            drop(child.stdin.take());
                            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
                            loop {
                                if matches!(child.try_wait(), Ok(Some(_))) { break; }
                                if std::time::Instant::now() >= deadline { let _ = child.kill(); break; }
                                std::thread::sleep(std::time::Duration::from_millis(50));
                            }
                            let _ = child.wait();
                        }
                    }
                }
                _ => {}
            }
        });
}
