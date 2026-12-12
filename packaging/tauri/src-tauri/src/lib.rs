use serde::{Deserialize, Serialize};
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use std::time::Duration;
use tauri::menu::{MenuBuilder, MenuItemBuilder};
#[cfg(target_os = "macos")]
use tauri::menu::SubmenuBuilder;
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, RunEvent, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;

const STDERR_TAIL_LIMIT: usize = 4096;
const MIN_NATIVE_BINARY_BYTES: u64 = 4096;
const DESKTOP_INIT_SCRIPT: &str = "(function(){var h=window.location.hostname;if(h==='127.0.0.1'||h==='localhost'||h==='tauri.localhost'||window.location.protocol==='tauri:'){window.__YIJING_DESKTOP__=Object.freeze({runtime:'tauri2',frameless:true});}})();";
const LOCAL_REMOTE_APP_COMMANDS: &[&str] = &[
    "desktop_window_minimize",
    "desktop_window_toggle_maximize",
    "desktop_window_close",
    "desktop_window_toggle_pin",
    "desktop_window_start_drag",
    "desktop_window_state",
    "desktop_open_data_dir",
    "desktop_open_url",
];

struct SidecarHandle {
    child: Child,
    stdin: Option<ChildStdin>,
}

struct SidecarState(Mutex<Option<SidecarHandle>>);
struct DataDirState(PathBuf);

