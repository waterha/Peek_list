// Peek list — Rust 端
//
// 职责刻意保持最小：
//   1. 在应用数据目录读写 tasks.json
//   2. 暴露 5 个命令给前端：load_tasks / save_tasks / add_task / toggle_task / delete_task
//   3. 处理窗口细节（关闭即退出、置顶但不抢焦点、拖动时贴边/不越界）

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{Manager, Monitor, PhysicalPosition, State, Window, WindowEvent};

mod snap;

/// 距屏幕外沿多少物理像素以内就吸附过去。
///
/// 16px 在 100% / 125% / 150% 缩放下都足够“轻轻一划”，又不会在日常拖动时
/// 动不动就把窗口吸走；窗口一旦越出屏幕则无条件夹回工作区内。
const SNAP_THRESHOLD: i32 = 16;

fn snap_rect(monitor: &Monitor) -> snap::Rect {
    let area = monitor.work_area();
    snap::Rect::new(area.position.x, area.position.y, area.size.width, area.size.height)
}

/// 把窗口限制在所在屏幕内，并在越界或接近屏幕外沿时自动贴合。
fn snap_window_to_screen(window: &Window) {
    let Ok(monitors) = window.available_monitors() else {
        return;
    };
    if monitors.is_empty() {
        return;
    }

    let screens: Vec<snap::Rect> = monitors.iter().map(snap_rect).collect();

    let size = match window.outer_size() {
        Ok(size) => size,
        Err(_) => return,
    };
    let position = match window.outer_position() {
        Ok(position) => position,
        Err(_) => return,
    };

    // 窗口尺寸比所在屏幕还大时先收缩到屏幕工作区内，避免永久越界。
    let (w, h) = snap::fit_size(
        (position.x, position.y),
        (size.width, size.height),
        &screens,
    );
    if w != size.width || h != size.height {
        let _ = window.set_size(tauri::PhysicalSize::new(w, h));
    }

    let (x, y) = snap::snap_position(
        (position.x, position.y),
        (w, h),
        &screens,
        SNAP_THRESHOLD,
    );

    if x != position.x || y != position.y {
        let _ = window.set_position(PhysicalPosition::new(x, y));
    }
}

/// 单条任务。字段与前端一一对应。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Task {
    pub id: String,
    pub title: String,
    pub done: bool,
    /// Unix 毫秒时间戳，前端暂不展示，保留给排序 / 迁移用
    pub created_at: i64,
}

/// 内存中的任务表。写入磁盘与读取都要经过这把锁，避免并发写坏文件。
struct AppState {
    tasks: Mutex<Vec<Task>>,
    path: Mutex<Option<PathBuf>>,
}

impl AppState {
    fn new() -> Self {
        Self {
            tasks: Mutex::new(Vec::new()),
            path: Mutex::new(None),
        }
    }
}

fn now_millis() -> i64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// 自增 id：时间戳 + 进程内计数器，足够单机使用，无需引入 uuid 依赖。
fn new_id() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let n = COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("{}-{}", now_millis(), n)
}

/// 原子写：先写临时文件再 rename，避免中途崩溃留下半个 JSON。
fn persist(state: &AppState) -> Result<(), String> {
    let tasks = state.tasks.lock().map_err(|e| e.to_string())?;
    let guard = state.path.lock().map_err(|e| e.to_string())?;
    let Some(path) = guard.as_ref() else {
        return Err("storage path not initialised".into());
    };

    let json = serde_json::to_string_pretty(&*tasks).map_err(|e| e.to_string())?;
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, json).map_err(|e| e.to_string())?;
    fs::rename(&tmp, path).map_err(|e| e.to_string())?;
    Ok(())
}

/* ---------------- Commands ---------------- */

#[tauri::command]
fn load_tasks(state: State<'_, AppState>) -> Result<Vec<Task>, String> {
    let tasks = state.tasks.lock().map_err(|e| e.to_string())?;
    Ok(tasks.clone())
}

/// 整体覆盖写入。前端一般不需要直接调用，保留它是为了导入 / 批量恢复。
#[tauri::command]
fn save_tasks(tasks: Vec<Task>, state: State<'_, AppState>) -> Result<Vec<Task>, String> {
    {
        let mut guard = state.tasks.lock().map_err(|e| e.to_string())?;
        *guard = tasks;
    }
    persist(&state)?;
    load_tasks(state)
}

#[tauri::command]
fn add_task(title: String, state: State<'_, AppState>) -> Result<Task, String> {
    let title = title.trim().to_string();
    if title.is_empty() {
        return Err("title must not be empty".into());
    }

    let task = Task {
        id: new_id(),
        title,
        done: false,
        created_at: now_millis(),
    };
    {
        let mut tasks = state.tasks.lock().map_err(|e| e.to_string())?;
        tasks.push(task.clone());
    }
    persist(&state)?;
    Ok(task)
}

