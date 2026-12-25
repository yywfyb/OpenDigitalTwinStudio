<div align="center">

# OpenDigitalTwinStudio

**开源数字孪生低代码平台：设备数据 → 3D 场景 → 事件编排 / 治理 / 分析 / 仿真，一条链路走通。**

基于 ThingsBoard CE + Babylon.js 的自托管数字孪生平台，**无 license 激活、无运行时长限制、无 Development mode 水印**。

> 🎬 **在线演示（免安装）**：
> - **3D Runtime**：<https://yywfyb.github.io/OpenDigitalTwinStudio/> —— GitHub Pages 托管的 3D Runtime，开箱即带离线演示数据；
> - **Studio 静态演示版**：<https://yywfyb.github.io/OpenDigitalTwinStudio/studio/> —— 纯前端页面（无后端服务），自动登录演示管理员，可切换内置示例场景、编辑并保存到浏览器本地、导出/导入 JSON、Play 运行、打开 Runtime 预览。
>
> 完整的服务端能力（数据治理、分析、仿真、发布中心、AI、孪生体持久化、模型上传等）请按[快速开始](#快速开始)在本地起一套环境。

[![license](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![node](https://img.shields.io/badge/node-%E2%89%A524-green.svg)](https://nodejs.org)
[![thingsboard](https://img.shields.io/badge/thingsboard-3.9.1-orange.svg)](https://thingsboard.io)
[![babylon](https://img.shields.io/badge/babylon.js-9.39.0-purple.svg)](https://www.babylonjs.com)
[![vue](https://img.shields.io/badge/vue-3.5-42b883.svg)](https://vuejs.org)
[![e2e](https://img.shields.io/badge/E2E-28%20suites%20green.svg)](tools/verify)
[![ci](https://github.com/yywfyb/OpenDigitalTwinStudio/actions/workflows/ci.yml/badge.svg)](https://github.com/yywfyb/OpenDigitalTwinStudio/actions/workflows/ci.yml)
[![platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey.svg)](docs/development-log.md)

</div>

<p align="center">
  <a href="#这是什么">这是什么</a> ·
  <a href="#功能总览">功能总览</a> ·
  <a href="#界面预览">界面预览</a> ·
  <a href="#架构">架构</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#配置">配置</a> ·
  <a href="#验证与测试">验证与测试</a> ·
  <a href="#路线图与未完成项">路线图</a> ·
  <a href="#集成与致谢">集成与致谢</a> ·
  <a href="#贡献">贡献</a>
</p>

---

## 这是什么

**OpenDigitalTwinStudio** 是一套**可自托管、可二次开发**的数字孪生低代码平台：

- **数据侧**基于 **ThingsBoard CE 3.9.1**（Apache-2.0，无商业授权限制）+ PostgreSQL 16，支持 MQTT / Modbus / OPC UA 三种设备链路；
- **场景侧**自研 **Studio 低代码编辑器**（Vue 3 + Babylon.js）与 **Runtime 运行时**（Babylon.js 独立 SPA），一份 `scene.json` 同时驱动 3D 与 2D 大屏；
- **应用侧**内置**数据治理、告警分析、What-if 仿真推演、事件编排、孪生体语义层、权限多租户、AI 辅助、MCP Server、Web 静态发布**等能力；
- **质量侧**自建 **36 套端到端验证**（无头 Chrome + CDP），覆盖编辑、运行、治理、分析、仿真、发布全链路。

一句话：**把「设备数据」变成「可交互、可推演、可交付」的数字孪生大屏**，且不依赖任何商业平台。

## 为什么做

工业现场常见的三类卡点：

| 卡点 | 本项目的做法 |
| --- | --- |
| 数据脏、时间戳乱、单位不一，3D 场景里跳变 | **数据治理层**：规则管线（单位换算 → 时间戳对齐/去重 → 异常值 → 死区）回写 `gov_*` 测点，原始遥测不动；产出质量指标与版本快照 |
| 3D 场景只能靠写代码改，改一次全流程重来 | **低代码 Studio**：节点树 + Inspector + 材质库 + 动画时间线 + 事件编排（LogicFlow 节点画布）+ 孪生体面板 + 代码模式（Monaco），改完即时预览、保存即同一份 `scene.json` |
| 出了问题只能看曲线，无法推演「如果降载 50% 会怎样」 | **仿真层**：基于 `gov_*` 现状一阶惯性模型推演 N 步，给出基线 vs 场景曲线、终值/偏差/阈值穿越；历史数据可离线回放驱动 3D |

此外，主流数字孪生平台普遍存在**授权成本高、封闭不可二开**的问题。本项目全部基于 Apache-2.0 / MIT 等宽松许可的开源组件，**代码与场景模型完全开放**。

## 功能总览

### 核心能力

| 模块 | 状态 | 说明 |
| --- | --- | --- |
| **设备接入（M1）** | ✅ 已完成 | MQTT（模拟器/实测设备）、Modbus TCP（jsmodbus 从站模拟）、OPC UA（node-opcua 服务端模拟）；ThingsBoard IoT Gateway 3.7.2 容器化接入，双协议设备与 MQTT 设备并存于同一仪表盘 |
| **模型格式扩展（M2）** | ✅ 已完成 | glTF/GLB、OBJ、STL、FBX（Babylon 内置 loader）、CAD（STEP/IGES 离线转 GLB，OpenCASCADE WASM）、点云 PLY/PCD/LAS（自研轻量解析 + 抽样渲染）；schema 升至 v2.0 且向后兼容 v1~v1.9 |
| **数据治理（M3）** | ✅ 已完成 | 可配置规则管线、异常/缺失/死区质量统计、TB 原生 Asset + Contains 关系资产注册表、场景/规则/注册表版本快照与恢复、Studio「数据治理」页签 |
| **分析告警（M4）** | ✅ 已完成 | 阈值告警状态机（idle→pending→firing→resolved，含 `forMs` 与回差）、滑动窗口统计（均值/极值/标准差/斜率/变化率）、z-score 与突变检测、线性回归/MA 外推、告警事件 → 钩子（通知 / 回环 Webhook / VM 沙箱脚本） |
| **仿真推演（M5）** | ✅ 已完成 | What-if 推演（6 种内置模型：一阶 `thermal/speed/pressure`、二阶惯性 `secondOrder`、一阶纯滞后 `fopdt`、闭环 PID `pid`，输出基线 vs 场景曲线与阈值穿越）、离线回放（`gov_*` 历史抽稀 → 3D 节点橙色高亮 + 浮动读数，1–8 倍速）、外接 HTTP 适配契约、仿真事件钩子 |
| **孪生体运动学（P3-M1 扩展）** | ✅ 已完成 | `twin-type.kinematics` 可选运动学求解（半隐式欧拉：驱动属性 → 加速度 → 积分位姿，含阻尼 / 速度上限 / 边界 / 偏航），派生 `posX..accelZ` 11 键写入设备增强值与 `twin://` 伪实体，Runtime 同步实例 `sceneNode` 位置与绕 Y 偏航；Studio 类型面板 kinematics JSON 编辑与校验；`verify-twin-kinematics` 46 项 |
| **部署与高可用（可选叠加）** | ✅ 已完成 | 默认单机自托管不变；新增零依赖 HA 网关 `scripts/ha-gateway.mjs`（Viewer 轮询池 + 主动/被动健康检查 + 故障转移 + `/healthz`）、Nginx 参考配置 `deploy/ha/nginx.conf` 与叠加栈 `deploy/ha/docker-compose.ha.yml`（2+ Viewer 副本 + 网关 `127.0.0.1:8088`）、Viewer `/healthz` 与 Studio `/api/health` 匿名探活 + 优雅停机、[`docs/deployment-ha.md`](docs/deployment-ha.md)；**Studio 仍单写**（会话/CSRF 在进程内存、`data/` 本地盘），未做分布式会话与集群调度；`verify-ha` 27 项 |
| **权限与多租户（P5）** | ✅ 已完成 | 本地账号（scrypt）+ 会话 Cookie + RBAC（viewer/editor/admin/superadmin），场景/资源/发布包/MCP/审计按租户隔离，服务端逐请求强制校验 |
| **AI 辅助（P3-AI）** | ✅ 已完成 | 统一 AI 侧栏（场景生成/大屏布局/脚本生成/运行诊断）+ OpenAI 兼容服务端代理 + Key 掩码 + Ajv 校验 + diff 预览 + 确认应用 + 失败回滚 |
| **MCP Server** | ✅ 已完成 | stdio MCP Server，19 个工具 + 3 类资源（场景、孪生体、遥测、分析、AI、运行状态、模型）；写工具 token 门禁 + Bearer 身份 + JSONL 审计，默认只读 |
| **发布中心** | ✅ 已完成 | 场景 + 脚本 + 资源校验、白名单静态构建、实时日志、历史/下载/删除、runtime-config 注入，解压即可静态托管 |
| **组件化 Inspector / Prefab** | ✅ 已完成 | 组件列表与启用门控、多选批量、3D 子树与 2D 组件组模板、ID/引用自动改写、缩略图与模板库 API |

### 视觉与交互

| 能力 | 状态 | 说明 |
| --- | --- | --- |
| **低代码编辑体验** | ✅ 已完成 | Unity-like 工具栏、组件化 Inspector、多选与整体 gizmo、中央命令栈 Undo/Redo、基础 Play、底部 Console、3D + 2D 同屏编辑、2D 资源库（图标/图表/背景/上传） |
| **动画时间线（视觉轨 ①）** | ✅ 已完成 | 节点/材质/相机/glTF 轨道、关键帧缓动（spline 样条 + 4 种新缓动）、叠加混合与分层合成、权重/倍速、标记动作、load/click/select/script 触发 |
| **粒子增强（视觉轨 ②）** | ✅ 已完成 | 8 内置预设、颜色/寿命/尺寸/发射率/上限/方向锥/重力/混合覆盖、事件与编排驱动 burst/改色/参数映射、脚本 `ctx.effect`、低/高画质档位 |
| **光照 / 阴影 / 渲染质量（视觉轨 ③）** | ✅ 已完成 | 程序化 IBL 全景（5 预设，零外部 HDRI）、5 种阴影过滤器 + bias/normalBias/模糊/淡出/半透明、三灯 `enabled`/`specular`/点光 `range`、辉光核与采样、后处理 MSAA/FXAA/锐化/对比度、渲染质量档位（`?renderQuality=low|high`） |
| **自定义 shader（视觉轨 ④）** | ✅ 已完成 | 材质侧 `shader` 内联 GLSL 片段（`enabled` 时以 `ShaderMaterial` 覆盖 PBR/Standard/NodeMaterial，校验失败/停用自动回退）；8 个内置预设（扫描线 / 全息投影 / 能量脉冲 / 警戒条纹 / 边缘光 / 溶解 / 数据网格 / 等离子流动）；自定义 `uniform float\|vec2\|vec3\|vec4` 由源码声明自动识别；内置 `uTime` 逐帧推进与相机/基底/纹理 uniform；Studio 材质面板「自定义着色器 Shader」区（预设新建、切换预设、源码编辑与实时校验、参数调值、启停与移除）；前后端同源校验（Studio / 服务端 API / Runtime 共用 `shaderSource.js`）；示例场景 `shader-demo` |
| **桌面端打包（视觉轨 ⑤）** | 🚧 Windows 已完成 | Tauri v2 把 Web Runtime 产物 + `runtime-config.json`（`dt-runtime-config@1`）装进 Windows 原生窗口（系统 WebView2），无 IPC / fs / shell 权限；`desktop/scripts/prepare-frontend.mjs` 组装 frontendDist（默认离线演示 `waterplant` 场景，也可 `--from` 复用发布包）；产出免安装 `OpenDigitalTwinStudio.exe`（30.7 MB）与 MSI 安装包（24.4 MB，WiX；NSIS 脚本可选）；`verify-desktop` 24 项（配置/产物校验 + WebView2 CDP 冒烟）；详见 [`docs/desktop-packaging.md`](docs/desktop-packaging.md)。**Android / iOS 打包未开始**，macOS / Linux 未验证 |

### 已知边界（诚实说明）

- 平台默认面向**单机自托管**（127.0.0.1），未做集群调度与分布式状态同步；**可选 HA 叠加层**见 [`docs/deployment-ha.md`](docs/deployment-ha.md)：零依赖网关 `scripts/ha-gateway.mjs` / Nginx 参考配置 + `deploy/ha/docker-compose.ha.yml`、Viewer 无状态副本池（轮询 + 主动/被动健康检查 + 故障转移，可横向扩展）、Viewer `/healthz` 与 Studio `/api/health`、优雅停机（网关自身单进程、Studio 单写、`data/` 本地单盘，未提供分布式会话 / TB 集群）；
- 渲染侧：IBL 支持**程序化全景**与 HDRI / 等距图片文件（`.hdr` / 图片 URL）两种来源；阴影支持单平行光单张 map、**级联阴影 CSM（2–4 级）**与**点光源 cube shadow map（单点光）**（点光与 CSM 过滤退化为硬/PCF，无 PCSS）；质量档位 `low / medium / high / auto`（`auto` 按设备 CPU/内存/GPU/DPR 推断），可选写回 `scene.json` 的 `environment.renderQuality`（默认不写）；
- 自定义 shader 支持**片段 + 可选顶点阶段** GLSL（自定义 varying / 顶点位移）、`float/vecN` uniform 数组（N=1..16）与自定义 `sampler2D`，uniform 可**绑定遥测 / 孪生体属性**每帧刷新（`scale/offset/min/max/component`）；不含几何/计算着色器、多渲染目标与自定义后处理链；
- 仿真内置**轻量模型**（一阶惯性 / 二阶惯性 / 一阶纯滞后 FOPDT / 闭环 PID），用于演示与试算，**不替代专业仿真（CFD / 机电动力学）**；目标之间无耦合、无随机噪声 / 非线性 / 回差；
- 孪生体在语义 + 派生属性 + 绑定寻址之上提供**可选运动学求解**（`kinematics`：半隐式欧拉，驱动属性 → 加速度 → 位姿 / 偏航，含阻尼 / 速度上限 / 边界），**不含完整刚体动力学、碰撞接触与多体约束**；
- 分析层只读 `gov_*` 与原始遥测，**不修改治理数据**；仿真产物只写 `data/simulation/`。

## 界面预览

| | |
| --- | --- |
| ![Studio 同屏编辑](docs/images/studio-unified-editor.png) | ![Runtime 3D 场景](docs/images/runtime-unified.png) |
| Studio：3D + 2D 同屏编辑、2D 资源库拖拽 | Runtime：`scene.json` 驱动的 Babylon.js 场景 + 实时遥测标签 |
| ![光照与阴影](docs/images/runtime-lighting-shadows.png) | ![渲染质量面板](docs/images/studio-render-quality.png) |
| Runtime：IBL 环境光 + PCF 软阴影 + 三灯 | Studio：环境/相机页签的渲染质量与阴影参数 |
| ![动画时间线](docs/images/studio-animation-timeline.png) | ![数据治理](docs/images/studio-governance.png) |
| 动画时间线：轨道、缓动、合成层 | 数据治理：规则管线、质量统计、资产注册表、版本快照 |
| ![分析面板](docs/images/studio-analysis.png) | ![仿真面板](docs/images/studio-simulation.png) |
| 分析：告警状态机与趋势统计 | 仿真：What-if 推演曲线对比与离线回放 |

> 完整截图与逐条验证记录见 [`docs/development-log.md`](docs/development-log.md)。

## 架构

```
┌────────────────────────────── OpenDigitalTwinStudio ──────────────────────────────┐
│                                                                                   │
│  设备层        MQTT (jsmodbus/node-opcua 模拟器)   Modbus TCP   OPC UA            │
│      │                                                                             │
│      ▼                                                                             │
│  ThingsBoard CE 3.9.1  ──►  PostgreSQL 16（命名卷持久化）                           │
│      │  telemetry (原始) / gov_* (治理后) / 告警 / Asset 关系                       │
│      ├──────────────┬──────────────────┬────────────────────┬──────────────┐       │
│      ▼              ▼                  ▼                    ▼              ▼       │
│  Studio:5190   Runtime:5180     数据治理(M3)          分析(M4)      仿真(M5)      │
│  Vue3+Vite     Babylon SPA     规则管线/快照       告警/趋势/钩子   What-if/回放   │
│  编辑器+预览    scene.json 驱动                                                  │
│      │              │                                                             │
│      └──────┬───────┴────────────►  MCP Server（stdio, 19 工具） ──► 外部 Agent  │
│             ▼                                                                  │
│        发布中心 → Web 静态包（解压即托管）                                            │
└───────────────────────────────────────────────────────────────────────────────────┘
```

| 服务 | 端口 | 说明 |
| --- | --- | --- |
| ThingsBoard CE | 8080 / 1883 | 遥测接入、仪表盘、规则引擎、资产关系 |
| Studio（编辑器） | 5190 | 低代码编辑 + 内嵌预览 + 各功能面板 |
| Runtime | 5180 | 独立 3D/2D 运行时（可作为 iframe 嵌入大屏） |
| ThingsBoard IoT Gateway | — | 容器 `dt-tb-gateway`，Modbus / OPC UA 协议转换 |

## 快速开始

### 前置条件

| 项 | 要求 |
| --- | --- |
| 操作系统 | Windows 10/11、macOS、Linux（均已验证 Windows + Docker Desktop） |
| Docker Desktop | 建议 4.x（含 WSL2 后端）；国内网络请配置镜像源 |
| Node.js | ≥ 20（开发环境 v24） |
| 磁盘 | ≥ 10 GB（TB 镜像 + 依赖 + 运行期数据） |

### 1. 获取代码并安装依赖

```bash
git clone https://github.com/yywfyb/OpenDigitalTwinStudio.git
cd OpenDigitalTwinStudio
npm install                # 根目录（CAD 转换工具依赖）
npm --prefix studio install
npm --prefix viewer install
npm --prefix mcp install
npm --prefix simulator install
npm --prefix simulator/plc install
npm --prefix tools/verify install   # 端到端验证所需（puppeteer-core）
```

### 2. 启动 ThingsBoard

```bash
docker compose up -d                       # TB CE 3.9.1 + PostgreSQL 16
docker compose ps                          # 等待 healthy
curl http://127.0.0.1:8080/login           # 返回 200 即就绪（首次约 60–90 s）
```

### 3. 初始化（设备 / Widget / 大屏 / 治理规则）

```bash
node scripts/provision.mjs                 # TB 设备、3D Widget 类型、仪表盘、模拟器令牌
npm run governance:provision               # 数据治理规则 + 资产注册表种子
npm run analysis:provision                 # 分析规则 / 关注测点种子
npm run simulation:provision               # 仿真场景与钩子种子
```

> 初始化脚本会把 TB 访问令牌写入 `logs/.tenant-password`、设备 MQTT 令牌写入 `simulator/devices.json`、
> 网关令牌写入 `deploy/gateway/config/tb_gateway.yaml`——**这些文件已被 `.gitignore` 排除，请勿提交**。

### 4. 启动模拟器、Studio 与 Runtime

```bash
node simulator/simulate.js                 # MQTT 遥测模拟（每 2s 一组）
npm run sim:modbus                         # 可选：Modbus 从站模拟（:5020）
npm run sim:opcua                          # 可选：OPC UA 服务端模拟（:4840）
npm --prefix studio run studio             # Studio dev server → http://127.0.0.1:5190
npm --prefix viewer run build              # 构建 Runtime 静态产物
node scripts/serve-viewer.mjs              # Runtime 静态服务 → http://127.0.0.1:5180
# 或用脚本托管 viewer 与模拟器（Windows）
powershell -ExecutionPolicy Bypass -File scripts/services.ps1 start
```

> 开发态也可以用 `npm --prefix viewer run dev` 起 Vite 开发服务器（端口 **5173**）；默认对外的 Runtime 端口是 **5180**（由 `scripts/serve-viewer.mjs` 托管 `viewer/dist`，与发布产物一致）。

### 5. 登录并体验

| 入口 | 地址 | 账号 |
| --- | --- | --- |
| **在线演示 · Runtime** | https://yywfyb.github.io/OpenDigitalTwinStudio/ | 免安装，3D Runtime（内置离线演示数据，打开即有动画） |
| **在线演示 · Studio 静态演示版** | https://yywfyb.github.io/OpenDigitalTwinStudio/studio/ | 免安装、免登录（演示管理员），纯前端编辑，场景保存在浏览器本地（localStorage） |
| Studio | http://127.0.0.1:5190 | 首次启动自动生成，初始密码见 `logs/.auth-initial-passwords.json`（登录后请改密并删除该文件） |
| Runtime | http://127.0.0.1:5180/?demo=1 | 无需登录 |
| ThingsBoard | http://127.0.0.1:8080 | `tenant@thingsboard.org` / 见 `logs/.tenant-password` |

> **在线演示 vs 本地部署**：GitHub Pages 只托管静态文件，没有任何后端进程：
>
> | 能力 | 在线演示（Pages） | 本地完整部署 |
> | --- | --- | --- |
> | 3D Runtime 展示全部公开示例场景 | ✅ | ✅ |
> | Studio 静态演示版：3D/2D 编辑、Inspector、校验、保存（localStorage）、另存为、导入/导出 JSON、Play 模式、打开 Runtime 预览 | ✅ | ✅ |
> | 内置 10 个示例场景 / 45 个公开模型 / 5 张公共纹理 | ✅（写死在演示构建里） | ✅（完整库含上传） |
> | 场景保存到服务端 `viewer/public` + 发布中心 dist 导出 | ❌ 返回明确提示 | ✅ |
> | 数据治理、分析告警、仿真推演、AI 助手、孪生体持久化、模型/纹理上传、多租户与账号管理 | ❌ 返回明确提示（不报错、不堆异常） | ✅ |
> | ThingsBoard 实时数据、MCP Server、网关接入 | ❌ | ✅ |
>
> Studio 静态演示版的场景保存在**当前浏览器**的 `localStorage`（键 `odts-demo:scene:<文件名>`），换浏览器/清缓存即消失；可在编辑器里「导出 JSON」备份，或「导入」恢复。
> 需要完整能力请按下面的[快速开始](#快速开始)在本地起一套完整环境。
>
> 在线演示打不开或长时间空白？按顺序排查：① **硬刷新**（Ctrl+F5）清掉旧缓存；② 确认浏览器**启用了硬件加速**（WebGL 必需，页面会给出提示）；
> ③ 首次访问需下载引擎与模型（约 25 MB），弱网下可能十几秒，页面顶部有「正在加载 3D 场景…」提示；
> ④ `github.io` 在部分网络环境不稳定，可换网络或用代理；⑤ 仍然失败就按[快速开始](#快速开始)在本地跑一份。

> **默认口令**：初始化脚本会把 ThingsBoard 租户管理员密码统一改为 `DigitalTwin2026`（可用环境变量 `TB_ADMIN_PASSWORD` 覆盖），
> 并写入 `logs/.tenant-password`。这是**仅本机自用**的默认值，部署到任何可被他人访问的环境前请务必修改：
> `node studio/server/auth-cli.mjs reset --email admin@local --password "<新密码>"`（Studio 账号）
> 或在 ThingsBoard 界面修改（TB 账号）。

示例场景可直接打开：

- `http://127.0.0.1:5180/?demo=1&scene=/scenes/factory.scene.json`（工厂产线）
- `http://127.0.0.1:5180/?demo=1&scene=/scenes/waterplant.scene.json`（数字水厂）
- `http://127.0.0.1:5180/?demo=1&scene=/scenes/render-demo.scene.json`（光照 / 阴影 / 渲染质量）
- `http://127.0.0.1:5180/?demo=1&scene=/scenes/animation-v2-demo.scene.json`（动画 v2）
- `http://127.0.0.1:5180/?demo=1&scene=/scenes/effects-demo.scene.json`（粒子增强）
- `http://127.0.0.1:5180/?demo=1&scene=/scenes/shader-demo.scene.json`（自定义着色器：8 预设 + 停用对照）
- `http://127.0.0.1:5180/?demo=1&scene=/scenes/gateway-lab.scene.json`（Modbus / OPC UA 接入实验室）
- `http://127.0.0.1:5180/?demo=1&scene=/scenes/plant-factory-demo.scene.json`（多层厂房分层展示 · 脱敏示例资产）

### 6. 接入真实设备

把 MQTT 设备令牌写入 `simulator/devices.json`（结构参考 `simulator/devices.example.json`），
或在 TB 中创建设备并在网关配置里填入。网关容器启动：

```bash
npm run gateway:provision                  # 生成网关配置（含令牌）
npm run gateway:up                         # 构建并启动 dt-tb-gateway 容器
```

## 配置

所有含密钥的配置都在 `.gitignore` 中，仓库只保留 `.example` 模板：

| 文件 | 用途 | 是否含密钥 |
| --- | --- | --- |
| `.env` | `TB_VERSION` 等环境变量 | 否（但建议不入库） |
| `data/ai/config.json` | AI 服务地址 / API Key（参考 `data/ai/config.example.json`） | **是** |
| `mcp/config.json` | MCP Server 地址与服务令牌（参考 `mcp/config.example.json`） | **是** |
| `simulator/devices.json` | 设备 MQTT 令牌（参考 `simulator/devices.example.json`） | **是** |
| `deploy/gateway/config/tb_gateway.yaml` | ThingsBoard Gateway 主配置与访问令牌（参考 `tb_gateway.example.yaml`） | **是** |
| `logs/.auth-initial-passwords.json`、`logs/.*-password` | 初始账号密码 | **是** |
| `data/auth/db.json`、`data/auth/mcp-service.key` | 本地用户库（scrypt 哈希）与 MCP 服务密钥 | **是** |

## 目录结构

```
OpenDigitalTwinStudio/
├── studio/            # 低代码编辑器（Vue 3 + Vite + Babylon.js，5190）
│   ├── src/components # 各功能面板（环境/材质/特效/动画/事件/编排/孪生体/治理/分析/仿真/发布…）
│   ├── src/editor     # 编辑器内核：场景树、Inspector、Undo/Redo、Monaco 代码模式
│   └── server/        # Studio 后端：鉴权、场景/资产/发布、治理、分析、仿真、AI 代理
├── viewer/            # 运行时（Babylon.js SPA，5180）
│   ├── src/runtime    # 场景构建、遥测绑定、动画、粒子、光照阴影、后处理、孪生体
│   └── public/        # 场景、schema、示例模型、孪生体 bundle
├── desktop/           # 桌面端（Tauri v2：Windows exe / MSI 安装包，复用 viewer/dist + runtime-config）
├── mcp/               # MCP Server（stdio）：19 工具 + 3 资源
├── tools/             # worker、CAD 转换、样例生成、36 套 E2E 验证脚本
├── scripts/           # 初始化（provision）、服务托管、环境探测
├── simulator/         # MQTT 设备模拟器 + Modbus/OPC UA PLC 模拟器
├── deploy/gateway/    # ThingsBoard IoT Gateway 镜像与配置
├── docs/              # 开发日志、字段清单、集成方案、界面截图
└── samples/           # 模型格式样例与来源许可说明
```

## 验证与测试

仓库自带 **36 套端到端验证**（无头 Chrome + CDP，真实起服务、真实点页面）：

```bash
bash tools/regression/run-regression.sh      # 全量 36 套（Windows 用 Git Bash）
node tools/verify/verify-render.mjs         # 单套件，例如光照/阴影/渲染质量
```

| 套件 | 覆盖 |
| --- | --- |
| `verify-runtime` / `verify-studio*` | 场景构建、3D/2D 同屏、Inspector、Prefab、材质、事件脚本 |
| `verify-animation` / `verify-effects` / `verify-render` / `verify-render-ext` | 视觉轨 ①②③（动画、粒子、光照阴影与质量档位；扩展：HDRI 文件 IBL / 级联与点光阴影 / medium·auto 档位与场景持久化） |
| `verify-shader` | 视觉轨 ④ 自定义片段着色器：Studio 面板（预设新建/切换、源码校验、参数调值、启停/移除）、代码模式与服务端 API 正负例、Runtime `ShaderMaterial` 就绪/预设 uniform/`uTime` 递增/停用回退 PBR、零 console 错误（49 项） |
| `verify-shader-ext` | 视觉轨 ④ 着色器扩展：自定义顶点阶段（自定义 varying / 顶点位移 / 内置 attribute·uniform 防重声明）、uniform 数组（`float[3]` 扁平值）、自定义 `sampler2D` 纹理、遥测/孪生体属性绑定（`<实体>.<属性>` 与 `twin://实例/属性`，scale/offset/min/max/component，每帧刷新）、Studio 顶点编辑/数组/sampler URL/绑定回显、服务端校验正负例、零 console 错误（29 项） |
| `verify-simulation-models` | 仿真模型扩展：内置 6 模型（一阶 thermal/speed/pressure + 二阶惯性 `secondOrder` + 一阶纯滞后 `fopdt` + 闭环 PID `pid`）配置校验（`zeta/delayMs/kp/ki/kd` 边界与未知参数/非法模型拒绝）、二阶欠阻尼超调·过阻尼无超调·输出夹紧、FOPDT `delayMs` 内保持·`delayMs=0` 等价一阶、PID 设定值跟踪无静差·仅比例有静差·驱动为 0 衰减、`simulateModel` 分派与既有模型逐点等价、`compareTrajectory` 新模型轨迹越限（16 项，纯 Node 无需 TB/浏览器） |
| `verify-fx-gizmo` | Studio 特效视口拖拽定位：面板「定位/拖动」选中态与提示、3D 节点/2D 组件互斥、旋转/缩放工具钳制为移动、挂节点（offset 相对锚点）与无节点（世界坐标）特效拖拽（实时预览不写脏 → 松手写回 + 历史标签 + 校验）、Undo/Redo、面板改 offset/挂载节点标记跟随、POINTERPICK 守卫、Esc 取消、删除与撤销、保存到服务端 + 回读 + 重载持久化（46 项） |
| `verify-dock` | Studio Unity 风格停靠布局：左/右分隔条与 Console 高度拖拽（上下限/双击复位/引擎 resize）、页签拖出浮动窗（移动/缩放/⇥ 停靠回右侧）、拖到底栏与左栏停靠及页签互切、右栏页签重排、localStorage 持久化与刷新保留、工具条重置布局（42 项） |
| `verify-orch-flow` | P3-M2 LogicFlow 可视化编排画布：节点/连线/分支标签渲染与自动分层布局、点击节点选中编排联动、拖拽节点写入 `orchestrations[].layout` + Undo/Redo、自动重排清 layout（可撤销）、缩放/适应/全屏放大、3 个模板新建（变量自动补建与去重）、保存回读与服务端校验（27 项） |
| `verify-governance` / `verify-analysis` / `verify-simulation` | 数据治理、告警分析、仿真推演（一阶 + 二阶/纯滞后/PID 模型）与回放 |
| `verify-twin-kinematics` | 孪生体运动学求解：`kinematics` 校验（未知驱动属性 / 零方向 / 负阻尼 / bounds 反向 / 非法 initial）、半隐式欧拉积分（加速度驱动 + 阻尼 + 速度上限 + 边界夹紧 + 偏航 wrap + 默认参数）、`initial.position` 与 `adoptNodePositions`、`enabled:false` 与 `activeIds` 门控、Studio TwinPanel kinematics JSON 编辑（回显 / 非法 JSON 与语义错误阻断 / 保存回环 / 清除 / 还原）、API 正负例、Runtime `twin-demo` 派生 `posX..accelZ` 进孪生体数值并同步 `pump01` 位姿与 rotation.y、`factory` 回归（未激活实例不求解、节点位置不变）、零 console 错误（46 项） |
| `verify-ha` | 部署/高可用：网关 `--check` 配置校验与非法上游拒绝（退出码 2）、`deploy/ha/nginx.conf` 上游池 / 被动健康检查 / 单写上游 / 故障转移 / `/healthz` / TLS 示例、`docker-compose.ha.yml` 服务与 healthcheck 且仅暴露 8088 不占既有端口（`docker compose config -q`）、Viewer/Studio 健康端点与优雅停机、`docs/deployment-ha.md` 覆盖配置与限制；真实子进程：2 个 Viewer 副本轮询命中、杀掉副本后请求全部 200 且故障转移、健康状态更新、`/api/*` 透传 body 与 `X-Forwarded-*`、Studio 宕机 502 + 网关 degraded、Viewer 全宕 503/down 且 `/` 返回 502；真实 Studio 5190 `/api/health`（未运行则 SKIP）（27 项） |
| `verify-mcp` / `verify-ai` | MCP 工具与权限门禁、AI 代理与 diff 应用 |
| `verify-gateway` / `verify-model-formats` / `verify-release` | 协议接入、模型格式、发布导出 |
| `verify-pages-studio-demo`（独立，不在回归脚本内） | **GitHub Pages 静态演示版 Studio**：模拟 Pages 子路径并起纯静态服务器（无任何 `/api` 后端），校验自动登录、精选场景、相对资源加载、localStorage 保存/另存/刷新保留、Play、Runtime 预览、未支持能力的明确提示，全程零真实 `/api` 请求零 console 错误 |
| `verify-desktop`（独立，不在回归脚本内） | **视觉轨 ⑤ 桌面端（Tauri v2）**：`tauri.conf.json` / `Cargo.toml` / 最小权限 capabilities / 图标 / `frontend` 的 `runtime-config.json`（`dt-runtime-config@1`、`target=desktop`）与 `desktop-manifest.json` 校验；exe 与 MSI/NSIS 安装包存在性；真实启动 exe，经 WebView2 page 级 CDP 校验内置协议来源（`tauri.localhost`）、`sceneReady`、`__DT_CONFIG_RESOLVED__` / `__DT_RUNTIME__`（122 节点 / 16 规则）、canvas 1440×900 渲染、`tank1.liquid` 液位绑定随演示遥测变化、`guard1` 巡逻动画推进、无本地 5180/8080 请求、零控制台错误，并截图 `logs/desktop-smoke.png`（24 项） |

当前状态：**36/36 PASS**（详见 [`docs/development-log.md`](docs/development-log.md) 的验证章节）；
静态演示版验证 `node tools/verify/verify-pages-studio-demo.mjs` **24/24 PASS**（无需 Docker 与任何服务，自带构建）；
桌面端验证 `node tools/verify/verify-desktop.mjs` **24/24 PASS**（需先 `npm --prefix desktop run build:msi`，Rust + Windows WebView2，详见 [`docs/desktop-packaging.md`](docs/desktop-packaging.md)）。

**CI 流水线**（[`.github/workflows/`](.github/workflows)）：

| 工作流 | 触发 | 内容 |
| --- | --- | --- |
| `ci.yml` | 每次 push / PR | 场景 schema 校验 → Runtime 与 Studio 构建（含 Studio 静态演示版构建）→ 公开资产脱敏自检 → compose 配置校验 |
| `e2e.yml` | 手动 / 每周定时 | 起 ThingsBoard + 模拟器 + Studio + Runtime → **全量 36 套 E2E** → 上传回归日志 artifact |
| `pages.yml` | `viewer/**` / `studio/**` 变更 / 手动 | 构建 Runtime 静态站点 + Studio 静态演示版（`npm --prefix studio run build:demo`）→ 剔除内部资产 → 合并到 `dist/studio/` → 部署到 GitHub Pages（在线演示） |

> 验证脚本已跨平台化：仓库根目录由脚本自身位置推导，Chrome 路径可用 `CHROME_PATH` 覆盖，因此同一套脚本在 Windows 与 Linux CI 上都能跑。
>
> 本地构建静态演示版：`npm --prefix studio run build:demo`（产物在 `studio/dist-demo/`，部署时放到站点根目录的 `/studio/` 下，`base: './'` 适配子路径）；静态演示版开关为编译期常量 `__DT_DEMO__`（`studio/vite.demo.config.js`），普通 `npm --prefix studio run build` 与 dev 模式行为完全不变。

## 路线图与未完成项

| 阶段 | 内容 | 状态 |
| --- | --- | --- |
| 能力轨 | 接入 → 模型格式 → 数据治理 → 分析 → 仿真 | ✅ 已闭环 |
| 视觉轨 ① | 动画 v2 | ✅ 已完成 |
| 视觉轨 ② | 粒子增强 | ✅ 已完成 |
| 视觉轨 ③ | 光照 / 阴影 / 渲染质量 | ✅ 已完成 |
| 视觉轨 ④ | 自定义 shader（顶点 + 片段 / 数组 / sampler / 数据绑定） | ✅ 已完成：材质 `shader` 内联 GLSL、8 预设、自定义 uniform 自动识别、自定义顶点阶段、`float/vecN` 数组与 `sampler2D`、遥测/孪生体属性绑定每帧刷新、Studio 材质面板着色器区（顶点编辑 / 数组 / sampler / 绑定）、示例场景 `shader-demo` / `shader-ext-demo`、`verify-shader` 49 项 + `verify-shader-ext` 29 项 |
| **视觉轨 ⑤** | **打包：Windows EXE（Tauri）→ Android → iOS** | 🚧 **Windows 已完成**：`desktop/`（Tauri v2 + WebView2）复用 `viewer/dist` 与 `runtime-config.json` 约定，产出免安装 exe 与 MSI 安装包（NSIS 可选）；`verify-desktop` 24/24 独立验证（配置/产物 + CDP 冒烟）；详见 [`docs/desktop-packaging.md`](docs/desktop-packaging.md)。**Android / iOS 未开始** |
| **生态整合** | **CESIUM-TREASURE-BOX（Cesium酱の百宝箱）融入** | 📄 **方案已出、待决策**：[`docs/cesium-treasure-box-integration-plan.md`](docs/cesium-treasure-box-integration-plan.md) |
| P3-M2 | LogicFlow 可视化逻辑编排 | ✅ 已完成：事件编排页签顶部 LogicFlow 节点画布（触发 → 动作，if then/else、sequence 子序列），点击节点选中编排联动、拖拽节点坐标持久化 `orchestrations[].layout`（可撤销）、自动重排/缩放/适应/全屏放大、3 个编排模板、`verify-orch-flow` 27 项 |
| 长期 | 孪生体属性回写 TB、告警中心联动、SeaweedFS 资源库、Keycloak SSO、FMPy 仿真接入 | 🚧 未开始 |

**想参与实现？** 上面表格里任意一行都可以开 Issue 认领，建议先从「视觉轨 ⑤ 的 Android / iOS 打包」或「生态整合（CESIUM-TREASURE-BOX 方案落地）」入手（方案边界清晰、与既有产物衔接紧密）。

## 集成与致谢

本项目**站在巨人的肩膀上**，以下开源项目被直接或间接使用：

| 项目 | 用途 | 许可 |
| --- | --- | --- |
| [ThingsBoard](https://thingsboard.io/) CE 3.9.1 | IoT 平台底座：遥测、规则引擎、仪表盘、资产关系、多租户 | Apache-2.0 |
| [ThingsBoard IoT Gateway](https://thingsboard.io/docs/iot-gateway/) 3.7.2 | Modbus / OPC UA 协议转换（容器 `dt-tb-gateway`） | Apache-2.0 |
| [Babylon.js](https://www.babylonjs.com/) 9.39.0 | 3D 引擎：PBR、ShadowGenerator、GlowLayer、DefaultRenderingPipeline、NodeMaterial、glTF/OBJ/STL/FBX loader | Apache-2.0 |
| [Vue](https://vuejs.org/) 3.5 | Studio 前端框架 | MIT |
| [Vite](https://vite.dev/) | Studio / Runtime 构建与开发服务器 | MIT |
| [Monaco Editor](https://microsoft.github.io/monaco-editor/) | 场景 JSON / 脚本 / 规则代码模式 | MIT |
| [Apache ECharts](https://echarts.apache.org/) 5.6 | 2D 大屏图表组件 | Apache-2.0 |
| [Ajv](https://ajv.js.org/) 8 | JSON Schema 场景校验（客户端 + 服务端同源） | MIT |
| [Model Context Protocol SDK](https://github.com/modelcontextprotocol/typescript-sdk) | MCP Server 实现 | MIT |
| [mqtt.js](https://github.com/mqttjs/MQTT.js) 5 | 设备遥测模拟与接入 | MIT |
| [jsmodbus](https://github.com/ctmodbus/jsmodbus) | Modbus TCP 从站模拟 | MIT |
| [node-opcua](https://github.com/node-opcua/node-opcua) | OPC UA 服务端模拟 | MIT |
| [occt-import-js](https://github.com/kovacsv/occt-import-js) | OpenCASCADE WASM，CAD（STEP/IGES）离线转 GLB（仅 CLI 使用，不进运行时 bundle） | LGPL-2.1 |
| [Moveable](https://github.com/daybrush/moveable) / [Selecto](https://github.com/daybrush/selecto) | 2D 自由画布交互 | MIT / Apache-2.0 |
| [LogicFlow](https://site.logicflow.cn/) 2.2.5 | Studio 事件编排可视化画布（`@logicflow/core`，纯前端依赖） | Apache-2.0 |

模型格式样例（CAD 原始文件）来自 `occt-import-js` 自带的公开测试模型，出处记录在
[`samples/m2/SOURCES.md`](samples/m2/SOURCES.md)；其余示例模型均为本项目**程序化生成**，无第三方版权。

> 本项目源码采用 Apache-2.0；引入的第三方组件保留各自许可，`occt-import-js`（LGPL-2.1）仅以独立进程调用方式使用。

## 安全与隐私

- 所有服务**仅监听本机**（127.0.0.1 / localhost），未对局域网开放；请勿在公网暴露 8080 / 1883；
- 仓库**不含任何真实凭据**：密码、令牌、API Key 全部落在被忽略的运行期目录（见「配置」章节）；
- `data/auth/`（用户库与 MCP 服务密钥）、`logs/`（密码文件、浏览器 profile）、`data/ai/config.json`（AI Key）请勿提交或外发；
- 仿真与治理只写本地 `data/`，分析层只读 `gov_*` 与原始遥测，不修改治理数据；
- AI 请求只发往你配置的模型服务商，调用前请确认数据合规与费用。

## 文档

| 文档 | 内容 |
| --- | --- |
| [`CHANGELOG.md`](CHANGELOG.md) | 版本更新日志（v0.1.0 起） |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | 贡献指南：环境、验证要求、提交前自检清单 |
| [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md) | 行为准则 |
| [`docs/development-log.md`](docs/development-log.md) | 完整开发日志：每个里程碑的实现细节、字段表、验证记录、故障排查 |
| [`docs/editor-fields.md`](docs/editor-fields.md) | 编辑器面板字段清单（逐控件、逐字段） |
| [`docs/assets-license.md`](docs/assets-license.md) | 示例资产来源、脱敏方式与许可 |
| [`docs/releases/v0.1.0.md`](docs/releases/v0.1.0.md) | v0.1.0 发布说明 |
| [`docs/cesium-treasure-box-integration-plan.md`](docs/cesium-treasure-box-integration-plan.md) | CESIUM-TREASURE-BOX 融入方案（待决策） |
| [`docs/environment-check.md`](docs/environment-check.md) | 环境检查记录与镜像源说明 |
| [`README-mcp.md`](README-mcp.md) | MCP Server 工具、资源、鉴权与审计说明 |

## 贡献

完整指南见 [`CONTRIBUTING.md`](CONTRIBUTING.md)，要点：

1. Fork 本仓库并从 `main` 切分支；
2. 改动前先看 [`docs/development-log.md`](docs/development-log.md) 对应章节，避免重复造轮子；
3. **涉及产品的改动必须配套验证脚本**（`tools/verify/verify-*.mjs`），并保证全量回归 36 项全绿；
4. 提交信息用中文描述「做了什么 / 为什么」，一次提交聚焦一件事；
5. 认领路线图中的条目请先开 Issue 讨论方案；
6. 参与即表示同意 [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md)。

**CI**：`ci.yml` 每次 push/PR 跑「场景 schema 校验 + Runtime/Studio 构建 + 公开资产脱敏自检」；
`e2e.yml` 手动或每周定时跑**全量 36 套端到端回归**（需要 Docker + Chrome，日志作为 artifact 上传）。

## 许可证

本项目源码以 **Apache License 2.0** 发布，详见 [`LICENSE`](LICENSE)；
示例资产的来源与许可见 [`docs/assets-license.md`](docs/assets-license.md)。
ThingsBoard CE、Babylon.js 等第三方组件遵循各自许可协议。

## 致谢

感谢 [ThingsBoard](https://thingsboard.io/) 社区与 [Babylon.js](https://www.babylonjs.com/) 团队提供了如此优秀的基础设施，
使一套零 license 成本、可二开的数字孪生平台成为可能。

<div align="center">
  <sub>Made with ❤ by the OpenDigitalTwinStudio contributors</sub>
</div>
