// 验证 hover 才显示的删除按钮，以及删除后的持久化。
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const EXE = process.argv[2];
const PORT = 9336;
const DATA_FILE = path.join(os.homedir(), 'AppData', 'Roaming', 'com.peeklist.app', 'tasks.json');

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
    return r.result?.result?.value;
  };

  const delVisibility = await evalJs(`
    (() => {
      const row = document.querySelector('.task');
      const btn = row.querySelector('.task-del');
      const before = getComputedStyle(btn).opacity;
      // 模拟鼠标移入：# 触发 :hover 不可编程，这里直接检查 CSS 规则是否存在
      const rules = [...document.styleSheets].flatMap(s => {
        try { return [...s.cssRules]; } catch { return []; }
      }).map(r => r.cssText).filter(t => t.includes('.task:hover .task-del'));
      return { idleOpacity: before, pointerEvents: getComputedStyle(btn).pointerEvents, hoverRule: rules.length > 0 };
    })()
  `);

  const before = await evalJs('document.querySelectorAll(".task").length');
  const afterDelete = await evalJs(`
    (async () => {
      const rows = [...document.querySelectorAll('.task')];
      rows[0].querySelector('.task-del').click();
      await new Promise(r => setTimeout(r, 600));
      return document.querySelectorAll('.task').length;
    })()
  `);

  const onDisk = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));

  console.log(JSON.stringify({
    delVisibility,
    rowsBefore: before,
    rowsAfterDelete: afterDelete,
    diskCount: onDisk.length,
    remainText: onDisk.filter(t => !t.done).length,
  }, null, 2));

  ws.close();
  child.kill();
}

main().catch((e) => { console.error('FAILED', e.message); child.kill(); process.exit(1); });
