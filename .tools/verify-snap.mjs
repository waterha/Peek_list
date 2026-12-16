// 验证屏幕边缘吸附 / 防越界（Windows）。
//
// 用 user32!SetWindowPos 移动窗口：这等价于用户拖动时系统移动窗口产生的
// WM_WINDOWPOSCHANGED -> Tauri WindowEvent::Moved 路径，走的是同一套吸附逻辑。
// 所有坐标均为物理像素；只断言最终窗口左上角位置。
//
// 用法: node .tools/verify-snap.mjs <peek-list.exe>
import { spawn, execFileSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

const EXE = process.argv[2];
if (!EXE) {
  console.error('用法: node .tools/verify-snap.mjs <peek-list.exe>');
  process.exit(2);
}

const PORT = 9350;
const child = spawn(EXE, [], {
  env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}` },
  stdio: 'ignore',
});

async function getPage() {
  for (let i = 0; i < 40; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
      const page = list.find((t) => t.type === 'page');
      if (page) return page;
    } catch {}
    await sleep(250);
  }
  throw new Error('WebView2 调试端口未就绪');
}

// 通过 PowerShell 找到本进程主窗口并操作它；返回 JSON。
function winCtl(action, x = 0, y = 0) {
  const ps = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class SnapCtl {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  public static string RectStr(IntPtr h) {
    RECT r; GetWindowRect(h, out r);
    return r.Left + "," + r.Top + "," + r.Right + "," + r.Bottom;
  }
  public static string Move(IntPtr h, int x, int y) {
    SetWindowPos(h, IntPtr.Zero, x, y, 0, 0, 0x0001 | 0x0004 | 0x0010);
    return RectStr(h);
  }
}
"@
Add-Type -AssemblyName System.Windows.Forms
[SnapCtl]::SetProcessDPIAware() | Out-Null
$wa = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
$p = Get-Process -Id ${child.pid}
$h = $p.MainWindowHandle
$out = [ordered]@{}
$out.work = @{ x = $wa.Left; y = $wa.Top; width = $wa.Width; height = $wa.Height }
$out.rect = if ('${action}' -eq 'move') { [SnapCtl]::Move($h, ${x}, ${y}) } else { [SnapCtl]::RectStr($h) }
$out | ConvertTo-Json -Compress
`;
  const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
    encoding: 'utf8',
  });
  return JSON.parse(out.trim().split(/\r?\n/).pop());
}

async function main() {
  await getPage();
  await sleep(800);

  const info = winCtl('rect');
  const wa = info.work;
  const start = info.rect.split(',').map(Number);
  const w = start[2] - start[0];
  const h = start[3] - start[1];

  const right = wa.x + wa.width - w;
  const bottom = wa.y + wa.height - h;
  const inside = { x: wa.x + 500, y: wa.y + 300 };

  const cases = [
    { name: '屏幕内部不吸附', to: inside, expect: inside },
    { name: '距右边缘 10px 吸附', to: { x: right - 10, y: wa.y + 300 }, expect: { x: right, y: wa.y + 300 } },
    { name: '拖出右边缘夹回', to: { x: right + 120, y: wa.y + 300 }, expect: { x: right, y: wa.y + 300 } },
    { name: '拖出右下角贴合', to: { x: right + 300, y: bottom + 300 }, expect: { x: right, y: bottom } },
    { name: '拖出左上角贴合', to: { x: wa.x - 120, y: wa.y - 120 }, expect: { x: wa.x, y: wa.y } },
    { name: '拖出底部不越过任务栏', to: { x: wa.x + 400, y: bottom + 400 }, expect: { x: wa.x + 400, y: bottom } },
    { name: '拖出顶部不越过屏幕上沿', to: { x: wa.x + 400, y: wa.y - 60 }, expect: { x: wa.x + 400, y: wa.y } },
  ];

  const results = [];
  for (const c of cases) {
    const r = winCtl('move', c.to.x, c.to.y);
    await sleep(200);
    const after = winCtl('rect');
    const rect = after.rect.split(',').map(Number);
    const actual = { x: rect[0], y: rect[1] };
    const pass = actual.x === c.expect.x && actual.y === c.expect.y;
    results.push({ name: c.name, to: c.to, expect: c.expect, actual, pass });
  }

  const allPass = results.every((r) => r.pass);
  console.log(JSON.stringify({ work: wa, windowSize: { width: w, height: h }, results, allPass }, null, 2));

  child.kill();
  process.exit(allPass ? 0 : 1);
}

main().catch((e) => {
  console.error('FAILED:', e.message);
  child.kill();
  process.exit(1);
});
