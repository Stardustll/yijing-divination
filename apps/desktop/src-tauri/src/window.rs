use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use tauri::menu::{MenuBuilder, MenuItemBuilder};
#[cfg(target_os = "macos")]
use tauri::menu::SubmenuBuilder;
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, WebviewWindow};

pub struct DataDirState(pub PathBuf);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowStateSnapshot {
    pub maximized: bool,
    pub always_on_top: bool,
}

/// Strictly allowlisted GitHub repository prefixes for `desktop_open_url`.
const ALLOWED_EXTERNAL_URL_PREFIXES: &[&str] = &[
    "https://github.com/Stardustll/yijing-divination",
    "https://github.com/Stardustll/yijing-divination-skill",
];

pub fn validate_allowed_external_url(raw: &str) -> Result<String, String> {
    let target = raw.trim();
    if target.is_empty() || target.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("链接为空或包含非法空白/控制字符".to_string());
    }
    if target.contains("..") || target.contains('\\') {
        return Err("链接包含非法路径遍历字符".to_string());
    }
    let matched = ALLOWED_EXTERNAL_URL_PREFIXES.iter().any(|prefix| {
        if let Some(rest) = target.strip_prefix(prefix) {
            rest.is_empty()
                || rest.starts_with('/')
                || rest.starts_with('#')
                || rest.starts_with('?')
        } else {
            false
        }
    });
    if !matched {
        return Err("只允许打开项目白名单 GitHub 地址".to_string());
    }
    Ok(target.to_string())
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

pub fn focus_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

pub fn dispatch_desktop_action(app: &AppHandle, action: &str) {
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

pub fn open_data_dir(dir: &Path) {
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

#[tauri::command]
pub fn desktop_window_minimize(window: WebviewWindow) -> Result<(), String> {
    window.minimize().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn desktop_window_toggle_maximize(window: WebviewWindow) -> Result<bool, String> {
    if window.is_maximized().map_err(|e| e.to_string())? {
        window.unmaximize().map_err(|e| e.to_string())?;
        Ok(false)
    } else {
        window.maximize().map_err(|e| e.to_string())?;
        Ok(true)
    }
}

#[tauri::command]
pub fn desktop_window_close(window: WebviewWindow) -> Result<(), String> {
    window.close().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn desktop_window_toggle_pin(window: WebviewWindow) -> Result<bool, String> {
    let next = !window.is_always_on_top().map_err(|e| e.to_string())?;
    window.set_always_on_top(next).map_err(|e| e.to_string())?;
    Ok(next)
}

#[tauri::command]
pub fn desktop_window_start_drag(window: WebviewWindow) -> Result<(), String> {
    window.start_dragging().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn desktop_window_state(window: WebviewWindow) -> Result<WindowStateSnapshot, String> {
    Ok(WindowStateSnapshot {
        maximized: window.is_maximized().map_err(|e| e.to_string())?,
        always_on_top: window.is_always_on_top().map_err(|e| e.to_string())?,
    })
}

const MAX_TEXT_FILE_BYTES: u64 = 32 * 1024 * 1024;

/// Atomically writes UTF-8 text to `path` after enforcing a maximum byte cap.
pub fn write_text_file_bounded(path: &str, content: &str, max_bytes: u64) -> Result<(), String> {
    use std::io::Write;
    use std::sync::atomic::{AtomicU64, Ordering};
    static TMP_SEQ: AtomicU64 = AtomicU64::new(1);

    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("文件路径不能为空".to_string());
    }
    if content.len() as u64 > max_bytes {
        return Err(format!("文件内容超过上限 ({max_bytes} 字节)"));
    }
    let target = Path::new(trimmed);
    let parent = target
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent).map_err(|e| format!("创建目标目录失败: {e}"))?;

    let file_name = target
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("export");
    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp_path = parent.join(format!(".{file_name}.{}.{seq}.tmp", std::process::id()));

    let write_res = (|| -> Result<(), String> {
        let mut file = fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&tmp_path)
            .map_err(|e| format!("创建临时文件失败: {e}"))?;
        file.write_all(content.as_bytes())
            .map_err(|e| format!("写入文件失败: {e}"))?;
        file.sync_all()
            .map_err(|e| format!("同步文件失败: {e}"))?;
        drop(file);
        fs::rename(&tmp_path, target).map_err(|e| format!("替换目标文件失败: {e}"))
    })();

    if write_res.is_err() {
        let _ = fs::remove_file(&tmp_path);
    }
    write_res
}

/// Reads UTF-8 text from `path` after enforcing a maximum file size cap.
pub fn read_text_file_bounded(path: &str, max_bytes: u64) -> Result<String, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("文件路径不能为空".to_string());
    }
    let meta = fs::metadata(trimmed).map_err(|e| format!("读取文件信息失败: {e}"))?;
    if meta.len() > max_bytes {
        return Err(format!("文件大小超过上限 ({max_bytes} 字节)"));
    }
    fs::read_to_string(trimmed).map_err(|e| format!("读取文本文件失败: {e}"))
}

