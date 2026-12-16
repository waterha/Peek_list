// 判定 Tauri 的 drag.js 是否真的注册了 document 级监听：
// 在页面里埋一个探针，然后派发 mousedown，看探针是否被调用。
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

const EXE = process.argv[2];
const PORT = 9342;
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

  // 关键探针：捕获阶段监听，记录所有冒到 document 的 mousedown
  const probe = await evalJs(`
    (() => {
      window.__probe = [];
      document.addEventListener('mousedown', (e) => {
        window.__probe.push({ target: e.target.className || e.target.tagName, detail: e.detail });
      }, true);
      return 'installed';
    })()
  `);

  // 再检查 Tauri 的内部 invoke 被调用情况
  const call = await evalJs(`
    (() => {
      const internals = window.__TAURI_INTERNALS__;
      window.__calls = [];
      const orig = internals.invoke;
      internals.invoke = function (cmd, ...r) { window.__calls.push(cmd); return orig.call(this, cmd, ...r); };
      const card = document.getElementById('card');
      const rc = card.getBoundingClientRect();
      const el = document.elementFromPoint(rc.left + 150, rc.top + 4);
      el.dispatchEvent(new MouseEvent('mousedown', {
        bubbles: true, cancelable: true, button: 0, detail: 1,
        clientX: rc.left + 150, clientY: rc.top + 4,
      }));
      return { hit: el.className || el.tagName, probeLen: window.__probe.length, calls: window.__calls };
    })()
  `);

  // 也检查 brand（明确带 bare drag region 的元素）
  const onBrand = await evalJs(`
    (() => {
      const brand = document.querySelector('.brand');
      const rc = brand.getBoundingClientRect();
      brand.dispatchEvent(new MouseEvent('mousedown', {
        bubbles: true, cancelable: true, button: 0, detail: 1,
        clientX: rc.left + 5, clientY: rc.top + 5,
      }));
      return { calls: window.__calls, probeLen: window.__probe.length };
    })()
  `);

  console.log(JSON.stringify({ probe, call, onBrand }, null, 2));
  ws.close();
  child.kill();
}

main().catch((e) => { console.error('FAILED', e.message); child.kill(); process.exit(1); });