#[derive(Deserialize)]
struct ReadyPayload {
    url: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WindowStateSnapshot {
    maximized: bool,
    always_on_top: bool,
}

#[cfg(target_os = "windows")]
fn strip_windows_verbatim_prefix(path: &Path) -> PathBuf {
    if let Some(raw) = path.to_str() {
        if let Some(unc_rest) = raw.strip_prefix(r"\\?\UNC\") {
            return PathBuf::from(format!(r"\\{unc_rest}"));
        }
        if let Some(stripped) = raw.strip_prefix(r"\\?\") {
            return PathBuf::from(stripped);
        }
    }
    path.to_path_buf()
}

#[cfg(not(target_os = "windows"))]
fn strip_windows_verbatim_prefix(path: &Path) -> PathBuf {
    path.to_path_buf()
}

fn normalize_host_path(path: &Path) -> PathBuf {
    let resolved = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    strip_windows_verbatim_prefix(&resolved)
}

fn is_valid_native_executable(path: &Path) -> bool {
    let Ok(meta) = fs::metadata(path) else {
        return false;
    };
    if !meta.is_file() || meta.len() < MIN_NATIVE_BINARY_BYTES {
        return false;
    }
    let Ok(mut file) = File::open(path) else {
        return false;
    };
    let mut header = [0u8; 4];
    if file.read_exact(&mut header).is_err() {
        return false;
    }

    #[cfg(target_os = "windows")]
    {
        header[0] == b'M' && header[1] == b'Z'
    }
    #[cfg(target_os = "macos")]
    {
        matches!(
            header,
            [0xFE, 0xED, 0xFA, 0xCF]
                | [0xCF, 0xFA, 0xED, 0xFE]
                | [0xFE, 0xED, 0xFA, 0xCE]
                | [0xCE, 0xFA, 0xED, 0xFE]
                | [0xCA, 0xFE, 0xBA, 0xBE]
                | [0xBE, 0xBA, 0xFE, 0xCA]
        ) || (header[0] == b'#' && header[1] == b'!')
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        header == [0x7F, b'E', b'L', b'F'] || (header[0] == b'#' && header[1] == b'!')
    }
}

fn focus_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn dispatch_desktop_action(app: &AppHandle, action: &str) {
    focus_main_window(app);
    if let Some(window) = app.get_webview_window("main") {
        if let Ok(encoded) = serde_json::to_string(action) {
            let script = format!(
                "if (typeof window.__yijingDesktopAction === 'function') {{ window.__yijingDesktopAction({encoded}); }}"
            );
            let _ = window.eval(script);
        }
    }
}

fn show_boot_error(app: &AppHandle, message: &str) {
    if let Some(window) = app.get_webview_window("main") {
        if let Ok(encoded) = serde_json::to_string(message) {
            let script = format!(
                "(function(){{var m={encoded};if(typeof window.__yijingShowBootError==='function'){{window.__yijingShowBootError(m);}}else{{window.__YIJING_PENDING_BOOT_ERROR__=m;}}}})();"
            );
            let _ = window.eval(script);
        }
    }
}

fn open_data_dir(dir: &Path) {
    let normalized = strip_windows_verbatim_prefix(dir);
    let _ = fs::create_dir_all(&normalized);
    #[cfg(target_os = "windows")]
    {
        let _ = Command::new("explorer").arg(&normalized).spawn();
    }
    #[cfg(target_os = "macos")]
    {
        let _ = Command::new("open").arg(&normalized).spawn();
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let _ = Command::new("xdg-open").arg(&normalized).spawn();
    }
}

fn ensure_unix_executable(path: &Path) {
    #[cfg(unix)]
    {
        if let Ok(meta) = fs::metadata(path) {
            let mode = meta.permissions().mode();
            if mode & 0o111 == 0 {
                let _ = fs::set_permissions(path, fs::Permissions::from_mode(mode | 0o755));
            }
        }
    }
    #[cfg(not(unix))]
    {
        let _ = path;
    }
}

fn resolve_node_binary(resource_dir: Option<&Path>) -> PathBuf {
    let bin_name = if cfg!(target_os = "windows") {
        "node.exe"
    } else {
        "node"
    };

    let mut bundled = Vec::new();
    if let Some(res_dir) = resource_dir {
        let clean_res = strip_windows_verbatim_prefix(res_dir);
        bundled.push(clean_res.join("resources").join("runtime").join(bin_name));
        bundled.push(clean_res.join("runtime").join(bin_name));
    }
    bundled.push(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("runtime")
            .join(bin_name),
    );

    for candidate in bundled {
        if is_valid_native_executable(&candidate) {
            let normalized = normalize_host_path(&candidate);
            ensure_unix_executable(&normalized);
            return normalized;
        }
    }

    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            let candidate = dir.join(bin_name);
            if is_valid_native_executable(&candidate) {
                return normalize_host_path(&candidate);
            }
        }
    }

    #[cfg(target_os = "windows")]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        if let Ok(output) = Command::new("where.exe")
            .arg("node")
            .creation_flags(CREATE_NO_WINDOW)
            .output()
        {
            if output.status.success() {
                for line in String::from_utf8_lossy(&output.stdout).lines() {
                    let candidate = PathBuf::from(line.trim());
                    if is_valid_native_executable(&candidate) {
                        return normalize_host_path(&candidate);
                    }
                }
            }
        }

        let mut win_fallbacks = Vec::new();
        for env_key in ["ProgramFiles", "ProgramFiles(x86)"] {
            if let Ok(base) = std::env::var(env_key) {
                win_fallbacks.push(PathBuf::from(base).join("nodejs").join("node.exe"));
            }
        }
        if let Ok(nvm_symlink) = std::env::var("NVM_SYMLINK") {
            win_fallbacks.push(PathBuf::from(nvm_symlink).join("node.exe"));
        }
        if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
            let base = PathBuf::from(local_app_data);
            win_fallbacks.push(base.join("Programs").join("nodejs").join("node.exe"));
            win_fallbacks.push(base.join("Volta").join("bin").join("node.exe"));
        }
        if let Ok(user_profile) = std::env::var("USERPROFILE") {
            win_fallbacks.push(
                PathBuf::from(user_profile)
                    .join(".volta")
                    .join("bin")
                    .join("node.exe"),
            );
        }
        for candidate in win_fallbacks {
            if is_valid_native_executable(&candidate) {
                return normalize_host_path(&candidate);
            }
        }
    }

    PathBuf::from(bin_name)
}

fn resolve_launcher_script(resource_dir: Option<&Path>) -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Some(res_dir) = resource_dir {
        let clean_res = strip_windows_verbatim_prefix(res_dir);
        candidates.push(
            clean_res
                .join("resources")
                .join("app-bundle")
                .join("packaging")
                .join("desktop")
                .join("launcher.mjs"),
        );
        candidates.push(
            clean_res
                .join("app-bundle")
                .join("packaging")
                .join("desktop")
                .join("launcher.mjs"),
        );
    }
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    candidates.push(
        manifest_dir
            .join("resources")
            .join("app-bundle")
            .join("packaging")
            .join("desktop")
            .join("launcher.mjs"),
    );
    candidates.push(
        manifest_dir
            .join("..")
            .join("..")
            .join("desktop")
            .join("launcher.mjs"),
    );

    candidates
        .into_iter()
        .find(|path| path.is_file())
        .map(|path| normalize_host_path(&path))
}

