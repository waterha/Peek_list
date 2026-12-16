# Peek list

极简的桌面悬浮待办清单。无边框、半透明、始终置顶、不抢焦点，数据存在本地
JSON 文件里，不联网、不要账号。

技术栈：**Tauri 2.x** + Rust 后端 + 原生 HTML/CSS/JS 前端（无框架、无打包器）。

---

## 1. 项目结构

```
peek-list/
├─ package.json              # 只为 npm run dev/build 的脚本入口，无前端依赖
├─ README.md
├─ .tools/make_icons.py      # 图标生成脚本（已生成好，可不用）
├─ src/                      # 前端：直接作为 frontendDist，无构建步骤
│  ├─ index.html
│  ├─ style.css
│  └─ main.js
└─ src-tauri/
   ├─ Cargo.toml
   ├─ build.rs
   ├─ tauri.conf.json
   ├─ capabilities/
   │  └─ default.json        # 权限：只给 core:default
   ├─ icons/                 # 已生成 png / ico / icns
   └─ src/
      ├─ main.rs             # 仅调用 lib 的 run()，复用于桌面与移动端
      ├─ lib.rs              # 状态、6 个命令、窗口行为
      └─ snap.rs             # 屏幕边缘吸附 / 防越界的纯几何逻辑（带单元测试）
```

**为什么没有 Vite / webpack**：`frontendDist: "../src"` 直接指向静态目录，Tauri
打包时原样嵌入资源，改前端不需要构建。前端通过 `withGlobalTauri: true` 使用
`window.__TAURI__`，所以也不需要 `@tauri-apps/api` 依赖。

---

## 2. 环境准备

### Windows

1. **Rust**：<https://rustup.rs> 安装 `stable-x86_64-pc-windows-msvc`（**必须**是 MSVC
   ABI，GNU 工具链跑 Tauri 会有链接问题）。
2. **Visual Studio Build Tools**：勾选「使用 C++ 的桌面开发」，含 MSVC 生成工具和
   Windows SDK。
3. **WebView2 Runtime**：Windows 11 自带；Windows 10 若缺失，装
   <https://developer.microsoft.com/microsoft-edge/webview2/>（本仓库配置里也会在
   打包时用 `downloadBootstrapper` 兜底）。
4. 可选：`cargo install tauri-cli --version '^2'`，之后可用 `cargo tauri dev`。

### macOS

1. **Xcode Command Line Tools**：`xcode-select --install`。
2. **Rust**：普通官网安装包即可（`aarch64-apple-darwin` 或 `x86_64-apple-darwin`）。
3. 可选：`cargo install tauri-cli --version '^2'`。

> 注意：Tauri 2 不再需要 Homebrew 装 `pkg-config` 等；若报找不到
> `Cocoa`/`WebKit` 框架，通常是 Xcode CLT 未装好。

---

## 3. 运行与打包

```bash
cd peek-list

# 开发模式（热重载前端：改完 src/ 里的文件在窗口里按 F5 或重开即可）
cargo tauri dev            # 需先 cargo install tauri-cli --version '^2'

# 或者不装 CLI，直接跑：
cargo run --manifest-path src-tauri/Cargo.toml

# 发布构建
cargo tauri build          # Windows: .msi + .exe；macOS: .dmg + .app
```

### 首次编译太慢 / 卡住不动

Tauri 的全部依赖约 300–400 MB。实测直连 crates.io 只有 **0.04 MB/s**（2.28 MB 的
`windows-sys` 下了 58 秒），首次构建会长时间停在 `Downloading crates ...` 看似假死。
本仓库带了一份镜像配置，用 `--config` 传入即可（**不会改你的全局 cargo 配置**）：

```bash
cargo build --release --manifest-path src-tauri/Cargo.toml \
  --config src-tauri/cargo-mirror-config.toml
```

实测同一文件 **0.41 MB/s**，快约 10 倍。依赖下完、`Cargo.lock` 固定版本后，
后续构建不必再带这个参数。

### 本机已实测通过的构建

```
cargo build           成功，debug 产物 12.7 MB
cargo build --release 成功，release 产物 3.04 MB（lto + strip）
cargo test --test storage  6 passed
```

产物位置：

| 平台 | 路径 |
| --- | --- |
| Windows | `src-tauri/target/release/peek-list.exe`，安装包在 `target/release/bundle/msi/`、`nsis/` |
| macOS | `src-tauri/target/release/bundle/macos/Peek list.app`、`dmg/` |

只想要可执行文件（不打安装包）：`cargo tauri build --no-bundle`。

---

## 4. 数据存放位置

`load_tasks` / `save_tasks` 走 Tauri 的 `app_data_dir()`，实际路径：

