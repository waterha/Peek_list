// 自动化验证：启动窗口后通过 JS 注入真实点击/输入，确认 IPC 与落盘闭环。
// 用 WebView2 的远程调试协议驱动，避免依赖人工点击。
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const EXE = process.argv[2];
const PORT = 9333;
const DATA_DIR = path.join(os.homedir(), 'AppData', 'Roaming', 'com.peeklist.app');
const DATA_FILE = path.join(DATA_DIR, 'tasks.json');

// 从干净状态开始，才能证明是应用自己写进去的
if (fs.existsSync(DATA_FILE)) fs.rmSync(DATA_FILE);

const child = spawn(EXE, [], {
  env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}` },
  stdio: 'ignore',
});

async function cdpTargets() {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json`);
      const list = await res.json();
      const page = list.find((t) => t.type === 'page');
      if (page) return page;
    } catch {
      /* 还没起来 */
    }
    await sleep(250);
  }
  throw new Error('WebView2 调试端口未就绪');
}

async function main() {
  const target = await cdpTargets();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  let id = 0;
  const pending = new Map();

  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  });

  await new Promise((r) => ws.addEventListener('open', r));

  const send = (method, params = {}) =>
    new Promise((resolve) => {
      const myId = ++id;
      pending.set(myId, resolve);
      ws.send(JSON.stringify({ id: myId, method, params }));
    });

  const evaluate = async (expr) => {
    const res = await send('Runtime.evaluate', {
      expression: expr,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.result?.exceptionDetails) {
      throw new Error(JSON.stringify(res.result.exceptionDetails));
    }
    return res.result?.result?.value;
  };

  await send('Runtime.enable');
  await sleep(1200); // 等 boot() 完成

  const results = {};

  results.globalTauri = await evaluate('typeof window.__TAURI__');
  results.invokeType = await evaluate('typeof window.__TAURI__?.core?.invoke');

  // 1. 添加任务（走真实 UI：设值 + 派发 Enter 键盘事件）
  results.added = await evaluate(`
    (async () => {
      const input = document.getElementById('task-input');
      input.value = '第一条测试任务';
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await new Promise(r => setTimeout(r, 600));
      return document.querySelectorAll('.task').length;
    })()
  `);

  // 2. 再加一条
  await evaluate(`
    (async () => {
      const input = document.getElementById('task-input');
      input.value = '第二条测试任务';
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await new Promise(r => setTimeout(r, 600));
    })()
  `);

  // 3. 勾选第一条
  results.afterToggle = await evaluate(`
    (async () => {
      const box = document.querySelector('.task .task-check');
      box.click();
      await new Promise(r => setTimeout(r, 600));
      return {
        doneCount: document.querySelectorAll('.task.done').length,
        remain: document.getElementById('remain-count').textContent,
      };
    })()
  `);

  // 4. 删除第二条
  results.afterDelete = await evaluate(`
    (async () => {
      const rows = [...document.querySelectorAll('.task')];
      const last = rows[rows.length - 1];
      last.querySelector('.task-del').click();
      await new Promise(r => setTimeout(r, 600));
      return {
        rows: document.querySelectorAll('.task').length,
        remain: document.getElementById('remain-count').textContent,
      };
    })()
  `);

  // 5. 直接从后端读，确认 IPC 返回值与 DOM 一致
  results.backendState = await evaluate('window.__TAURI__.core.invoke("load_tasks")');

  // 6. 校验磁盘文件
  results.fileExists = fs.existsSync(DATA_FILE);
  results.fileContent = results.fileExists
    ? JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'))
    : null;

  console.log(JSON.stringify(results, null, 2));

  ws.close();
  child.kill();
  process.exit(0);
}

main().catch((err) => {
  console.error('FAILED:', err.message);
  child.kill();
  process.exit(1);
});
