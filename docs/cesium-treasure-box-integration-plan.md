# CESIUM-TREASURE-BOX（Cesium酱の百宝箱）融入 digital-twin-mvp —— 整合方案（草案）

- 日期：2026-12-15
- 状态：**待评审，未动任何产品代码**（评审确认形态与范围后再实施）
- 目标仓库：<https://github.com/jianlei-wang/CESIUM-TREASURE-BOX>（master，最后推送 2026-12-03）

## 1. 对方项目画像（基于 README 与关键工程文件的事实）

| 项 | 内容 |
| --- | --- |
| 定位 | 面向 Cesium 与 Three.js 的三维地球案例库（「Cesium酱の百宝箱」），带在线预览（GitHub Pages） |
| 规模 | **375 个案例 / 18 个分类**；20 个 Cesium + Three.js 工程仿真案例（确定性解析求解器 + 指标面板 + 参数标定）；1 套「三维场景演示漫游制作系统」（Step + Action 编排、定点飞行、航线录制、图层显隐、建设时序、字幕弹窗、1080P/2K/4K 视频导出） |
| 技术栈 | Vue 3 + TypeScript + Vite 6；Cesium **1.144**（`vite-plugin-cesium` + `window.Cesium` 全局 shim，运行时由 `App.vue` 动态注入 `cesium/Cesium.js`）；Three.js 0.185、three.quarks、Rapier 0.12；Element Plus；turf / jsts / proj4 / geotiff / shpjs / d3 / h3-js 等；echarts / xlsx / docx / html2canvas / jspdf / MediaRecorder |
| 入口与加载 | `index.html` → `./runtime-config.js`（`window.__CESIUM_STUDIO_CONFIG__`：appTitle / apiBaseUrl / cesiumIonToken / whiteModelTilesetBase）→ `/src/main.ts` → `App.vue`；案例经 `src/cases/manifest.ts` 的 `caseLoaders` 惰性加载（首页不依赖任何案例模块） |
| 构建 | `prebuild`：`sync`（扫描 `src/cases` 生成 `manifest.ts` + `public/data/cases.json`）+ 复制 Rapier 运行时；`build`：`vue-tsc -b` → `vite build`（**`--max-old-space-size=3072`**）→ `gen-runtime-config` → `check-bundle` 门禁（entry ≤ 400 KB / gzip 160 KB，单 chunk ≤ 800 KB / gzip 250 KB，禁止裸 `cesium` import）；`base` 默认 `./`（可用 `BASE_URL` 改子路径），产物可静态托管到任意子路径 |
| 浏览量后台 | `/api/views`：生产走 Cloudflare Worker + D1（`deploy/api-base-url.txt`）；本地可 `npm run server`（`server/index.mjs`，8787）+ `/admin/`；**前端 `fetchCaseViews / recordCaseView` 全部 try/catch 兜底**——接口不可用时显示 0，不抛错、不阻塞页面（`apiBaseUrl` 默认空 → 同源 `/api`，静态站 404 即降级） |
| 数据/网络依赖 | 多源底图（天地图 / 高德 / 百度 / 腾讯 / Google / Bing 等）与部分在线数据（如 3DBAG 白模，带 PDOK 降级）；**部分案例离线内网不可用** |
| 许可 | 仓库无 OSS LICENSE（GitHub API `license: null`），README 写明「**本项目仅作学习交流用途**」 |
| 体量 | GitHub API `size ≈ 141,916 KB`；**浅克隆实测 301 MB**（含 `.git`；`public/` 112 MB（geo 32 / osgb 31 / dayanta 16 / data 14 / models 11 / cesium 7.9）、`src/` 70 MB；425 个目录含公共库目录）；`node_modules` 与 `dist` 未装/未构建（估数百 MB / 数十 MB 量级，实施阶段实测） |

## 2. 与 digital-twin-mvp 现状的对比与约束

| 维度 | digital-twin-mvp 现状 | 百宝箱 | 影响 |
| --- | --- | --- | --- |
| 3D 引擎 | Viewer 为 **Babylon.js 9.39**（含 NodeMaterial / 粒子 / 后处理） | Cesium 1.144 + Three.js 0.185 | 引擎不同，不能直接共享场景/渲染代码 |
| 前端框架 | Vue 3；Studio Vite **8.4.2**，Viewer Vite 8.4.2 | Vue 3 + **Vite 6** + Element Plus | 源码级并入 Studio 需改 Vite/依赖/插件（`vite-plugin-cesium`、大量别名），有版本冲突风险 |
| 服务拓扑 | Studio 5190（dev + /api）、Viewer 5180（静态 dist）、TB 8080、MQTT 1883；`scripts/services.ps1` 管 viewer + simulator | 自带 Vite dev / `dist` 静态 / 8787 浏览量服务 | 约束：**8080/1883/5180/5190 端口不变**；百宝箱需新端口（如 5181） |
| 质量门禁 | 23 套 verify + 2 构建，共 25 项全量回归（约 12–15 分钟） | 自质量门禁（lint / 单测 / Playwright / 浸泡 / 体积） | 融入不得破坏既有 25 项回归；需新增自己的冒烟验证 |
| 宿主机 | 第 6 轮回归曾因宿主机内存耗尽失败 | `vite build` 需 3 GB heap | **构建避开回归/其它重任务时段** |
| 许可 | 自有代码 | 「仅作学习交流用途」、无 LICENSE | 内部学习/演示可用；**对外分发需评估**（替换素材或取得作者许可），并在文档保留出处声明 |