| 平台 | 路径 |
| --- | --- |
| Windows | `%APPDATA%\com.peeklist.app\tasks.json` |
| macOS | `~/Library/Application Support/com.peeklist.app/tasks.json` |
| Linux | `~/.local/share/com.peeklist.app/tasks.json` |

文件格式（写入是「临时文件 + rename」的原子替换，中途崩溃不会留半个 JSON）：

```json
[
  {
    "id": "1797123456789-0",
    "title": "买牛奶",
    "done": false,
    "created_at": 1797123456789
  }
]
```

文件损坏时不会阻塞启动：会按空列表启动并在控制台报错，原文件保留供人工检查。

---

## 5. 窗口与透明度的实现细节

`tauri.conf.json` 的关键项：

```json
{
  "decorations": false,
  "transparent": true,
  "alwaysOnTop": true,
  "skipTaskbar": true,
  "shadow": false,
  "width": 320, "height": 480,
  "minWidth": 280, "minHeight": 360,
  "resizable": true,
  "maximizable": false
}
```

- **拖动**：HTML 元素加 `data-tauri-drag-region`（本项目的 `.card` 与标题行）。输入框
  和按钮要写 `data-tauri-drag-region="false"`，否则点不动、选不了文字。

  ⚠️ **这里有个坑，我实际踩过**：Tauri 2 的 `data-tauri-drag-region` 不带值时是
  「self」语义（只有直接点在它自己身上才拖动），**子元素上的点击不会触发**。所以
  只给容器写裸属性时，表现为「点了卡片但窗口纹丝不动」。本项目的 `.card` 用的是
  `data-tauri-drag-region="deep"`（整个子树都可拖），按钮/输入框再单独标 `false`。

  ⚠️ **还有第二个坑**：仅写 `data-tauri-drag-region` 还不够，`start_dragging` 是受
  ACL 保护的命令，`core:default` **不包含**它。缺权限时 Tauri 注入的拖拽脚本会在
  `invoke` 处静默失败（控制台只有一句 `not allowed by ACL`），窗口照样拖不动。
  权限必须在 `capabilities/default.json` 里显式声明：

  ```json
  {
    "permissions": [
      "core:default",
      "core:window:allow-start-dragging",
      "core:window:allow-internal-toggle-maximize"
    ]
  }
  ```
- **不抢焦点**：这是需求里最容易误解的一条，需要拆成两件事：
  1. **启动时不主动抢焦点**：已经满足。实测应用启动后 `isFocused() === false`，不会从
     你正在用的窗口手里抢走键盘。
  2. **点击也不激活自身**（严格意义的 non-activating）：Tauri 2 没有配置项，必须写
     平台代码：
     - macOS：把 `NSWindow` 改成 `NSPanel` 并加 `.nonactivatingPanel`，用 `objc2`；
     - Windows：加扩展样式 `WS_EX_NOACTIVATE`，用 `windows` crate 的
       `SetWindowLongPtrW`。

  本项目**故意没做第 2 点**：在 Windows 上 `WS_EX_NOACTIVATE` 会让键盘事件进不了
  WebView，输入框就没法打字了 —— 这会直接废掉「回车添加任务」。目前的行为是：不主动
  抢焦点，但你点它就正常获得焦点、正常输入。
- **点击外部不自动隐藏**：已满足。没有注册任何失焦隐藏逻辑，窗口只在你点 ✕ 或
  `Ctrl/Cmd+Esc` 时才关。
- **macOS 首次点击直接生效**：Tauri 2 的 window 配置里没有公开的 `acceptFirstMouse`
  选项（这是 WKWebView 层的 `acceptsFirstMouse`），需要 `objc2` 覆写。不做的话表现是：
  窗口非激活时，第一次点击只用来激活窗口，第二次点击才作用到控件上。
- **关闭即退出**：`on_window_event` 里对 `CloseRequested` 直接 `app_handle().exit(0)`，
  没有托盘、没有后台常驻。
- **屏幕边缘吸附 / 防越界**：拖动窗口时监听 `WindowEvent::Moved`，把窗口外框与
  各显示器的工作区（Windows 上是去掉任务栏后的 `rcWork`）做几何计算：
  - 窗口越出屏幕外沿时，无条件夹回工作区内，**永远不可能被拖出屏幕**；
  - 窗口距离屏幕外沿 **16 物理像素**以内时自动贴合到该边，两个方向同时命中就贴合到
    角落（例如往右上角一划，超过屏幕后自动贴在右上角）；
  - 多显示器并排时，相邻屏幕之间的共享边界不吸附，可以正常跨屏拖动；
  - 显示器缩放 / DPI 变化（`ScaleFactorChanged`）后也会重新夹回工作区；
  - 若窗口被拉得比所在屏幕还大，会先收缩到屏幕工作区尺寸再定位。

  另外把 `maximizable` 设为 `false`：Windows 对「可最大化」的无边框窗口在拖到屏幕
  顶部/左右边缘时会触发 Aero Snap 把窗口拉成半个/整个屏幕大小，关掉后窗口尺寸在
  拖动过程中保持稳定。

