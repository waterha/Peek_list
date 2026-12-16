// 逐一排查窗口拖动为何不生效：
//  1. startDragging() API 是否可用且能真的移动窗口
//  2. data-tauri-drag-region 的属性识别
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

const EXE = process.argv[2];
const PORT = 9343;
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
  out.globals = await evalJs(`
    (() => ({
      hasTauri: typeof window.__TAURI__,
      winKeys: Object.keys(window.__TAURI__?.window || {}),
      hasStartDragging: typeof window.__TAURI__?.window?.getCurrentWindow().startDragging,
      hasInternals: typeof window.__TAURI_INTERNALS__,
      internalsInvoke: typeof window.__TAURI_INTERNALS__?.invoke,
    }))()
  `);

  // 直接调用 startDragging，看命令是否存在（会真的开始拖拽，需要鼠标配合，这里只验证不报错）
  out.startDraggingCall = await evalJs(`
    (async () => {
      try {
        const w = window.__TAURI__.window.getCurrentWindow();
        await w.startDragging();
        return { ok: true };
      } catch (e) {
        return { ok: false, error: String(e).slice(0, 300) };
      }
    })()
  `);

  // 检查 window 插件的命令是否在 plugin 表里
  out.pluginWindowExists = await evalJs(`
    (() => {
      const p = window.__TAURI_INTERNALS__?.plugins;
      return { keys: Object.keys(p || {}), hasWindow: !!(p && p.window) };
    })()
  `);

  console.log(JSON.stringify(out, null, 2));
  ws.close();
  child.kill();
}

main().catch((e) => { console.error('FAILED', e.message); child.kill(); process.exit(1); });
