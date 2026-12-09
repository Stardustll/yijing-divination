use serde::Deserialize;
use std::fs;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{mpsc, Mutex};
use std::thread;
use std::time::Duration;
use tauri::menu::{MenuBuilder, MenuItemBuilder, SubmenuBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, RunEvent, Url, WebviewUrl, WebviewWindowBuilder};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;

struct SidecarState(Mutex<Option<Child>>);
struct DataDirState(PathBuf);

#[derive(Deserialize)]
struct ReadyPayload {
    url: String,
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
                "if (typeof window.__yijingShowBootError === 'function') {{ window.__yijingShowBootError({encoded}); }}"
            );
            let _ = window.eval(script);
        }
    }
}

fn open_data_dir(dir: &Path) {
    let _ = fs::create_dir_all(dir);
    #[cfg(target_os = "windows")]
    {
        let _ = Command::new("explorer").arg(dir).spawn();
    }
    #[cfg(target_os = "macos")]
    {
        let _ = Command::new("open").arg(dir).spawn();
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let _ = Command::new("xdg-open").arg(dir).spawn();
    }
}

fn resolve_node_binary(resource_dir: Option<&Path>) -> PathBuf {
    let bin_name = if cfg!(target_os = "windows") {
        "node.exe"
    } else {
        "node"
    };

    let mut candidates = Vec::new();
    if let Some(res_dir) = resource_dir {
        candidates.push(res_dir.join("resources").join("runtime").join(bin_name));
        candidates.push(res_dir.join("runtime").join(bin_name));
    }
    candidates.push(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("runtime")
            .join(bin_name),
    );

    for candidate in candidates {
        if candidate.is_file() {
            #[cfg(unix)]
            {
                if let Ok(meta) = fs::metadata(&candidate) {
                    let mode = meta.permissions().mode();
                    if mode & 0o111 == 0 {
                        let _ = fs::set_permissions(&candidate, fs::Permissions::from_mode(mode | 0o755));
                    }
                }
            }
            return candidate;
        }
    }

    PathBuf::from(bin_name)
}

fn resolve_launcher_script(resource_dir: Option<&Path>) -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Some(res_dir) = resource_dir {
        candidates.push(
            res_dir
                .join("resources")
                .join("app-bundle")
                .join("packaging")
                .join("desktop")
                .join("launcher.mjs"),
        );
        candidates.push(
            res_dir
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

    candidates.into_iter().find(|path| path.is_file())
}

fn stop_sidecar(app: &AppHandle) {
    let state = app.state::<SidecarState>();
    let child_opt = state.0.lock().ok().and_then(|mut guard| guard.take());
    if let Some(mut child) = child_opt {
        drop(child.stdin.take());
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
}

fn start_sidecar_and_navigate(app: AppHandle, db_path: PathBuf) {
    let resource_dir = app.path().resource_dir().ok();
    let node_bin = resolve_node_binary(resource_dir.as_deref());
    let Some(launcher_path) = resolve_launcher_script(resource_dir.as_deref()) else {
        show_boot_error(
            &app,
            "未找到桌面后端启动脚本 packaging/desktop/launcher.mjs，请重新执行资源准备或重装客户端。",
        );
        return;
    };

    let mut cmd = Command::new(&node_bin);
    cmd.arg(&launcher_path)
        .arg("--tauri-sidecar")
        .arg("--db")
        .arg(&db_path)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit());

    if let Some(bundle_root) = launcher_path
        .parent()
        .and_then(Path::parent)
        .and_then(Path::parent)
    {
        if bundle_root.is_dir() {
            cmd.current_dir(bundle_root);
        }
    }

    #[cfg(target_os = "windows")]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(err) => {
            show_boot_error(
                &app,
                &format!(
                    "无法启动本地排盘引擎（{}）：{}。请确认便携 Node 24 运行时完整或系统已安装 Node.js 24+。",
                    node_bin.display(),
                    err
                ),
            );
            return;
        }
    };

    let Some(stdout) = child.stdout.take() else {
        let _ = child.kill();
        let _ = child.wait();
        show_boot_error(&app, "无法接管本地排盘引擎标准输出管道。");
        return;
    };

    if let Ok(mut guard) = app.state::<SidecarState>().0.lock() {
        *guard = Some(child);
    }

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
                        .map_err(|e| format!("解析本地引擎握手载荷失败：{}", e));
                    let _ = tx.send(parsed);
                    notified = true;
                }
            }
        }
        if !notified {
            let _ = tx.send(Err("本地排盘引擎在完成握手前已提前退出。".to_string()));
        }
    });

    match rx.recv_timeout(Duration::from_secs(15)) {
        Ok(Ok(url_str)) => match Url::parse(&url_str) {
            Ok(parsed_url) => {
                if let Some(window) = app.get_webview_window("main") {
                    if let Err(err) = window.navigate(parsed_url) {
                        show_boot_error(&app, &format!("主窗口加载本地服务失败：{}", err));
                    }
                }
            }
            Err(err) => {
                show_boot_error(&app, &format!("本地服务返回无效地址（{}）：{}", url_str, err));
            }
        },
        Ok(Err(err_msg)) => {
            show_boot_error(&app, &err_msg);
        }
        Err(_) => {
            show_boot_error(
                &app,
                "等待本地排盘引擎握手超时（15 秒），请检查安全软件拦截或重试启动。",
            );
        }
    }
}

