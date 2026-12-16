//! LunPDF 后端：本地文件读取 + 外部打开请求转发，其余逻辑都在前端（pdf.js）。
use std::collections::VecDeque;
use std::path::Path;
use std::sync::Mutex;

use tauri::ipc::Response;
use tauri::{Emitter, Manager};

/// 读取 PDF 原始字节。走 IPC raw payload，避免大文件被序列化成 JSON 数组。
#[tauri::command]
fn read_pdf_file(path: String) -> Result<Response, String> {
    let p = Path::new(&path);
    if !p.is_file() {
        return Err(format!("文件不存在：{path}"));
    }
    let meta = std::fs::metadata(p).map_err(|e| format!("无法读取文件信息：{e}"))?;
    if meta.len() > 512 * 1024 * 1024 {
        return Err("文件超过 512MB，暂不支持".into());
    }
    let bytes = std::fs::read(p).map_err(|e| format!("读取失败：{e}"))?;
    Ok(Response::new(bytes))
}

/// 判断路径是否仍然存在（用于恢复「最近打开」和上次阅读位置）。
#[tauri::command]
fn file_exists(path: String) -> bool {
    Path::new(&path).is_file()
}

/// 外部打开请求队列（Finder 双击 / 文件关联 / 启动参数）。
/// 事件只负责唤醒前端，路径保存在队列里，避免冷启动时事件早于页面监听注册而丢失。
#[derive(Default)]
struct PendingOpen(Mutex<VecDeque<String>>);

/// 前端依次取走待打开的文件路径。
#[tauri::command]
fn take_pending_open(state: tauri::State<'_, PendingOpen>) -> Option<String> {
    state.0.lock().ok()?.pop_front()
}

fn is_pdf_file(p: &Path) -> bool {
    p.is_file()
        && p.extension()
            .and_then(|e| e.to_str())
            .map(|e| e.eq_ignore_ascii_case("pdf"))
            .unwrap_or(false)
}

fn queue_open(app: &tauri::AppHandle, path: String) {
    if let Ok(mut queue) = app.state::<PendingOpen>().0.lock() {
        queue.push_back(path);
    }
    let _ = app.emit("lunpdf:open-request", ());
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(PendingOpen::default())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            read_pdf_file,
            file_exists,
            take_pending_open
        ])
        .setup(|app| {
            // Windows / Linux 的文件关联会把路径作为启动参数传入；macOS 走 RunEvent::Opened
            for arg in std::env::args().skip(1) {
                let p = Path::new(&arg);
                if is_pdf_file(p) {
                    queue_open(app.handle(), arg);
                }
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building LunPDF")
        .run(|app, event| {
            #[cfg(any(target_os = "macos", target_os = "ios"))]
            if let tauri::RunEvent::Opened { urls } = event {
                for url in urls {
                    if let Ok(path) = url.to_file_path() {
                        if is_pdf_file(&path) {
                            queue_open(app, path.to_string_lossy().into_owned());
                        }
                    }
                }
            }
            #[cfg(not(any(target_os = "macos", target_os = "ios")))]
            let _ = (app, event);
        });
}
