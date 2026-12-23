# 桌面端打包（视觉轨 ⑤ · Windows EXE · Tauri v2）

OpenDigitalTwinStudio 桌面端用 **Tauri v2** 把已有的 Web Runtime 产物（`viewer/dist`）与
`runtime-config.json`（`dt-runtime-config@1`）约定原样装进一个 Windows 原生窗口（系统 WebView2），
不新增任何业务逻辑，也不引入 IPC / 文件系统 / Shell 权限。

> 状态：**Windows x64 已完成**（免安装 exe + MSI 安装包；NSIS 脚本可选）；Android / iOS 尚未开始。macOS / Linux 未验证。

## 目录结构

```
desktop/
├── package.json                 # @tauri-apps/cli 2.13.1（精确版本）；脚本见下
├── scripts/
│   ├── prepare-frontend.mjs     # 组装 frontendDist：Web 产物 + runtime-config.json + desktop-manifest.json
│   └── gen-icon.mjs             # 纯 Node（zlib）生成 1024×1024 图标源图（深蓝渐变 + 等轴测立方体）
└── src-tauri/
    ├── Cargo.toml               # 包 odts-desktop 0.1.0；[[bin]] OpenDigitalTwinStudio；tauri 2 + tauri-build 2 + custom-protocol
    ├── build.rs                 # tauri_build::build()
    ├── src/main.rs              # 仅 tauri::Builder::default().run(generate_context!())，无自定义命令
    ├── tauri.conf.json          # productName=OpenDigitalTwinStudio，identifier=cn.opendigitaltwinstudio.desktop，targets=["msi"]
    ├── capabilities/default.json# 仅 core:default（窗口/事件），不授予 fs / shell / http
    ├── Cargo.lock               # 锁定依赖版本（应用类 crate 提交 lockfile）
    └── icons/                   # source.png + 32x32 / 64x64 / 128x128 / 128x128@2x / icon.png / icon.ico
```

派生产物（已在 `.gitignore` 中排除）：`desktop/frontend/`、`desktop/src-tauri/target/`、`desktop/src-tauri/gen/`。

## 前置条件

| 依赖 | 说明 |
| --- | --- |
| Node.js ≥ 20 | 与主仓库一致 |
| Rust stable（MSVC 工具链） | 例：`rustup-init.exe -y --profile minimal --default-toolchain stable-x86_64-pc-windows-msvc --no-modify-path`，之后把 `%USERPROFILE%\.cargo\bin` 加入当前 shell 的 `PATH` |
| MSVC 生成工具 | Visual Studio 2022（Community / Build Tools）勾选「使用 C++ 的桌面开发」 |
| WebView2 Runtime | Windows 11 内置；Windows 10 需另行安装 Evergreen Runtime |
| WiX 3.14（仅打 MSI） | 由 Tauri CLI 首次打 MSI 时自动下载缓存到 `%LOCALAPPDATA%\tauri\WixTools314` |
| NSIS 3.13（仅打 NSIS） | 可选目标；由 Tauri CLI 首次打包时自动下载缓存到 `%LOCALAPPDATA%\tauri\NSIS-3.13` |

## 构建步骤

```bash
# 1) 先构建 Web Runtime（若已有最新 viewer/dist 可跳过）
npm --prefix viewer install && npm --prefix viewer run build

# 2) 安装 Tauri CLI（下载预编译二进制，不编译 Rust CLI）
npm --prefix desktop install

# 3) 免安装 exe（分发/调试单文件）
npm --prefix desktop run build:exe     # → desktop/src-tauri/target/release/OpenDigitalTwinStudio.exe

# 4) MSI 安装包（默认目标）
npm --prefix desktop run build:msi     # → desktop/src-tauri/target/release/bundle/msi/OpenDigitalTwinStudio_0.1.0_x64_en-US.msi

# 5) NSIS 安装包（可选，免管理员 currentUser 安装）
npm --prefix desktop run build:nsis    # → desktop/src-tauri/target/release/bundle/nsis/OpenDigitalTwinStudio_0.1.0_x64-setup.exe
```

脚本含义（`desktop/package.json`）：

| 脚本 | 作用 |
| --- | --- |
| `prepare:frontend` | `node scripts/prepare-frontend.mjs`，重新组装 `desktop/frontend` |
| `build:exe` | `prepare:frontend` → `tauri build --no-bundle` |
| `build:msi` / `build` | `prepare:frontend` → `tauri build --bundles msi` |
| `build:nsis` | `prepare:frontend` → `tauri build --bundles nsis`（可选） |
| `gen:icon` | 重新生成 `src-tauri/icons/source.png`；随后可 `npx tauri icon src-tauri/icons/source.png` 派生全套图标 |