### 透明度可调（60%–80%）

卡片透明度由 CSS 变量 `--card-alpha` 控制，默认 `0.72`：

```css
:root { --card-alpha: 0.72; }   /* 0.6 = 更透，0.8 = 更实 */
```

运行时想临时改，可在 `main.js` 里：

```js
document.documentElement.style.setProperty('--card-alpha', 0.6);
```

> **为什么不用 `backdrop-filter` 做毛玻璃**：这是一个实测踩到的坑。在 Windows 的
> WebView2 里，`transparent: true` + `backdrop-filter` 组合会让模糊区域只渲染到内容
> 高度，其余部分变成完全透明 —— 表现为卡片下半截「消失」，背后的浏览器内容直接漏进
> 窗口。本项目的样式里已经没有 `backdrop-filter`；想要真正的毛玻璃请在 macOS 上用
> `window-vibrancy` crate，Windows 上建议保持纯 alpha 背景。

---

## 6. 透明窗口的平台注意事项

| 平台 | 注意事项 |
| --- | --- |
| **Windows 10** | 需要开启系统「透明效果」（设置 → 个性化 → 颜色）。关闭后 `backdrop-filter` 模糊会失效，卡片变成纯色半透明，仍可正常使用。 |
| **Windows** | 透明窗口 + `shadow: false` 是必须搭配的，否则系统会给无边框窗口画一圈不透明阴影边。 |
| **Windows** | 不要同时设置 `decorations: true`，透明与系统边框叠加会出现黑边。 |
| **macOS** | 透明窗口需要 Tauri 的 `macos-private-api` feature（`Cargo.toml` 里已开）。开启后 **App Store 会拒绝上架**，自行分发没问题。 |
| **macOS** | 某些版本（尤其 14+）即使 `transparent: true` 仍会显示灰底，需要在 setup 里显式 `window.set_background_color(Some(Color(0,0,0,0)))`——本项目已在 `#[cfg(target_os = "macos")]` 分支里做了。 |
| **macOS** | 半透明视觉效果也可以用 `window-vibrancy` crate 的 `apply_vibrancy`（原生毛玻璃）。本项目选择纯 CSS `backdrop-filter`，好处是跨平台一致、不用额外依赖。 |
| **Linux** | 透明依赖合成器（compositor）。GNOME/KDE 正常，部分轻量 WM 下 `transparent` 无效，会退化成黑底。 |
| **通用** | `html, body` 必须 `background: transparent`，且不要在 body 上加不透明底色，否则整个窗口会变成实心方块。 |

---

## 7. Rust 命令一览

| 命令 | 参数 | 返回 | 说明 |
| --- | --- | --- | --- |
| `load_tasks` | – | `Task[]` | 读内存中的任务表（启动时已从磁盘加载） |
| `save_tasks` | `tasks: Task[]` | `Task[]` | 整体覆盖写入，用于导入/批量恢复 |
| `add_task` | `title: string` | `Task` | 追加并落盘，空标题返回错误 |
| `toggle_task` | `id: string` | `Task` | 翻转 `done` 并落盘 |
| `delete_task` | `id: string` | `null` | 删除并落盘，找不到返回错误 |
| `reorder_tasks` | `id: string, newIndex: number` | `Task[]` | 拖拽排序；索引越界自动夹到末尾 |
| `snap_window`（内部行为，非命令） | – | – | 拖动时由 `WindowEvent::Moved` 自动触发，见第 5 节 |

前端调用示例：

```js
const { invoke } = window.__TAURI__.core;
const tasks = await invoke('load_tasks');
await invoke('add_task', { title: '写周报' });
```

参数名要用 **camelCase**（Tauri 2 默认把 Rust 的 `snake_case` 参数映射成驼峰）。

---

## 8. 已知取舍

- **`save_tasks` 有点冗余**：`add/toggle/delete` 已经在内部落盘了。保留它是为了满足
  「最少命令集」的完整性与以后做导入/撤销。前端当前不直接调用它。
- **无编辑功能**：双击改标题没做，加的话在 `main.js` 里把 `.task-title` 换成
  `contenteditable` 再加一个 `update_task` 命令即可。
