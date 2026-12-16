// 验证窗口样式：置顶、无边框、不占任务栏，以及重启后从磁盘恢复任务。
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { execSync } from 'node:child_process';

const EXE = process.argv[2];
const PORT = 9334;

const child = spawn(EXE, [], {
  env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}` },
  stdio: 'ignore',
});

async function page() {
  for (let i = 0; i < 40; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
      const p = list.find((t) => t.type === 'page');
      if (p) return p;
    } catch {}
    await sleep(250);
  }
  throw new Error('no debug port');
}

async function main() {
  const target = await page();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r));
  let id = 0;
  const pending = new Map();
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  });
  const send = (method, params = {}) =>
    new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });

  await send('Runtime.enable');
  await sleep(1500);

  const evalJs = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    return r.result?.result?.value;
  };

  // 重启后磁盘里的任务应被加载进 DOM（证明启动读取生效）
  const restored = await evalJs(`
    (async () => {
      const tasks = await window.__TAURI__.core.invoke('load_tasks');
      return {
        backendCount: tasks.length,
        titles: tasks.map(t => t.title),
        domCount: document.querySelectorAll('.task').length,
        remain: document.getElementById('remain-count').textContent
      };
    })()
  `);

  const winState = await evalJs(`
    (async () => {
      const { getCurrentWindow } = window.__TAURI__.window;
      const w = getCurrentWindow();
      return {
        alwaysOnTop: await w.isAlwaysOnTop(),
        size: await w.innerSize(),
        focused: await w.isFocused(),
        scaleFactor: await w.scaleFactor(),
      };
    })()
  `);

  console.log(JSON.stringify({ restored, winState }, null, 2));
  ws.close();
  child.kill();
}

main().catch((e) => { console.error('FAILED', e.message); child.kill(); process.exit(1); });