fn terminate_sidecar_handle(mut handle: SidecarHandle) {
    drop(handle.stdin.take());
    let mut child = handle.child;
    for _ in 0..30 {
        match child.try_wait() {
            Ok(Some(_)) => return,
            Ok(None) => thread::sleep(Duration::from_millis(30)),
            Err(_) => break,
        }
    }
    let _ = child.kill();
    let _ = child.wait();
}

fn stop_sidecar(app: &AppHandle) {
    let state = app.state::<SidecarState>();
    let handle_opt = state.0.lock().ok().and_then(|mut guard| guard.take());
    if let Some(handle) = handle_opt {
        terminate_sidecar_handle(handle);
    }
}

fn format_early_exit_diagnostic(
    exit_desc: &str,
    node_bin: &Path,
    launcher_path: &Path,
    db_path: &Path,
    stderr_tail: &str,
) -> String {
    let mut parts = vec![
        "本地排盘引擎在完成握手前已提前退出。".to_string(),
        format!("退出状态：{exit_desc}"),
        format!("执行程序：{}", node_bin.display()),
        format!("启动脚本：{}", launcher_path.display()),
        format!("数据路径：{}", db_path.display()),
    ];
    let trimmed = stderr_tail.trim();
    if !trimmed.is_empty() {
        parts.push(format!("错误详情（stderr）：\n{trimmed}"));
    }
    parts.join("\n")
}

