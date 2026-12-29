mod db;
mod http_proxy;
mod vault;
mod window;

use db::{db_batch_transaction, db_execute, db_query, LocalDatabase};
use http_proxy::{http_request, http_stream_abort, http_stream_start, HttpProxyState};
use std::fs;
use tauri::Manager;
use vault::{vault_delete, vault_get, vault_set, VaultStore};
use window::{
    desktop_open_data_dir, desktop_open_url, desktop_read_text_file, desktop_window_close,
    desktop_window_minimize, desktop_window_start_drag, desktop_window_state,
    desktop_window_toggle_maximize, desktop_window_toggle_pin, desktop_write_text_file,
    handle_menu_command, setup_system_tray, DataDirState,
};

#[cfg(target_os = "macos")]
use window::setup_macos_menu;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default().plugin(tauri_plugin_dialog::init());

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
        window::focus_main_window(app);
    }));

    builder
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            fs::create_dir_all(&data_dir)?;

            let db_path = data_dir.join("yijing-v2.db");
            let local_db = LocalDatabase::open(&db_path).map_err(std::io::Error::other)?;
            let vault_store = VaultStore::new(&data_dir);
            let http_proxy = HttpProxyState::new().map_err(std::io::Error::other)?;

            app.manage(DataDirState(data_dir));
            app.manage(local_db);
            app.manage(vault_store);
            app.manage(http_proxy);

            setup_system_tray(app)?;
            #[cfg(target_os = "macos")]
            setup_macos_menu(app)?;

            Ok(())
        })
        .on_menu_event(|app, event| {
            handle_menu_command(app, event.id().as_ref());
        })
        .invoke_handler(tauri::generate_handler![
            db_query,
            db_execute,
            db_batch_transaction,
            vault_get,
            vault_set,
            vault_delete,
            http_request,
            http_stream_start,
            http_stream_abort,
            desktop_window_minimize,
            desktop_window_toggle_maximize,
            desktop_window_close,
            desktop_window_toggle_pin,
            desktop_window_start_drag,
            desktop_window_state,
            desktop_open_data_dir,
            desktop_open_url,
            desktop_write_text_file,
            desktop_read_text_file
        ])
        .run(tauri::generate_context!())
        .expect("启动易道卷宗 Tauri 2 桌面客户端失败");
}
