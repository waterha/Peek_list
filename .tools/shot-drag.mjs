// 抓一张「拖拽进行中」的截图：保持 dragging 状态不松开，截屏后再取消。
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const EXE = process.argv[2];
const OUT = process.argv[3];
const PORT = 9345;
const DATA_FILE = path.join(os.homedir(), 'AppData', 'Roaming', 'com.peeklist.app', 'tasks.json');

const now = Date.now();
fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
fs.writeFileSync(DATA_FILE, JSON.stringify([
  { id: 'a-0', title: '整理本周会议纪要', done: false, created_at: now },
  { id: 'b-0', title: '回复客户邮件', done: true, created_at: now + 1 },
  { id: 'c-0', title: '给 Peek list 加编辑功能', done: false, created_at: now + 2 },
  { id: 'd-0', title: '买牛奶', done: false, created_at: now + 3 },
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
  await sleep(1600);

  // 进入拖拽中状态，不 dispatch pointerup
  await send('Runtime.evaluate', {
    expression: `
      (() => {
        const rows = [...document.querySelectorAll('.task')];
        const rowA = rows[0];
        const rowC = rows[2];
        const a = rowA.getBoundingClientRect();
        const c = rowC.getBoundingClientRect();
        const mk = (type, y) => new PointerEvent(type, {
          bubbles: true, cancelable: true, pointerId: 1, isPrimary: true,
          button: 0, buttons: 1, clientX: a.left + 40, clientY: y,
        });
        rowA.dispatchEvent(mk('pointerdown', a.top + a.height / 2));
        rowA.dispatchEvent(mk('pointermove', a.top + a.height / 2 + 12));
        rowA.dispatchEvent(mk('pointermove', c.top + c.height * 0.8));
        return 'dragging';
      })()
    `,
    returnByValue: true,
  });

  await sleep(400);

  const rect = await send('Runtime.evaluate', {
    expression: `JSON.stringify(document.getElementById('card').getBoundingClientRect())`,
    returnByValue: true,
  });
  const r = JSON.parse(rect.result.result.value);

  const shot = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
  fs.writeFileSync(OUT, Buffer.from(shot.result.data, 'base64'));

  console.log(JSON.stringify({ saved: OUT, rect: r }, null, 2));
  ws.close();
  child.kill();
}

main().catch((e) => { console.error('FAILED', e.message); child.kill(); process.exit(1); });
