// 验证两条「拖移」路径：
//   A. 窗口拖动：卡片任意位置的 mousedown 都应触发 Tauri 的 start_dragging
//   B. 任务拖拽排序：模拟 pointer 序列，确认顺序变化并落盘
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const EXE = process.argv[2];
const PORT = 9340;
const DATA_FILE = path.join(os.homedir(), 'AppData', 'Roaming', 'com.peeklist.app', 'tasks.json');

// 固定初始数据，便于断言顺序
const now = Date.now();
const seed = [
  { id: 'a-0', title: '任务 A', done: false, created_at: now },
  { id: 'b-0', title: '任务 B', done: false, created_at: now + 1 },
  { id: 'c-0', title: '任务 C', done: false, created_at: now + 2 },
  { id: 'd-0', title: '任务 D', done: false, created_at: now + 3 },
];
fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
fs.writeFileSync(DATA_FILE, JSON.stringify(seed, null, 2));

const child = spawn(EXE, [], {
  env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}` },
  stdio: 'ignore',
});

async function main() {
  let page;
  for (let i = 0; i < 40; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
      page = list.find((t) => t.type === 'page');
      if (page) break;
    } catch {}
    await sleep(250);
  }
  if (!page) throw new Error('no devtools');

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r));
  let id = 0;
  const pending = new Map();
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  });
  const send = (method, params = {}) =>
    new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
  await send('Runtime.enable');
  await sleep(1500);

  const evalJs = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 500));
    return r.result?.result?.value;
  };

  // ---- A. 窗口拖拽：直接调 startDragging 确认 ACL 通过 ----
  // （__TAURI_INTERNALS__.invoke 是冻结导出，无法 patch，所以改测 API 本身）
  const windowDrag = await evalJs(`
    (async () => {
      try {
        await window.__TAURI__.window.getCurrentWindow().startDragging();
        return { acl: 'allowed' };
      } catch (e) {
        return { acl: 'denied', error: String(e).slice(0, 200) };
      }
    })()
  `);

  // ---- B. 任务拖拽排序：把 A 拖到 C 下方 ----
  const dragResult = await evalJs(`
    (async () => {
      const rows = () => [...document.querySelectorAll('.task')];
      const before = rows().map(r => r.dataset.id);

      const rowA = rows().find(r => r.dataset.id === 'a-0');
      const rowC = rows().find(r => r.dataset.id === 'c-0');
      const a = rowA.getBoundingClientRect();
      const c = rowC.getBoundingClientRect();

      const mk = (type, y) => new PointerEvent(type, {
        bubbles: true, cancelable: true, pointerId: 1, isPrimary: true,
        button: 0, buttons: 1, clientX: a.left + 40, clientY: y,
      });

      rowA.dispatchEvent(mk('pointerdown', a.top + a.height / 2));
      // 跨过阈值，再移到 C 的下半区
      rowA.dispatchEvent(mk('pointermove', a.top + a.height / 2 + 10));
      rowA.dispatchEvent(mk('pointermove', c.top + c.height * 0.75));
      document.dispatchEvent(mk('pointerup', c.top + c.height * 0.75));
      await new Promise(r => setTimeout(r, 800));

      return { before, after: rows().map(r => r.dataset.id) };
    })()
  `);

  // ---- C. 落到末尾：把 A（现在应在中间）拖到列表最下方 ----
  const dragToEnd = await evalJs(`
    (async () => {
      const rows = () => [...document.querySelectorAll('.task')];
      const before = rows().map(r => r.dataset.id);
      const row = rows()[0];
      const last = rows()[rows().length - 1];
      const a = row.getBoundingClientRect();
      const l = last.getBoundingClientRect();
      const mk = (type, y) => new PointerEvent(type, {
        bubbles: true, cancelable: true, pointerId: 1, isPrimary: true,
        button: 0, buttons: 1, clientX: a.left + 40, clientY: y,
      });
      row.dispatchEvent(mk('pointerdown', a.top + a.height / 2));
      row.dispatchEvent(mk('pointermove', a.top + a.height / 2 + 10));
      row.dispatchEvent(mk('pointermove', l.bottom + 40));
      document.dispatchEvent(mk('pointerup', l.bottom + 40));
      await new Promise(r => setTimeout(r, 800));
      return { before, after: rows().map(r => r.dataset.id) };
    })()
  `);

  const backend = await evalJs('window.__TAURI__.core.invoke("load_tasks").then(t => t.map(x => x.id))');
  const disk = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')).map((t) => t.id);

  console.log(JSON.stringify({ windowDrag, dragResult, dragToEnd, backend, disk }, null, 2));

  ws.close();
  child.kill();
}

main().catch((e) => { console.error('FAILED', e.message); child.kill(); process.exit(1); });