fn setup_native_menu(app: &tauri::App) -> tauri::Result<()> {
    let new_cast = MenuItemBuilder::with_id("menu-new-cast", "新起一卦")
        .accelerator("CmdOrCtrl+N")
        .build(app)?;
    let open_data = MenuItemBuilder::with_id("menu-open-data-dir", "打开本地数据目录")
        .build(app)?;
    let quit_app = MenuItemBuilder::with_id("menu-quit", "退出易道卷宗")
        .accelerator("CmdOrCtrl+Q")
        .build(app)?;
    let file_menu = SubmenuBuilder::new(app, "文件")
        .item(&new_cast)
        .item(&open_data)
        .separator()
        .item(&quit_app)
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
    let tool_account = MenuItemBuilder::with_id("menu-open-account", "用户中心")
        .build(app)?;
    let tool_skill = MenuItemBuilder::with_id("menu-open-skill-install", "本机 Harness Skill 一键安装")
        .build(app)?;
    let tools_menu = SubmenuBuilder::new(app, "工具")
        .item(&tool_ai)
        .item(&tool_account)
        .separator()
        .item(&tool_skill)
        .build()?;

    #[cfg(target_os = "macos")]
    let menu = {
        let edit_menu = SubmenuBuilder::new(app, "编辑")
            .undo()
            .redo()
            .separator()
            .cut()
            .copy()
            .paste()
            .select_all()
            .build()?;
        MenuBuilder::new(app)
            .item(&file_menu)
            .item(&edit_menu)
            .item(&view_menu)
            .item(&tools_menu)
            .build()?
    };

    #[cfg(not(target_os = "macos"))]
    let menu = MenuBuilder::new(app)
        .item(&file_menu)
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
    let data_item = MenuItemBuilder::with_id("tray-open-data-dir", "打开本地数据目录").build(app)?;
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
        "menu-new-cast" | "menu-view-cast" | "tray-cast" => dispatch_desktop_action(app, "view-cast"),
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

    let app = builder
        .manage(SidecarState(Mutex::new(None)))
        .setup(|app| {
            let db_path = match std::env::var("YIJING_DB_PATH") {
                Ok(val) if !val.trim().is_empty() => PathBuf::from(val.trim()),
                _ => {
                    let data_dir = app.path().app_data_dir()?;
                    fs::create_dir_all(&data_dir)?;
                    data_dir.join("yijing.db")
                }
            };
            let data_dir = db_path
                .parent()
                .filter(|p| !p.as_os_str().is_empty())
                .map(Path::to_path_buf)
                .unwrap_or_else(|| {
                    app.path()
                        .app_data_dir()
                        .unwrap_or_else(|_| PathBuf::from("."))
                });
            let _ = fs::create_dir_all(&data_dir);
            app.manage(DataDirState(data_dir));

            WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("易道卷宗 · 正统易学排盘与典籍研习台")
                .inner_size(1440.0, 960.0)
                .min_inner_size(960.0, 680.0)
                .center()
                .resizable(true)
                .initialization_script(
                    "if (window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost') { window.__YIJING_DESKTOP__ = Object.freeze({ runtime: 'tauri2' }); }",
                )
                .build()?;

            setup_native_menu(app)?;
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
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            stop_sidecar(app_handle);
        }
    });
}