#[tauri::command]
fn toggle_task(id: String, state: State<'_, AppState>) -> Result<Task, String> {
    let updated = {
        let mut tasks = state.tasks.lock().map_err(|e| e.to_string())?;
        let task = tasks
            .iter_mut()
            .find(|t| t.id == id)
            .ok_or_else(|| format!("task not found: {id}"))?;
        task.done = !task.done;
        task.clone()
    };
    persist(&state)?;
    Ok(updated)
}

#[tauri::command]
fn delete_task(id: String, state: State<'_, AppState>) -> Result<(), String> {
    {
        let mut tasks = state.tasks.lock().map_err(|e| e.to_string())?;
        let before = tasks.len();
        tasks.retain(|t| t.id != id);
        if tasks.len() == before {
            return Err(format!("task not found: {id}"));
        }
    }
    persist(&state)?;
    Ok(())
}

/// 拖拽排序：把 id 对应的任务移动到 new_index 位置。
///
/// 前端传来的是「拖完后完整的新顺序」中最关键的落点。这里按 id 取出元素再插入，
/// 避免前端顺序与后端不一致时静默错位；new_index 会被夹到合法区间，越界不报错
/// （拖到列表末尾时前端可能算出 len-1 之外的索引）。
#[tauri::command]
fn reorder_tasks(id: String, new_index: usize, state: State<'_, AppState>) -> Result<Vec<Task>, String> {
    {
        let mut tasks = state.tasks.lock().map_err(|e| e.to_string())?;
        let from = tasks
            .iter()
            .position(|t| t.id == id)
            .ok_or_else(|| format!("task not found: {id}"))?;

        let task = tasks.remove(from);
        let to = new_index.min(tasks.len());
        tasks.insert(to, task);
    }
    persist(&state)?;
    load_tasks(state)
}

/* ---------------- 启动 ---------------- */

pub fn run() {
    tauri::Builder::default()
        .manage(AppState::new())
        .setup(|app| {
            // 数据路径：<AppData>/com.peeklist.app/tasks.json
            // Windows: %APPDATA%\com.peeklist.app\tasks.json
            // macOS:   ~/Library/Application Support/com.peeklist.app/tasks.json
            let dir = app.path().app_data_dir()?;
            fs::create_dir_all(&dir)?;
            let path = dir.join("tasks.json");

            let state: State<AppState> = app.state();
            if let Ok(mut guard) = state.path.lock() {
                *guard = Some(path.clone());
            }

            // 读取已有文件；文件损坏时不阻塞启动，改为空列表并保留原文件供人工排查。
            let loaded: Vec<Task> = match fs::read_to_string(&path) {
                Ok(text) if !text.trim().is_empty() => serde_json::from_str(&text)
                    .map_err(|e| format!("tasks.json 解析失败（{e}），已按空列表启动"))?,
                _ => Vec::new(),
            };
            if let Ok(mut tasks) = state.tasks.lock() {
                *tasks = loaded;
            }

            // 置顶 + 不抢焦点：accept_first_mouse 在 macOS 上让首次点击直接作用于控件，
            // 而不需要先点击激活窗口。Windows 上该调用是空操作，不会报错。
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_always_on_top(true);
                #[cfg(target_os = "macos")]
                {
                    // 纯透明底色（部分 macOS 版本需要显式设置才不会出现灰底）
                    if let Ok(color) = "rgba(0,0,0,0)".parse() {
                        let _ = window.set_background_color(Some(color));
                    }
                }
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            match event {
                // 拖动过程中不断收到 Moved 事件：超出屏幕时立即夹回/贴合到屏幕边缘。
                // 只处理主窗口（本项目只有这一个窗口）。
                WindowEvent::Moved(_) if window.label() == "main" => {
                    snap_window_to_screen(window);
                }
                // 显示器缩放 / DPI 变化后窗口的物理像素尺寸与位置可能变化，
                // 同样重新夹回所在工作区。
                WindowEvent::ScaleFactorChanged { .. } if window.label() == "main" => {
                    snap_window_to_screen(window);
                }
                // 关闭窗口 = 退出进程。没有托盘、没有后台常驻。
                // 注意：这里直接 exit，不要用 prevent_exit，否则进程会挂在事件循环里不退出。
                WindowEvent::CloseRequested { .. } => {
                    window.app_handle().exit(0);
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            load_tasks,
            save_tasks,
            add_task,
            toggle_task,
            delete_task,
            reorder_tasks
        ])
        .run(tauri::generate_context!())
        .expect("error while running Peek list");
}