> **国内网络提示**：crates.io 或 Tauri 工具下载（GitHub Releases）慢/超时时，可设置环境变量让 bundler 走镜像模板
> （Tauri bundler 原生支持，格式见 `tauri-bundler` 的 `TAURI_BUNDLER_TOOLS_GITHUB_MIRROR_TEMPLATE`，占位符为
> `<owner>` / `<repo>` / `<version>` / `<asset>`）：
>
> ```bash
> export TAURI_BUNDLER_TOOLS_GITHUB_MIRROR_TEMPLATE="https://gh-proxy.com/https://github.com/<owner>/<repo>/releases/download/<version>/<asset>"
> ```
>
> 仅影响工具下载地址，产物的哈希校验仍由 Tauri bundler 执行。

## 前端组装约定（复用 `runtime-config` 与发布包）

`desktop/scripts/prepare-frontend.mjs` 把来源目录整体复制到 `desktop/frontend/`（即 `frontendDist`），并写入：

- `runtime-config.json`（`dt-runtime-config@1`，与 Studio 发布包同一套字段）：

  | 字段 | 桌面端取值 |
  | --- | --- |
  | `schema` | `dt-runtime-config@1` |
  | `title` | `数字水厂 · 全流程孪生监控`（默认，可用 `--title` 覆盖） |
  | `defaultScene` | `scenes/waterplant.scene.json`（默认，可用 `--scene` 覆盖；必须位于 `scenes/` 且文件存在） |
  | `demo` | `true`（离线演示遥测，不连 ThingsBoard） |
  | `tbRest` / `tbWs` / `mqttWs` / `studioBase` / `aiBase` | 空串（桌面端默认离线；需要连本地 TB 时手改 `desktop/frontend/runtime-config.json` 后重打） |
  | `releaseId` | `desktop-local`（`--from` 发布包时沿用发布包的值） |
  | `version` | 与 `desktop/package.json` 一致（`--from` 时沿用发布包版本） |
  | `target` | `desktop`（Web 发布包此处为 `web`，桌面端组装时强制改写） |

- `desktop-manifest.json`（`dt-desktop-manifest@1`）：`productName` / `version` / `target` / `defaultScene` /
  `demo` / `source` / `buildTime` / `fileCount` / `uncompressedSize`。Web 发布包里的 `manifest.json` 不会带进桌面端。

两种来源：

```bash
# 默认：从 viewer/dist 复制（全部场景 + 模型 + 纹理 + schema）
node desktop/scripts/prepare-frontend.mjs

# 或复用 Studio 导出的发布包（dist/releases/<releaseId>，含 manifest.json 与 runtime-config.json）
node desktop/scripts/prepare-frontend.mjs --from dist/releases/rel-xxxx --scene waterplant.scene.json

# 只校验现有 desktop/frontend（不重新生成）
node desktop/scripts/prepare-frontend.mjs --check
```

Runtime 侧无需任何改动：`viewer/src/runtime/config.js` 的 `loadRuntimeConfig()` 会 `fetch('runtime-config.json')`
（在 Tauri 下即内置资源），写入 `window.__DT_CONFIG_RESOLVED__`；`viewer/src/main.js` 据此选择默认场景并在
`demo === true` 时启用演示遥测。

## 窗口与安全配置

- 主窗口：`label=main`，标题 `OpenDigitalTwinStudio · 数字孪生桌面端`，默认 1440×900（最小 1024×640），居中、可缩放；`runtime-config.title` 非空时页面标题会被其覆盖。
- 产物 exe 名为 `OpenDigitalTwinStudio.exe`（`Cargo.toml` 的 `[[bin]]`），安装包/快捷方式/开始菜单均为 `OpenDigitalTwinStudio`。
- `app.security.csp: null`（与 viewer 一致，Babylon / ECharts / 内联样式需要）。
- `capabilities/default.json` 只声明 `core:default`，**没有** shell / fs / http / dialog 等插件与权限；`src/main.rs` 不注册任何 `invoke` 命令，前端也不引用 `@tauri-apps/api`。
- 安装包：`bundle.targets = ["msi"]`（WiX 3.14，机器级安装、需 UAC 提升）；`bundle.windows.nsis` 的 `currentUser` 配置保留给可选的 `build:nsis`（无需管理员）。
- 未做代码签名与自动更新（发布前需自行配置证书与 updater）。

## 验证

```bash
node tools/verify/verify-desktop.mjs                # 静态校验 + 构建产物 + WebView2 CDP 冒烟
node tools/verify/verify-desktop.mjs --static-only  # 未构建 exe 时只校验配置与 frontend 约定
```