## 3. 可选整合形态对比

| 方案 | 做法 | 改动面 | 隔离度 / 包体 | 工作量 | 升级上游 | 评价 |
| --- | --- | --- | --- | --- | --- | --- |
| **A. 独立子站（推荐）** | 源码放 `cesium-treasure-box/` 子目录（独立 `package.json`/`node_modules`），`npm run build` 出 `dist`；新增 `scripts/serve-cesium.mjs` 静态服务（**5181**，SPA 回退 + 路径安全校验，仿 `serve-viewer.mjs`）；`services.ps1` 增加 `cesium` 服务；Studio 顶栏加入口 | 仅新增目录 + 3 处小改（serve 脚本、services.ps1、Studio 顶栏链接） | **高**：不进 5180/5190 主包；Cesium 大资源只在 5181 | 小–中（~0.5–1 天） | 容易：覆盖子目录即可 | **推荐**：零耦合、完整保留 375 案例、不动既有回归面 |
| B. 同源子路径 | 百宝箱 `BASE_URL=/cesium/` 构建，由 Studio 5190（或 Viewer 5180）反代/静态托管到 `/cesium/` | 需改 Studio vite 中间件 + 重新构建 | 中：同源免 CORS，可 iframe；但大产物进 Studio 发布链路 | 中 | 中 | 可作为 A 的增强（若需要同源 iframe） |
| C. 源码级并入 Studio | 把 `src/cases/**` + 相关 lib 搬进 Studio，新增「百宝箱」页签，同一 Vite 工程 | 大：加 Cesium/Three/Element Plus/大量别名与 `vite-plugin-cesium`，Studio 构建内存与包体显著上升 | 低（耦合高） | 大（数天） | 难（上游更新需手工合并） | **不建议**（MVP 阶段性价比低） |
| D. 能力级吸收 | 只挑若干案例特效或「演示漫游制作系统」的思路移植到 Viewer/Studio（Babylon 栈） | 中–大 | 低 | 中–大 | 需持续移植 | 可作后续专项，不是「融入这个项目」 |

> 结论：本阶段推荐 **方案 A**；若后续需要同源/iframe 嵌入，再在 A 之上叠加 B。

## 4. 推荐方案（A）落地设计

### 4.1 目录与依赖

- 新目录 `D:\digital-twin-mvp\cesium-treasure-box\`：保留其 `src/ public/ scripts/ server/ worker/ deploy/ index.html vite.config.ts package.json` 等；**去掉 `.git`**；不引入到根 `package.json` 的 dependencies（避免污染主工程）。
- 依赖安装与构建都在子目录内执行：`npm ci` → `npm run build`（`--max-old-space-size=3072`，**避开全量回归时段**）。
- 临时克隆目录 `logs/_incoming/cesium-treasure-box/` 在正式拷贝后删除（或迁移为子目录）。

### 4.2 服务与端口

- 新增 `scripts/serve-cesium.mjs`（仿 `scripts/serve-viewer.mjs`）：静态托管 `cesium-treasure-box/dist`，端口 **5181**（127.0.0.1），带 MIME、SPA 回退到 `index.html`、目录穿越校验。
- `scripts/services.ps1`：`start/stop/status` 增加 `cesium` 服务（`logs/cesium.pid` / `logs/cesium.out.log`）；不改变现有 viewer/simulator 逻辑。
- 根 `package.json` 增加便捷脚本（可选）：`cesium:dev`（vite 5173/5181 开发）、`cesium:build`、`cesium:serve`。
- `runtime-config.js`：`apiBaseUrl` 留空 → `/api/views` 同源 404 时优雅降级（浏览量显示 0）；**不接 Cloudflare Worker**。如需本地浏览量/后台，再可选启用其 `npm run server`（8787，仅回环）。

### 4.3 Studio 入口

- 方案 A1（默认，最简单）：Studio 顶栏加「百宝箱」链接按钮 → 新标签打开 `http://localhost:5181/`（无 iframe、无跨域问题、互不影响）。
- 方案 A2（可选增强）：Studio 加「百宝箱」页签以 `<iframe>` 嵌入 5181，并配 `sandbox` / 高度自适应；需要时再加同源反代（方案 B）。