#[tauri::command]
pub async fn desktop_write_text_file(path: String, content: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        write_text_file_bounded(&path, &content, MAX_TEXT_FILE_BYTES)
    })
    .await
    .map_err(|e| format!("文件写入线程异常: {e}"))?
}

#[tauri::command]
pub async fn desktop_read_text_file(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || read_text_file_bounded(&path, MAX_TEXT_FILE_BYTES))
        .await
        .map_err(|e| format!("文件读取线程异常: {e}"))?
}

#[tauri::command]
pub fn desktop_open_data_dir(state: tauri::State<'_, DataDirState>) -> Result<String, String> {
    open_data_dir(&state.0);
    Ok(state.0.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn desktop_open_url(url: String) -> Result<(), String> {
    let target = validate_allowed_external_url(&url)?;
    #[cfg(target_os = "windows")]
    {
        Command::new("rundll32")
            .args(["url.dll,FileProtocolHandler", &target])
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(&target)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        Command::new("xdg-open")
            .arg(&target)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(target_os = "macos")]
pub fn setup_macos_menu(app: &tauri::App) -> tauri::Result<()> {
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
    let view_workbench = MenuItemBuilder::with_id("menu-view-workbench", "排盘工作台")
        .accelerator("CmdOrCtrl+2")
        .build(app)?;
    let view_library = MenuItemBuilder::with_id("menu-view-library", "六十四卦典籍")
        .accelerator("CmdOrCtrl+3")
        .build(app)?;
    let view_ledger = MenuItemBuilder::with_id("menu-view-ledger", "卦录与验卦")
        .accelerator("CmdOrCtrl+4")
        .build(app)?;
    let view_settings = MenuItemBuilder::with_id("menu-view-settings", "设置与策略")
        .accelerator("CmdOrCtrl+,")
        .build(app)?;
    let view_menu = SubmenuBuilder::new(app, "视图")
        .item(&view_cast)
        .item(&view_workbench)
        .item(&view_library)
        .item(&view_ledger)
        .item(&view_settings)
        .build()?;

    let menu = MenuBuilder::new(app)
        .item(&file_menu)
        .item(&edit_menu)
        .item(&view_menu)
        .build()?;

    app.set_menu(menu)?;
    Ok(())
}

pub fn setup_system_tray(app: &tauri::App) -> tauri::Result<()> {
    let show_item = MenuItemBuilder::with_id("tray-show", "显示主窗口").build(app)?;
    let hide_item = MenuItemBuilder::with_id("tray-hide", "隐藏至托盘").build(app)?;
    let cast_item = MenuItemBuilder::with_id("tray-cast", "诚心起卦").build(app)?;
    let workbench_item = MenuItemBuilder::with_id("tray-workbench", "排盘工作台").build(app)?;
    let library_item = MenuItemBuilder::with_id("tray-library", "六十四卦典籍").build(app)?;
    let ledger_item = MenuItemBuilder::with_id("tray-ledger", "卦录与验卦").build(app)?;
    let settings_item = MenuItemBuilder::with_id("tray-settings", "设置与策略").build(app)?;
    let data_item =
        MenuItemBuilder::with_id("tray-open-data-dir", "打开本地数据目录").build(app)?;
    let quit_item = MenuItemBuilder::with_id("tray-quit", "退出易道卷宗").build(app)?;

    let tray_menu = MenuBuilder::new(app)
        .item(&show_item)
        .item(&hide_item)
        .separator()
        .item(&cast_item)
        .item(&workbench_item)
        .item(&library_item)
        .item(&ledger_item)
        .item(&settings_item)
        .separator()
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

pub fn handle_menu_command(app: &AppHandle, id: &str) {
    match id {
        "tray-show" => focus_main_window(app),
        "tray-hide" => {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.hide();
            }
        }
        "menu-new-cast" | "menu-view-cast" | "tray-cast" => {
            dispatch_desktop_action(app, "cast");
        }
        "menu-view-workbench" | "tray-workbench" => {
            dispatch_desktop_action(app, "workbench");
        }
        "menu-view-library" | "tray-library" => {
            dispatch_desktop_action(app, "library");
        }
        "menu-view-ledger" | "tray-ledger" => {
            dispatch_desktop_action(app, "ledger");
        }
        "menu-view-settings" | "tray-settings" => {
            dispatch_desktop_action(app, "settings");
        }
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allowlist_accepts_only_official_github_repositories() {
        assert!(validate_allowed_external_url("https://github.com/Stardustll/yijing-divination").is_ok());
        assert!(validate_allowed_external_url("https://github.com/Stardustll/yijing-divination/releases").is_ok());
        assert!(validate_allowed_external_url("https://github.com/Stardustll/yijing-divination#readme").is_ok());
        assert!(validate_allowed_external_url("https://github.com/Stardustll/yijing-divination-skill").is_ok());
        assert!(validate_allowed_external_url("https://github.com/Stardustll/yijing-divination-skill/blob/main/README.md").is_ok());
    }

    #[test]
    fn allowlist_rejects_arbitrary_and_spoofed_urls() {
        assert!(validate_allowed_external_url("https://github.com/Stardustll/yijing-divination-evil").is_err());
        assert!(validate_allowed_external_url("https://github.com/Stardustll/yijing-divination-skill-fake").is_err());
        assert!(validate_allowed_external_url("http://github.com/Stardustll/yijing-divination").is_err());
        assert!(validate_allowed_external_url("https://example.com").is_err());
        assert!(validate_allowed_external_url("file:///C:/Windows/System32/cmd.exe").is_err());
        assert!(validate_allowed_external_url("javascript:alert(1)").is_err());
        assert!(validate_allowed_external_url("https://github.com/Stardustll/yijing-divination/../other").is_err());
        assert!(validate_allowed_external_url("https://github.com/Stardustll/yijing-divination calc.exe").is_err());
        assert!(validate_allowed_external_url("").is_err());
    }

    #[test]
    fn text_file_read_write_roundtrip_and_size_limit() {
        use std::time::{SystemTime, UNIX_EPOCH};
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock")
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("yijing-window-file-{nanos}"));
        let file_path = dir.join("report.html");
        let path_str = file_path.to_string_lossy().into_owned();

        assert!(write_text_file_bounded("", "abc", MAX_TEXT_FILE_BYTES).is_err());
        assert!(read_text_file_bounded("   ", MAX_TEXT_FILE_BYTES).is_err());

        write_text_file_bounded(&path_str, "<html>易道卷宗</html>", MAX_TEXT_FILE_BYTES)
            .expect("write html");
        assert_eq!(
            read_text_file_bounded(&path_str, MAX_TEXT_FILE_BYTES).expect("read html"),
            "<html>易道卷宗</html>"
        );

        let oversized_write = write_text_file_bounded(&path_str, "0123456789", 5)
            .expect_err("must reject oversized write");
        assert!(oversized_write.contains("超过上限"));

        let oversized_read = read_text_file_bounded(&path_str, 5)
            .expect_err("must reject oversized read");
        assert!(oversized_read.contains("超过上限"));

        let _ = fs::remove_dir_all(&dir);
    }
}