fn spawn_sidecar_and_handshake(
    resource_dir: Option<&Path>,
    db_path: &Path,
) -> Result<(SidecarHandle, String), String> {
    let node_bin = resolve_node_binary(resource_dir);
    let launcher_path = resolve_launcher_script(resource_dir).ok_or_else(|| {
        "未找到桌面后端启动脚本 packaging/desktop/launcher.mjs，请重新执行资源准备或重装客户端。"
            .to_string()
    })?;
    let clean_db_path = strip_windows_verbatim_prefix(db_path);

    let mut cmd = Command::new(&node_bin);
    cmd.arg(&launcher_path)
        .arg("--tauri-sidecar")
        .arg("--db")
        .arg(&clean_db_path)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    if let Some(bundle_root) = launcher_path
        .parent()
        .and_then(Path::parent)
        .and_then(Path::parent)
    {
        if bundle_root.is_dir() {
            cmd.current_dir(strip_windows_verbatim_prefix(bundle_root));
        }
    }

    #[cfg(target_os = "windows")]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = cmd.spawn().map_err(|err| {
        format!(
            "无法启动本地排盘引擎（{}）：{}。\n启动脚本：{}\n请确认便携 Node 24 运行时完整或系统已安装 Node.js 24+。",
            node_bin.display(),
            err,
            launcher_path.display()
        )
    })?;

    let stdin = child.stdin.take();
    let Some(stdout) = child.stdout.take() else {
        let _ = child.kill();
        let _ = child.wait();
        return Err("无法接管本地排盘引擎标准输出管道。".to_string());
    };
    let stderr_buf = Arc::new(Mutex::new(Vec::<u8>::new()));
    let stderr_thread = child.stderr.take().map(|mut stderr| {
        let stderr_collector = Arc::clone(&stderr_buf);
        thread::spawn(move || {
            let mut chunk = [0u8; 1024];
            loop {
                match stderr.read(&mut chunk) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        #[cfg(debug_assertions)]
                        eprint!("{}", String::from_utf8_lossy(&chunk[..n]));
                        if let Ok(mut guard) = stderr_collector.lock() {
                            guard.extend_from_slice(&chunk[..n]);
                            if guard.len() > STDERR_TAIL_LIMIT {
                                let excess = guard.len() - STDERR_TAIL_LIMIT;
                                guard.drain(..excess);
                            }
                        }
                    }
                }
            }
        })
    });

    let (tx, rx) = mpsc::channel::<Result<String, String>>();
    thread::spawn(move || {
        let mut notified = false;
        let reader = BufReader::new(stdout);
        for line_res in reader.lines() {
            let Ok(line) = line_res else {
                break;
            };
            if !notified {
                if let Some(json_str) = line.strip_prefix("YIJING_READY=") {
                    let parsed = serde_json::from_str::<ReadyPayload>(json_str)
                        .map(|payload| payload.url)
                        .map_err(|e| format!("解析本地引擎握手载荷失败：{e}"));
                    let _ = tx.send(parsed);
                    notified = true;
                }
            }
        }
        if !notified {
            let _ = tx.send(Err("__EARLY_EXIT__".to_string()));
        }
    });

    match rx.recv_timeout(Duration::from_secs(15)) {
        Ok(Ok(url_str)) => Ok((SidecarHandle { child, stdin }, url_str)),
        Ok(Err(err_msg)) => {
            let mut exit_desc = "未知".to_string();
            for _ in 0..20 {
                match child.try_wait() {
                    Ok(Some(status)) => {
                        exit_desc = status
                            .code()
                            .map(|c| c.to_string())
                            .unwrap_or_else(|| status.to_string());
                        break;
                    }
                    Ok(None) => thread::sleep(Duration::from_millis(20)),
                    Err(_) => break,
                }
            }
            if err_msg != "__EARLY_EXIT__" {
                terminate_sidecar_handle(SidecarHandle { child, stdin });
                return Err(err_msg);
            }
            drop(stdin);
            let _ = child.kill();
            let _ = child.wait();
            if let Some(handle) = stderr_thread {
                let _ = handle.join();
            }
            let stderr_tail = stderr_buf
                .lock()
                .map(|buf| String::from_utf8_lossy(&buf).into_owned())
                .unwrap_or_default();
            Err(format_early_exit_diagnostic(
                &exit_desc,
                &node_bin,
                &launcher_path,
                &clean_db_path,
                &stderr_tail,
            ))
        }
        Err(_) => {
            terminate_sidecar_handle(SidecarHandle { child, stdin });
            if let Some(handle) = stderr_thread {
                let _ = handle.join();
            }
            let stderr_tail = stderr_buf
                .lock()
                .map(|buf| String::from_utf8_lossy(&buf).into_owned())
                .unwrap_or_default();
            let mut msg = format!(
                "等待本地排盘引擎握手超时（15 秒），请检查安全软件拦截或重试启动。\n执行程序：{}\n启动脚本：{}",
                node_bin.display(),
                launcher_path.display()
            );
            if !stderr_tail.trim().is_empty() {
                msg.push_str(&format!("\n错误详情（stderr）：\n{}", stderr_tail.trim()));
            }
            Err(msg)
        }
    }
}

fn start_sidecar_and_navigate(app: AppHandle, db_path: PathBuf) {
    let resource_dir = app.path().resource_dir().ok();
    match spawn_sidecar_and_handshake(resource_dir.as_deref(), &db_path) {
        Ok((handle, url_str)) => {
            if let Ok(mut guard) = app.state::<SidecarState>().0.lock() {
                if let Some(prev) = guard.replace(handle) {
                    terminate_sidecar_handle(prev);
                }
            }
            match Url::parse(&url_str) {
                Ok(parsed_url) => {
                    if let Some(window) = app.get_webview_window("main") {
                        if let Err(err) = window.navigate(parsed_url) {
                            show_boot_error(&app, &format!("主窗口加载本地服务失败：{err}"));
                        }
                    }
                }
                Err(err) => {
                    show_boot_error(&app, &format!("本地服务返回无效地址（{url_str}）：{err}"));
                }
            }
        }
        Err(err_msg) => {
            show_boot_error(&app, &err_msg);
        }
    }
}

#[tauri::command]
fn desktop_window_minimize(window: WebviewWindow) -> Result<(), String> {
    window.minimize().map_err(|e| e.to_string())
}

#[tauri::command]
fn desktop_window_toggle_maximize(window: WebviewWindow) -> Result<bool, String> {
    if window.is_maximized().map_err(|e| e.to_string())? {
        window.unmaximize().map_err(|e| e.to_string())?;
        Ok(false)
    } else {
        window.maximize().map_err(|e| e.to_string())?;
        Ok(true)
    }
}

