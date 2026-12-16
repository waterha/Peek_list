// Peek list — 前端逻辑
// 原生 JS + Tauri 2 全局 API（withGlobalTauri: true，无需打包器）

const { invoke } = window.__TAURI__.core;
const { getCurrentWindow } = window.__TAURI__.window;

const appWindow = getCurrentWindow();

/* ---------------- DOM ---------------- */

const listEl = document.getElementById('task-list');
const emptyEl = document.getElementById('empty-state');
const inputEl = document.getElementById('task-input');
const remainEl = document.getElementById('remain-count');
const hintEl = document.getElementById('save-hint');
const closeBtn = document.getElementById('close-btn');
const themeBtn = document.getElementById('theme-toggle');
const themeIcon = document.getElementById('theme-icon');

/* ---------------- 本地视图状态 ---------------- */
// 真源在 Rust 端；这里只做渲染缓存，任何变更后从后端回读，避免前后端分叉。

let tasks = [];

// 拖拽排序状态
let dragId = null;
let dragEl = null;
let dragStartY = 0;
let dragging = false;

/* ---------------- 渲染 ---------------- */

function render(enteredId = null) {
  listEl.replaceChildren();

  for (const task of tasks) {
    const li = document.createElement('li');
    li.className = 'task' + (task.done ? ' done' : '');
    li.dataset.id = task.id;
    li.draggable = true;

    const check = document.createElement('input');
    check.type = 'checkbox';
    check.className = 'task-check';
    check.checked = task.done;
    check.setAttribute('aria-label', task.done ? '标记为未完成' : '标记为已完成');
    check.addEventListener('change', () => toggleTask(task.id));

    const title = document.createElement('span');
    title.className = 'task-title';
    title.textContent = task.title;
    title.title = task.title;

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'task-del';
    del.textContent = '✕';
    del.title = '删除';
    del.setAttribute('aria-label', `删除「${task.title}」`);
    del.addEventListener('click', () => deleteTask(task.id));

    li.append(check, title, del);

    if (task.id === enteredId) li.classList.add('enter');

    listEl.append(li);
  }

  const remaining = tasks.filter((t) => !t.done).length;
  remainEl.textContent = `剩余 ${remaining} 项`;
  emptyEl.hidden = tasks.length > 0;
}

/* ---------------- 后端交互 ---------------- */

async function refresh() {
  tasks = await invoke('load_tasks');
  render();
}

async function addTask(title) {
  const trimmed = title.trim();
  if (!trimmed) return;

  const created = await invoke('add_task', { title: trimmed });
  tasks = await invoke('load_tasks');
  render(created?.id ?? null);
  flashSaved();
}

async function toggleTask(id) {
  await invoke('toggle_task', { id });
  tasks = await invoke('load_tasks');
  render();
  flashSaved();
}

async function deleteTask(id) {
  await invoke('delete_task', { id });
  tasks = await invoke('load_tasks');
  render();
  flashSaved();
}

async function reorderTask(id, newIndex) {
  tasks = await invoke('reorder_tasks', { id, newIndex });
  render();
  flashSaved();
}

/* ---------------- 小反馈 ---------------- */

let hintTimer = 0;

function flashSaved() {
  hintEl.textContent = '已保存';
  hintEl.classList.add('show');
  clearTimeout(hintTimer);
  hintTimer = setTimeout(() => hintEl.classList.remove('show'), 900);
}

function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  themeIcon.textContent = theme === 'light' ? '☀' : '☾';
  try {
    localStorage.setItem('peeklist.theme', theme);
  } catch {
    /* 无痕模式等场景下忽略 */
  }
}

/* ---------------- 事件绑定 ---------------- */

inputEl.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.isComposing) {
    event.preventDefault();
    addTask(inputEl.value);
    inputEl.value = '';
  }
});

// 右上角 ✕：关闭即退出（后端 on_window_event 已把 CloseRequested 转成 process::exit）
closeBtn.addEventListener('click', () => {
  appWindow.close();
});

themeBtn.addEventListener('click', () => {
  const next =
    document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  setTheme(next);
});

// 窗口获得焦点时把光标放回输入框，符合「随手一记」的使用习惯
window.addEventListener('focus', () => inputEl.focus());

// 键盘修饰键下的快捷退出（无边框窗口没有系统关闭按钮的兜底）
window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && (event.ctrlKey || event.metaKey)) {
    appWindow.close();
  }
});