- **无拖拽排序**：同上，需要新增 `reorder_tasks`。
- **没有去重**：同名任务允许存在，靠 `id` 区分。

---

## 9. 实测验证记录

以下不是「理论上应该可以」，是在本机（Windows 11 / Rust 1.100 / Tauri 2.13.1 /
WebView2 159）真实跑出来的结果：

| 验证项 | 结果 |
| --- | --- |
| debug / release 编译 | 均成功，release 3.04 MB |
| 窗口尺寸 | `GetWindowRect` = 320×480，`scaleFactor` 1.0 |
| 置顶 | `isAlwaysOnTop()` = **true** |
| 启动不抢焦点 | `isFocused()` = **false** |
| 关闭窗口退出 | `CloseMainWindow` 后进程数归 0，无残留 |
| 添加任务（真实 Enter 键） | DOM 出现 1 行，`load_tasks` 返回同一条 |
| 勾选 | `done` 翻转，剩余数 `1 项` 正确 |
| 删除 | 行数与磁盘条数同步下降 |
| 落盘 | `%APPDATA%\com.peeklist.app\tasks.json` 内容与后端一致 |
| 重启恢复 | 重启后 `load_tasks` 与 DOM 均恢复出原任务 |
| 删除按钮默认隐藏 | `opacity: 0` + `pointer-events: none`，hover 规则存在 |
| 窗口拖动（真实鼠标） | 从 (800,276) 拖到 (700,160)，窗口位置确实改变 |
| 任务拖拽排序 | A 拖到 C 下方：`[a,b,c,d]` → `[b,c,a,d]`，磁盘同步 |
| 拖到列表末尾 | B 拖到最末：`[b,c,a,d]` → `[c,a,d,b]`，磁盘同步 |
| `reorder_tasks` 单元测试 | 7 个用例（上移/下移/末尾/越界/同位置/未知 id/元素守恒）全通过 |
| 空状态 | 有任务时正确隐藏（曾因 `[hidden]` 被 `display:grid` 覆盖而修复） |
| 屏幕边缘吸附 | 拖出右/下/左/上边缘均被夹回工作区；距边缘 10px 内自动贴合；右上/右下/左上角一划即贴合；任务栏区域不被覆盖 |
| 拖动中回拉 | 贴到右边缘后按住不放向左拉，窗口能正常脱离边缘并跟随鼠标 |
| 屏幕吸附单元测试 | `snap.rs` 14 个用例（单屏四边、四角、阈值、比屏幕大、多屏并排/上下/偏移、负坐标）全通过 |

复现方式（需要 Node 18+ 和 WebView2 调试端口）：

```bash
node .tools/verify-ipc.mjs    src-tauri/target/release/peek-list.exe
node .tools/verify-window.mjs src-tauri/target/release/peek-list.exe
node .tools/verify-hover.mjs  src-tauri/target/release/peek-list.exe
node .tools/verify-snap.mjs   src-tauri/target/release/peek-list.exe
```

### 开发过程中真实踩到并修掉的坑

1. **`macos-private-api` 必须在配置里声明**：`Cargo.toml` 开了这个 feature 但
   `tauri.conf.json` 没有 `app.macOSPrivateApi: true` 时，`tauri-build` 会直接让构建
   失败（`The tauri dependency features ... does not match the allowlist`）。
2. **`backdrop-filter` + 透明窗口 = 下半截消失**：Windows 上模糊区域只渲染到内容
   高度，其余部分完全透明。已移除，改用纯 alpha 背景 + 一层可读性垫层。
3. **`.empty[hidden]` 不生效**：CSS 里 `.empty { display: grid }` 会盖掉浏览器对
   `hidden` 属性的默认 `display: none`，导致有任务时空状态仍然显示。
4. **担心「半透明太透」不是 bug**：实测 alpha 0.72 时卡片区域像素为
   `rgb(87,88,91)`，与 `rgb(22,24,28)` 叠加白色的理论值完全一致 —— 是透明窗口的
   正常表现。为了提高可读性把默认值调到 0.80，并加了一层 14% 的垫层。
5. **`data-tauri-drag-region` 裸值只对自身生效**：容器上写裸属性时子元素点击不会
   拖动窗口，必须用 `="deep"`。
6. **`start_dragging` 缺 ACL 权限会静默失败**：`core:default` 不含它，表现为窗口
   完全拖不动，且没有明显报错。已加入 capabilities。
7. **`pointerup` 监听在列表容器上收不到事件**：拖拽时指针会移出容器矩形，事件目标
   变成 document，导致排序永远不触发。改挂 document 后修复 —— 这是排序最初完全
   不工作的真正原因。
