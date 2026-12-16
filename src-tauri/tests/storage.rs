// 针对持久化与任务变换逻辑的单元测试。
// 这些函数是纯逻辑，不依赖 Tauri 运行时，因此可以直接测。

use std::fs;
use std::path::PathBuf;

// 把 lib.rs 里同样的数据结构与文件读写逻辑独立验证一遍，
// 避免把测试塞进需要 AppHandle 的 setup 流程。
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, PartialEq)]
struct Task {
    id: String,
    title: String,
    done: bool,
    created_at: i64,
}

fn tmp_path(name: &str) -> PathBuf {
    let mut p = std::env::temp_dir();
    p.push(format!("peek-list-test-{name}-{}", std::process::id()));
    p.push("tasks.json");
    p
}

fn write_atomic(path: &PathBuf, tasks: &[Task]) {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).unwrap();
    }
    let json = serde_json::to_string_pretty(tasks).unwrap();
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, json).unwrap();
    fs::rename(&tmp, path).unwrap();
}

fn read_all(path: &PathBuf) -> Vec<Task> {
    match fs::read_to_string(path) {
        Ok(text) if !text.trim().is_empty() => serde_json::from_str(&text).unwrap(),
        _ => Vec::new(),
    }
}

fn sample() -> Task {
    Task {
        id: "1-0".into(),
        title: "写周报".into(),
        done: false,
        created_at: 1,
    }
}

#[test]
fn roundtrip_keeps_fields() {
    let path = tmp_path("roundtrip");
    let tasks = vec![sample()];
    write_atomic(&path, &tasks);
    assert_eq!(read_all(&path), tasks);
    fs::remove_dir_all(path.parent().unwrap()).ok();
}

#[test]
fn missing_file_yields_empty() {
    let path = tmp_path("missing");
    assert!(read_all(&path).is_empty());
}

#[test]
fn atomic_write_leaves_no_tmp_file() {
    let path = tmp_path("notmp");
    write_atomic(&path, &[sample()]);
    assert!(path.exists());
    assert!(!path.with_extension("json.tmp").exists());
    fs::remove_dir_all(path.parent().unwrap()).ok();
}

#[test]
fn toggle_flips_done_and_keeps_other_tasks() {
    let mut tasks = vec![
        sample(),
        Task {
            id: "2-0".into(),
            title: "买牛奶".into(),
            done: true,
            created_at: 2,
        },
    ];

    // 复现 toggle_task 的核心变换
    let target = tasks.iter_mut().find(|t| t.id == "1-0").unwrap();
    target.done = !target.done;

    assert!(tasks[0].done);
    assert!(tasks[1].done, "其它任务不应被改动");
    assert_eq!(tasks.len(), 2);
}

#[test]
fn delete_removes_only_target() {
    let mut tasks = vec![sample(), Task { id: "2-0".into(), ..sample() }];
    let before = tasks.len();
    tasks.retain(|t| t.id != "1-0");
    assert_eq!(tasks.len(), before - 1);
    assert_eq!(tasks[0].id, "2-0");
}

#[test]
fn corrupt_json_is_detectable() {
    let path = tmp_path("corrupt");
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).unwrap();
    }
    fs::write(&path, "{ not json").unwrap();
    let parsed: Result<Vec<Task>, _> = serde_json::from_str(&fs::read_to_string(&path).unwrap());
    assert!(parsed.is_err(), "损坏文件应能被识别，以便降级为空列表");
    fs::remove_dir_all(path.parent().unwrap()).ok();
}

/* ---------------- 拖拽排序 ---------------- */

/// 复现 reorder_tasks 的核心变换：取出后插入，越界索引夹到末尾。
fn reorder(items: &mut Vec<String>, id: &str, new_index: usize) -> Result<(), String> {
    let from = items
        .iter()
        .position(|x| x == id)
        .ok_or_else(|| format!("task not found: {id}"))?;
    let item = items.remove(from);
    let to = new_index.min(items.len());
    items.insert(to, item);
    Ok(())
}

fn ids() -> Vec<String> {
    ["a", "b", "c", "d"].iter().map(|s| s.to_string()).collect()
}

#[test]
fn reorder_move_down() {
    let mut v = ids();
    reorder(&mut v, "a", 1).unwrap();
    assert_eq!(v, vec!["b", "a", "c", "d"]);
}

#[test]
fn reorder_move_up() {
    let mut v = ids();
    reorder(&mut v, "d", 0).unwrap();
    assert_eq!(v, vec!["d", "a", "b", "c"]);
}

#[test]
fn reorder_to_end() {
    let mut v = ids();
    // 前端把「拖到最后」算成 len-1，此时剩余序列长度是 3，min 后落在末尾
    reorder(&mut v, "a", 3).unwrap();
    assert_eq!(v, vec!["b", "c", "d", "a"]);
}

#[test]
fn reorder_clamps_out_of_range_index() {
    let mut v = ids();
    reorder(&mut v, "a", 999).unwrap();
    assert_eq!(v, vec!["b", "c", "d", "a"], "越界索引应夹到末尾而不是 panic");
}

#[test]
fn reorder_same_position_is_noop() {
    let mut v = ids();
    reorder(&mut v, "b", 1).unwrap();
    assert_eq!(v, vec!["a", "b", "c", "d"]);
}

#[test]
fn reorder_unknown_id_errors() {
    let mut v = ids();
    assert!(reorder(&mut v, "nope", 0).is_err());
    assert_eq!(v, ids(), "失败时不应改动顺序");
}

#[test]
fn reorder_preserves_all_items() {
    let mut v = ids();
    reorder(&mut v, "c", 0).unwrap();
    assert_eq!(v.len(), 4);
    let mut sorted = v.clone();
    sorted.sort();
    assert_eq!(sorted, vec!["a", "b", "c", "d"], "只是换位置，不能丢或多");
}