- **静态**：`tauri.conf.json`（productName / identifier / 版本三处一致 / frontendDist / targets 含 msi / 窗口）、`Cargo.toml`
  （tauri 2、tauri-build、custom-protocol）、`capabilities/default.json` 最小权限、图标齐全且 `icon.ico` 头部合法、
  `frontend` 的 `runtime-config.json` / `desktop-manifest.json` / 目录结构。
- **产物**：`target/release/OpenDigitalTwinStudio.exe` 与 `bundle/{msi,nsis}` 安装包存在且 > 15MB（实测 exe 30.7 MB、MSI 24.4 MB）。
- **冒烟**：以 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9229` 与隔离的
  `WEBVIEW2_USER_DATA_FOLDER=logs/webview2-verify-profile` 启动 exe，用 Node 内置 WebSocket 直连 **page 级 CDP**
  （WebView2 不暴露 browser 级 `Target` 域，`puppeteer.connect` 会报 `Not allowed`），校验：
  页面来自 `http(s)://tauri.localhost`（或 `tauri://localhost`）；`document.body.dataset.sceneReady === '1'`；
  `__DT_CONFIG_RESOLVED__` 为 `dt-runtime-config@1 / demo=true / defaultScene=scenes/waterplant.scene.json`；
  标题取自 `runtime-config.title`；`__DT_RUNTIME__`（engine / scene / roots=122 / rules=16）就绪；canvas 1440×900 非零；
  UA 含 `Edg/`（WebView2）；`tank1.liquid` 液位缩放随 `WP-ClearTank.level` 演示遥测变化；`guard1` 巡逻位置在 3s 内变化
  （时间线动画运行）；无 5180 / 8080 等本地服务请求；控制台无错误；截图到 `logs/desktop-smoke.png`；
  结束后 `taskkill /T /F` 清理进程树。

当前实测 **24/24 通过**。该脚本**不进入** `tools/regression/run-regression.sh`（30 项全量回归需要 Linux CI + Docker，
且不预装 Rust 工具链），按需单独运行；Windows 开发机建议每次改动 `desktop/` 后跑一遍。

## 常见问题

- **`cargo` 找不到**：rustup 以 `--no-modify-path` 安装时不会写 PATH，请在当前 shell 执行
  `export PATH="$USERPROFILE/.cargo/bin:$PATH"`（Git Bash）或 `$env:Path = "$env:USERPROFILE\.cargo\bin;$env:Path"`（PowerShell）。
- **crates.io 下载慢 / 超时**：可为本机 cargo 配置国内镜像（`~/.cargo/config.toml` 的 `[source.crates-io] replace-with`），不影响仓库；
  Tauri bundler 工具（NSIS / WiX / nsis-tauri-utils）下载超时（`timeout: global`）用上面的 `TAURI_BUNDLER_TOOLS_GITHUB_MIRROR_TEMPLATE`。
- **NSIS 打包报 `os error 225`（文件包含病毒或潜在的垃圾软件）**：部分机器的 Windows Defender 会拦截未签名的
  `NSIS-3.13\makensis.exe`（已知误报），`build:nsis` 失败；此时请改用默认的 `build:msi`（WiX），不要为了打包关闭安全防护。
- **磁盘占用**：`target/` 在首次构建后会增长到约 1.3 GB（release 缓存），删除后需重新编译；`desktop/frontend` 约 97 MB。
- **改了 `viewer/` 或 `viewer/public/`**：先重建 `viewer/dist`，再重新 `build:exe` / `build:msi`，桌面端内嵌的是组装时的快照。
- **想换默认场景 / 标题 / 连接地址**：修改 `prepare-frontend.mjs` 的参数（`--scene` / `--title`）或直接编辑
  `desktop/frontend/runtime-config.json` 后重打；`--from` 可复用发布中心导出的整包。

## 限制与后续

- 仅产出 Windows x64（MSI + 免安装 exe；NSIS 为可选脚本）；未做 macOS / Linux 打包；Android / iOS 需另装移动 SDK 后分批推进。
- 未做签名 / 自动更新；exe 因内置 ~97 MB Web 资产（模型、场景、schema）约 30.7 MB，MSI 约 24.4 MB。
- MSI 为机器级安装（UAC 提升）；需要免管理员请用可选的 NSIS / 便携 exe。
- 桌面端默认离线演示（`demo: true`）；如需连接 ThingsBoard / MQTT / Studio，请在 `runtime-config.json` 中填写对应地址
  （注意 WebView2 内访问 `http://localhost:8080` 需目标服务可达）。
- `verify-desktop` 不随全量回归执行（需要 Rust + Windows WebView2），也未接入 GitHub Actions。
