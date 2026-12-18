# 更新日志（Changelog）

本项目遵循 [语义化版本](https://semver.org/lang/zh-CN/)。所有重要变更记录在此。

## [Unreleased]

- **GitHub Pages 在线演示**：新增 `pages.yml` 工作流，把 Runtime 静态站点发布到 <https://yywfyb.github.io/OpenDigitalTwinStudio/>（离线演示数据，打开即有动画）；
- **Runtime 首屏加载优化**：`vite` 构建合并 vendor chunk（JS 产物 1454 → 664，首屏请求 789 → 26）；新增加载遮罩与 WebGL 不可用 / 加载失败的明确提示；
- **测试稳健性**：`verify-simulation` 推演对比断言改为按基线/场景驱动是否相同判定（温度强降温相位驱动被钳制为 0 时两线重合属正确行为）；
- 进行中：视觉轨 ④ 自定义 shader、视觉轨 ⑤ 桌面/移动端打包、CESIUM-TREASURE-BOX 整合方案落地。

## [0.1.0] — 2026-12-17

首个公开版本。能力轨（接入 → 模型格式 → 数据治理 → 分析 → 仿真）全部闭环，视觉轨完成 ① 动画 v2、② 粒子增强、③ 光照/阴影/渲染质量。

### 平台底座

- **ThingsBoard CE 3.9.1 + PostgreSQL 16** 编排（`docker-compose.yml`），Apache-2.0，无 license 激活与运行时长限制；
- **Studio 低代码编辑器**（Vue 3 + Vite + Babylon.js 9.39.0，端口 5190）：3D + 2D 同屏编辑、组件化 Inspector、Unity-like 工具栏与快捷键、多选与整体 gizmo、中央命令栈 Undo/Redo、基础 Play、底部 Console、2D 资源库；
- **Runtime 运行时**（Babylon.js 独立 SPA，端口 5180）：`scene.json` 驱动 3D + 2D 大屏、实时遥测绑定、事件脚本沙箱、孪生体属性派生；
- **场景 schema v2.0**（向后兼容 v1~v1.9）：`viewer/public/schemas/scene.schema.json`。

### 能力轨

| 里程碑 | 内容 |
| --- | --- |
| M1 接入扩展 | MQTT / Modbus TCP / OPC UA 三协议链路；ThingsBoard IoT Gateway 3.7.2 容器化接入与双协议仪表盘 |
| M2 模型格式 | glTF/GLB、OBJ、STL、FBX；CAD（STEP/IGES）离线转 GLB；点云 PLY/PCD/LAS 轻量解析与抽样渲染 |
| M3 数据治理 | 可配置规则管线（单位换算 → 时间戳对齐/去重 → 异常值 → 死区）、质量统计、TB Asset 关系注册表、版本快照与恢复、Studio 治理页签 |
| M4 分析 | 阈值告警状态机、滑动窗口统计、z-score/突变检测、线性回归与 MA 外推、告警钩子（通知 / 回环 Webhook / 沙箱脚本） |
| M5 仿真 | What-if 推演（一阶惯性模型，基线 vs 场景曲线、阈值穿越）、离线回放驱动 3D 联动、外接 HTTP 适配契约、仿真事件钩子 |

### 视觉轨

| 阶段 | 内容 |
| --- | --- |
| ① 动画 v2 | spline 样条与 4 种新缓动、replace/additive 混合、分层合成、权重/倍速、标记动作 |
| ② 粒子增强 | 8 内置预设、颜色/寿命/尺寸/发射率/上限/方向锥/重力/混合覆盖、事件与编排驱动 burst/改色/参数映射、脚本 `ctx.effect`、质量档位 |
| ③ 光照/阴影/渲染质量 | 程序化 IBL 全景（5 预设）、5 种阴影过滤器与 bias/normalBias/模糊/淡出/半透明、三灯 `enabled`/`specular`/点光 `range`、辉光核与采样、后处理 MSAA/FXAA/锐化/对比度、`?renderQuality=low\|high` 质量档位 |

### 其它

- **权限与多租户（P5）**：本地账号（scrypt）+ 会话 Cookie + RBAC，场景/资源/发布包/MCP/审计按租户隔离；
- **AI 辅助（P3-AI）**：统一 AI 侧栏（场景/大屏/脚本/诊断）+ OpenAI 兼容代理 + Key 掩码 + diff 预览 + 确认应用；
- **MCP Server**：stdio 服务，19 工具 + 3 资源，写工具 token 门禁与 JSONL 审计；
- **发布中心**：白名单静态构建、runtime-config 注入、解压即静态托管；
- **Prefab / 组件门控**：3D 子树与 2D 组件组模板、ID/引用自动改写；
- **示例资产**：`factory` / `waterplant` / `render-demo` / `animation-v2-demo` / `effects-demo` / `gateway-lab` 等场景，以及脱敏后的多层厂房示例（`plant-factory-demo`）。

### 工程与质量

- **27 套端到端验证**（`tools/verify/verify-*.mjs`，无头 Chrome + CDP），覆盖编辑、运行、治理、分析、仿真、发布全链路；
- **GitHub Actions**：`ci.yml`（场景校验 + 构建 + 资产脱敏自检）与 `e2e.yml`（手动/每周全量 27 套回归）；
- 验证脚本已**跨平台化**（仓库根目录自动推导、Chrome 路径可用 `CHROME_PATH` 覆盖），可在 Linux CI 运行。

[Unreleased]: https://github.com/yywfyb/OpenDigitalTwinStudio/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/yywfyb/OpenDigitalTwinStudio/releases/tag/v0.1.0