### 4.4 体积 / 内存 / 许可

- `cesium-treasure-box/node_modules` 与 `dist` 加入 `.gitignore`（本仓库非 git，但保持导出/打包清洁）；**确保不把 `data/`、`admin-token.txt` 等运行时数据带入产物**。
- 构建内存预算 3 GB：回归期间不跑百宝箱构建；文档记录该前置条件。
- 许可提醒写入 README 模块说明：来源链接、commit、仅学习交流用途声明。

### 4.5 与现有能力轨的关系

- 独立于视觉轨队列（动画 v2 → 粒子增强 → 光照/阴影/渲染质量 → 自定义 shader → 打包），可并行推进；不读写 `data/governance|analysis|simulation`，不触碰 TB / 仿真链路。
- 未来若要把 M5 仿真 / 孪生数据联动进百宝箱案例（例如在 Cesium 案例里展示 `gov_*`），作为独立后续专项评估（涉及其 `/api` 代理与跨源）。

## 5. 分阶段实施步骤与验收

1. **阶段 0（本方案评审）**：确认形态（A/B/C/D）、入口（外链 / iframe）、是否启用本地浏览量后台、是否接受磁盘占用。产出：决议记录。
2. **阶段 1 子站接入**：落子目录 → `npm ci` → `npm run build`（避开回归）→ 写 `scripts/serve-cesium.mjs` + `services.ps1` 增 `cesium` → Studio 顶栏入口 → README「百宝箱」节。
3. **阶段 2 冒烟验证**：新增 `tools/verify/verify-cesium.mjs`（无头 Chrome）：5181 首页 200、标题 `Cesium酱の百宝箱`、分类 18 / 案例 375、打开 2–3 个代表案例（含 Cesium 注入与 Three 案例）、无未捕获 JS 异常、无同源 5xx（外网瓦片失败单独容忍/记录）；截图 `logs/verify-cesium-*.png`；既有 25 项回归保持全绿（回归脚本可后续把 `verify-cesium` 作为可选第 26 项单独运行，不强制并入）。
4. **阶段 3（可选，后续）**：本地浏览量后台（8787）/ 同源子路径（方案 B）/ 与孪生场景或仿真数据联动。

**验收标准**：5181 可访问且案例可打开（三例以上）；不修改 5180/5190/8080/1883 任何端口与既有行为；全量回归 25/25 不受影响；README 与出处/许可声明更新。

## 6. 风险与限制

- **许可**：无开源 LICENSE，仅「学习交流用途」——内部学习/演示可以直接用；对外分发要谨慎（换素材或联系作者授权）。
- **外部网络依赖**：底图与部分在线数据（3DBAG 白模 / 部分模型影像）需要外网；内网环境下部分案例为空或降级（PDOK 降级也需外网）。
- **体量**：`node_modules` 与 `dist` 较大（实测为准），D 盘需预留空间；不影响现有产物打包。
- **构建内存**：`vite build` 需 3 GB heap；宿主机内存紧张时（如第 6 轮回归曾 OOM）需避开。
- **上游演进快**：仓库更新频繁（近 30 天仍有推送）；锁定 commit 后再更新，升级时重新 `npm ci && npm run build` 并复跑冒烟。
- **引擎差异**：百宝箱案例基于 Cesium/Three，与 Viewer 的 Babylon 场景不互通；不要期望把案例直接放进现有 `.scene.json` 流水线。

## 7. 待确认决策清单

| # | 问题 | 选项 | 建议 |
| --- | --- | --- | --- |
| 1 | 融入形态 | A 独立子站 / B 同源子路径 / C 源码并入 Studio / D 能力吸收 | **A** |
| 2 | Studio 入口 | 顶栏外链新标签 / Studio 页签 iframe / 暂不接界面 | **顶栏外链**（后续可加 iframe） |
| 3 | 浏览量后台 | 不接（优雅降级，显示 0）/ 本地 Node 8787 | **不接**（内网不需要） |
| 4 | 源码获取 | `npm ci` 装子目录依赖 + 本地构建 / 只拷预构建 `dist` | **源码 + 本地构建**（可复现） |
| 5 | 排期 | 与视觉轨并行 / 排在视觉轨前 | 待定 |

---
附：本方案涉及的上游文件（已核对）：`README.md`、`package.json`、`vite.config.ts`、`index.html`、`src/main.ts`、`src/runtime-config.ts`、`src/lib/case-views.ts`、`src/cases/index.ts`、`scripts/dev.mjs`、`scripts/check-bundle.mjs`、`deploy/api-base-url.txt`、`public/runtime-config.js`。
