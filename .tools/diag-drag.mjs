// 诊断：确认 Tauri 的 drag-region 脚本是否已注入、属性是否被识别
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

const EXE = process.argv[2];
const PORT = 9341;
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
    if (r.result?.exceptionDetails) return { error: JSON.stringify(r.result.exceptionDetails).slice(0, 400) };
    return r.result?.result?.value;
  };

  const out = {};

  out.attrs = await evalJs(`
    (() => {
      const card = document.getElementById('card');
      return {
        cardAttr: card.getAttribute('data-tauri-drag-region'),
        cardOuter: card.outerHTML.slice(0, 160),
        htmlLen: document.documentElement.outerHTML.length,
      };
    })()
  `);

  // Tauri 注入的 drag 脚本有没有跑？它会监听 document 的 mousedown。
  // 用它是否调用 internal invoke 来判断：在卡片上真空处 mousedown。
  out.dragScriptAlive = await evalJs(`
    (() => {
      const internals = window.__TAURI_INTERNALS__;
      const calls = [];
      const orig = internals.invoke;
      internals.invoke = function (cmd, ...r) { calls.push(cmd); return orig.call(this, cmd, ...r); };
      const card = document.getElementById('card');
      const rc = card.getBoundingClientRect();
      // 选一个确定落在 .card 自身上、且不是子元素的点：卡片顶部 padding 区
      const el = document.elementFromPoint(rc.left + 150, rc.top + 4);
      el.dispatchEvent(new MouseEvent('mousedown', {
        bubbles: true, cancelable: true, button: 0, detail: 1,
        clientX: rc.left + 150, clientY: rc.top + 4,
      }));
      internals.invoke = orig;
      return { hitElement: (el.className || el.tagName), allCalls: calls };
    })()
  `);

  out.hasInternals = await evalJs('typeof window.__TAURI_INTERNALS__');
  out.invokeKeys = await evalJs('Object.keys(window.__TAURI_INTERNALS__ || {})');

  console.log(JSON.stringify(out, null, 2));
  ws.close();
  child.kill();
}

main().catch((e) => { console.error('FAILED', e.message); child.kill(); process.exit(1); });