#[tauri::command]
fn desktop_window_close(window: WebviewWindow) -> Result<(), String> {
    window.close().map_err(|e| e.to_string())
}

#[tauri::command]
fn desktop_window_toggle_pin(window: WebviewWindow) -> Result<bool, String> {
    let next = !window.is_always_on_top().map_err(|e| e.to_string())?;
    window.set_always_on_top(next).map_err(|e| e.to_string())?;
    Ok(next)
}

#[tauri::command]
fn desktop_window_start_drag(window: WebviewWindow) -> Result<(), String> {
    window.start_dragging().map_err(|e| e.to_string())
}

#[tauri::command]
fn desktop_window_state(window: WebviewWindow) -> Result<WindowStateSnapshot, String> {
    Ok(WindowStateSnapshot {
        maximized: window.is_maximized().map_err(|e| e.to_string())?,
        always_on_top: window.is_always_on_top().map_err(|e| e.to_string())?,
    })
}

#[tauri::command]
fn desktop_open_data_dir(state: tauri::State<'_, DataDirState>) -> Result<String, String> {
    open_data_dir(&state.0);
    Ok(state.0.to_string_lossy().into_owned())
}

/// 桌面端只允许打开项目 GitHub 地址，避免把任意 URL 交给系统协议处理器。
const OPEN_URL_ALLOWED_PREFIX: &str = "https://github.com/Stardustll/yijing-divination";

