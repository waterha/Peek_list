// 诊断任务拖拽：逐段检查 pointer 事件是否被接收、dragging 是否置位、落点是否算出
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const EXE = process.argv[2];
const PORT = 9344;
const DATA_FILE = path.join(os.homedir(), 'AppData', 'Roaming', 'com.peeklist.app', 'tasks.json');

const now = Date.now();
fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
fs.writeFileSync(DATA_FILE, JSON.stringify([
  { id: 'a-0', title: '任务 A', done: false, created_at: now },
  { id: 'b-0', title: '任务 B', done: false, created_at: now + 1 },
  { id: 'c-0', title: '任务 C', done: false, created_at: now + 2 },
], null, 2));

const child = spawn(EXE, [], {
  env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}` },
  stdio: 'ignore',
});

async function main() {
  let page;
  for (let i = 0; i < 40; i++) {
    try {
      const l = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
      page = l.find((t) => t.type === 'page');
      if (page) break;
    } catch {}
    await sleep(250);
  }
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r));
  let id = 0;
  const pending = new Map();
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  });
  const send = (m, p = {}) => new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method: m, params: p })); });
  await send('Runtime.enable');
  await sleep(1500);

  const evalJs = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) return { error: JSON.stringify(r.result.exceptionDetails).slice(0, 300) };
    return r.result?.result?.value;
  };

  const out = {};

  out.dom = await evalJs(`
    (() => {
      const rows = [...document.querySelectorAll('.task')];
      return { count: rows.length, ids: rows.map(r => r.dataset.id), firstClass: rows[0]?.className };
    })()
  `);

  // 埋探针：记录 listEl 上的 pointerdown/move/up
  out.probe = await evalJs(`
    (() => {
      window.__ev = [];
      const list = document.getElementById('task-list');
      ['pointerdown','pointermove','pointerup','pointercancel'].forEach(t => {
        list.addEventListener(t, (e) => window.__ev.push(t + ':' + (e.target.className || e.target.tagName)), true);
      });
      document.addEventListener('pointerup', () => window.__ev.push('doc-pointerup'), true);
      return 'ok';
    })()
  `);

  out.run = await evalJs(`
    (async () => {
      const rows = [...document.querySelectorAll('.task')];
      const rowA = rows.find(r => r.dataset.id === 'a-0');
      const rowC = rows.find(r => r.dataset.id === 'c-0');
      const a = rowA.getBoundingClientRect();
      const c = rowC.getBoundingClientRect();

      const mk = (type, y) => new PointerEvent(type, {
        bubbles: true, cancelable: true, pointerId: 1, isPrimary: true,
        button: 0, buttons: 1, clientX: a.left + 40, clientY: y,
      });

      const before = rows.map(r => r.dataset.id);
      rowA.dispatchEvent(mk('pointerdown', a.top + a.height/2));
      const afterDown = document.querySelectorAll('.dragging').length;

      rowA.dispatchEvent(mk('pointermove', a.top + a.height/2 + 12));
      const afterMove = document.querySelectorAll('.dragging').length;
      const markers1 = document.querySelectorAll('.drop-above, .drop-below').length;

      rowA.dispatchEvent(mk('pointermove', c.top + c.height*0.75));
      const markers2 = document.querySelectorAll('.drop-above, .drop-below').length;

      document.dispatchEvent(mk('pointerup', c.top + c.height*0.75));
      await new Promise(r => setTimeout(r, 900));

      return {
        before,
        afterDown, afterMove, markers1, markers2,
        after: [...document.querySelectorAll('.task')].map(r => r.dataset.id),
        events: window.__ev,
      };
    })()
  `);

  out.backend = await evalJs('window.__TAURI__.core.invoke("load_tasks").then(t => t.map(x => x.id))');

  console.log(JSON.stringify(out, null, 2));
  ws.close();
  child.kill();
}

main().catch((e) => { console.error('FAILED', e.message); child.kill(); process.exit(1); });