/* ---------------- 任务拖拽排序 ---------------- */
//
// 用 pointer events 手写，而不是 HTML5 的 dragstart/dragover：
// WebView2 里原生 DnD 的 dataTransfer 行为不稳定，且会与 Tauri 的窗口拖拽区
// 抢事件。pointer 方案跨平台一致，也能顺手支持触摸。
//
// 注意 .task 上的 mousedown 会冒泡到 document，但 .task 是 BUTTON？不是 —— 它是
// <li>，不带 data-tauri-drag-region="false" 时会被当成窗口拖拽区，所以拖任务时必须
// 阻止事件继续传播，否则会变成「拖整个窗口」。

const DRAG_THRESHOLD = 4; // 像素：小于它算点击，避免误触发排序

function clearDragState() {
  if (dragEl) dragEl.classList.remove('dragging');
  listEl.querySelectorAll('.task.drop-above, .task.drop-below').forEach((el) => {
    el.classList.remove('drop-above', 'drop-below');
  });
  dragId = null;
  dragEl = null;
  dragging = false;
  dragStartY = 0;
}

listEl.addEventListener('pointerdown', (event) => {
  if (event.button !== 0) return;
  // 复选框和删除按钮保持原有交互
  if (event.target.closest('.task-check, .task-del')) return;

  const row = event.target.closest('.task');
  if (!row) return;

  dragEl = row;
  dragId = row.dataset.id;
  dragStartY = event.clientY;
  dragging = false;
  // 阻止事件冒泡：否则 Tauri 会把这个 mousedown 当成窗口拖拽
  event.stopPropagation();

  row.setPointerCapture?.(event.pointerId);
});

listEl.addEventListener('pointermove', (event) => {
  if (!dragEl) return;

  if (!dragging) {
    if (Math.abs(event.clientY - dragStartY) < DRAG_THRESHOLD) return;
    dragging = true;
    dragEl.classList.add('dragging');
  }

  event.preventDefault();
  event.stopPropagation();

  // 找出指针落在哪一行，决定插入到它之前还是之后
  const rows = [...listEl.querySelectorAll('.task')].filter((el) => el !== dragEl);
  listEl.querySelectorAll('.task').forEach((el) => {
    if (el !== dragEl) el.classList.remove('drop-above', 'drop-below');
  });

  const target = rows.find((el) => {
    const rect = el.getBoundingClientRect();
    return event.clientY >= rect.top && event.clientY <= rect.bottom;
  });

  if (target) {
    const rect = target.getBoundingClientRect();
    const after = event.clientY > rect.top + rect.height / 2;
    target.classList.add(after ? 'drop-below' : 'drop-above');
  } else if (rows.length > 0) {
    // 指针在列表空白区：拖到最末
    rows[rows.length - 1].classList.add('drop-below');
  }
});

// 关键：pointerup 必须挂在 document 上。拖拽过程中指针会移出 listEl 的矩形，
// 事件目标变成 document（或列表外的元素），挂在 listEl 上收不到 —— 这是最初
// 排序完全不生效的原因。
document.addEventListener('pointerup', async (event) => {
  if (!dragEl) return;

  const wasDragging = dragging;
  const movedId = dragId;

  // 先把落点标记读出来再清状态，否则 marker 会被 clearDragState 摘掉
  const marker = listEl.querySelector('.task.drop-above, .task.drop-below');
  const markerId = marker?.dataset.id ?? null;
  const dropBelow = marker?.classList.contains('drop-below') ?? false;

  const currentIndex = tasks.findIndex((t) => t.id === movedId);

  clearDragState();

  // 只是点击（没超过阈值），或没有可用的落点
  if (!wasDragging || !markerId || markerId === movedId) return;

  // 计算目标索引：先把被拖动项从序列里拿掉，再在剩余序列中定位落点。
  // 这样「拖到 X 上方/下方」在同侧/异侧移动时都不会差一位。
  const rest = tasks.map((t) => t.id).filter((id) => id !== movedId);
  const markerPos = rest.indexOf(markerId);
  if (markerPos === -1) return;

  const desired = dropBelow ? markerPos + 1 : markerPos;
  if (desired === currentIndex) return; // 位置没变，不落盘

  event.stopPropagation();
  await reorderTask(movedId, desired);
});

document.addEventListener('pointercancel', clearDragState);

// 拖拽中禁止选中文字
document.addEventListener('dragstart', (event) => {
  if (event.target.closest('.task')) event.preventDefault();
});

/* ---------------- 启动 ---------------- */

(async function boot() {
  setTheme(localStorage.getItem('peeklist.theme') || 'dark');
  try {
    await refresh();
  } catch (error) {
    console.error('加载任务失败', error);
    hintEl.textContent = '加载失败';
    hintEl.classList.add('show');
  }
  inputEl.focus();
})();