#[tauri::command]
fn desktop_open_url(url: String) -> Result<(), String> {
    let target = url.trim();
    let relative = target
        .strip_prefix(OPEN_URL_ALLOWED_PREFIX)
        .ok_or_else(|| "只允许打开项目 GitHub 地址".to_string())?;
    let allowed_relative = relative.is_empty()
        || relative.starts_with('/')
        || relative.starts_with('#')
        || relative.starts_with('?');
    if !allowed_relative {
        return Err("只允许打开项目 GitHub 地址".to_string());
    }
    if target.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("链接包含非法字符".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        Command::new("rundll32")
            .args(["url.dll,FileProtocolHandler", target])
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(target)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        Command::new("xdg-open")
            .arg(target)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn allow_local_remote_app_commands(authority: &mut tauri::ipc::RuntimeAuthority) {
    let pattern: tauri::utils::url::UrlPattern = "http://(127\\.0\\.0\\.1|localhost):*"
        .parse()
        .expect("valid local loopback URLPattern");
    for cmd in LOCAL_REMOTE_APP_COMMANDS {
        authority.__allow_command(
            (*cmd).to_string(),
            tauri::utils::acl::ExecutionContext::Remote {
                url: pattern.clone(),
            },
        );
    }
}

#[cfg(target_os = "macos")]
fn setup_macos_menu(app: &tauri::App) -> tauri::Result<()> {
    let new_cast = MenuItemBuilder::with_id("menu-new-cast", "新起一卦")
        .accelerator("CmdOrCtrl+N")
        .build(app)?;
    let open_data = MenuItemBuilder::with_id("menu-open-data-dir", "打开本地数据目录").build(app)?;
    let quit_app = MenuItemBuilder::with_id("menu-quit", "退出易道卷宗")
        .accelerator("CmdOrCtrl+Q")
        .build(app)?;
    let file_menu = SubmenuBuilder::new(app, "文件")
        .item(&new_cast)
        .item(&open_data)
        .separator()
        .item(&quit_app)
        .build()?;

    let edit_menu = SubmenuBuilder::new(app, "编辑")
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .build()?;

    let view_cast = MenuItemBuilder::with_id("menu-view-cast", "诚心起卦")
        .accelerator("CmdOrCtrl+1")
        .build(app)?;
    let view_workbench = MenuItemBuilder::with_id("menu-view-workbench", "排盘解卦")
        .accelerator("CmdOrCtrl+2")
        .build(app)?;
    let view_library = MenuItemBuilder::with_id("menu-view-library", "六十四卦典籍")
        .accelerator("CmdOrCtrl+3")
        .build(app)?;
    let view_ledger = MenuItemBuilder::with_id("menu-view-ledger", "卦簿与验卦")
        .accelerator("CmdOrCtrl+4")
        .build(app)?;
    let view_strategy = MenuItemBuilder::with_id("menu-view-strategy", "策略演进")
        .accelerator("CmdOrCtrl+5")
        .build(app)?;
    let view_menu = SubmenuBuilder::new(app, "视图")
        .item(&view_cast)
        .item(&view_workbench)
        .item(&view_library)
        .item(&view_ledger)
        .item(&view_strategy)
        .build()?;

    let tool_ai = MenuItemBuilder::with_id("menu-open-ai", "AI 快捷配置")
        .accelerator("CmdOrCtrl+,")
        .build(app)?;
    let tool_account = MenuItemBuilder::with_id("menu-open-account", "用户中心").build(app)?;
    let tool_skill =
        MenuItemBuilder::with_id("menu-open-skill-install", "本机 Harness Skill 一键安装")
            .build(app)?;
    let tools_menu = SubmenuBuilder::new(app, "工具")
        .item(&tool_ai)
        .item(&tool_account)
        .separator()
        .item(&tool_skill)
        .build()?;

    let menu = MenuBuilder::new(app)
        .item(&file_menu)
        .item(&edit_menu)
        .item(&view_menu)
        .item(&tools_menu)
        .build()?;

    app.set_menu(menu)?;
    Ok(())
}

fn setup_system_tray(app: &tauri::App) -> tauri::Result<()> {
    let show_item = MenuItemBuilder::with_id("tray-show", "显示主窗口").build(app)?;
    let hide_item = MenuItemBuilder::with_id("tray-hide", "隐藏至托盘").build(app)?;
    let cast_item = MenuItemBuilder::with_id("tray-cast", "诚心起卦").build(app)?;
    let ledger_item = MenuItemBuilder::with_id("tray-ledger", "本地卦簿").build(app)?;
    let ai_item = MenuItemBuilder::with_id("tray-ai", "AI 快捷配置").build(app)?;
    let data_item =
        MenuItemBuilder::with_id("tray-open-data-dir", "打开本地数据目录").build(app)?;
    let quit_item = MenuItemBuilder::with_id("tray-quit", "退出易道卷宗").build(app)?;

    let tray_menu = MenuBuilder::new(app)
        .item(&show_item)
        .item(&hide_item)
        .separator()
        .item(&cast_item)
        .item(&ledger_item)
        .item(&ai_item)
        .item(&data_item)
        .separator()
        .item(&quit_item)
        .build()?;

    let mut tray_builder = TrayIconBuilder::with_id("yijing-tray")
        .tooltip("易道卷宗")
        .menu(&tray_menu)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                focus_main_window(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon().cloned() {
        tray_builder = tray_builder.icon(icon);
    }

    let _tray = tray_builder.build(app)?;
    Ok(())
}

fn handle_menu_command(app: &AppHandle, id: &str) {
    match id {
        "tray-show" => focus_main_window(app),
        "tray-hide" => {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.hide();
            }
        }
        "menu-new-cast" | "menu-view-cast" | "tray-cast" => {
            dispatch_desktop_action(app, "view-cast");
        }
        "menu-view-workbench" => dispatch_desktop_action(app, "view-workbench"),
        "menu-view-library" => dispatch_desktop_action(app, "view-library"),
        "menu-view-ledger" | "tray-ledger" => dispatch_desktop_action(app, "view-ledger"),
        "menu-view-strategy" => dispatch_desktop_action(app, "view-strategy"),
        "menu-open-ai" | "tray-ai" => dispatch_desktop_action(app, "open-ai"),
        "menu-open-account" => dispatch_desktop_action(app, "open-account"),
        "menu-open-skill-install" => dispatch_desktop_action(app, "open-skill-install"),
        "menu-open-data-dir" | "tray-open-data-dir" => {
            let dir = app.state::<DataDirState>().0.clone();
            open_data_dir(&dir);
        }
        "menu-quit" | "tray-quit" => {
            app.exit(0);
        }
        _ => {}
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
        focus_main_window(app);
    }));

    let mut context = tauri::generate_context!();
    allow_local_remote_app_commands(context.runtime_authority_mut());

    let app = builder
        .manage(SidecarState(Mutex::new(None)))
        .invoke_handler(tauri::generate_handler![
            desktop_window_minimize,
            desktop_window_toggle_maximize,
            desktop_window_close,
            desktop_window_toggle_pin,
            desktop_window_start_drag,
            desktop_window_state,
            desktop_open_data_dir,
            desktop_open_url
        ])
        .setup(|app| {
            let db_path = match std::env::var("YIJING_DB_PATH") {
                Ok(val) if !val.trim().is_empty() => {
                    strip_windows_verbatim_prefix(Path::new(val.trim()))
                }
                _ => {
                    let data_dir = strip_windows_verbatim_prefix(&app.path().app_data_dir()?);
                    fs::create_dir_all(&data_dir)?;
                    data_dir.join("yijing.db")
                }
            };
            let data_dir = db_path
                .parent()
                .filter(|p| !p.as_os_str().is_empty())
                .map(strip_windows_verbatim_prefix)
                .unwrap_or_else(|| {
                    app.path()
                        .app_data_dir()
                        .map(|p| strip_windows_verbatim_prefix(&p))
                        .unwrap_or_else(|_| PathBuf::from("."))
                });
            let _ = fs::create_dir_all(&data_dir);
            app.manage(DataDirState(data_dir));

            let window_builder = if let Some(cfg) = app.config().app.windows.first() {
                WebviewWindowBuilder::from_config(app, cfg)?
            } else {
                WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                    .title("易道卷宗 · 正统易学排盘与典籍研习台")
                    .inner_size(1280.0, 820.0)
                    .min_inner_size(960.0, 640.0)
                    .center()
                    .resizable(true)
            };

            window_builder
                .decorations(false)
                .shadow(true)
                .initialization_script(DESKTOP_INIT_SCRIPT)
                .build()?;

            #[cfg(target_os = "macos")]
            setup_macos_menu(app)?;
            setup_system_tray(app)?;

            app.on_menu_event(|app_handle, event| {
                handle_menu_command(app_handle, event.id().as_ref());
            });

            let sidecar_app = app.handle().clone();
            thread::spawn(move || {
                start_sidecar_and_navigate(sidecar_app, db_path);
            });

            Ok(())
        })
        .build(context)
        .expect("error while building tauri application");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            stop_sidecar(app_handle);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::net::TcpStream;

    #[test]
    fn url_pattern_matches_loopback_only() {
        let pattern: tauri::utils::url::UrlPattern = "http://(127\\.0\\.0\\.1|localhost):*"
            .parse()
            .expect("pattern parses");
        assert!(pattern.test(&Url::parse("http://127.0.0.1:54321/").unwrap()));
        assert!(pattern.test(&Url::parse("http://localhost:3864/index.html").unwrap()));
        assert!(!pattern.test(&Url::parse("http://evil.example.com:54321/").unwrap()));
        assert!(!pattern.test(&Url::parse("http://127.0.0.1.evil.com:54321/").unwrap()));
        assert!(!pattern.test(&Url::parse("https://127.0.0.1:54321/").unwrap()));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn strips_windows_verbatim_prefix() {
        let verbatim = Path::new(r"\\?\C:\Users\Test\算\launcher.mjs");
        assert_eq!(
            strip_windows_verbatim_prefix(verbatim),
            PathBuf::from(r"C:\Users\Test\算\launcher.mjs")
        );
        let unc = Path::new(r"\\?\UNC\server\share\launcher.mjs");
        assert_eq!(
            strip_windows_verbatim_prefix(unc),
            PathBuf::from(r"\\server\share\launcher.mjs")
        );
    }

    #[test]
    fn rejects_fake_text_node_stub() {
        let tmp_dir = std::env::temp_dir().join("yijing-tauri-stub-test");
        let _ = fs::create_dir_all(&tmp_dir);
        let fake_node = tmp_dir.join("fake-node.exe");
        fs::write(&fake_node, "fake-portable-node-binary").unwrap();
        assert!(!is_valid_native_executable(&fake_node));
        let _ = fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn remote_loopback_acl_allows_window_and_custom_commands() {
        let mut ctx: tauri::Context<tauri::Wry> = tauri::generate_context!(test = true);
        allow_local_remote_app_commands(ctx.runtime_authority_mut());
        let auth = ctx.runtime_authority_mut();

        let local_ip = tauri::ipc::Origin::Remote {
            url: Url::parse("http://127.0.0.1:54321/").unwrap(),
        };
        let local_host = tauri::ipc::Origin::Remote {
            url: Url::parse("http://localhost:54321/index.html").unwrap(),
        };
        let untrusted = tauri::ipc::Origin::Remote {
            url: Url::parse("http://evil.example.com:54321/").unwrap(),
        };

        let required_commands = [
            "plugin:window|start_dragging",
            "plugin:window|minimize",
            "plugin:window|toggle_maximize",
            "plugin:window|close",
            "plugin:window|set_always_on_top",
            "plugin:window|is_maximized",
            "plugin:window|is_always_on_top",
            "desktop_window_minimize",
            "desktop_window_toggle_maximize",
            "desktop_window_close",
            "desktop_window_toggle_pin",
            "desktop_window_start_drag",
            "desktop_window_state",
            "desktop_open_data_dir",
        ];

        for cmd in required_commands {
            assert!(
                auth.resolve_access(cmd, "main", "main", &local_ip).is_some(),
                "{cmd} must be allowed for http://127.0.0.1:*"
            );
            assert!(
                auth.resolve_access(cmd, "main", "main", &local_host)
                    .is_some(),
                "{cmd} must be allowed for http://localhost:*"
            );
            assert!(
                auth.resolve_access(cmd, "main", "main", &untrusted)
                    .is_none(),
                "{cmd} must be denied for untrusted remote origin"
            );
        }
    }

    #[test]
    fn early_exit_captures_exit_code_and_stderr() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "yijing-tauri-early-exit-test-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&tmp_dir);
        let launcher_dir = tmp_dir
            .join("resources")
            .join("app-bundle")
            .join("packaging")
            .join("desktop");
        fs::create_dir_all(&launcher_dir).unwrap();
        fs::write(
            launcher_dir.join("launcher.mjs"),
            "process.stderr.write('BOOM_STDERR_DIAG\\n'); process.exit(42);\n",
        )
        .unwrap();

        let err_msg = spawn_sidecar_and_handshake(Some(&tmp_dir), &tmp_dir.join("err.db"))
            .err()
            .expect("broken launcher must fail handshake");
        assert!(err_msg.contains("本地排盘引擎在完成握手前已提前退出"));
        assert!(err_msg.contains("42"), "missing exit code: {err_msg}");
        assert!(
            err_msg.contains("BOOM_STDERR_DIAG"),
            "missing stderr tail: {err_msg}"
        );

        let _ = fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn sidecar_handshakes_serves_meta_and_exits_cleanly() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "yijing-tauri-sidecar-test-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&tmp_dir);
        fs::create_dir_all(&tmp_dir).unwrap();
        let db_path = tmp_dir.join("sidecar-rust.db");

        // 模拟 Windows Tauri resource_dir 带 \\?\ 前缀，验证全链路归一化与握手
        let simulated_res_dir = fs::canonicalize(PathBuf::from(env!("CARGO_MANIFEST_DIR")))
            .expect("canonical manifest dir");
        let (mut handle, url_str) =
            spawn_sidecar_and_handshake(Some(&simulated_res_dir), &db_path)
                .expect("sidecar handshake should succeed");
        let parsed = Url::parse(&url_str).expect("valid sidecar url");
        let port = parsed.port().expect("valid bound port");

        // 保持存活 4 秒，确认 Windows 下不会因 stdin 句柄提前退出且 SQLite 真实落库
        thread::sleep(Duration::from_secs(4));
        assert!(
            handle.child.try_wait().unwrap().is_none(),
            "sidecar should remain alive while stdin handle is held"
        );
        assert!(db_path.is_file(), "sidecar should initialize SQLite db file");

        let mut stream = TcpStream::connect(("127.0.0.1", port)).expect("connect to sidecar");
        stream
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        stream
            .write_all(b"GET /api/meta HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n")
            .unwrap();
        let mut response = String::new();
        stream.read_to_string(&mut response).unwrap();
        assert!(
            response.starts_with("HTTP/1.1 200") && response.contains("\"runtimeMode\":\"desktop\""),
            "unexpected /api/meta response: {response}"
        );

        terminate_sidecar_handle(handle);
        let _ = fs::remove_dir_all(&tmp_dir);
    }
}
