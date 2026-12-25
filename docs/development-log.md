# OpenDigitalTwinStudio · 数字孪生低代码大屏平台（ThingsBoard CE 3.9.1 + Babylon.js）

> 品牌标识说明：对外可见的界面名称、页面标题、发布默认名、AI 助手自称、MCP 描述与 Widget/仪表盘名称统一为「OpenDigitalTwinStudio」
> （改名映射表与验证见文末「品牌标识：OpenDigitalTwinStudio」章节）；内部技术标识（npm 包名 `digital-twin-mvp` / `dt-studio` / `dt-viewer`、
> 请求头 `x-dt-studio`、会话 Cookie `dt_studio_sid`、Widget 别名 `dt_twin`、目录与数据 id）保持不变，避免破坏兼容性与既有数据。

本机（Windows + Docker Desktop / WSL2）长期可运行的「数据 → 3D 场景动画/交互」全链路 MVP：

- **低代码平台**：ThingsBoard CE **3.9.1**（Apache-2.0，**无 license 激活、无运行时长限制、界面无 Development mode 水印**）
- **数据库**：PostgreSQL 16（官方 3.9.1 微服务部署推荐版本），命名卷持久化
- **3D Runtime**：Vite + Babylon.js 独立 SPA，按 `scene.json`（JSON Schema v2.0 校验，向后兼容 v1~v1.9）构建场景并驱动动画，支持 glTF/GLB、**OBJ/STL/FBX 模型、CAD 离线转换 GLB、PLY/PCD/LAS 点云（M2，抽样渲染）** 动态加载（容器缓存/多实例）、剖切/标注/漫游/粒子特效（含 NPE 自定义粒子；**②粒子增强**：8 内置预设 + 颜色/寿命/尺寸/发射率/上限/方向锥/重力/混合覆盖 + 事件与遥测驱动 burst/改色/参数映射 + 低高质量档位）、PBR/Standard/NodeMaterial 材质库与后处理（Bloom/暗角/色调映射）、**动画时间线**（节点/材质/相机/glTF 轨道 + 关键帧缓动 + load/click/select/script 触发；**动画 v2**：spline 样条 / sineInOut·backOut·bounceOut·elasticOut 缓动 / blend 叠加 / layer 分层合成 / weight 权重 / speed 倍速 / markers 标记动作）、事件脚本 Web Worker 沙箱执行、孪生体属性派生与绑定寻址（twin:// / {twin,attr}）、2D↔3D 选中联动（组件事件 / `$selection` 跟随 / 相机 `flyTo`）、**组件启用门控**（v1.8 componentState 禁用材质/特效/动画/事件/绑定/标签）
- **Studio 编辑器 v0**：Vue 3 + Vite + Babylon.js 本地编辑器（127.0.0.1:5190），默认 **3D + 2D 同屏编辑**（统一场景树、选择互斥、图层显隐），保留「聚焦 2D」自由画布（moveable + selecto）；新增 **2D 资源库 v1**（基础组件 / 图表预设 / 12 个工业图标 / 背景装饰 / 我的上传，拖拽即建 + `/api/assets` 上传持久化）；**组件化 Inspector**（Unity 风格组件列表 + 添加/删除/启用/重置 + 多选批量）与 **Prefab/模板库 v1**（3D 子树 / 2D 组件组另存模板、缩略图、拖入实例化、ID/引用自动改写）；同时支持 3D 场景（模型库与 3D 辅助）、孪生体语义面板与 AI 辅助开发侧栏，以及**数据治理面板**（M3：规则/质量/资产注册表/版本快照，含「治理一次」）、**分析面板**（M4：告警状态机/趋势统计/关注测点/事件钩子，含「分析一次」）与**仿真面板**（M5：What-if 推演曲线对比/离线回放 3D 联动/场景与钩子配置），不写代码修改场景并保存/导出同一份 scene.json
- **权限与多租户（P5 v1）**：Studio 本地账号（scrypt）+ 会话 Cookie + RBAC（viewer/editor/admin/superadmin），
  场景/资源/发布包/MCP/审计按租户隔离，服务端逐请求强制校验；详见「P5：权限管理 + 多租户」章节
- **MCP Server v1**：`mcp/` 独立 stdio MCP Server，把场景、孪生体、设备遥测、分析结果、AI、运行状态、模型共 **19 个工具 + 3 类资源**暴露给 Claude Desktop / Qoder / Cursor 等外部 Agent；写工具 token 门禁 + Bearer 身份（服务密钥/租户 API 令牌）+ JSONL 审计，默认只读，详见 [`README-mcp.md`](README-mcp.md)
- **自定义 Widget（壳）**：ThingsBoard 内嵌 iframe，只负责尺寸与数据转发（`postMessage` 协议 v1），不含场景逻辑
- **场景定义**：`viewer/public/scenes/factory.scene.json` 描述节点/变换/材质/环境/绑定/事件/Overlay，替换场景不改代码
- **2D 大屏**：`ui.canvas` + `ui.components`（ECharts 折线/柱状/仪表盘、文本、图片、进度条、指标卡），可与 3D 同页叠加（overlay）或纯 2D 大屏（screen）
- **数据模拟**：Node.js 脚本每 2 秒经 MQTT 向 3 台设备发布遥测（转速 / 温度 / 告警 / 液位）

当前状态（2026-12-15）：
- Phase 2：已迁移到 3.9.1 并完成端到端验证；登录自启计划任务已创建并实测触发成功；数据库备份/恢复已实测。
- **P1-M1：场景 JSON 化 + Widget 壳/Runtime 拆分已完成**：schema v1、工厂场景迁移、Inspector 调试模式、
  Widget 壳协议 v1、Runtime 与仪表盘无回归验证均通过（详见下方「P1-M1 验证」与截图 `logs\p1-*.png`）。
- **P1-M2：Studio 编辑器 v0 已完成**：场景树/变换 gizmo/材质/环境相机/绑定（含等距批量）/事件表单、Ajv 校验、
  保存写回 `viewer/public/scenes` 与 `viewer/dist/scenes`、一键应用 Runtime 预览；无头 Chrome 全流程验证通过
  （详见下方「P1-M2 Studio」与截图 `logs\p1m2-*.png`）。
- **P2-M1：2D 自由画布 + 组件库 + 数据绑定已完成**：scene schema v1.1（向后兼容 v1）、Studio 2D 画布编辑模式
  （拖拽/缩放/旋转/多选/框选/成组/图层/锁定）、7 类 2D 组件、组件库拖入即建、属性面板（几何/样式/样式配置/多测点绑定）、
  画布尺寸配置；Runtime 同页叠加 3D + 2D overlay 或纯 2D 大屏，ECharts/指标卡实时订阅现有数据通道。
  无头 Chrome 全流程验证通过（详见下方「P2-M1 验证」与截图 `logs\p2m1-*.png`）。
- **P2-M2：glTF 模型导入 + 3D 辅助已完成**：scene schema v1.2（向后兼容 v1/v1.1），新增 `kind:"gltf"` 模型节点、
  剖切（global/局部）、3D 标注、相机漫游（快照插值）、粒子特效（烟/火/雨）五组能力；Studio 模型库支持
  GLB/glTF 上传与一键引用，Runtime/Studio 复用同一加载器（容器缓存、多实例、加载失败兜底）。
  无头 Chrome 全流程验证通过（详见下方「P2-M2」与截图 `logs\p2m2-*.png`）。
- **P2-M3：Monaco 脚本 + 沙箱执行已完成**：scene schema v1.3（向后兼容 v1/v1.1/v1.2），事件动作新增
  `type:"script"`（内联 `script` 或引用顶层 `scripts` 复用表 `scriptId`）；Studio 内嵌 Monaco 编辑器
  （注入 `ctx.*` 类型声明补全）+ 脚本调试面板（手动触发/日志/错误回显），保存时前后端双端语法校验；
  Runtime 在 Web Worker 沙箱执行（无 DOM/网络、白名单受控动作、默认 2s 超时强制终止），与内置动作并存。
  无头 Chrome 全流程验证 27/27 通过（详见下方「P2-M3」与截图 `logs\p2m3-*.png`）。
- **P2.5-M1：2D↔3D 双向联动已完成**：scene schema v1.5（向后兼容 v1~v1.4），Runtime 新增统一**选中总线**
  （3D 点击 / 2D 图表 / 脚本 / 事件动作同源，`window` 广播 `dt-selection`）；2D 组件支持 click/hover 事件，
  动作扩展 `selectNode / highlightNode / flyTo`（相机包围盒聚焦动画）；组件绑定可用 `entity:"$selection"`
  跟随当前选中；脚本 ctx 增加 `selection / getSelection() / setSelection()`；Studio 组件属性面板可编辑
  「跟随选中」与组件事件（复用动作编辑器）；示例 `linkage-demo.scene.json` 无头验证 **23/23 PASS**
  （详见下方「P2.5-M1」与截图 `logs\p25-*.png`）。
- **P3-M1：孪生体语义层已完成**：新增孪生体类型（常数/感知/业务属性 + 事件 + 行为）与实例（↔ ThingsBoard Device）模型，
  `data/twins/` JSON 存储 + Studio CRUD API（Ajv + 语义校验 + TB 设备代理）；业务属性由**安全表达式**本地求值
  （AST 解释器、无 eval、函数白名单）；scene schema v1.4 支持 `twin://<id>` 与 `{twin,attr}` 绑定寻址；
  Studio「孪生体」面板支持类型/实例编辑、TB 设备拉取绑定、JSON 导入导出；Runtime 将派生属性合并进实体遥测，
  现有 3D label / 2D 指标卡 / Inspector 直接展示。示例 `twin-demo.scene.json` +「离心泵」类型 46/46 断言全过
  （详见下方「P3-M1」与截图 `logs\p3m1-*.png`）。
- **P3-AI：AI 辅助开发已完成**：Studio 顶部「AI 助手」统一侧栏，提供场景生成/修改、1920×1080 大屏生成、
  事件脚本生成、诊断助手四项能力；结果统一走 **Ajv + 语义校验 + diff 预览 + 用户确认** 后才应用到草稿。
  OpenAI 兼容服务（DeepSeek/Qwen/自建网关）经 Studio 服务端 `/api/ai/*` 代理，Key 仅存本机
  `data/ai/config.json` 且界面只显示尾号掩码，不进入浏览器生成请求或日志。本地 Mock E2E **33/33 PASS**
  （详见下方「P3-AI」与截图 `logs\p3ai-*.png`）。
- **MCP Server v1：平台 Agent 接口已完成**：`mcp/` 新增 Node.js stdio MCP Server（官方 SDK），提供
  场景 `scene.list/get/validate/create/update(dryRun)/publish`、孪生体 `twin.listTypes/get/listInstances/bindInstance`、
  `device.list` / `telemetry.query`、AI 四工具、`runtime.status`、`model.list` 共 18 个工具（M4 新增只读 `analysis.query` 后为 **19 个**），以及
  `scene://list`、`scene://<id|file>`、`schema://scene` 资源；4 个写工具要求 token，写操作先审计后执行
  （`data/mcp/audit.log`），路径/URL 白名单限制在项目与已配置服务。官方 SDK 客户端 E2E **74/74 PASS**
  （详见 [`README-mcp.md`](README-mcp.md) 与下方「MCP Server v1」）。
- **P2.6-M1：Studio 同屏编辑 + 2D 资源库 v1 已完成**：Studio 默认统一视图，同一画布叠加 Babylon 3D 与
  Runtime 同款 2D overlay，统一场景树、3D/2D 选择互斥、2D/3D 图层显隐，保存仍写同一份 scene.json；
  左侧新增资源库（7 基础组件 + 3 图表预设 + 12 工业 SVG 图标 + 4 背景装饰 + 我的上传），
  支持搜索/分类/拖拽/点击添加、`/api/assets` 上传与删除（≤5MB、magic 识别、SVG 消毒、public+dist 持久化）。
  无头 Chrome 同屏 + 资源库 E2E PASS，全部既有 verify 无回归（详见下方「P2.6-M1」与截图 `logs\p26-*.png`）。
- **P4-M1：3D 材质/特效编辑器 v1（低代码 + 代码双模式）已完成**：scene schema v1.6（向后兼容 v1~v1.5），
  新增顶层 `materials[]` 材质库（12 个 PBR/Standard 预设 + NodeMaterial，复制/重命名/删除/纹理上传）、
  `nodes[].materialRef` 材质引用、`effects[].nodeParticleSystemSet`（NPE 自定义粒子）、顶层 `postProcessing`
  （Bloom/暗角/色调映射）；Studio 集成官方 Inspector/NME/NPE（Babylon 9.39.0，懒加载 chunk，Runtime 不加载），
  材质/特效/后处理均提供 Monaco JSON 代码模式（Ajv + 语义校验、非法 JSON/悬空引用被拒绝）；
  Runtime 还原 PBR/NodeMaterial 参数并播放自定义粒子、应用后处理管线。E2E **42/42 PASS**
  （详见下方「P4-M1」与截图 `logs\p4m1-*.png`）。
- **P4-M2：动画时间线（关键帧 + 触发器）已完成**：scene schema v1.7（向后兼容 v1~v1.6），新增顶层
  `animations[]`（轨道：节点 position/rotation/scaling、材质 color/alpha、相机 alpha/beta/radius/target、
  glTF AnimationGroup；关键帧 `{t,v,easing}`，缓动 linear/easeIn/easeOut/easeInOut/step；循环/播放一次）；
  触发器 load（加载自动）/ click / select / script（事件动作 `playAnimation` + 沙箱 `ctx.playAnimation`）；
  Studio「动画」页签可视化编辑 + 时间轴拖动 + 播放/暂停/停止预览（复用 Runtime TimelineEngine，停止还原基线），
  Monaco JSON 代码模式；Runtime 播放且不加载编辑器 bundle。E2E **46/46 PASS**
  （详见下方「P4-M2」与截图 `logs\p4m2-*.png`）。
- **P4-M4：组件化 Inspector + Prefab/模板 v1 已完成**：scene schema v1.8（向后兼容 v1~v1.7），新增可选
  `nodes[].componentState`（仅显式 `{enabled:false}`，无默认值）；右侧 Inspector 改为 Unity 风格组件列表
  （固定 Transform + Material/Effects/Animation/Events/Bindings/Label，折叠/启用/重置/删除/添加，多选聚合
  批量显隐/锁定/启用/删除）；Runtime 按组件门控（禁用后材质回落、粒子/动画/事件/绑定/标签不生效）。
  新增 Prefab/模板库 v1：3D 选中子树另存 `data/prefabs/`（缩略图 + manifest，内置泵组/储罐组），
  拖入场景两次生成唯一 ID 并改写内部引用；2D 组件组模板可另存/拖入/Undo/持久化；无嵌套/覆盖/live link。
  E2E **37/37 PASS**（详见下方「P4-M4」与截图 `logs\p4m4-*.png`）。
- **P4-M5：事件编排 v2 + 会话变量已完成**：scene schema v1.9（向后兼容 v1~v1.8），新增可选
  `variables[]`（number/string/boolean/json，会话内存）、`orchestrations[]`（8 类触发器 + 19 种动作，
  支持 if/else、delay、sequence、emit、脚本沙箱、deviceRpc 白名单）、`orchestrationConfig`；
  Studio「编排」页签低代码动作树 + Monaco JSON 代码模式（校验后原子应用 + 双向同步 + Undo/Redo），
  变量面板、RPC 白名单、Play 跨域调试（触发/模拟事件/日志）；Runtime 异步执行 + 步数/深度/速率/环路保护，
  `?orchdebug=1` 调试面板。E2E **30/30 PASS**（详见下方「P4-M5」与截图 `logs\p4m5-*.png`）。
- **P4-M6：发布中心 + Web 静态导出 v1 已完成**：Studio「发布」页签一键出 Web 发布包（EXE/Android/iOS 占位，
  后续接入）；后台固定白名单构建（`npm run build`，10 分钟超时、并发 1、历史持久化），实时日志轮询、
  构建历史/下载 zip/删除；发布前场景 Ajv + 脚本语法校验、资源存在性检查（缺资源列出失败）；
  包内注入 `runtime-config.json`（TB REST/WS、MQTT、默认场景、demo、版本/标题）与 `manifest.json`，
  Runtime 按「默认值 < runtime-config.json < `window.__DT_CONFIG__`」读取，解压即可静态托管（Nginx 示例见文档）。
  E2E **25/25 PASS**（详见下方「P4-M6」与截图 `logs\p4m6-*.png`）。
- **M2：模型格式扩展已完成**：scene schema **v2.0**（向后兼容 v1~v1.9，JSON 1.10≡1.1 故升 2.0），
  新增 `kind:"obj"/"stl"/"fbx"`（Babylon 9 内置 loader，Apache-2.0）与 `kind:"pointcloud"`（PLY/PCD/LAS
  自研轻量解析 + 抽样渲染，默认 15 万/硬上限 200 万点）；CAD（STEP/IGES）经 `tools/convert-cad.mjs`
  （`occt-import-js` LGPL-2.1，仅根 devDependency 离线 CLI）转 GLB；Studio 模型库支持上传/列表/引用
  全部格式与格式徽标，Inspector 可改 url/unitScale/pointSize/maxPoints；演示场景 `model-formats.scene.json`，
  `verify:models` E2E 覆盖上传校验、解析器单测、CAD CLI、Runtime 渲染与 Studio 全流程（详见下方「M2」）。
- **M3：数据治理已完成**：零依赖服务端预处理层（`studio/server/governance.mjs` + `tools/governance-worker.mjs`）——
  可配置规则管线「单位换算 → 时间戳对齐（分桶/偏移/去重）→ 异常值过滤（min/max/maxDelta）→ 死区过滤（abs/pct）」，
  治理结果以 `gov_<key>` 回写 TB 同设备遥测（原始遥测保持不动）；质量统计（缺失率/异常率/死区率/最后更新时间/陈旧判定）；
  TB 原生资产（Asset + `Contains` 关系）+ 资产注册表（设备↔资产↔场景节点↔模型）；场景/规则/注册表版本快照与场景/规则恢复；
  Studio「数据治理」页签（规则/质量/注册表/版本）；`verify:governance` E2E **68/68 PASS**（详见下方「M3」）。
- **M4：分析已完成**：零依赖服务端分析层（`studio/server/analysis.mjs` + `tools/analysis-worker.mjs` + `scripts/provision-analysis.mjs`）——
  阈值告警规则化（设备/测点/条件 `gt|gte|lt|lte|outside|inside`/持续时间 `forMs`/回差 `hysteresis`/级别）与告警状态机
  （idle → pending → firing → resolved，数据时间戳水位驱动、幂等）；关注测点滑动窗口统计（均值/最值/总体标准差/斜率/变化率）
  + 简易异常检测（z-score + 末次跳变/窗口跳变计数）+ 线性回归外推/MA5 预测 + 陈旧判定；告警迁移事件 → 钩子编排
  （notify 通知 / webhook 仅回环 / node:vm 沙箱脚本）；Studio「分析」页签（告警/趋势/规则/事件）；MCP 新增只读 `analysis.query`（19 工具）。
  只读 TB 原始遥测与 `gov_*`，不回写 TB、不改 `data/governance`；产物落 `data/analysis/`（default 租户，其它租户只读空集/写 403）。
  `verify:analysis` E2E **80/80 PASS**（详见下方「M4」）。
- **M5：仿真已完成**：零依赖服务端仿真层（`studio/server/simulation.mjs` + `scripts/provision-simulation.mjs`）——
  What-if 推演（一阶惯性模型 thermal/speed/pressure，基线 = `gov_*` 现状 + 近窗斜率反推驱动，调整设备状态 `state`/驱动
  `drive|driveDelta|driveScale`/模型参数 `params`，输出基线 vs 场景逐步曲线与终值/Δ/Δ%/最大偏差/阈值穿越/预警）；
  离线回放（只读 `gov_*` 历史序列按 `governance/registry.json` 绑定抽稀为等步距时间轴，驱动 Studio 3D 节点橙色高亮 +
  浮动读数标签，支持播放/暂停/停止/1–8 倍速/拖动定位）；外接仿真服务 HTTP 适配契约 `dt-simulation-adapter/v1`
  （仅回环，FMU 类可经本机网关接入）；事件钩子（`sim.alert` / `sim.run.completed` → notify 通知记录 / 回环 webhook）；
  Studio「仿真」页签（推演/回放/配置 3 子页签）。只读 TB 遥测与 `data/governance/registry.json`，产物只写 `data/simulation/`
  （default 租户，其它租户只读空集/写 403）；`verify:simulation` E2E **183/183 PASS**（详见下方「M5」）。
- **视觉轨 ①：动画 v2 已完成**：schema v1.7 向后兼容扩展（`animations[].blend/layer/markers`、`keyframes[].interp`、
  4 种新缓动、`playAnimation` 的 `weight/speed`），`timeline.js` 按「节点/材质/相机 × 属性通道」捕获基线并分层合成
  （replace / additive + weight）；Studio「动画」页签新增混合/合成层/插值/标记区与预览标记提示，Runtime 播放头穿过标记时
  经事件动作执行 toast/highlightNode/playAnimation/script；示例 `animation-v2-demo.scene.json`，
  `node tools/verify/verify-animation.mjs` E2E **91/91 PASS**（详见下方「视觉轨 ①：动画 v2」）。
- **视觉轨 ②：粒子增强 已完成**：schema v2.0 向后兼容扩展（`effects[]` 新增 `colors/lifetime/size/emitRate/maxParticles/direction/spread/gravity/blendMode`
  可选覆盖 + 3 个新预设 `smokePlume/flow/alarmPulse`），贴图全部内嵌生成（零外部资源）、`enabled:false` 延迟构建、低/高质量档位（容量与发射率 ×0.5/×1）；
  新增 `effect` 动作（激活开关 / 一次性 burst / 强度 / 发射率 / 改色 / `param`+`value|valueExpr` 映射）贯通事件、编排、动画标记与脚本沙箱 `ctx.effect`；
  Studio「特效」页签预设一键添加 + 参数控件 + 实时预览 + 代码模式校验，事件/编排动作 UI 同步支持；示例 `effects-demo.scene.json`，
  `node tools/verify/verify-effects.mjs` E2E **81/81 PASS**（详见下方「视觉轨 ②：粒子增强」）。
- **视觉轨 ③：光照 / 阴影 / 渲染质量 已完成**：schema v2.0 向后兼容扩展（全部可选）——`environment.ibl`（5 个程序化全景预设
  studio/sky/night/warm/neutral + 强度/旋转/模糊/尺寸，`EquiRectangularCubeTexture`，零外部资源）、`environment.shadows`
  （filter none/pcf/pcss/blurredExponential/closeExponential、quality、bias/normalBias、blurScale/blurBoxOffset、frustumEdgeFalloff、
  transparencyShadow，`ShadowGenerator` + 自动投影/接收统计）、三灯 `enabled`/`specular`（点光 `range`）、`glow.blurKernelSize/samples`、
  `postProcessing` 增 `samples`(MSAA 1/2/4)/`fxaa`/`sharpen`/`imageProcessing.contrast`；渲染质量档位 `?renderQuality=low|high` +
  Studio 环境/相机页签下拉（阴影减半、PCSS→PCF、IBL 64、辉光采样 1、MSAA 1，不写场景）；Studio 新增 27 个渲染控件 + 语义校验（客户端与服务端同源）；
  示例 `render-demo.scene.json`，`node tools/verify/verify-render.mjs` E2E **76/76 PASS**，全量回归第 12 轮 **27/27 PASS**
  （详见下方「视觉轨 ③：光照 / 阴影 / 渲染质量」章节）。

## 访问地址与账号

| 项 | 值 |
| --- | --- |
| ThingsBoard Web UI | http://localhost:8080 |
| 演示仪表盘（直达） | http://localhost:8080/dashboards/464e6390-f52a-11f1-810a-61d81892f74d |
| 3D 场景（独立预览，含本地演示数据） | http://127.0.0.1:5180/?demo=1 |
| 3D 场景（嵌入模式，Widget 使用） | http://127.0.0.1:5180/?embed=1 |
| 3D 场景（Inspector 调试模式） | http://127.0.0.1:5180/?demo=1&debug=1 |
| 3D 场景（指定其他场景 JSON） | http://127.0.0.1:5180/?scene=/scenes/factory.scene.json |
| 3D + 2D 叠加示例（产线看板） | http://127.0.0.1:5180/?demo=1&scene=/scenes/factory-board.scene.json |
| 纯 2D 大屏示例（无 3D） | http://127.0.0.1:5180/?demo=1&scene=/scenes/screen-2d-demo.scene.json |
| 3D 辅助综合示例（glTF 机器人 + 剖切/标注/漫游/特效） | http://127.0.0.1:5180/?demo=1&scene=/scenes/aux-3d-demo.scene.json |
| M2 模型格式示例（OBJ/STL/FBX + CAD→GLB + PLY/PCD/LAS 点云） | http://127.0.0.1:5180/?demo=1&scene=/scenes/model-formats.scene.json |
| 孪生体演示（离心泵派生属性 + 超温事件） | http://127.0.0.1:5180/?demo=1&scene=/scenes/twin-demo.scene.json |
| 2D↔3D 联动示例（点图表高亮设备 / 点设备切详情卡） | http://127.0.0.1:5180/?demo=1&scene=/scenes/linkage-demo.scene.json |
| 材质/特效示例（PBR 纹理 + NodeMaterial + NPE 粒子 + 后处理） | http://127.0.0.1:5180/?demo=1&scene=/scenes/matfx-demo.scene.json |
| 粒子增强示例（②：8 预设 + 参数覆盖 + 事件/遥测驱动 + 质量档位） | http://127.0.0.1:5180/?demo=1&scene=/scenes/effects-demo.scene.json |
| 动画 v2 示例（①：spline / 新缓动 / 叠加混合 / 分层 / 标记动作） | http://127.0.0.1:5180/?demo=1&scene=/scenes/animation-v2-demo.scene.json |
| 光照渲染示例（③：程序化 IBL + PCF 软阴影 + 三灯扩展 + 辉光核 + MSAA/锐化/对比度；低档位加 `&renderQuality=low`） | http://127.0.0.1:5180/?demo=1&scene=/scenes/render-demo.scene.json |
| Studio 场景编辑器（开发工具，需登录，默认同屏编辑，手动启动） | http://127.0.0.1:5190 |
| Studio「仿真」页签（M5：What-if 推演 / 离线回放 3D 联动 / 场景与钩子配置） | http://127.0.0.1:5190 → 右侧「仿真」 |
| MQTT | `mqtt://localhost:1883`（设备令牌方式接入） |

| 角色 | 账号 | 密码 |
| --- | --- | --- |
| 系统管理员 | `sysadmin@thingsboard.org` | `SysAdminDT2026` |
| 租户管理员（日常使用） | `tenant@thingsboard.org` | `DigitalTwin2026` |
| 客户演示账号（只读查看） | `customer@thingsboard.org` | `CustomerDT2026` |

密码原文同时保存在 `logs\.sysadmin-password`、`logs\.tenant-password`、`logs\.customer-password`（勿提交到公开仓库）。
三个默认口令均已从安装默认值改掉。

### 端口

| 端口 | 用途 |
| --- | --- |
| 8080/tcp | Web UI / REST API |
| 1883/tcp | MQTT（设备接入） |
| 8883/tcp | MQTT over TLS |
| 7070/tcp | Edge RPC |
| 5683-5688/udp | CoAP / LwM2M |
| 5180/tcp | 3D 场景静态服务（仅 127.0.0.1） |
| 5190/tcp | Studio 编辑器 dev server（仅 127.0.0.1，按需启动） |

MCP Server v1 使用 **stdio**，不新增监听端口；由 MCP 客户端按需拉起。

## 快速开始（新机器 / 从零重建）

前置条件：Docker Desktop 已安装并启动，Node.js ≥ 18。

```powershell
cd D:\digital-twin-mvp

# 1) 首次初始化数据库结构 + 演示数据（只需执行一次）
docker compose run --rm -e INSTALL_TB=true -e LOAD_DEMO=true thingsboard-ce

# 2) 启动 ThingsBoard（约 1~2 分钟就绪）
docker compose up -d

# 3) 初始化设备 / Widget 类型 / 仪表盘（幂等，可重复执行）
node scripts\provision.mjs

# 4) 启动本地服务（3D 静态服务 + MQTT 模拟器）
powershell -ExecutionPolicy Bypass -File scripts\services.ps1 start

# 5) （可选）启动 Studio 场景编辑器，浏览器打开 http://127.0.0.1:5190
#    首次启动自动生成默认账号；登录 admin@local，密码在 logs/.auth-initial-passwords.json
npm run studio:install   # 首次安装 studio 依赖
npm run studio

# 6) （可选）M1 接入扩展：Modbus / OPC UA 模拟 PLC → TB 网关 → 3D 场景链路
npm run sim:modbus       # 5020 模拟 PLC（另开终端）
npm run sim:opcua        # 4840 模拟 PLC（另开终端）
npm run gateway:provision  # 首次：确保 Gateway 设备 + MQTT 令牌 + 实验室仪表盘（幂等）
npm run gateway:up       # 构建并启动 dt-tb-gateway 容器（首次构建约 1 分钟）
# 详见下方「M1：接入扩展（Modbus / OPC UA 网关）」章节

# 7) （可选）M2 模型格式样例：重新生成自造样例（OBJ/STL/FBX/点云）与 CAD 转换
npm run samples:m2       # 生成 viewer/public/models/m2-*（确定性，可重复执行）
npm run convert:cad -- samples/m2/cad/cube.stp out.glb --up z --scale 0.006
# 详见下方「M2：模型格式扩展（OBJ / STL / FBX / CAD→GLB / 点云）」章节

# 8) （可选）M3 数据治理：种子规则/演示设备/资产注册表 + 治理 worker
npm run governance:provision   # 确保 Gov-Demo-01 + 3 个 TB Asset/Contains 关系 + 7 条规则 + 3 条注册表（幂等）
npm run governance:once        # 跑一轮治理（回写 gov_* 遥测 + 刷新质量统计）；加 --once 同效
npm run governance:run         # 常驻 worker，每 3s 一轮（--interval 500 可调）；Ctrl+C 退出
# Studio →「数据治理」页签：看规则/质量/注册表/版本，点「治理一次」手动触发
# 详见下方「M3：数据治理（服务端预处理层 + 注册表 + 版本快照）」章节

# 9) （可选）M4 分析：告警规则/关注测点/事件钩子 + 分析 worker（只读 gov_* 与原始遥测）
npm run analysis:provision     # 幂等：确保 7 条告警规则 + 7 个关注测点 + 1 个演示钩子（按 id 合并，不覆盖已有）
npm run governance:once        # 建议先跑一轮治理，让 gov_* 新鲜（否则关注测点显示「陈旧/无数据」、告警规则不触发）
npm run analysis:once          # 跑一轮分析（告警状态机 + 趋势统计 + 事件钩子），最后一行输出 run JSON
npm run analysis:run           # 常驻 worker，每 3s 一轮（--interval 500 可调）；Ctrl+C 退出
# Studio →「分析」页签：告警 / 趋势 / 规则 / 事件 4 个子页签，点「分析一次」手动触发
# 详见下方「M4：分析（告警状态机 / 趋势统计 / 异常检测与预测 / 事件钩子）」章节

# 10) （可选）M5 仿真：种子场景/钩子 + What-if 推演 + 离线回放 3D 联动（只读 gov_* 与遥测）
npm run simulation:provision   # 幂等：确保 4 个种子场景 + 2 个 provider（builtin/http）+ 1 个演示钩子（按 id 合并，不覆盖已有）
npm run verify:simulation      # 仿真 E2E（183 项，约 3 分钟；需 Studio 5190 / Viewer 5180 / TB 8080，自动备份恢复并清理临时租户）
# Studio →「仿真」页签：推演（选场景→运行推演→基线/场景曲线与数值对比）/ 回放（加载 gov_* 历史→播放/倍速/暂停/拖动，3D 节点橙色高亮+标签）/ 配置（场景/provider/钩子 JSON）
# 详见下方「M5：仿真（What-if 推演 / 离线回放 3D 联动 / 外接适配 / 事件钩子）」章节
```

> **Git Bash 用户注意**：第 1 步在 Git Bash 中执行时，MSYS 会把 `-e JAVA_OPTS` 里的 `/usr/share/...`
> 转成 Windows 路径，导致 Java 报 “Could not find or load main class”。必须加前缀：
> `MSYS_NO_PATHCONV=1 docker compose run --rm -e INSTALL_TB=true -e LOAD_DEMO=true -e JAVA_OPTS="-Dinstall.data_dir=/usr/share/thingsboard/data" thingsboard-ce`
> PowerShell 无此问题，但 3.9.1 安装器要求显式指定数据目录，建议统一带上该 JAVA_OPTS。

## 目录结构

```
D:\digital-twin-mvp\
├─ docker-compose.yml            # 3.9.1 + postgres:16 长期版
├─ package.json                  # 根脚本：studio / validate:scene / verify:* / sim:* / gateway:* / governance:* / analysis:* / simulation:*
├─ .gitignore                    # ★ 敏感文件排除（data/auth、网关令牌、密码文件、审计日志…）
├─ README-mcp.md                 # ★ MCP Server v1：客户端配置、19 工具、安全边界、示例对话
├─ .env                          # TB_VERSION=3.9.1
├─ docker-compose.4.4.2.reference.yml / .env.4.4.2.reference  # 旧 4.4.2 配置留档
├─ tb-node\conf\                 # 3.9.1 运行必需（镜像内没有 /config）
│  ├─ logback.xml
│  └─ thingsboard.conf           # 含 install.data_dir / LOADER_PATH / JVM 参数
├─ scripts\
│  ├─ provision.mjs              # 一键初始化：改密/设备/Widget 类型/仪表盘（幂等）
│  ├─ provision-gateway.mjs      # ★ M1 网关初始化：Gateway 设备令牌 + tb_gateway.yaml + 实验室仪表盘（幂等）
│  ├─ provision-governance.mjs   # ★ M3 治理初始化：Gov-Demo-01 演示设备 + 种子规则 + 资产注册表/TB Asset（幂等）
│  ├─ provision-analysis.mjs     # ★ M4 分析初始化：种子告警规则（7）+ 关注测点（7）+ 演示钩子（1），按 id 合并（幂等）
│  ├─ provision-simulation.mjs   # ★ M5 仿真初始化：种子场景（4）+ provider（builtin/http）+ 演示钩子（1），按 id 合并（幂等）
│  ├─ serve-viewer.mjs           # 3D 场景静态服务（127.0.0.1:5180）
│  ├─ services.ps1               # 本地服务 start/stop/restart/status
│  ├─ autostart.ps1              # 登录自启 install/uninstall/status/test
│  └─ net-probe.ps1              # 网络下载测速小工具
├─ viewer\                       # Vite + Babylon.js Runtime（独立 SPA）
│  ├─ index.html                 # HUD（标题/状态/选中面板/图例/Toast），含 embed 模式样式
│  ├─ src\main.js                # 引擎、场景加载、相机/环境、选中、postMessage、demo/debug 模式
│  ├─ src\runtime\
│  │  ├─ loadScene.js            # 拉取 scene + schema，Ajv(2020-12) 运行时校验
│  │  ├─ buildScene.js           # 按 nodes[].kind 的 BUILDER 注册表程序化建场景（含 gltf）
│  │  ├─ gltf.js                 # glTF/GLB 加载：AssetContainer 缓存、多实例、材质覆盖、失败兜底
│  │  ├─ aux3d.js                # 3D 辅助：剖切 / 标注投影 / 相机漫游 / 烟火力雨+蒸汽火花+NPE 自定义粒子
│  │  ├─ materials.js            # ★ P4-M1 材质库：PBR/Standard/NodeMaterial 构建、纹理、InputBlock 值回填
│  │  ├─ postFx.js               # ★ P4-M1 后处理：DefaultRenderingPipeline（Bloom/暗角/色调映射）
│  │  ├─ timeline.js             # ★ P4-M2 动画时间线引擎（关键帧/缓动/触发器/基线还原，Studio 预览共用）
│  │  ├─ componentGate.js        # ★ P4-M4 v1.8 组件启用门控（材质/特效/动画/事件/绑定/标签，最长节点前缀解析）
│  │  ├─ bindings.js             # 绑定引擎：直接规则 + 批量规则（spin/heat/blink/level/property/color）
│  │  ├─ events.js               # 事件引擎：click / telemetry 上升沿 → 内置动作 + script（P2-M3）
│  │  ├─ orchestration.js        # ★ P4-M5 编排引擎：8 触发/19 动作、变量、if/sequence/delay、限流防环
│  │  ├─ orchDebug.js            # ★ P4-M5 ?orchdebug=1 运行时日志面板（变量快照 + 最近 40 条）
│  │  ├─ scriptSandbox.js        # ★ P2-M3 脚本沙箱：Worker 隔离、ctx 白名单 API、超时终止、语法检查
│  │  ├─ twinExpr.js             # ★ P3-M1 安全表达式：AST 解释器 + 函数白名单（无 eval）
│  │  ├─ twins.js                # ★ P3-M1 孪生体模型校验 + Runtime 计算引擎（业务属性/事件）
│  │  ├─ scenePatch.js           # ★ P3-AI RFC6902 子集 patch 应用器（前端共享，限 200 操作）
│  │  ├─ labels.js               # 3D 浮动标签（DynamicTexture + Billboard）
│  │  ├─ config.js               # ★ P4-M6 运行时配置（runtime-config.json / __DT_CONFIG__，开发态回退 localhost）
│  │  ├─ util.js / format.js     # glob 匹配、数值格式化等
│  │  └─ (schema v1.9)           # 见 public\schemas\scene.schema.json
│  ├─ public\schemas\scene.schema.json   # ★ 场景 Schema v1.9（JSON Schema 2020-12，componentState/编排/变量）
│  ├─ public\schemas\twin-type.schema.json      # ★ P3-M1 孪生体类型 Schema
│  ├─ public\schemas\twin-instance.schema.json  # ★ P3-M1 孪生体实例 Schema
│  ├─ public\scenes\factory.scene.json   # ★ 工厂场景（电机/泵/罐/管道/绑定/事件/Overlay）
│  ├─ public\scenes\aux-3d-demo.scene.json  # ★ P2-M2 综合示例（机器人 + 剖切/标注/漫游/特效）
│  ├─ public\scenes\script-demo.scene.json  # ★ P2-M3 脚本示例（rpm 高亮 + 储罐点击 toast）
│  ├─ public\scenes\twin-demo.scene.json    # ★ P3-M1 孪生体示例（离心泵派生属性/超温/2D 指标）
│  ├─ public\scenes\linkage-demo.scene.json # ★ P2.5-M1 2D↔3D 联动示例（选中总线/组件事件/flyTo/跟随卡）
│  ├─ public\scenes\matfx-demo.scene.json   # ★ P4-M1 材质/特效示例（PBR 纹理/NodeMaterial/NPE 粒子/后处理）
│  ├─ public\scenes\animation-demo.scene.json  # ★ P4-M2 动画时间线示例（节点/材质/相机/glTF 轨道 + 四类触发器）
│  ├─ public\scenes\animation-v2-demo.scene.json  # ★ 视觉轨① 动画 v2 示例（spline/新缓动/blend 叠加/layer/markers）
│  ├─ public\scenes\effects-demo.scene.json  # ★ 视觉轨② 粒子增强示例（8 预设/参数覆盖/事件与遥测驱动/质量档位）
│  ├─ public\scenes\render-demo.scene.json   # ★ 视觉轨③ 光照/阴影/渲染质量示例（IBL studio / PCF 软阴影 / 三灯扩展 / 辉光 / MSAA+锐化+对比度）
│  ├─ public\scenes\gateway-lab.scene.json     # ★ M1 接入实验室（Modbus/OPC UA 网关设备 + MQTT 罐体三标签）
│  ├─ public\twins\twins.json    # ★ P3-M1 运行时 bundle（由 Studio API 从 data/twins 生成）
│  ├─ public\models\             # ★ glTF 资源目录（robot.glb 自建 / duck.glb Khronos CC0 / pulse.gltf 自带动画组）
│  ├─ public\assets\library\uploads\  # ★ P2.6-M1 资源库上传图片（只允许 png/jpg/webp/svg）
│  ├─ public\assets\textures\    # ★ P4-M1 材质纹理库（png/jpg/webp，≤10MB，Studio 上传）
│  ├─ scripts\validate-scene.mjs # 校验 public/scenes 下所有场景
│  └─ dist\                      # npm run build 产物（由 serve-viewer.mjs 托管）
├─ data\twins\                   # ★ P3-M1 孪生体存储（JSON 为唯一真源）
│  ├─ types\                     # 类型文件 <id>.json
│  ├─ instances\                 # 实例文件 <id>.json
│  └─ examples\                  # 离心泵类型 / pump-01 实例导入示例
├─ data\library\                 # ★ P2.6-M1 2D 资源库元数据
│  └─ manifest.json              # 上传资源清单（内置资源在代码中，只读）
├─ data\textures\                # ★ P4-M1 材质纹理元数据
│  └─ manifest.json              # 纹理清单（id/格式/尺寸/URL）
├─ data\prefabs\                 # ★ P4-M4 Prefab/模板库（Studio 专用，Runtime 不加载）
│  ├─ manifest.json              # 模板清单（id/name/kind/builtin/thumb/counts）
│  ├─ pf-builtin-pump|tank.json  # 内置泵组/储罐组（只读）
│  └─ <id>.json / <id>.thumb.*   # 用户模板数据 + 缩略图
├─ data\ai\                      # ★ P3-AI 配置目录
│  ├─ config.json                # 本机实际配置（含 Key，勿外传/勿提交）
│  └─ config.example.json        # 字段示例（占位 Key）
├─ data\mcp\                     # ★ MCP 写操作审计目录
│  └─ audit.log                  # JSONL：start/finish、参数摘要、结果/错误
├─ data\auth\                    # ★ P5 鉴权数据（勿提交/外发）
│  ├─ db.json                    # 用户/租户/令牌库（密码仅存 scrypt 哈希）
│  └─ mcp-service.key            # MCP 服务令牌签名密钥
├─ data\governance\              # ★ M3 数据治理（非敏感：规则/注册表/质量/状态/版本快照）
│  ├─ rules.json                 # 规则文档 {schemaVersion:1, defaults, rules[]}
│  ├─ registry.json              # 资产注册表（设备↔TB Asset↔场景节点↔模型）
│  ├─ quality.json               # 最近一轮质量统计 {updatedAt, lastRun, items[]}
│  ├─ state.json                 # 每条规则的水印 {lastEmittedTs, lastEmittedValue}
│  └─ versions\                  # 版本快照 index.json + v-*.json（≤100 条，超出删除最旧）
├─ data\analysis\                # ★ M4 分析（非敏感：配置/状态/产物，属 default 租户工作区）
│  ├─ alarm-rules.json           # 告警规则文档 {schemaVersion, defaults:{forMs,hysteresis}, rules[]}
│  ├─ watches.json               # 关注测点文档 {schemaVersion, defaults, watches[]}
│  ├─ hooks.json                 # 事件钩子文档 {schemaVersion, hooks[]}
│  ├─ state.json                 # 状态机：每规则 key（规则id@设备）→ {status, pendingSinceTs, lastTs, firingAlarmId}
│  ├─ alarms.json                # 告警记录 {updatedAt, records[]（最新在前，≤500）}
│  ├─ metrics.json               # 最近一轮趋势统计 {updatedAt, lastRun, items[]}
│  ├─ events.json                # 告警事件 + 钩子结果 {updatedAt, items[]（≤200）}
│  └─ notifications.json         # 通知记录 {updatedAt, items[]（≤200）}
├─ data\simulation\              # ★ M5 仿真（非敏感：配置/钩子/推演记录/通知，属 default 租户工作区）
│  ├─ config.json                # 仿真配置 {schemaVersion, defaults, providers[], scenarios[]}
│  ├─ hooks.json                 # 事件钩子 {schemaVersion, hooks[]}（on: sim.alert / sim.run.completed）
│  ├─ runs.json                  # 推演记录 {updatedAt, items[]（最新在前，≤30）}
│  └─ notifications.json         # 通知记录 {updatedAt, items[]（≤200）}
├─ mcp\                          # ★ MCP Server v1（stdio，官方 @modelcontextprotocol/sdk）
│  ├─ config.json                # 服务地址、token（默认空=只读）、审计路径、allowedRoots
│  ├─ config.example.json        # 配置模板
│  ├─ server.mjs                 # stdio 入口（stdout 仅协议，日志走 stderr）
│  ├─ lib\                       # config / http / audit / tools / resources
│  └─ scripts\verify-mcp.mjs     # 官方 SDK Client E2E（74 项）
├─ studio\                       # ★ P1-M2 Studio 编辑器 v0（Vue3 + Vite + Babylon，127.0.0.1:5190）
│  ├─ vite.config.js             # 场景 API + 孪生体 CRUD + TB/AI 代理 + 资源库/纹理库/Prefab API + @viewer 别名
│  ├─ server\ai.mjs              # ★ P3-AI 服务端：配置/掩码、OpenAI 兼容代理、校验、结果归一化
│  ├─ server\releases.mjs        # ★ P4-M6 发布中心后端：任务队列/校验/固定构建/打包 zip/日志/回环限制
│  ├─ server\governance.mjs      # ★ M3 治理后端（零依赖）：规则引擎/质量统计/TB 注册表/版本快照/API
│  ├─ server\analysis.mjs        # ★ M4 分析后端（零依赖）：告警状态机/趋势统计/异常检测与预测/事件钩子/API（只读 TB）
│  ├─ server\simulation.mjs      # ★ M5 仿真后端（零依赖）：What-if 推演（一阶惯性模型）/回放抽稀/HTTP 适配契约/事件钩子/API（只读 TB+注册表）
│  ├─ src\App.vue                # 布局：模型库 / 资源库 / 场景树 / 3D+2D 同屏画布 / 右侧 Tab 按选中切换
│  ├─ src\editor\
│  │  ├─ store.js                # 编辑器状态、节点/规则/事件/材质/特效操作、Ajv 校验、保存/导出/应用 Runtime、同屏选择
│  │  ├─ materialCatalog.js      # ★ P4-M1 材质预设（12 个 PBR/Standard）
│  │  ├─ babylonEditors.js       # ★ P4-M1 适配层：Inspector/NME/NPE 懒加载 Show/序列化/保存
│  │  ├─ advancedEditorStore.js  # ★ P4-M1 高级编辑弹窗状态（inspector/nme/npe）
│  │  ├─ jsonCodeStore.js        # ★ P4-M1 代码模式弹窗状态（材质/特效/后处理 JSON）
│  │  ├─ assetCatalog.js         # ★ P2.6-M1 内置资源清单（基础组件/图表预设/工业图标/背景装饰）
│  │  ├─ assetStore.js           # ★ P2.6-M1 上传资源状态 + /api/assets 客户端
│  │  ├─ twinsStore.js           # ★ P3-M1 孪生体面板状态 + API 客户端 + 导入导出
│  │  ├─ prefabStore.js          # ★ P4-M4 Prefab/模板库状态 + 保存/实例化/ID 与内部引用改写/重命名/删除
│  │  ├─ aiStore.js              # ★ P3-AI 侧栏状态、四项能力调用、配置、诊断采集、候选择应用
│  │  ├─ aiDiff.js               # ★ P3-AI 语义 diff（按 id 匹配数组，生成易读变更行）
│  │  ├─ editorScene.js          # Babylon 编辑器视口：gizmo、选中高亮、材质覆盖、环境重建、3D 层显隐
│  │  ├─ monaco.js               # ★ P2-M3 Monaco 按需加载 + ctx.* 类型声明补全（仅开发态）
│  │  └─ defaults.js             # 节点/规则/事件默认值与 id 生成
│  └─ src\components\            # SceneTree（3D+2D 统一树）/ SceneOverlayEditor（同屏 overlay + moveable） /
│                                # AssetLibrary（资源库）/ NodeInspector / EnvironmentPanel / BindingsPanel /
│                                # RuleParams / EventsPanel（含 P2-M3 脚本编辑器弹窗）/ TwinPanel（P3-M1） /
│                                # AiAssistant（P3-AI 侧栏） / ValidationPanel / JsonPanel / ModelLibrary（P2-M2） /
│                                # Aux3DPanel / MaterialPanel+EffectsPanel（P4-M1）/ AnimationPanel（P4-M2） /
│                                # NodeInspector（P4-M4 组件列表）/ PrefabLibrary（P4-M4）/ OrchestrationPanel +
│                                # OrchActionTree（P4-M5）/ ReleasePanel（P4-M6）/ GovernancePanel（M3）/ AnalysisPanel（M4）/
│                                # SimulationPanel（M5）/ AdvancedEditorModal / JsonCodeModal
├─ dist\releases\                # ★ P4-M6 发布产物：<id>.zip（下载包）/ <id>.log / <id>\（打包 stage）
├─ widget\
│  ├─ template.html              # Widget HTML（仅 iframe 容器）
│  ├─ template.js                # 壳逻辑：尺寸 + 遥测转发 postMessage（协议 v1）
│  └─ descriptor.generated.json  # provision 生成的 Widget 类型描述（留档）
├─ simulator\
│  ├─ simulate.js                # MQTT 模拟遥测（每 2s 一组）
│  ├─ devices.json               # provision 生成的设备令牌（勿外泄）
│  └─ plc\                       # ★ M1 模拟 PLC（开源库，无真实硬件）
│     ├─ modbus-sim.mjs          # Modbus TCP 服务器（jsmodbus；保持寄存器 rpm/温度/告警）
│     ├─ opcua-sim.mjs           # OPC UA 服务器（node-opcua；ns=1;s=Pump01 变量节点）
│     └─ package.json            # 模拟器依赖（jsmodbus 5.0.0 / node-opcua 2.193.0）
├─ deploy\gateway\               # ★ M1 ThingsBoard IoT Gateway 部署
│  ├─ docker-compose.yml         # dt-tb-gateway（host.docker.internal 访问宿主模拟器）
│  ├─ Dockerfile                 # 基于 thingsboard/tb-gateway:3.7.2，固定 asyncua==1.1.5（见 M1 章节）
│  ├─ config\tb_gateway.example.yaml  # 网关配置模板（令牌占位；真实 yaml 由脚本写入、被 gitignore）
│  ├─ config\modbus.json         # Modbus connector：从站/寄存器/遥测映射
│  └─ config\opcua.json          # OPC UA connector：server/mapping/identifier 节点映射
├─ backups\                      # 数据库备份（.dump，自定义格式）
├─ tools\
│  ├─ gen-sample-glb.mjs         # 纯 Node 生成示例机器人模型 robot.glb（P2-M2）
│  ├─ gen-pulse-gltf.mjs         # ★ P4-M2 生成带 AnimationGroup 的 pulse.gltf（glTF 轨道 E2E 用）
│  ├─ gen-builtin-prefabs.mjs    # ★ P4-M4 生成内置模板（泵组/储罐组）+ manifest + 缩略图
│  ├─ mock-openai\server.mjs     # ★ P3-AI 测试用本地 Mock OpenAI（固定样例，不访问外网）
│  ├─ governance-worker.mjs      # ★ M3 治理 worker（--once 单轮 / 默认常驻，--interval 毫秒）
│  ├─ analysis-worker.mjs        # ★ M4 分析 worker（--once 单轮 / 默认常驻 3000ms，--interval 毫秒；每轮从磁盘读配置）
│  └─ verify\                    # 无头 Chrome 验证（dashboard / runtime / studio / twin / linkage / ai /
│                                # animation / render / effects / unity / prefab / gateway / model-formats / governance / analysis / simulation 等 27 套，入口 logs/regression）
├─ docs\environment-check.md     # 环境检查记录
├─ docs\editor-fields.md         # ★ P1 编辑器 v0 面板字段清单（Studio 输入）
├─ reference\                    # 官方 compose / demo 仪表盘格式参考
└─ logs\                         # 运行日志、pid 文件、密码文件、验证截图（p1-*.png）
```

## 数据链路

```
模拟器 (MQTT 每 2s)
  → ThingsBoard 设备遥测 (Motor-01 / Pump-01 / Tank-01)
  → Dashboard 上「数字孪生 3D 视口」Widget 壳订阅 3 个数据源
  → postMessage({ protocol: 1, type: 'tb-telemetry', ts, entities })
  → iframe 内 Runtime SPA：
       scene.json 决定 节点/环境/绑定/事件/Overlay
       bindings 引擎按 rules + batchRules 驱动动画：
         spin  = rpm 控制旋转速度
         heat  = temperature 冷(蓝)→热(红)色渐变
         blink = alarm 触发自发光闪烁
         level = level(0~100) 控制液柱高度
         property/color = 通用属性映射与色带（schema 已支持）
```

对象选中：鼠标点击设备体块 → 高亮 + 右侧面板显示实时值；`Esc` 或点击空白取消。
`?embed=1` 隐藏非必要 HUD 并适配 Widget；`?debug=1` 动态加载 Babylon Inspector（选中/变换/材质调试）。

数据治理链路（M3，旁路预处理，不改动原始遥测与既有订阅）：

```
TB 原始遥测 <key>（设备原始数据，保持不动）
  → 治理 worker（tools/governance-worker.mjs，常驻每 3s / --once / Studio「治理一次」/ MCP 同款 TB REST）
       规则管线（按 设备+key 匹配规则，逐点顺序执行）：
         ① 单位换算    v' = round6(v * scale + offset)
         ② 时间戳对齐   ts' = floor((ts + skewMs) / bucketMs) * bucketMs；同 ts 保留最后一条（去重）
         ③ 异常值过滤   越界 min/max 或 |v - lastValid| > maxDelta → 丢弃（计异常）
         ④ 死区过滤     |v - lastEmitted| <= abs（或 pct% × |lastEmitted|）→ 抑制（计死区）
  → 仅把新产生的治理点（水印 lastEmittedTs 之后）以 gov_<key> 回写 TB 同设备遥测
  → data/governance/quality.json（质量统计）与 state.json（水印/最后输出值）
  → Studio「数据治理」页签 / GET /api/governance/quality（缺失率 / 异常率 / 死区率 / 最后更新时间 / 陈旧）
```

分析链路（M4，**只读**旁路：只读 TB 原始遥测与 `gov_*`，不回写 TB、不修改 `data/governance`）：

```
TB 遥测：gov_*（M3 治理产物）与原始遥测 key（只读，按 设备/规则/关注测点 拉取最近窗口）
  → 分析 worker（tools/analysis-worker.mjs，常驻每 3s / --once / Studio「分析一次」/ POST /api/analysis/run）
       ① 阈值告警状态机（按 规则id@设备 维护水位 lastTs，仅处理 ts > lastTs 的新点；重复执行幂等）：
            idle --条件满足--> pending(记 pendingSinceTs) --持续 ≥ forMs--> firing（建告警 + alarm.triggered）
            firing --条件仍满足--> 累计 last/peak/min/samples；--非满足但未达回差--> 保持 firing；
            firing --满足恢复条件（含回差）--> resolved（resolvedAt/resolvedValue/durationMs + alarm.resolved）→ idle
       ② 关注测点滑动窗口（锚定最新点）：count/mean/min/max/std/range/slopePerSec/changePct/trend +
            zScore/zAnomaly + lastJumpPct/spike/spikes + forecast(线性回归外推 value/deltaPct/ma) + stale
       ③ 告警事件 → 匹配钩子（on / levels / devices / rules）→ notify 通知记录 / webhook（仅 127.0.0.1|localhost）/ script（node:vm 沙箱 500ms）
  → data/analysis/{state,alarms,metrics,events,notifications}.json（default 租户工作区）
  → Studio「分析」页签（告警 / 趋势 / 规则 / 事件）/ GET /api/analysis/* / MCP analysis.query（只读）
```

仿真链路（M5，**只读**旁路：只读 TB 遥测 `gov_*` 与 `data/governance/registry.json`，不回写 TB、不改治理/分析数据；产物只写 `data/simulation/`）：

```
What-if 推演（POST /api/simulation/whatif 或 Studio「运行推演」）：
  TB 遥测 gov_<key>（按 设备+测点 拉近窗，锚定最新点为 k=0）→ 基线驱动 baseDrive 由首点值与近窗斜率反推
    → 场景驱动 scnDrive：state=off→0 / drive / baseDrive×driveScale+driveDelta（再 clamp 0..100）
    → 内置一阶惯性模型（thermal/speed/pressure）或外接 HTTP 适配器（dt-simulation-adapter/v1，仅回环）
    → 基线 vs 场景逐步曲线（steps+1 点）+ 终值/Δ/Δ%/最大偏差/阈值首次穿越/预警
    → 事件 sim.run.completed + 各 sim.alert → 匹配钩子（notify 通知 / 回环 webhook）
  → data/simulation/{runs,notifications}.json（≤30 / ≤200）→ Studio「仿真 · 推演」曲线与数值对比
离线回放（GET /api/simulation/replay，只读不落盘）：
  TB 遥测 gov_<key>（from/to 或 windowMs 窗口）→ 按 replayMaxPoints 等距抽稀 + 中位步距 stepMs + 统计 stats
    → 叠加 registry.json 的 设备→场景→节点 绑定 → Studio「仿真 · 回放」按时间轴（80ms tick，1–8 倍速/暂停/停止/拖动）
    → 3D 节点橙色高亮（setReplayHighlight）+ 浮动读数标签（节点屏幕投影）
```

## M1：接入扩展（Modbus / OPC UA 网关，2026-12）

在既有 MQTT 直连链路之外，新增 ThingsBoard IoT Gateway 路线接入工业协议；
用开源库在本地模拟 PLC，无真实硬件完成链路级验证：

```
modbus-sim.mjs (127.0.0.1:5020, jsmodbus) ──┐
                                            ├─ dt-tb-gateway 容器（tb-gateway 3.7.2）
opcua-sim.mjs  (127.0.0.1:4840, node-opcua) ┘   ├─ Modbus connector（2s 轮询保持寄存器）
                                                └─ OPC UA connector（1s 订阅变量节点）
        │ MQTT :1883（Gateway 设备 accessToken）
        ▼
ThingsBoard 3.9.1 ── 首次上报自动创建设备 Modbus-Motor-01 / Opcua-Pump-01
        │ 仪表盘「接入实验室 · 网关链路」→ 3D 场景 Widget
        ▼
Viewer（scenes/gateway-lab.scene.json）：
  motor01 ← Modbus-Motor-01 · pump01 ← Opcua-Pump-01 · tank01 ← Tank-01（MQTT 直连不受影响）
```

### 选型

| 环节 | 方案 | 说明 |
| --- | --- | --- |
| 网关 | ThingsBoard IoT Gateway 3.7.2（官方镜像 `thingsboard/tb-gateway`） | 与平台同源，Modbus/OPC UA connector 官方维护，不造轮子 |
| 镜像修正 | `deploy/gateway/Dockerfile`：`pip install asyncua==1.1.5` | 3.7.2 镜像内置 asyncua 2.2.0，与该版本 OPC UA connector 不兼容（`protocol.state` 变枚举后 `== 'open'` 永不成立 → 连接被判失败、每 ~120s 重连、设备不上线）。固定回 connector 编写时的 1.x API 即恢复，不改任何产品/connector 代码 |
| Modbus 模拟器 | jsmodbus 5.0.0 | 保持寄存器 0=rpm、1=温度(°C)、2=告警(0/1) |
| OPC UA 模拟器 | node-opcua 2.193.0 | `ns=1;s=Pump01` 对象 + PumpRpm / PumpTemperature / PumpAlarm 变量 |

### 设备与遥测映射

| TB 设备 | 协议 | 来源 | 遥测键 |
| --- | --- | --- | --- |
| Modbus-Motor-01 | Modbus TCP | 5020 · unit 1 · FC3 地址 0..2 · 2s 轮询 | rpm / temperature / alarm |
| Opcua-Pump-01 | OPC UA | opc.tcp://…:4840 匿名 · 订阅 Pump01 子节点 · 1s | rpm / temperature / alarm |
| Tank-01 | MQTT（原有直连） | `simulator/simulate.js` | level / temperature |

字段级配置见 `deploy/gateway/config/modbus.json` 与 `opcua.json`。
新版 OPC UA connector schema 要点：`mapping` 是**顶层键**（不再位于 `server` 内）、
`deviceNodePattern` 用浏览路径（`Objects\\.Pump01`，`\\.` 分隔）、timeseries 条目用
`{"key":"rpm","type":"identifier","value":"ns=1;s=PumpRpm"}`。

### 启动 / 停止（完整链路）

```powershell
npm run sim:modbus         # 5020 模拟 PLC（前台运行，Ctrl+C 停止）
npm run sim:opcua          # 4840 模拟 PLC
npm run gateway:provision  # 首次：确保 Gateway 设备 + 令牌 + 实验室仪表盘（幂等，可重复跑）
npm run gateway:up         # 构建本地镜像并启动 dt-tb-gateway（首次构建约 1 分钟）
# 浏览器打开 http://localhost:8080 → 仪表盘 → 「接入实验室 · 网关链路」
npm run gateway:down       # 停止网关（不关闭模拟器，不影响 TB 与既有 MQTT 链路）

# 改 connector 配置后生效：
docker compose -f deploy\gateway\docker-compose.yml restart tb-gateway
```

说明：

- 网关经 `host.docker.internal` 单向访问宿主模拟器；MQTT 连宿主 TB 1883。
- 网关 accessToken 由 provision 脚本写入 `deploy/gateway/config/tb_gateway.yaml`（已被 `.gitignore` 排除，勿外发）。
- 网关设备节点文件 `connected_devices.json` 首次加载会报一次 JSON 解析错误（空文件），随后自建，属正常。

### 安全边界

- 网关令牌、`data/auth/`、`logs/.auth-initial-passwords.json` 等敏感资产均在根 `.gitignore` 排除。
- 模拟器默认只监听宿主回环（127.0.0.1），未对局域网开放。
- OPC UA 模拟器为无加密匿名模式，**仅限本机链路验证**；接真实设备应启用 SecurityPolicy + 证书/账号并收紧网络。
- 网关容器仅挂载 `deploy/gateway/config` 与 `logs`，不挂 Docker socket。


## M2：模型格式扩展（OBJ / STL / FBX / CAD→GLB / 点云，2026-12）

在既有 glTF/GLB 之外，新增 4 类模型来源：OBJ、STL、FBX（Babylon 9 内置 loader）、CAD（STEP/IGES 经离线 CLI
转 GLB）、点云轻量支持（PLY/PCD/LAS，自研解析 + 抽样渲染）。Studio 模型库统一上传/列表/引用，Inspector
统一编辑；Runtime 与 Studio 共用同一加载与渲染路径（`viewer/src/runtime/models.js`）。

### 选型（许可与理由）

| 格式 | 方案 | 版本 | 许可 | 说明 |
| --- | --- | --- | --- | --- |
| glTF/GLB（已有） | `@babylonjs/loaders/glTF` | 9.39.0 | Apache-2.0 | 保持不变，兼容层 `gltf.js` 保留 |
| OBJ | `@babylonjs/loaders/OBJ`（Babylon 内置） | 9.39.0 | Apache-2.0 | 零新增依赖；只读几何（`v/vt/vn/f`），不加载伴随 `.mtl`/贴图 |
| STL | `@babylonjs/loaders/STL`（Babylon 内置） | 9.39.0 | Apache-2.0 | 二进制 / ASCII 均可；无颜色、无单位信息 |
| FBX | `@babylonjs/loaders/FBX`（Babylon 9 内置纯 TS 加载器） | 9.39.0 | Apache-2.0 | 静态几何/法线/顶点色/基础材质/层级；不支持动画、蒙皮、约束（无需再装社区包，规避 GPL 类许可） |
| CAD STEP/IGES | `occt-import-js`（OpenCASCADE WASM）+ `tools/convert-cad.mjs` 离线 CLI → GLB | 0.0.23 | LGPL-2.1 | 仅根 `devDependencies`，独立命令行进程，**不进入** viewer / studio / mcp 的运行时与构建产物；GPL/AGPL/BSL 方案全部排除 |
| 点云 PLY/PCD/LAS | `viewer/src/runtime/pointcloudParse.js`（自研）+ `pointcloud.js`（Babylon Points） | — | 项目代码 | 零第三方依赖、按 `maxPoints` 抽样渲染；不引入 three.js / potree 这类大依赖或第二套引擎 |

CAD 方案评估记录（未采用项）：

- FreeCAD 无头转换（LGPL-2.1+）：可行但需安装/携带约 1GB 运行时，违背「不装管理员软件、发布包不带重工具」约束；
- OpenCASCADE 原生绑定：需编译分发，成本高；
- assimp（BSD-3）：不支持 STEP/IGES 实体曲面（仅网格格式），不满足；
- **选定 occt-import-js**：OpenCASCADE 官方 WASM 编译，npm 即装即用、离线、输出确定性（同输入重复执行字节一致）。

### Schema v2.0（向后兼容 v1~v1.9）

- `version` 枚举扩为 `[1, 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9, 2]`；JSON 数字里 `1.10 === 1.1`，
  无法表示 1.10，因此新版本直接记为 **2.0**（`2` 与 `2.0` 等价）。
- `nodes[].kind` 新增 `obj` / `stl` / `fbx` / `pointcloud`（旧 `kind` 与旧场景语义、校验规则不变）：
  - `obj | stl | fbx`：`{ url, unitScale? }`，`unitScale` 默认 1（模型按米导出时无需设置；mm→`0.001`、cm→`0.01`）；
  - `pointcloud`：`{ url, format?, pointSize?, maxPoints? }`。`format` 可省略（`ply`/`pcd`/`las`，运行时先嗅探文件头魔数再按扩展名）；
    `pointSize` 1~20（默认 2）；`maxPoints` 默认 150000、硬上限 2000000（非法值回落默认）。
- Studio 添加非 gltf 模型节点时自动 `ensureV20(scene)` 将 `scene.version` 升到 2.0；`gltf` 节点沿用 v1.2 逻辑不改写场景版本。
- 演示场景：`viewer/public/scenes/model-formats.scene.json`（version 2.0；glTF 鸭子 + OBJ 闸阀 + STL 叶轮 + FBX 控制柜 +
  STEP 转 GLB 橙色立方体 + IGES 转 GLB 灰蓝立方体 + PLY 储罐 / PCD 螺旋盘管 / LAS 堆场+储罐点云，共 9 个模型节点）。

### Studio：模型库与 Inspector

- 模型库（左侧）展示 `/api/models` 列表（新增 `format` 字段 + `.model-fmt` 格式徽标 GLB/GLTF/OBJ/STL/FBX/PLY/PCD/LAS），
  支持上传与「+ 引用」；上传 input `accept=".glb,.gltf,.obj,.stl,.fbx,.ply,.pcd,.las"`。
- 上传校验（`studio/vite.config.js` 中间件，服务端强制）：文件名白名单（仅字母数字 `._-`，防路径穿越）→
  体积上限（网格 20MB / 点云 50MB）→ 内容校验（OBJ 需 `v`+`f` 行、STL 二进制长度或 ASCII `solid/facet/endsolid`、
  FBX 需 `Kaydara FBX Binary` 头或 ASCII `FBX` 头、PLY 需 `ply` 魔数 + `end_header`、PCD 需 `VERSION/FIELDS/POINTS/DATA`、
  LAS 需 ≥227 字节头 + `LASF` 魔数）。不合法返回 400 + 中文原因且不落盘；超限直接拒绝并断开连接（不写文件）。
  通过后同时写 `viewer/public/models` 与 `viewer/dist/models`（返回 `written[]`），5180 静态服务立即可用。
- 「+ 引用」按扩展名建节点（OBJ/STL/FBX → `obj/stl/fbx`，PLY/PCD/LAS → `pointcloud`，GLB/GLTF → `gltf`），
  ID 由文件名派生（去扩展名、非法字符转 `-`、冲突两位递增，如 `m2-valve.obj → m2-valve01`），默认位置 `[-7,0,6]` 并选中。
- Inspector：非 gltf 模型统一显示「OBJ/STL/FBX/点云」区块（`data-testid="insp-section-model"`）——URL 可改；
  OBJ/STL/FBX 显示 `unitScale`；点云显示 `pointSize`（1~20）与 `maxPoints`（1000~2000000），修改后自动重新预加载/抽样并重建实例。
  gltf 保留 `insp-section-gltf` / `gltf-url` / `gltf-unit` 旧 testid 兼容。
- 兜底：URL 不存在或解析失败 → 红色线框占位盒（`<id>.fallback`）+ console.warn，不阻断场景；恢复有效 URL 后自动还原。

### 点云轻量渲染（PLY / PCD / LAS）

- 解析支持：PLY `ascii` / `binary_little_endian` / `binary_big_endian`；PCD `ascii` / `binary`（`FIELDS x y z [rgb|rgba]`）；
  LAS 1.0–1.4 点格式 0/1/2/3/6/7/8（RGB：2/3/7/8；无 RGB 时按高程色带着色）。
  **明确不支持**（给出中文报错）：PCD `DATA binary_compressed`、LAZ 压缩变体（点格式字节压缩位）→ 需另存为 ascii/binary 或解压为标准 `.las`。
- 抽样：`stride = ceil(total / maxPoints)`，等间隔抽取，`sampled = min(maxPoints, ceil(total / stride))`；
  默认 `maxPoints = 150000`，硬上限 2,000,000。示例：320000 点 LAS（约 8MB）默认 stride 3 → 抽样 106667 点；
  `maxPoints = 40000` → stride 8 → 40000 点；14000 点 LAS 在 `maxPoints = 5000` 下 stride 3 → 4667 点。
- 渲染：单个 Babylon `Mesh`（仅 Position + RGBA 顶点色、无索引）+ `StandardMaterial`（`pointsCloud=true` 即 PointFillMode、
  `disableLighting`、`emissiveColor` 白色作顶点色乘子、`pointSize`）。`root.metadata.pointCloud` 记录
  `{format,total,sampled,stride,maxPoints,hasRgb}`；Runtime 汇总到 `modelStats` 与 `document.body.dataset.pointcloud*`，
  `document.body.dataset.modelKinds` 形如 `gltf:3/3,obj:1/1,stl:1/1,fbx:1/1,pointcloud:3/3`。
- 坐标：按文件原坐标读取，不做 Z-up→Y-up 自动转换；Z-up 点云可在节点 `transform.rotation` 里绕 X 轴转 `-π/2`。
- 实现要点（Babylon 9，已封装在 `pointcloud.js`）：无索引网格必须设置 `mesh.isUnIndexed = true`，否则 `_draw()` 守卫会跳过绘制；
  `disableLighting` 后 `emissiveColor` 为黑会导致整体全黑，需设为白（`finalDiffuse = clamp(0 + emissive) * baseColor(含顶点色)`）。

### CAD 离线转换（STEP / IGES → GLB）

```powershell
# 用法：node tools/convert-cad.mjs <input.stp|.step|.igs|.iges> <output.glb> [--up y|z] [--scale 1]
node tools/convert-cad.mjs samples/m2/cad/cube.stp viewer/public/models/m2-cad-step.glb --up z --scale 0.006
node tools/convert-cad.mjs samples/m2/cad/cube-10x10.igs viewer/public/models/m2-cad-iges.glb --up y --scale 0.16
# 或 npm run convert:cad -- samples/m2/cad/cube.stp out.glb --up z --scale 0.006
```

- 只接受 `.stp/.step/.igs/.iges`，输出 GLB 2.0（网格 + 顶点法线 + 每面颜色）；确定性输出，重复执行字节一致。
- `--up z` 将 Z-up 源模型转成场景的 Y-up 并落到 `y=0` 地面；`--scale` 统一换算到米（按源文件单位选，如 STEP 常为 mm）。
- 无参数退出码 1 并打印用法；转出的 GLB 与其它 glTF 模型完全同路径（模型库上传/引用，`kind:"gltf"`）。

### 样例与来源

- 自造样例（固定种子、程序化生成、本项目原创）：`npm run samples:m2` → `viewer/public/models/` 下
  `m2-valve.obj`（手轮闸阀）、`m2-impeller.stl`（离心叶轮）、`m2-cabinet.fbx`（控制柜）、
  `m2-scan.ply`（18000 点储罐）、`m2-scan.pcd`（12000 点螺旋盘管）、`m2-scan.las`（14000 点堆场+储罐）。
- 开源 CAD 输入：`samples/m2/cad/cube.stp`、`cube-10x10.igs` 取自 `occt-import-js@0.0.23` 包内测试文件
  （上游 GrabCAD，随包 `*.source.txt` 记录出处），转换成品为 `viewer/public/models/m2-cad-step.glb` / `m2-cad-iges.glb`。
- 每个样例的内容、生成函数、来源与许可明细见 `samples/m2/SOURCES.md`。

### 一键验证

```powershell
npm run verify:models   # tools/verify/verify-model-formats.mjs
# 或浏览器查看演示场景：http://127.0.0.1:5180/?demo=1&scene=/scenes/model-formats.scene.json
```

### 说明与限制（M2）

- OBJ 只加载几何，不解析伴随 `.mtl`/贴图（需材质请先转为 GLB）；STL/FBX 无单位信息，非米制模型导入后需手工设 `unitScale`。
- FBX 仅支持静态几何/法线/顶点色/基础材质与层级，不支持动画、蒙皮、约束、混合形状；二进制 7.x 与 ASCII 7.x 已样例验证，6.x 老格式未验证。
- 点云仅按 XYZ + RGB 渲染（无 RGB 用高程色带），不支持强度/分类/法线等属性着色；不支持 `binary_compressed` PCD 与 LAZ；
  无流式/八叉树 LOD，靠 `maxPoints` 抽样控量，但原始文件仍受 50MB 上传上限约束（≤200 万点硬上限）。
- 模型节点（含点云根节点）复用现有节点变换/可见性/选中/事件/绑定与材质覆盖机制；点云使用材质库/覆盖材质时顶点色与 `baseColor` 相乘。
- CAD 仅在开发机离线转换（`occt-import-js` 为 LGPL-2.1 `devDependency`，不随 viewer/studio/mcp 产物分发）；
  仅输出网格化几何，不保留装配层级/参数化特征；`--up`/`--scale` 需按源文件约定人工指定。


## M3：数据治理（服务端预处理层 + 注册表 + 版本快照，2026-12）

在「接入 → 模型格式」之后补齐数据可信底座：把 TB 里的原始遥测经过**可配置规则**清洗后以 `gov_<key>` 回写同设备，
并给出质量统计、资产注册表与版本快照，做成可演示的最小闭环。实现为**零第三方依赖**的服务端模块
`studio/server/governance.mjs`（挂载于 Studio Vite 中间件 `/api/governance/*`）+ 独立 worker `tools/governance-worker.mjs` +
初始化脚本 `scripts/provision-governance.mjs` + Studio 右侧「数据治理」页签（`GovernancePanel.vue`）。

### TB 原生 vs 自建（分工）

| 能力 | 归属 | 说明 |
| --- | --- | --- |
| 设备 / 资产实体、`Asset --Contains--> Device` 关系 | **TB 原生** | 设备沿用 TB；注册表在 TB 侧创建/复用 `Asset(type=equipment)` 并维护 `Contains(COMMON)` 关系，删除资产时同步删关系与 Asset |
| 遥测存储与查询 | **TB 原生** | 原始遥测原样保留；治理结果写回**同设备**的新遥测键 `gov_<key>`；读写全走 TB REST（见下方接口） |
| 清洗规则（单位换算 / 时间戳对齐 / 异常值 / 死区） | 自建（服务端预处理层） | 纯函数管线 `applyPipeline`，规则在 `data/governance/rules.json`；不走 TB 规则链，避免 JS 节点分散难配置、难版本化 |
| 质量统计（缺失率 / 异常率 / 死区率 / 最后更新 / 陈旧） | 自建 | 每轮治理落 `quality.json`，`GET /api/governance/quality` 可按 device / key / ruleId 查询 |
| 资产注册表（设备↔资产↔场景节点↔模型） | 自建映射 + TB 同步 | `registry.json` 为映射真源；TB 侧资产 ID（`tbAssetId`）回填注册表 |
| 版本快照 / 恢复 | 自建 | `data/governance/versions/`；场景保存钩子（`POST /api/scene`）自动记录快照 |
| 调度 | 自建 worker | 常驻 `npm run governance:run`（默认 3s 一轮）或 `--once` / Studio「治理一次」/ `POST /api/governance/run` |

### 规则模型与清洗管线

`data/governance/rules.json`：`{ schemaVersion: 1, defaults: { windowMs, expectedIntervalMs, outputPrefix }, rules: [...] }`，规则上限 100 条；
保存时整文档校验（`PUT /api/governance/rules` 或 Studio 规则 JSON 编辑器），非法返回 400 + `errors[]` 中文原因且不落盘。

```json
{
  "id": "r-demo-temp",                      // [A-Za-z0-9][A-Za-z0-9._-]{0,63}，唯一
  "name": "演示传感器温度（0.1°C→°C · 全管线）",
  "enabled": true,
  "device": "Gov-Demo-01",                  // TB 设备名；"*" 表示全部设备
  "key": "temperature",                     // 源遥测键
  "outputKey": "gov_temperature",           // 默认 defaults.outputPrefix + key，不得等于 key
  "unit": { "scale": 0.1, "offset": 0, "from": "0.1°C", "to": "°C" },   // 可空；scale 非 0 有限，offset 有限
  "timestamp": { "bucketMs": 1000, "skewMs": 0 },                        // 可空；bucketMs 1..3600000，skewMs ±86400000
  "outlier": { "min": -40, "max": 120, "maxDelta": 20 },                 // 可空；至少一项，min<max，maxDelta>0
  "deadband": { "abs": 0.5, "pct": null },                               // 可空；至少一项，abs≥0，pct 0..100
  "windowMs": 20000,                        // 质量统计窗口 1000..86400000（默认 60000）
  "expectedIntervalMs": 2000                // 期望采样间隔 100..3600000（默认 2000）
}
```

管线顺序（逐点、按时间升序）：**① 单位换算** `v' = round6(v*scale+offset)` → **② 时间戳对齐** `ts' = floor((ts+skewMs)/bucketMs)*bucketMs`（ts 变化计 `aligned`；同 ts 保留最后一条计 `deduped`）→
**③ 异常值过滤** 越界 `min/max` 或 `|v - 上一有效点| > maxDelta` 丢弃（计 `anomaly`）→ **④ 死区过滤** `|v - 上次输出值| <= abs`（或 `pct% × |上次输出值|`）抑制（计 `deadband`）。通过者为 `governed` 并回写 `emitted[]`。
每条规则按 `规则id@设备名` 在 `state.json` 记水印 `{lastEmittedTs, lastEmittedValue}`：每轮只回写 `ts > 水印` 的新治理点（重复执行幂等），回写失败的设备不推进水印；跨窗口时用上次输出值作为死区基线。

**演示全管线**：`Gov-Demo-01` 注入 10 个 `temperature` 点（`0.1°C`、含重复/乱序/超量程/跳变/死区）→ 治理后 `gov_temperature` 恰为 5 点（`23.5, 25, 26.2, 25.1, 24.5`，对齐到整秒桶），原始遥测仍 10 点未动。

### 质量统计（`GET /api/governance/quality?device=&key=&ruleId=`）

- 每次治理落 `data/governance/quality.json`：`{ schemaVersion, updatedAt, lastRun, items[] }`；`lastRun` 含 `trigger/ok/durationMs/devices/rules/enabledRules/written/observed/governed/anomaly/deadband/aligned/deduped/missingRules/fetchErrors/writeErrors`。
- 每条启用规则一条 item：`ruleId, ruleName, device, key, outputKey, unit, windowMs, expectedIntervalMs, expected, observed, governed, anomaly, deadband, aligned, deduped, missing, missingRate, anomalyRate, deadbandRate, windowStartTs, windowEndTs, lastRawTs, lastGovernedTs, lastGovernedValue, stale, ageMs, updatedAt`。
- 口径：以该键**最新原始点时间戳**为锚（`anchor`），窗口 `[anchor-windowMs, anchor]`；`expected = floor(windowMs / expectedIntervalMs) + 1`；
  `missing = max(0, expected - observed)`；`missingRate = missing/expected`；`anomalyRate = anomaly/observed`；`deadbandRate = deadband/observed`（均保留 6 位）；
  `ageMs = now - lastRawTs`；`stale = ageMs > max(3 × expectedIntervalMs, 5000)`；窗口内无点时 `observed=0, missingRate=1, stale=true, lastRawTs=null`。
- 读取时按数据时间计算不依赖缓存；`total` 为过滤后条数。种子含 7 条规则：`Gov-Demo-01/temperature`（全管线演示）+ 6 条实时规则
  （`Modbus-Motor-01` rpm/temperature、`Opcua-Pump-01` rpm/temperature、`Tank-01` level/temperature），窗口 60s / 期望 1~2s。

### 元数据与资产注册表（`/api/governance/registry`）

- 字段：`code`（`[A-Za-z0-9][A-Za-z0-9._-]{1,47}`，`id = code.toLowerCase()`）、`name`（≤60）、`category`、`deviceName`、`deviceId`、`tbAssetId`、
  `scene: { file, nodeId }`、`model: { url, format }`、`tags[]`、`createdAt/updatedAt`。
- 写入校验（全部 400 + 中文原因，非法请求不落盘、不建 TB 资产）：`deviceName` 必须存在于 TB；`scene.file` 必须是本租户场景文件且存在；
  `scene.nodeId` 必须存在于场景 `nodes[]`（递归）；`model.url` 形如 `/models/<rel>` 且 `viewer/public/models/<rel>` 存在。
- TB 同步：按 `code` 查 Asset（`name === code`），不存在则 `POST /api/asset {name: code, type: 'equipment', label: name}`；
  确保 `Asset --Contains(COMMON)--> Device` 关系存在（不重复建）；换设备时删旧关系；`POST` 响应 `tb: {deviceId, assetId, assetCreated, relationCreated, relationRemoved}`。
- 幂等：内容完全相同的重复提交返回 `{ ok: true, unchanged: true, version: null }`，不重写、不建快照；每次实际变更记录一条 `registry` 版本快照。
- 删除：`DELETE /api/governance/registry?id=` 同步删全部 Contains 关系并删 TB Asset（TB 404 忽略），返回 `tb: {assetDeleted, relationsRemoved}`；不存在 404。
- 种子 3 条：`AST-MOTOR-01`（1# 电机 · `Modbus-Motor-01` · `gateway-lab.scene.json#motor01` · `/models/m2-impeller.stl`）、
  `AST-PUMP-01`（2# 循环泵 · `Opcua-Pump-01` · `#pump01` · `/models/m2-cad-iges.glb`）、`AST-TANK-01`（3# 储罐 · `Tank-01` · `#tank01` · `/models/m2-scan.ply`）。

### 版本快照与数据溯源（`/api/governance/versions`）

- 存储 `data/governance/versions/index.json` + `<id>.json`（id 形如 `v-<base36 时间>-<6 位 hex>`，`readVersion` 白名单校验防路径穿越），最多保留 100 条，超出删除最旧。
- 三类快照：`scene`（`POST /api/scene` 保存成功后自动记录，target=场景文件名，summary `场景 <file>：nodes N · ui M · vX`；保存响应新增 `version` 字段=快照 id 或 `null`）；
  `rules`（`PUT /api/governance/rules` 实际变更时记录，summary 含 `启用 N`）；`registry`（注册表增/改/删时记录，target=`registry`）。
- 去重：同 `(type, target, tenantId)` 最新快照 `sha256` 相同则跳过（`skipped: true`，不产生新文件）。
- 恢复 `POST /api/governance/versions/restore {id}`：`scene` → 租户校验（不符 403）+ 当前 schema 校验（不符 400）+ 写 `viewer/public/scenes` 与 `viewer/dist/scenes`（存在时），并再记录一条 `恢复自 <id>（原快照 <ts>）` 快照；
  `rules` → 校验后 `saveRulesDoc` 并记录 `恢复自` 快照；`registry` → 400 `registry 快照仅支持查看，不支持恢复（注册表需同步 TB 资产）`；其他类型 400。
- 列表 `GET /api/governance/versions?type=&target=&limit=` 按租户过滤（非 superadmin 仅见 `tenantId || 'default' === ctx.tenantId`），最新在前；`GET/DELETE /api/governance/versions/<id>` 查看详情/删除；不存在或 id 非法 404。

### API 一览（挂载于 Studio 5190，鉴权同 P5）

| 方法与路径 | 权限 | 说明 |
| --- | --- | --- |
| `GET /api/governance/rules` | viewer | `{ok, doc, defaults, rules, errors, file}` |
| `PUT /api/governance/rules` | editor（+CSRF） | body 为规则文档或 `{doc}`；200 `{ok, doc, rules, version}`；非法 400 `{ok:false, error:'规则校验失败', errors[]}` |
| `POST /api/governance/run` | editor（+CSRF） | 立即执行一轮，body 可选 `{trigger}`（默认 `api`，Studio 传 `studio`）；200 `{ok:true, run}`；TB 读写失败 502 `{ok:false, error, run}` |
| `GET /api/governance/quality?device=&key=&ruleId=` | viewer | `{ok, updatedAt, lastRun, total, items}` |
| `GET /api/governance/registry` | viewer | `{ok, assets}` |
| `POST /api/governance/registry` | editor（+CSRF） | 200 `{ok, asset, tb, version, unchanged?}`；TB 不可达 502 `注册表同步失败：…` |
| `DELETE /api/governance/registry?id=` | editor（+CSRF） | 200 `{ok, removed, tb, version}`；不存在 404 |
| `GET /api/governance/versions?type=&target=&limit=` | viewer | `{ok, total, items}`（items 不含 content） |
| `GET /api/governance/versions/<id>` | viewer | `{ok, version}`（含 `content`） |
| `POST /api/governance/versions/restore` | editor（+CSRF） | `{id}`；见上节 |
| `DELETE /api/governance/versions/<id>` | editor（+CSRF） | `{ok, deleted}` |
| 其它 `/api/governance/*` | — | 404 `未知治理 API` |

未登录一律 401；viewer 只读（写方法 403）；写方法需 `x-dt-studio: 1` 或同源 Origin（CSRF）。TB 令牌由服务端内存持有（30 分钟缓存，不落盘），
登录优先级：`logs/.tenant-password` → 环境变量 `TB_ADMIN_PASSWORD` → 默认值（与既有 verify 一致）。

### worker 与调度（`tools/governance-worker.mjs`）

```powershell
npm run governance:provision   # 幂等：Gov-Demo-01（type=governance-demo，令牌写 logs\.gov-demo-device.json）+ 种子规则合并 + 3 条注册表/TB 资产
npm run governance:once        # 单轮治理：stdout 最后一行为 run JSON（exit 0/1），trigger=worker-once
npm run governance:run         # 常驻：启动即跑一轮（worker-startup），之后每 --interval 毫秒（默认 3000，最小 500）
node tools/governance-worker.mjs --interval 5000   # 自定义间隔；SIGINT/SIGTERM 优雅退出
```

每轮日志一行：`[iso] ok=… rules=… devices=… observed=… governed=… written=… anomaly=… deadband=… aligned=… deduped=… Nms`；
`missingRules`（设备不存在）/`fetchErrors` / `writeErrors` 非空时 `ok=false`（exit 1）。worker 每轮从磁盘读规则与状态（不缓存），
所以 Studio 保存规则/资产后下一轮立即生效。`governance:provision` 的 `Gov-Demo-01` 仅用于演示全管线：`logs/.gov-demo-device.json`
存有该设备 Access Token（在 `logs/` 下被 `.gitignore` 排除），verify 用它经 `POST /api/v1/{token}/telemetry` 注入确定性测试点。

### Studio「数据治理」页签（`studio/src/components/GovernancePanel.vue`）

右栏新增「数据治理」页签（3D / 2D / 统一视图三处 Tab 均有），四个子页签：

- **规则**（`规则 7`）：规则卡片展示 `设备 · key → outputKey` 与各阶段摘要（单位/对齐/异常/死区/窗口），开关后「保存启用状态」→ 产生版本快照并提示快照 id（内容未变提示不产生快照）；
  「治理一次」手动执行并提示 `治理完成：规则 R · 设备 D · 观测 O · 写入 W 点 · 异常 A · 死区 B（ms）`；「刷新」重载四路数据；
  「JSON 编辑」展开多行 JSON 文本框，「应用 JSON」整文档校验（非法显示错误列表且不落盘），「重置为当前规则」还原编辑区。
- **质量**（`质量 7`）：每规则一行卡片：观测/治理/异常率/缺失率/死区/对齐/去重计数，最后原始时间、最后治理时间与值；`新鲜`/`陈旧` 徽标按 `stale` 显示；「刷新质量」与 `updatedAt`/`lastRun` 摘要。
- **注册表**（`注册表 3`）：资产卡（code、名称、分类、TB Asset id、设备、场景节点、模型、标签），新增表单（编码/名称/分类/设备下拉来自 `/api/tb/devices`、场景下拉来自 `/api/scenes`、节点/模型/标签），删除需确认；保存后提示 TB 资产/关系是否新建及版本 id。
- **版本**（`版本 N`）：类型过滤（全部/scene/rules/registry）、刷新、每条显示类型/目标/时间/摘要/sha256 前 12 位/操作者；`scene` 与 `rules` 行有「恢复」（需确认，恢复后提示新快照 id），全部行有「删除」；注册表行不提供恢复。
- 面板通过 `document.body.dataset.{govRules,govQuality,govAssets,govVersions,govLastRun}` 暴露当前计数与更新时间（供 E2E 与调试）。

### 数据文件与依赖

- `data/governance/{rules.json, registry.json, quality.json, state.json, versions/index.json, versions/<id>.json}`：写盘用「临时文件 + rename」原子替换；**不含敏感信息**（无令牌/密码）。
- `logs/.gov-demo-device.json`：演示设备令牌（敏感，位于已 gitignore 的 `logs/`）。
- 依赖：服务端/worker/脚本 **零新增依赖**（仅 Node 内置 `fetch`/`crypto`/`fs`）；`occt-import-js` 等 M2 依赖无变化。

### 一键验证（M3）

```powershell
npm run governance:provision   # 幂等初始化（已在真机环境执行：rules=7、registry=3、device=Gov-Demo-01、versions 初始 4 条）
npm run governance:once        # 冒烟：ok=true rules=7 devices=4，实时 6 条规则 observed>0、missingRate≈0.03~0.07、stale=false
npm run verify:governance      # tools/verify/verify-governance.mjs（68 项；依赖 TB 8080、Studio 5190、模拟器/网关在跑）
# Studio 手工演示：http://127.0.0.1:5190/?scene=gateway-lab.scene.json → 右栏「数据治理」
```

### 说明与限制（M3）

- 定位是**服务端预处理层**而非 TB 规则链：规则集中在 `rules.json` 可校验/可版本化，TB 只承担实体、关系与遥测存储；如需 TB 原生告警/仪表盘消费 `gov_*` 键，直接订阅即可。
- 质量统计按「锚定最新原始点的窗口」实时计算，依赖该键持续有新数据；`Gov-Demo-01` 为一次性注入的演示点，注入约 6s 后即显示 `陈旧` 属预期。
- 只处理最近 `max(windowMs)+60s`、每设备每次最多 5000 点；不做历史回填/重算；异常值 `maxDelta` 以上一有效点为基准（非滑动统计），死区 `pct` 以上次输出值为基准。
- 单位换算仅线性 `scale+offset`；时间戳对齐仅「固定分桶 + 固定偏移」，不做时钟漂移估计；`bucketMs` 过大时同桶只保留最后一条。
- 注册表 `model.url` 仅校验 `/models/<rel>` 文件存在，不解析 GLB/STL 内容；TB 侧只维护 Asset 与 Contains 关系，不写资产属性/遥测。
- 版本快照为整份内容存储（无 diff 视图）；`registry` 快照仅留痕不可一键恢复；`rules` 恢复后已删除规则的统计条目会在下一轮治理时清除；场景恢复不会触发 Runtime 热更新，刷新/重新打开场景生效。
- `data/governance/` 为单份（default 租户）非分租户目录；版本列表/恢复带租户过滤。无文件锁：Studio API 与多个 worker 进程并发写同一目录时后写覆盖先写，建议只常驻**一个** worker（每轮约 1~2s）。
- 无内置调度器：不跑 `governance:run` 时，只有 `governance:once`、`POST /api/governance/run` 或 Studio「治理一次」会刷新质量统计（陈旧判定会如实暴露未运行）。

## M4：分析（告警状态机 / 趋势统计 / 异常检测与预测 / 事件钩子，2026-12）

在「接入 → 模型格式 → 数据治理」之后补齐**分析层**：消费 `gov_*` 治理遥测与原始遥测，做规则化阈值告警、滑动窗口趋势统计、
z-score/突变异常检测与线性外推预测，并把告警状态迁移编排到通知 / webhook / 脚本，做成可演示的最小闭环。
实现为**零第三方依赖**的服务端模块 `studio/server/analysis.mjs`（挂载 Studio Vite 中间件 `/api/analysis/*`）+
独立 worker `tools/analysis-worker.mjs` + 初始化脚本 `scripts/provision-analysis.mjs` + Studio「分析」页签（`AnalysisPanel.vue`）。

### 边界：TB / 治理层 / 分析层

| 能力 | 归属 | 说明 |
| --- | --- | --- |
| 原始遥测与 `gov_*` 存储 | **TB 原生 + M3 治理** | 分析层**只读**：经同一 TB REST 客户端 `getTimeseries` 拉取，不回写任何遥测/属性，不写 `data/governance/` |
| 阈值告警规则与状态机 | 分析层（MVP 轻量优先，不用重型 ML / 规则引擎） | `data/analysis/alarm-rules.json` + `state.json`；不走 TB 规则链，避免与 M3 规则重复维护 |
| 趋势统计 / 异常检测 / 预测 | 分析层（纯函数 `computeWatchMetrics`） | 关注测点 `watches.json`，每轮落 `metrics.json`；全部为确定性数学公式（无模型文件、无训练） |
| 告警事件与钩子编排 | 分析层 | `events.json` / `notifications.json`；动作只做本机可回环的 notify / webhook / vm 沙箱脚本，不直接控制设备（无 RPC 写操作） |
| 调度 | 自建 worker | 常驻 `npm run analysis:run`（默认 3s 一轮）或 `--once` / Studio「分析一次」/ `POST /api/analysis/run` |
| 暴露给 Agent | MCP 只读工具 | `analysis.query`（`mcp/lib/tools.mjs`）→ `GET /api/analysis/{alarms,trends,events,notifications}`；不提供配置写入/触发执行工具 |

### 告警规则与状态机

`data/analysis/alarm-rules.json`：`{ schemaVersion: 1, defaults: { forMs, hysteresis }, rules: [...] }`，上限 100 条；保存整文档校验
（`PUT /api/analysis/alarm-rules` 或 Studio 规则 JSON 编辑器），非法返回 400 + `errors[]` 中文原因且不落盘。

```json
{
  "id": "a-demo-pressure-high",            // [A-Za-z0-9][A-Za-z0-9._-]{0,63}，唯一
  "name": "演示传感器压力过高",
  "enabled": true,
  "device": "Gov-Demo-01",                 // 必须是具体 TB 设备名（不支持 * 通配）
  "key": "pressure",                       // 原始遥测 key 或 gov_* 治理键
  "condition": "gt",                       // gt | gte | lt | lte | outside | inside（outside/inside 需 threshold2 且 threshold < threshold2）
  "threshold": 80,
  "threshold2": null,
  "level": "critical",                     // info | warning | critical
  "forMs": 3000,                           // 持续时间 0~3600000 毫秒；0 = 立即触发
  "hysteresis": 5                          // 回差（与 threshold 同单位），≥0
}
```

状态机（每条规则按 `规则id@设备名` 在 `state.json` 维护 `{status, pendingSinceTs, lastTs, firingAlarmId}`）：

- **水位**：只处理 `ts > lastTs` 的新点（按时间升序），处理后推进 `lastTs`；同一批数据重复 run 不重放（幂等）。状态机看的是**数据时间戳**（非运行时刻），所以可以用确定性时间序列回放。
- `idle` + 条件满足 → `forMs<=0` 直接 `firing`；否则 `pending`（记 `pendingSinceTs` = 首个满足点 ts）。
- `pending` + 条件仍满足 → 当 `p.ts - pendingSinceTs >= forMs` 时转 `firing` 并建告警（`triggeredAt=p.ts`，`conditionSinceTs=pendingSinceTs`）；条件不再满足 → 回 `idle`。
- `firing` + 条件仍满足 → 更新 `lastValue/lastTs`，`peakValue=max`、`minValue=min`、`samples++`。
- `firing` + 条件不满足 → 若满足**恢复条件**（`gt`: `v <= t - h`；`gte`: `v < t - h`；`lt`: `v >= t + h`；`lte`: `v > t + h`；`outside`: `t + h <= v <= t2 - h`；`inside`: `v < t - h || v > t2 + h`）→ `resolved`（`resolvedAt=p.ts, resolvedValue, durationMs=resolvedAt-triggeredAt`）并回 `idle`；在回差带内 → 保持 `firing` 并继续累计。
- 告警记录（`alarms.json.records`，≤500，最新在前）：`id, ruleId, ruleName, device, key, level, condition, threshold, threshold2, forMs, hysteresis, status(active|resolved), triggeredAt, conditionSinceTs, triggeredValue, lastTs, lastValue, peakValue, minValue, samples, resolvedAt, resolvedValue, durationMs, updatedAt`。
- 种子 7 条：`a-demo-pressure-high`（Gov-Demo-01/pressure > 80，forMs 3000、回差 5、critical）+ 6 条实时规则（Modbus / Opcua 的 `gov_rpm`、`gov_temperature`，Tank-01 `gov_level` 低 18 / 高 92，forMs 5000）。

### 关注测点、趋势统计与预测

`data/analysis/watches.json`：`{ schemaVersion, defaults: { windowMs: 60000, expectedIntervalMs: 2000, zThreshold: 3, spikePct: 20, forecastHorizonMs: 10000, minSamples: 5 }, watches: [...] }`，上限 100；每条 `id, name, enabled, device, key` + 6 个参数（校验范围：`windowMs` 1000~86400000、`expectedIntervalMs` 100~3600000、`zThreshold` (0,100]、`spikePct` (0,100000]、`forecastHorizonMs` 1000~3600000、`minSamples` 2~1000）。种子 7 个：6 个实时设备的 `gov_*` 键 + `w-demo-gov-temp`（Gov-Demo-01/gov_temperature，20s 窗口、期望 10s、z 2、spike 15%）。

指标（`computeWatchMetrics`，纯函数；每轮对每个关注测点计算并写入 `metrics.json.items`）：

- 取该测点最近 `lookbackMs = max(60000, 最大 windowMs, 最大 forMs+30000) + 60000` 内的点，**窗口锚定窗口内最新点**：`[anchor - windowMs, anchor]`，`anchor = lastTs`。
- `count, firstTs/firstValue, lastTs/lastValue, mean, min, max, std`（**总体标准差** `sqrt(Σ(v-mean)²/n)`）、`range = max-min`。
- 线性回归（x = (ts - anchor)/1000 秒）：`slopePerSec`、`trend = rising | falling | flat`（`n<2` 或 `|slope|<=1e-9` 为 flat）；`changePct = (last-first)/|first| × 100`。
- **z-score**：`zScore = (last - mean)/std`（`n >= minSamples && std > 0` 才算，否则 null）；`zAnomaly = |zScore| > zThreshold`。
- **突变**：单步跳变百分比 `|v_i - v_{i-1}| / |v_{i-1}| × 100`；`lastJumpPct` 为末次跳变，`spike = lastJumpPct >= spikePct`，`spikes` 为窗口内跳变次数；`anomaly = zAnomaly || spike`。
- **预测（趋势外推）**：`forecast = { ts: lastTs + forecastHorizonMs, horizonMs, value: intercept + slope × horizonSec, deltaPct: (value-last)/|last|×100, ma: 最近 5 点均值（MA5）, method: 'linear' | 'naive' }`（`n>=2` 线性回归外推；仅 1 点时 `naive` 保持最新值）。
- **陈旧**：`ageMs = now - lastTs`；`stale = ageMs > max(3 × expectedIntervalMs, 5000)`；窗口内无点时 `count=0`、统计量为 null、`trend='flat'`、`stale=true`。

### 事件、通知与钩子编排

`data/analysis/hooks.json`：`{ schemaVersion, hooks: [...] }`，上限 100；每条 `id, name, enabled, on[]（alarm.triggered / alarm.resolved）, levels[]?, devices[]?, rules[]?`（空数组 = 不过滤）+ `action`：

| action.type | 字段 | 行为 |
| --- | --- | --- |
| `notify` | `message`（≤500 字符，模板变量 `{{level}} {{device}} {{key}} {{value}} {{ruleName}} {{type}}` 等） | 写 `notifications.json.items`（`source:'notify'`） |
| `webhook` | `url`（**仅 `http://127.0.0.1` 或 `http://localhost`**，禁凭据，3s 超时） | `POST` 事件 JSON，头 `x-dt-analysis-event: alarm.triggered\|alarm.resolved`；记录 HTTP 状态与响应前 80 字 |
| `script` | `source`（≤4000 字符，`node:vm` 新上下文，**500ms 超时**） | 沙箱内仅有 `event`（深冻结只读副本，别名 `alarm`）、`log(...)`（≤20 条）、`notify(text)`（写通知，`source:'script'`）；**无 `require` / `process` / `fetch`**；非对抗恶意代码的安全边界 |

每条事件记录（`events.json.items`，≤200）：`id, type, level, device, key, ruleId, ruleName, …核心字段, at, hookResults[]`（每项 `{hookId, hookName, action, ok, ms, detail, output?}`）。
钩子失败（webhook 非 2xx / 不可达、脚本抛错或超时）**不会**让 `run.ok=false`，只计入 `hookFailures` 并在 `hookResults` 标 `ok:false`。
种子 1 条：`h-demo-notify`（on triggered+resolved，levels critical，rules `a-demo-pressure-high`，notify 模板 `[{{level}}] {{device}} {{key}}={{value}}（{{ruleName}}）· {{type}}`）。

### API 一览（挂载于 Studio 5190，鉴权同 P5）

| 方法与路径 | 权限 | 说明 |
| --- | --- | --- |
| `GET /api/analysis/alarm-rules` | viewer | `{ok, doc, defaults, rules, errors[], file}` |
| `PUT /api/analysis/alarm-rules` | editor（+CSRF） | body 为文档或 `{doc}`；200 `{ok, doc, rules, savedAt}`；非法 400 `{ok:false, error:'告警规则校验失败', errors[]}` |
| `GET /api/analysis/watches` / `PUT /api/analysis/watches` | viewer / editor | 关注测点；非法 400 `error:'关注测点校验失败'` |
| `GET /api/analysis/hooks` / `PUT /api/analysis/hooks` | viewer / editor | 事件钩子；非法 400 `error:'事件钩子校验失败'`（外部 webhook 报「回环」「http / https」、含凭据报「凭据」） |
| `POST /api/analysis/run` | editor（+CSRF） | 立即跑一轮，body 可选 `{trigger}`；200 `{ok:true, run}`；`missingKeys` / `fetchErrors` 非空 502 `{ok:false, error, run}` |
| `GET /api/analysis/alarms?status=all\|active\|resolved&level=&device=&ruleId=&limit=` | viewer | `{ok, updatedAt, lastRun, active, total, pendingCount, pending[], items[]}`（`pending` 来自 `state.json` 的持续中条目，带 `elapsedMs`） |
| `GET /api/analysis/trends?device=&key=&watchId=` | viewer | `{ok, updatedAt, lastRun, total, items[]}`（最近一轮 `metrics.json`） |
| `GET /api/analysis/events?type=&level=&device=&ruleId=&limit=` | viewer | `{ok, updatedAt, total, items[]}` |
| `GET /api/analysis/notifications?limit=` | viewer | `{ok, updatedAt, total, items[]}` |
| 其它 `/api/analysis/*` | — | 404 `未知分析 API` |

- 未登录一律 401；viewer 只读（写方法 403）；写方法需 `x-dt-studio: 1` 或同源 Origin（CSRF）；TB 令牌由服务端内存持有，不落盘。
- **多租户**：`data/analysis/` 属 **default 租户工作区**。非 default 租户身份：所有 GET 返回 200 空集 + `restricted:true, tenant`（不泄露 default 数据）；所有写方法（PUT 配置 / POST run）返回 403 `{ok:false, code:'FORBIDDEN_TENANT', error:'分析数据仅属于默认租户（default），当前租户（xxx）只读'}`；superadmin 切到非 default 租户同理，切回 default 恢复。

### worker 与调度（`tools/analysis-worker.mjs`）

```powershell
npm run analysis:provision   # 幂等：按 id 合并种子（7 规则 / 7 关注测点 / 1 钩子），不覆盖已有；输出 added/unchanged
npm run analysis:once        # 单轮分析：stdout 最后一行为 run JSON（exit 0/1），trigger=worker-once
npm run analysis:run         # 常驻：启动即跑一轮（worker-startup），之后每 --interval 毫秒（默认 3000，最小 500）
node tools/analysis-worker.mjs --interval 5000
```

- 每轮先**从磁盘读取**三份配置与状态（不缓存），所以 Studio 保存规则 / 关注测点 / 钩子后下一轮立即生效。
- run 摘要：`{ok, trigger, startedAt, durationMs, devices, watches, watchItems, alarmRules, enabledAlarmRules, evaluatedPoints, pending, firing, triggered, resolved, activeAlarms, hooksExecuted, hookFailures, events, missingKeys, fetchErrors}`。`ok = fetchErrors 为空 && missingKeys 为空`（`missingKeys` = 规则 / 关注测点引用了 TB 中不存在的设备）。
- 每轮日志一行：`[iso] ok=… watches=… rules=… points=… pending=… firing=… triggered=… resolved=… active=… hooks=… events=… Nms`。
- **工作流**：分析只读 TB；若 `gov_*` 未生成，先跑 `npm run governance:once`（或 governance worker），再跑 `npm run analysis:once`。常驻场景建议 governance:run 与 analysis:run 各开一个（各只常驻一个进程）。

### Studio「分析」页签（`studio/src/components/AnalysisPanel.vue`）

右栏新增「分析」页签（与数据治理 / 发布等并列），四个子页签（带计数）：

- **告警**：「分析一次」「刷新」、状态（全部 / 活跃 / 已恢复）与级别过滤、「上次 …」摘要（`评估 N 点 · 触发 N / 恢复 N · 活跃 N · 钩子 N(失败 N) · Nms`）；「持续中」区展示 `pending`（条件起于 / 已持续 / 需满足 forMs），空时提示「无持续中的告警」；「告警记录（新→旧）」每行显示级别徽标、`已恢复 resolved` / 活跃、规则名与规则 id、`设备 · key 条件（回差 · 持续 forMs）`、`触发值 @ ts（条件起于 ts）`、`最近值`、`峰值 / 最小`、`样本 N`、`恢复值 @ ts`、`持续 Xs`。
- **趋势**：每个关注测点一张卡：`新鲜` / `陈旧`、`异常` 徽标；`窗口 N 点 · 最新值 · 均值 · 最小 / 最大 · 标准差 · 斜率(/s)（上升 / 下降） · 变化率%`；`z-score（阈值）正常 / 异常`；`末次跳变%（阈值%，窗口突变 N 次）正常 / 异常`；`预测 +horizon → value（线性外推 / naive）· Δ% · MA5 · @ts`；空数据显示「窗口内无数据」；顶部「刷新趋势」；并暴露 `document.body.dataset.ana*` 供 E2E 与调试。
- **规则**：告警规则卡（启用开关、级别、名称、id、`设备 · key 条件`、`持续 forMs · 回差 · 级别 · 恢复`），「保存启用状态」→ `PUT /api/analysis/alarm-rules`；「分析一次」「刷新」；「JSON 编辑」整文档编辑 +「应用 JSON」（非法提示「告警规则校验失败」+ 错误列表且不落盘）+「重置为当前规则」。同页下方给出关注测点与钩子的 JSON 编辑器（「应用 JSON」「重置」；非法分别提示「关注测点校验失败」「事件钩子校验失败」）。
- **事件**：钩子卡（`通知 / Webhook / 脚本` 类型、启用、`on` 列表、订阅的级别 / 设备 / 规则、action 摘要）+「编辑 JSON」；事件列表（类型、规则 / 设备 / 级别、`值 @ ts`、钩子结果 chips：显示 `hookName`、`成功 / 失败`、`detail`、脚本 `output`）；通知列表（`[type] message`、`source`、`hookName`、时间）。

### 数据文件与依赖

- `data/analysis/{alarm-rules.json, watches.json, hooks.json, state.json, alarms.json, metrics.json, events.json, notifications.json}`：写盘用「临时文件 + rename」原子替换（`writeJsonFile` 在 Windows 上对 `rename` 的瞬态 `EPERM/EACCES/EBUSY` 做最多 10 次短暂重试，仍失败则清理临时文件后抛出）；**不含敏感信息**（无令牌 / 密码）。
- 依赖：服务端 / worker / 脚本 **零新增依赖**（仅 Node 内置 `fetch` / `vm` / `crypto` / `fs`）；未引入任何 ML / 时序预测框架。
- 未新增敏感文件；`data/analysis/` 非敏感，可随备份（`data/auth/*`、`logs/.gov-demo-device.json`、`logs/.auth-initial-passwords.json` 等敏感文件的 gitignore 排除规则不变）。

### 一键验证（M4）

```powershell
npm run analysis:provision   # 幂等初始化（rules=7 / watches=7 / hooks=1；二次运行 added 为空且 unchanged）
npm run verify:analysis      # tools/verify/verify-analysis.mjs（80 项；依赖 TB 8080、Studio 5190；自建并清理临时租户/用户，备份恢复 data/analysis 与 data/governance，并推进演示规则水位）
npm run verify:mcp           # 含 analysis.query 断言（74 项）
# Studio 手工演示：http://127.0.0.1:5190/?scene=gateway-lab.scene.json → 右栏「分析」
```

### 说明与限制（M4）

- **预测仅作趋势参考**：线性回归外推（`intercept + slope × horizonSec`）对非线性 / 含噪 / 突变序列不稳健；窗口内仅 1 点时退化为 `naive`（保持最新值）；MA5 仅作平滑参考值，不作为预测值；无季节性 / 置信区间。
- **统计是单窗口快照**：每个关注测点只在「锚定最新点的最近 windowMs」内统计，不做长周期基线 / 多窗口对比；z-score 用总体标准差，`n < minSamples` 或 `std=0` 时为 null（不判异常）。
- **告警基于数据时间戳 + 水位**：状态机按点的时间戳推进、只处理 `ts > lastTs`；迟到的乱序点（时间戳小于水位）会被跳过；`forMs` 以「首个满足点 → 当前点」的数据时间差衡量，不是墙钟定时器；服务重启不丢状态（`state.json` 持久化）。
- **无确认 / 静默 / 抑制 / 多级升级**：告警只有 active / resolved 两种状态，pending 只存在状态机内部（通过 `GET /api/analysis/alarms` 的 `pending` 可见）；不重复催办、不升级级别、无维护窗口静默；告警记录上限 500、事件 / 通知各 200（超出丢弃最旧）。
- **vm 沙箱不是对抗恶意代码的边界**：`node:vm` 只提供「无 require / process / fetch 的受限上下文 + 500ms 超时 + 只读深冻结事件」，用于受信的本机钩子脚本；不要在钩子里放不可信第三方代码（需要强隔离时应改为 Worker / 子进程）。
- **webhook 仅回环**：只允许 `http://127.0.0.1` / `http://localhost` 且 `http(s)`、禁凭据，3s 超时；不支持外网通知渠道（邮件 / IM 等需自行在本机起适配服务）。
- **配置写入为整文档校验 + 直接覆盖**：无配置版本快照 / 回滚（M3 的版本快照只覆盖治理规则 / 场景 / 注册表）；`runOnce` 期间不重读已加载的配置（下一轮生效）；运行中并发保存配置与 worker 同时写盘无文件锁，后写覆盖先写，**建议只常驻一个 analysis worker**。
- **只读边界**：不回写 TB 遥测 / 属性、不触发 TB RPC、不改 `data/governance/`；钩子侧只产生本地 `notifications.json` 记录、回环 HTTP 请求或沙箱内计算。
- **多租户**：`data/analysis/` 是单份 default 租户工作区（非分租户目录）；非 default 租户只读空集（`restricted:true`）、写 403 `FORBIDDEN_TENANT`；MCP 的 `analysis.query` 以服务密钥（default 租户、editor 角色）只读访问。
- **Windows 瞬时占用重试**：`writeJsonFile` 已对 `rename` 的 `EPERM/EACCES/EBUSY` 重试（调试 E2E 时曾遇到一次杀毒 / 索引器瞬时占用）；仍极端失败时抛错，由 `POST /api/analysis/run` 返回 502。
- **无内置调度器**：不跑 `analysis:run` 时，只有 `analysis:once`、`POST /api/analysis/run` 或 Studio「分析一次」会推进状态机并刷新 `metrics.json`（陈旧判定 / 告警不触发会如实暴露未运行）。

## M5：仿真（What-if 推演 / 离线回放 3D 联动 / 外接适配 / 事件钩子，2026-12）

在「接入 → 模型格式 → 数据治理 → 分析」之后补齐能力轨最后一块：**只读** TB 遥测 `gov_*` 与 `data/governance/registry.json`，回答两类问题——
「如果调参数 / 停设备 / 改负荷，未来 N 步会怎样」（What-if 推演）与「过去这段时间设备是怎么运行的」（离线回放，驱动 Studio 3D 场景）。
零新增 npm 依赖（仅 Node 内置 `fetch` + Studio 现有 Vue / Babylon 能力），FMU 类外接仿真通过 HTTP 契约预留接入。

### 边界：TB / 治理层 / 分析层 / 仿真层

| 层 | 职责 | 读写边界 |
| --- | --- | --- |
| TB 3.9.1 | 原始遥测 + 治理产物 `gov_*` 的存储 | 仿真层经 TB REST **只读**拉取（不写遥测 / 属性、不触发 RPC） |
| 数据治理（M3） | 产出 `gov_*` 与 `data/governance/registry.json` | 仿真层只读 `registry.json`（设备→场景→节点绑定），不改 `data/governance/` |
| 分析（M4） | 告警 / 趋势 / 预测 / 钩子，产物在 `data/analysis/` | 仿真层不读不写 `data/analysis/`（独立钩子与通知） |
| 仿真（M5） | What-if 推演（内置一阶惯性模型 / 外接 HTTP 适配器）；回放序列抽稀；推演事件 → 钩子（notify / 回环 webhook） | 只写 `data/simulation/{config,hooks,runs,notifications}.json`（default 租户工作区）；非 default 租户只读空集 + 写 403 |

### 内置模型与 What-if 推演

一阶惯性离散模型（`simulateLag`，纯函数，逐步 `round6` 并夹在 `[min, max]`）：

```
y[k+1] = y[k] + (dt/τ) · (bias + gain·drive − y[k])      y[0] = 初始值，k = 0..steps，ts[k] = baseTs + k·dtMs
```

| 模型 `model` | 语义 | 默认 `tau` | 默认 `gain` | 默认 `bias` | 默认量程 | 单位 |
| --- | --- | --- | --- | --- | --- | --- |
| `thermal` | 一阶热平衡：目标温度 = 环境(bias) + gain × 驱动(%) | 120 | 0.6 | 24 | -20..150 | °C |
| `speed` | 一阶转速惯性：目标转速 = bias + gain × 驱动(%) | 10 | 20 | 0 | 0..3000 | rpm |
| `pressure` | 一阶压力 / 液位积放：目标 = bias + gain × 驱动(%) | 60 | 1 | 0 | 0..150 | kPa |

参数边界：`tau` 1..3600；`gain` 0.0001..1000；`bias` -500..1000；`min`/`max` -1000..5000 且 `max > min`（`GET /api/simulation/config` 的 `models[]` 返回 `MODEL_INFO`）。

推演口径（`POST /api/simulation/whatif` → `runWhatIf`）：

- **锚点**：默认取目标测点 `gov_*` 的最新点（可传 `anchorTs` 指定历史时刻，只取 `ts ≤ anchorTs`），`y0 = anchor.v`、`baseTs = anchor.ts`；取 `[anchor.ts − lookbackMs, anchor.ts]` 窗口（默认 60s，最多 240 点）做线性回归得 `slopePerSec`（值/秒，锚定最新点，与 M4 趋势斜率同口径）。
- **基线驱动**：`baseDrive = clamp((y0 − bias + tau·slope) / gain, 0, 100)`——由现状与近窗斜率反推，使基线起点与 `gov_*` 现状一阶连续。**基线曲线恒由内置模型给出**（即使场景配置了 http provider）。
- **场景驱动 `scnDrive`**：`adjustments.drive` 直接指定；`state:"off"` → 0；否则 `baseDrive × driveScale + driveDelta`（缺省 1 与 0），再 clamp 0..100。`adjustments` 还可 `params:{tau,gain,bias,min,max}` 覆盖模型参数（如环境温度 `bias` 上调）。校验：`drive` 与 `driveDelta/driveScale` 不能同用；`state:"off"` 不能与 `drive/driveDelta/driveScale` 同用。
- **对比口径 `compareTrajectory`**：`initial / finalBaseline / finalScenario / finalDelta / finalDeltaPct / maxAbsDelta(+maxAbsDeltaIndex) / baselineMin|Max / scenarioMin|Max`。阈值 `thresholds[]`（≤4 条：`op: gt|lt`、`value` -1000..5000、`level: info|warning|critical` 默认 warning、`label` ≤60）：首次穿越从 `k=1` 起判（`gt`: `prev ≤ th && cur > th`；`lt`: `prev ≥ th && cur < th`）；**`alert = 场景穿越 && (基线未穿越 || 场景穿越更早)`**——基线本来就越限（或更早越限）不记预警，避免误报。
- **场景定义**：`{id, name, description?, enabled, provider, dtMs(500..60000 整数), steps(1..240), targets[1..4]}`；target `{id, device, key(gov_*), model, unit?, params, adjustments, thresholds}`。`whatif` 可传已保存的 `scenarioId`，也可内联 `scenario`（一次性校验）；场景不存在 404、停用 400、provider 未启用 400、目标设备/测点无 `gov_*` 数据 400、参数 `max ≤ min` 400、TB 不可达 / 适配器失败 502。

### 种子场景与演示钩子（`npm run simulation:provision`，按 id 幂等合并）

| 场景 id | 说明 | dt × steps | 目标与调整 | 阈值 |
| --- | --- | --- | --- | --- |
| `s-motor-load-half` | 电机降载 50%（转速 / 温度推演） | 2000ms × 20 | Modbus-Motor-01 `gov_rpm`(speed) + `gov_temperature`(thermal)，均 `driveScale:0.5` | — |
| `s-pump-stop` | 泵停机（转速衰减 / 温度回落） | 1000ms × 30 | Opcua-Pump-01 `gov_rpm`(speed) + `gov_temperature`(thermal)，均 `state:"off"` | rpm `lt 500` warning「转速过低」 |
| `s-tank-level-high` | 储罐进液 +50（液位越限演练） | 2000ms × 30 | Tank-01 `gov_level`(pressure, 量程 0..100)，`driveDelta:50` | level `gt 90` warning「液位过高」 |
| `s-tank-temp-ambient` | 储罐环境升温 +8°C | 5000ms × 24 | Tank-01 `gov_temperature`(thermal, tau 300)，`params:{bias:32}` | — |

种子 provider：`builtin`（内置，默认启用）+ `http`（外接适配器，**默认停用**，`url: http://127.0.0.1:8099/simulate`，`timeoutMs: 3000`）。
种子钩子 `h-sim-alert-notify`：`on:["sim.alert"]`、`levels:["warning","critical"]` → notify，模板
`[仿真][{{level}}] {{name}} · {{device}} {{key}} 推演越限 {{value}}（阈值 {{threshold}}，基线 {{baselineValue}}）· {{type}}`。

> 种子场景的设备名（`Modbus-Motor-01` / `Opcua-Pump-01` / `Tank-01`）需在 TB 中有新鲜的 `gov_*` 数据（治理 worker / 网关 / 模拟器在跑，或先 `npm run governance:once`）；否则推演返回 400「推演目标无 gov_* 遥测数据」。

### 外接仿真适配器（HTTP / FMU 类，契约 `dt-simulation-adapter/v1`）

provider `kind:"http"` 时场景曲线改由外接服务给出（基线仍由内置模型计算）：

```
POST {provider.url}          Content-Type: application/json          X-DT-Simulation-Adapter: v1
请求: { contract:"dt-simulation-adapter/v1", runId, scenarioId, scenarioName,
        target:{id,device,key,model,unit}, baseTs, dtMs, steps, initial, slopePerSec,
        baseParams:{tau,gain,bias,min,max}, baseDrive, params, adjustments, scenarioDrive,
        baseline:number[steps+1] }
响应: { ok:true, scenario:number[steps+1] | {v:number}[steps+1], meta?:object }
```

- 响应校验：`ok === true`、`scenario` 长度必须 = `steps+1`、每项为有限数（或 `{v}`）、`scenario[0]` 必须等于 `initial`（容差 `max(1e-3, |initial|×1e-3)`），`meta` 原样记入 `target.adapterMeta`。
- 失败统一 **502** `{ok:false, code:'PROVIDER_ERROR', provider}`：连接失败 / 超时（默认 3000ms）、HTTP 非 2xx、非 JSON、缺 `scenario`、长度不符、非有限数、`scenario[0]` 偏离 `initial`。
- **仅回环地址**：`provider.url` 与钩子 webhook 都只允许 `http://127.0.0.1` / `http://localhost`（禁外部主机与凭据，防 SSRF / 数据外带）。FMU/FMI 可用本机 FMPy 等 HTTP 网关封装为上述契约后接入——本项目**不引入** FMI / FMPy 重型依赖，仅预留契约。

### 事件与钩子（`data/simulation/hooks.json`）

每次推演按顺序产生事件：先 1 条 `sim.run.completed`（`value`=预警数、`targets`=目标数、`ts`=推演终点），随后每个「预警」阈值 1 条 `sim.alert`（`level/device/key/targetId/value/threshold/op/baselineValue/index/label/scenarioId/runId` 等）。钩子字段 `{id, name?, enabled, on:[...], levels?, devices?, scenarios?, action}`；任一过滤数组为空表示不限。`action` 两类：

- **notify**：`{type:"notify", message}` → 渲染 `{{var}}` 模板（变量取事件字段，如 `level/name/device/key/value/threshold/baselineValue/type/scenarioName`）后写入 `data/simulation/notifications.json`（≤200，最新在前）。
- **webhook**：`{type:"webhook", url}` → `POST` 事件 JSON（`content-type: application/json`、`x-dt-simulation-event: <type>`），3s 超时，仅回环；2xx 记 `ok:true`，其余 / 异常记 `ok:false` 并计入 `run.hookFailures`（不影响推演结果）。

每个事件保存 `hookResults[]`（`{hookId, hookName, action, ok, ms, detail}`），推演记录汇总 `hooksExecuted / hookFailures`。校验：钩子 ≤100 条、`on` 仅支持 `sim.alert / sim.run.completed`、notify message 必填且 ≤500 字、webhook 仅回环（`hooks[].on 仅支持 …`、`… 仅允许回环地址 …`）。

### API 一览（挂载于 Studio 5190，鉴权同 P5）

| 方法 & 路径 | 说明 | 权限 / 租户 |
| --- | --- | --- |
| `GET /api/simulation/config` | 配置：`config / defaults / providers / scenarios / models(MODEL_INFO) / errors / file` | viewer 读；非 default 租户 200 `restricted:true` + 空场景 / 空 provider |
| `PUT /api/simulation/config` | 整文档校验后保存（非法 400 `{error:'仿真配置校验失败', errors[]}`，不落盘） | editor+CSRF；非 default 403 `FORBIDDEN_TENANT` |
| `GET /api/simulation/hooks` | 钩子文档 `{doc, hooks, errors, file}` | 同上（非 default 空集） |
| `PUT /api/simulation/hooks` | 整文档校验后保存（400 `{error:'仿真钩子校验失败', errors[]}`） | editor+CSRF；非 default 403 |
| `GET /api/simulation/bindings` | 只读 `data/governance/registry.json` 的资产绑定 `assets[]`（deviceName / sceneFile / nodeId …） | viewer 读；非 default 空集 |
| `GET /api/simulation/runs?scenarioId=&limit=` | 推演历史（默认 20，≤30）`{updatedAt, total, items}` | viewer 读；非 default 空集 |
| `GET /api/simulation/runs/<id>` | 单条推演记录（不存在 404 `推演记录不存在：<id>`） | 同上（非 default `run:null`） |
| `GET /api/simulation/notifications?limit=` | 推演通知（默认 100，≤200） | 同上（非 default 空集） |
| `POST /api/simulation/whatif` | 运行推演 `{scenarioId?, scenario?, anchorTs?, trigger?}` → `{ok:true, run}`；落盘 `runs.json`（有通知时同时写 `notifications.json`） | editor+CSRF；非 default 403 |
| `GET /api/simulation/replay?device=&key=&from=&to=` 或 `windowMs=&limit=` | 离线回放序列（只读、不落盘），见下 | viewer 读；非 default 返回空序列 |

未登录 401；viewer 写 403 `FORBIDDEN`；未知路径 404 `未知仿真 API`；进程内 `runWhatIf` 用 `runChain` 串行（避免同进程并发写 `runs.json` / `notifications.json` 互相覆盖）。

### 离线回放（`GET /api/simulation/replay`，只读不落盘）

- 入参：`device`（TB 设备名）；`key` 必须是 `gov_*`；时间窗 `from`+`to`（必须同时提供，窗口 ≥1000ms 且 ≤7 天）或 `windowMs`（默认 900000，1000..604800000）；`limit` 抽稀后最大点数（默认 `replayMaxPoints` 2000，2..5000）。
- 处理：TB 取 `[from, to]` 原始点 → 升序 → 超过 `limit` 时等距抽稀（`total` 保留原始计数、`limited=true`）→ 中位步距 `stepMs` → `stats{first,last,min,max,mean,firstTs,lastTs,durationMs}` → `binding`（该设备在治理注册表中的 `sceneFile/nodeId`，无则 null）。
- 返回：`{ok, device, key, from, to, count, total, limited, stepMs, points:[{ts,v}], stats, binding}`；设备不存在 404、TB 失败 502 `TB_ERROR`、参数非法 400（如「回放窗口上限 7 天」「limit 必须是 2..5000 的整数」）。

### Studio「仿真」页签（`studio/src/components/SimulationPanel.vue`）

右侧页签「仿真」（带计数），3 个子页签：

- **推演 `whatif`**：选场景 →「运行推演」（`POST /api/simulation/whatif {scenarioId, trigger:'studio'}`）→ 结果卡（场景 / provider / 步数 dt / 告警数 / 钩子成功与失败数 / 耗时）；每个目标一张卡片：初始值、基线终值、场景终值、Δ、Δ%、最大偏差；内联 SVG 曲线（`sim-chart-*`：基线 polyline + 场景 polyline，steps+1 点）；阈值穿越 chips（op / threshold / level / value / baseline / alert）；事件列表（`sim-event`：类型 / 级别 / 设备 / 测点 / 钩子成功 / 失败）。历史推演列表可点选回看（`sim-run`、`sim-run-*`）。
- **回放 `replay`**：设备 / 测点（`gov_*`）/ 窗口 / 最大点数 / 「绑定场景高亮」开关 →「加载回放」→ 时间轴滑块（`sim-replay-seek`）、读数（`#index+1/count`、`device · key = value`、时间戳）、播放 / 暂停 / 停止、倍速 1×/2×/4×/8×（`sim-replay-speed-1..8`）。播放用 80ms `setInterval` 按 `dt × speed` 推进游标（`dt = min(500, elapsed)`），取 `ts ≤ cursor` 的最后一点；结束置 `ended`，暂停保持游标（可处于两点之间），停止归零并清高亮。加载后若绑定存在且节点在当前场景中：`editor.setReplayHighlight(nodeId, '#ffb347')` 把该节点所有 mesh 临时染成橙色（`editorHighlightOk`），并在节点屏幕投影处显示浮动标签（`sim-replay-tag`：节点 id、`key 数值`、时间）；切走子页签 / 停止时 `clearReplayHighlight()` 还原。绑定场景与当前 Studio 场景文件名不同时给出提示（`data-scene-mismatch`）。
- **配置 `config`**：providers 列表（`builtin` / `http`，含 url、timeout、契约说明）、场景卡片（id / provider / 目标数 / dt / steps / 启用）、钩子与通知列表、折叠的「外接仿真适配器契约」说明；「仿真配置 JSON」「仿真钩子 JSON」可编辑文本框 + 应用 / 重置：应用走 PUT 校验，失败时把中文 `errors[]` 显示为红色横幅并保留原文（不落盘）；重置回填当前服务端文档并清错。

页面状态同步到 `document.body.dataset`：`simSub / simScenarios / simProviders / simHooks / simRuns / simNotifications / simLastRun / simLastAlerts / simLastProvider` 以及回放字段 `simReplayState / Index / Count / Total / Speed / Device / Key / Node / Scene / Ts / PointTs / Value / Highlight / Link / TagVisible`（便于 E2E 与排查）。
`editorScene.js` 新增 `replayNodeId / replayColor / replayHighlightMeshes / setReplayHighlight(nodeId,color) / clearReplayHighlight()`，`_refreshHighlights` 统一刷新选中高亮、组件门控与回放高亮的材质覆盖（仅当节点 root 在当前场景存在时生效）。

### 数据文件与依赖

- `data/simulation/config.json`：`{schemaVersion:1, defaults, providers[], scenarios[]}`；`defaults = {dtMs:2000, steps:30, provider:"builtin", lookbackMs:60000, fetchWindowMs:900000, replayWindowMs:900000, replayMaxPoints:2000}`。
- `data/simulation/hooks.json`：`{schemaVersion:1, hooks[]}`。
- `data/simulation/runs.json`：`{schemaVersion, updatedAt, items[]}`（最新在前，≤30）；每条 `run` 含 `targets[].{baseline, scenario, compare, baseDrive, scenarioDrive, slopePerSec, windowPoints, baseParams, scenarioParams, adjustments, binding, adapterMeta?}` 与 `events[]`。
- `data/simulation/notifications.json`：`{schemaVersion, updatedAt, items[]}`（仅在有通知时写入，≤200）。
- 依赖：**零新增 npm 依赖**；服务端 `studio/server/simulation.mjs`（导出 `createSimulationApi / normalizeConfigDoc / normalizeHooksDoc / simulateLag / linregSlope / compareTrajectory / SEED_SCENARIOS / SEED_SIM_HOOKS / MODEL_INFO / DEFAULT_* / 常量`），由 `studio/vite.config.js` 挂到 dev server 中间件；初始化脚本 `scripts/provision-simulation.mjs`（幂等：按 id 合并种子场景 / provider / 钩子，不覆盖已有）。JSON 写入为临时文件 + rename（Windows `EPERM/EACCES/EBUSY` 重试）。

### 一键验证（M5）

```powershell
npm run simulation:provision   # 幂等：4 场景 + 2 provider + 1 钩子
npm run verify:simulation      # E2E：183 项断言，约 3 分钟（node tools/verify/verify-simulation.mjs）
```

`verify:simulation` 覆盖（需 Studio 5190 / Viewer 5180 / TB 8080 在线）：
- 鉴权（未登录 401）；`provision` 幂等（二次 `added=[]`、`unchanged`）；
- 配置校验负例 32 条 + 钩子校验负例 11 条（400 + 中文 `errors[]`、文件不变）；What-if 负例 13 条（缺场景 / 场景不存在 / 停用 / provider 未启用 / 设备不存在 / 无数据 / 参数越界等）；回放负例 10 条；
- 确定性推演：`state=off` + 阈值越限（2 个 `sim.alert` + 2 条通知）、无调整（场景 = 基线逐点一致、无预警）、基线同步越限不告警、起点已满足不算穿越、`state=off` 回落；种子场景 live（`s-pump-stop`、`s-motor-load-half` 省略 `anchorTs` 取最新 `gov_*`）；
- 只读边界：`data/governance`、`data/analysis` 目录哈希不变、不回写 TB；runs / notifications 落盘计数；
- 外接 HTTP 适配器（本机回环 stub）：契约字段校验、`scenario[0]` 偏离 / 长度不符 / 非 JSON / HTTP 500 / 超时 → 502 `PROVIDER_ERROR`、`adapterMeta` 透传；`http` provider 必须通过回环校验；
- webhook 钩子（回环 stub）：成功记 `ok:true`、失败（500 / 不可达）记 `hookFailures` 且 notify 不受影响、`x-dt-simulation-event` 头、`hookResults` 明细；
- 回放 API：窗口 / 抽稀 / `stepMs` / `stats` / `binding`、`limit` 与窗口越界 400、`from/to` 成对校验、`gov_` 前缀校验、只读不落盘；
- 多租户与角色：viewer 只读（写 403 `FORBIDDEN`）；临时租户 T1 的 editor 全部 GET 200 `restricted:true` 空集、写 403 `FORBIDDEN_TENANT`、`data/simulation/` 哈希不变；superadmin 切到 T1 同样受限，切回 default 恢复；
- Studio UI（无头 Chrome + CDP）：点「仿真」页签 → 推演（概览、点击运行新推演：结果卡 / 2 目标 / `sim-chart` 曲线且两线不同 / 事件 / API 计数）、配置（providers / 4 场景卡 / 钩子 / 通知 / 契约说明；改非法 provider url → 校验失败横幅 → 重置；插非法钩子事件 → 校验失败横幅 → 重置）、回放（加载 → 3D 节点 `motor01` 橙色高亮 `replayHighlightMeshes>0` + 浮动标签 → 4 倍速播放 → 暂停冻结 → 拖动 seek → 停止还原高亮 / 隐藏标签）；截图 `logs/verify-simulation-{whatif,config,replay}.png`；
- 测试结束自动清理：临时租户 T1 与 `sim-editor-*@local` 用户、无头 Chrome profile、本地 stub server；用备份恢复 `data/simulation/`、`data/governance/`、`data/analysis/`。连续 3 轮 **183/183 PASS**（日志 `logs/verify-simulation.run{1,2,3}.log`）；全量回归第 8 轮（2026-12-15）**25/25 PASS**（`logs/regression/summary.txt`，归档 `logs/regression-summary.round8-pass.txt`）。

### 说明与限制（M5）

- **模型是演示级一阶惯性**：`y → bias + gain·drive` 指数趋近，无物理方程、无目标间耦合（如「泵停 → 管路压力下降」）、无随机噪声 / 时滞 / 非线性 / 回差；仅适合展示趋势方向与量级，不能替代工艺仿真。
- **基线驱动由斜率反推**：`baseDrive` 用近窗线性斜率反推并 clamp 0..100，只是让基线起点与现状一阶连续，不代表真实负荷 / 阀门开度 / 环境；窗口噪声大或斜率极陡时基线可能迅速饱和到量程边界；窗口内仅 1 点时 `slope=0`。
- **预警口径偏保守**：只有「场景穿越阈值且基线未穿越或更晚穿越」才记 `sim.alert`；基线本就越限不告警；起点已越限不算穿越；不做「持续越限」判定，无告警状态机 / 持续时间 / 回差（那是 M4 的职责）。
- **外接适配仅 HTTP JSON 契约**：不是 FMI / FMU 直连；FMU 需自行用 FMPy 等起本机 HTTP 网关并实现 `dt-simulation-adapter/v1`；适配器只替换场景曲线，基线仍由内置模型给出；每次推演逐目标串行调用（超时 3s），无重试 / 熔断 / 缓存。
- **回放不是实时推送**：浏览器端 80ms tick 按 `dt × speed` 推进游标（`dt = min(500, elapsed)`，切后台回来不跳变），是「按历史时间戳的离线重放」，不订阅 TB WS、不写 TB；回放窗口 ≥1000ms 且 ≤7 天，抽稀 `limit` 2..5000（默认 2000），`stepMs` 取抽稀后中位步距；单设备单 `gov_*` 测点回放，不支持多测点同屏联动 / 曲线缩放。
- **3D 联动范围有限**：只按 `data/governance/registry.json` 的设备→场景→节点绑定做「橙色高亮 + 浮动标签」；场景不匹配只提示不自动切换；高亮与选中高亮 / 组件门控共用材质覆盖层；不改场景文件。
- **多租户为单份 default 工作区**：`data/simulation/` 不是分租户目录；非 default 租户只读空集（`restricted:true`）、写 403 `FORBIDDEN_TENANT`；未新增 MCP 工具（可按需扩展只读 `simulation.query`）。
- **无文件锁 / 单进程假设**：`runWhatIf` 在进程内用 `runChain` 串行，但 `provision` / 手工编辑 JSON 与 Studio 并发写盘仍可能后写覆盖先写；建议单一 Studio 进程操作；`runs` ≤30、`notifications` ≤200，超出丢弃最旧；配置无版本快照 / 回滚。
- **webhook 仅回环**（同 M4，防 SSRF / 数据外带，3s 超时）；无签名 / 重试 / 死信；`hookFailures` 只记数不阻断推演；notify 只是本地 JSON 记录，不弹窗 / 不发邮件。
- **无调度器 / 无常驻 worker**：推演与回放都是按需请求（Studio 按钮或 API），不后台定时跑；种子场景依赖 TB 中对应设备有 `gov_*` 数据，数据陈旧时推演结果只反映历史锚点（`anchorTs` / `slopePerSec` 可见）。
- **Windows 瞬时占用**：写 JSON 对 `rename` 的 `EPERM/EACCES/EBUSY` 重试（同 M3 / M4）；极端失败时 `POST /api/simulation/whatif` 返回 5xx。

## 日常操作

```powershell
# Docker 服务（ThingsBoard + Postgres）
docker compose up -d
docker compose down

# 本地服务（viewer 静态服务 + MQTT 模拟器）
powershell -ExecutionPolicy Bypass -File scripts\services.ps1 start
powershell -ExecutionPolicy Bypass -File scripts\services.ps1 stop
powershell -ExecutionPolicy Bypass -File scripts\services.ps1 restart
powershell -ExecutionPolicy Bypass -File scripts\services.ps1 status
```

两个容器均配置 `restart: unless-stopped`：Docker Desktop 启动后会自动拉起，除非你手动 `docker compose stop` 过。

修改 3D 场景后重新构建：

```powershell
cd D:\digital-twin-mvp\viewer
npm run validate:scene   # 只校验 public/scenes/*.scene.json（Ajv）
npm run build            # 先校验再 vite build
```

> 仅调整场景内容（节点/绑定/事件/Overlay/环境）时**不需要重新构建**：直接改
> `viewer\public\scenes\factory.scene.json` 后刷新页面即可（dist 构建后则改 `dist\scenes\` 下同名文件）。
> 新增节点 `kind` 或绑定类型才需要改 `src\runtime\*.js` 并重新构建。
> 更推荐用下面的 Studio 编辑器修改，保存时会同时写 `public` 与 `dist`，5180 预览即时生效。

数据治理（M3）常用命令：

```powershell
npm run governance:provision   # 幂等：确保 Gov-Demo-01、种子规则（按 id 合并，不覆盖已有）、3 条注册表与 TB Asset/Contains 关系
npm run governance:once        # 跑一轮治理并刷新 data\governance\quality.json（最后一行输出 run JSON）
npm run governance:run         # 常驻 worker（默认 3s 一轮，启动即跑一轮；Ctrl+C 优雅退出）
```

> Studio「数据治理」页签的「治理一次」等价于 `POST /api/governance/run`；修改 `studio\server\governance.mjs` 后需重启 Studio（Vite 不会热重载服务端模块）。

分析（M4）常用命令：

```powershell
npm run analysis:provision   # 幂等：按 id 合并 7 条告警规则、7 个关注测点、1 个演示钩子（不覆盖已有）
npm run governance:once      # 先让 gov_* 新鲜（分析层只读 TB，不负责生成治理数据）
npm run analysis:once        # 跑一轮分析：告警状态机 + 趋势统计 + 事件钩子（最后一行输出 run JSON）
npm run analysis:run         # 常驻 worker（默认 3s 一轮，启动即跑一轮；Ctrl+C 优雅退出）
npm run verify:analysis      # 分析 E2E（80 项，约 1.5 分钟；会临时切租户/注入确定性数据并自动清理）
```

> Studio「分析」页签的「分析一次」等价于 `POST /api/analysis/run`；修改 `studio\server\analysis.mjs` 后需重启 Studio（Vite 不会热重载服务端模块）。
> 分析产物在 `data\analysis\`，属 default 租户；不跑 `analysis:run` / 「分析一次」时告警不会推进、指标会按 `stale` 如实显示「陈旧」。

仿真（M5）常用命令：

```powershell
npm run simulation:provision   # 幂等：按 id 合并 4 个种子场景、2 个 provider（builtin/http）、1 个演示钩子（不覆盖已有）
npm run verify:simulation      # 仿真 E2E（183 项，约 3 分钟；需 Studio 5190 / Viewer 5180 / TB 8080，自动备份恢复并清理临时租户）
# 推演/回放也可直接在 Studio「仿真」页签操作（推演 = POST /api/simulation/whatif；回放 = GET /api/simulation/replay，只读不落盘）
```

> Studio「仿真」页签的「运行推演」等价于 `POST /api/simulation/whatif {scenarioId, trigger:'studio'}`，结果追加到 `data\simulation\runs.json`；修改 `studio\server\simulation.mjs` 后需重启 Studio（Vite 不会热重载服务端模块）。
> 仿真读 TB `gov_*` 与 `data\governance\registry.json`（只读），产物只写 `data\simulation\`，属 default 租户；种子场景需要对应设备有新鲜的 `gov_*` 数据（先跑治理 / 网关 / 模拟器）。

## Studio 编辑器 v0（P1-M2）

不写代码修改场景的本地编辑器。**开发工具、按需启动、不参与开机自启**（不影响 viewer/模拟器自启任务）。

```powershell
# 启动（二选一）
cd D:\digital-twin-mvp; npm run studio        # 根目录包装脚本，等价于 npm --prefix studio run studio
cd D:\digital-twin-mvp\studio; npm run studio # 首次先 npm install

# 浏览器打开
http://127.0.0.1:5190
```

工作流：

1. 顶部选择场景文件（默认 `factory.scene.json`，来自 `viewer/public/scenes/`）→ 载入场景树与 3D 画布。
2. 左侧场景树选中节点（选中高亮）；中间画布用 位移/旋转/缩放 gizmo 或右侧「节点」Tab 数字输入调整；
   同 Tab 可改 id/名称/父节点/entityRef/可见性、材质基础色/自发光/高光/透明度。
3. 「环境/相机」Tab 调背景、雾、三路灯光、Glow 与相机 alpha/beta/radius/target，支持「捕获当前视角」。
4. 「绑定」Tab 维护直接规则与批量规则（设备/测点 → 目标节点/模板 → spin/heat/blink/level/property/color 参数；
   批量规则实时显示命中的节点并检查 `{root}` 模板展开后的目标是否存在）。
5. 「事件」Tab 维护 click / telemetry 触发与动作：select / clearSelection / toast / highlight / jump。
6. 「校验」Tab 查看 Ajv schema + 语义检查（重复 id、悬空引用、空批量命中、label 缺 anchor、jump 缺 URL 等）。
7. 「保存」写入 `viewer/public/scenes/<文件名>` 与 `viewer/dist/scenes/<文件名>`（服务端二次 Ajv 校验，失败返回 400）；
   「导出 JSON」下载文件；「导入」选择本地 scene.json；「保存并应用 Runtime」一键打开
   `http://127.0.0.1:5180/?demo=1&scene=/scenes/<文件名>` 预览。

说明：

- Studio 通过 Vite 别名 `@viewer` 直接复用 `viewer/public/schemas/scene.schema.json` 与
  `viewer/src/runtime/buildScene.js`，编辑器与 Runtime 对场景格式的理解不会分叉；产出仍是同一份 schema，
  用 `viewer/?scene=/scenes/xxx.scene.json` 可直接加载。
- Vue 响应式场景对象在每次载入/保存前做快照（deep clone），gizmo 拖拽结束才回写 JSON（提交式），
  避免拖动过程污染文档；`Ctrl+S` 保存。
- 页面暴露 `window.__DT_STUDIO__`（state/editor/saveScene/selectNode…）供无头 Chrome 自测使用。
- 限制（v0）：单场景单文件；不支持 glTF 导入、新增 `kind` 需改 Runtime 注册表；2D metric/panel Overlay 未编辑
  （P2-M1 起改由 `ui.components` 自由画布支持，见下节）；
  无撤销/重做；批量映射为「按实体名通配 + `{root}` 模板」的等距映射，不支持自定义间距的阵列排布。

## P2-M1：2D 自由画布（Studio + Runtime）

同一套 Studio（5190）与 Runtime（5180）内新增 2D 层，scene schema 升级到 **v1.1**（`version` 枚举 `[1, 1.1]`，
旧 v1 场景无需修改即可加载）。2D 层与 3D 层数据通道完全复用：ThingsBoard Widget `postMessage`、`?demo=1` 模拟数据、
绑定引擎统一入口 `bindingEngine.ingest → UiLayer.push`。

### Studio 2D 编辑流程

1. 顶部切换到「2D 画布」；左侧「组件库」拖入组件到画布（或点击卡片添加），拖入点即组件中心（自动夹取在画布内）。
2. 画布交互：拖拽移动、8 角点缩放、顶部圆点旋转（`moveable`）；空白处框选、Shift 点击多选（`selecto`）；
   多选时可成组/解组、锁定/解锁、复制、置顶/置底（右侧「组件」面板或左侧「图层」页签）。
   点击同组任一成员即整组选中，拖动任一组员所有组员同步位移。
3. 右侧「组件」属性面板：
   - 几何：位置 X/Y、尺寸 W/H、旋转 deg、图层 zIndex、可见/锁定、groupId；
   - 样式：背景（含透明）、边框色/宽度、圆角、内边距；
   - 按类型配置：折线/柱状（标题、平滑、面积、图例、历史点数、Y 轴 min/max）、仪表盘（标题、min/max、单位）、
     文本（`{value}/{unit}/{entity}/{key}` 模板、字号、颜色、对齐、加粗）、图片（src/fit/透明度）、
     进度条（标题、max、条高、颜色）、指标卡（标题、单位、精度、字号、颜色、前缀）；
   - 数据绑定：多条「设备 entity / 测点 key / 显示名 / 单位 / 精度 / 颜色」，可增删（折线/柱状每条一行序列，
     指标卡单条显示大数字、多条自动切换为多行列表，仪表盘/进度条取首条，文本模板取首条值），entity 输入有场景实体与 `Motor-01/Pump-01/Tank-01` 建议。
4. 右侧「画布」面板：画布宽高（默认 1920×1080）、模式 `overlay`（3D 上叠加，需要 3D 节点）/ `screen`（纯 2D，隐藏 3D 画布）、
   背景色与透明度、等比缩放适配（`fit: contain|cover`）。打开面板不会弄脏场景，修改字段才升级为 v1.1。
5. 保存（`Ctrl+S`）与 3D 场景同一入口：`viewer/public/scenes/<文件名>` + `viewer/dist/scenes/<文件名>` 双写；
   校验面板对 2D 增加检查：组件 id 重复（error）、图片缺 `src`、绑定缺 entity/key、尺寸 <8px（warning）。

### 组件类型（7 类）

| type | 渲染 | 默认尺寸 | 说明 |
| --- | --- | --- | --- |
| `echarts.line` | ECharts 折线（可多序列/平滑/面积/图例） | 520×260 | 按组件 `config.maxPoints` 保留历史（默认 60 点） |
| `echarts.bar` | ECharts 柱状（多序列） | 420×260 | 实时刷新 |
| `echarts.gauge` | ECharts 仪表盘 | 260×260 | min/max/单位 |
| `text` | 文本 | 320×64 | 支持 `{value}` `{unit}` `{entity}` `{key}` 模板 |
| `image` | 图片 | 320×200 | `object-fit`/透明度；相对路径以 `viewer/public` 为根 |
| `progress` | 进度条 | 360×96 | 取首条绑定，按 `config.max` 换算百分比 |
| `metric` | 数字指标卡 | 240×120 | 取首条绑定，前缀/单位/精度 |

### Runtime 渲染

- `viewer/src/runtime/ui2d.js` 为 Studio 与 Runtime 共用渲染层：`createComponentView`（组件视图）、
  `UiDataStore`（最新值 + 环形历史，key=`componentId|entity|key`）、`UiLayer`（设计尺寸 1920×1080 的页面按容器等比
  `transform: scale()` 适配，`ResizeObserver` 自适应）。
- `mode=overlay`：`#uiRoot` 覆盖在 Babylon canvas 之上，3D 与 2D 同页共存。根层 `pointer-events:none`，
  但组件矩形 `pointer-events:auto`（v1.5 起用于 click/hover），因此组件覆盖区域会拦截 3D 拾取，画布空白处可正常点选 3D。
- `mode=screen`：`body.ui-screen` 隐藏 3D 画布与 3D 专属 HUD，整页即 2D 大屏。
- 数据来源与 3D 完全一致：嵌入 TB Widget 时走 `postMessage`；独立调试 `?demo=1` 本地模拟；
  Widget 数据源里加入组件绑定用到的设备即可（如 `Tank-01`），无需额外配置。
- 示例场景：`factory-board.scene.json`（3D 工厂 + 6 个 2D 组件 overlay）、`screen-2d-demo.scene.json`
  （纯 2D 大屏 8 组件）、`studio-2d-e2e.scene.json`（验证脚本自动生成：折线 + 指标卡，v1.1）、
  `linkage-demo.scene.json`（v1.5 2D↔3D 联动：图表点击 / 跟随选中卡 / 脚本切换，见「P2.5-M1」）。
- 一键验证：`cd tools/verify && node verify-studio-2d.mjs`（需 Studio 5190 与 Viewer 5180 已启动；
  覆盖组件库拖入、绑定、拖拽/缩放/成组/锁定、保存双写、overlay + screen 实时渲染与 3D 回归）。

### 说明与限制（P2-M1）

- 无撤销/重做、无对齐线/吸附、无复制粘贴快捷键（复制为按钮）；旋转后 resize 以 moveable 的轴对齐包围盒计算，
  极端角度下宽高语义为「未旋转本地尺寸」，与主流工具一致。
- 2D 页面坐标固定设计像素（画布宽高），运行时等比缩放；不支持 per-component 百分比布局与响应式断点。
- ECharts 仅打包 Line/Bar/Gauge + Grid/Tooltip/Legend（`echarts/core` 按需注册），新增图表类型需改
  `viewer/src/runtime/ui2d.js` 的 `use([...])` 与 `COMPONENT_TYPES`（Studio 组件库与 schema 枚举同步扩展）。
- 2D 组件的「绑定」与 3D 的 `bindings.rules` 是两套独立配置（前者存于组件自身，后者驱动 3D 节点动画），
  同一测点可同时用于两者。
- Studio 仍是开发工具：`npm run studio` 手动启动，不参与开机自启；viewer/simulator 自启不受影响。

## P2-M2：glTF 模型导入 + 3D 辅助（Studio + Runtime）

scene schema 升级到 **v1.2**（`version` 枚举 `[1, 1.1, 1.2]`，v1 / v1.1 场景无需修改即可加载）。新增 `kind:"gltf"`
模型节点、`clipping` 剖切、`annotations` 3D 标注、`tour` 相机漫游、`effects` 粒子特效五组字段；Studio 左侧新增
「模型库」、右侧新增「3D 辅助」面板（剖切 / 标注 / 漫游 / 特效 4 个子页签），Runtime 与 Studio 复用同一套
`viewer/src/runtime/gltf.js` / `aux3d.js` 实现。综合示例场景：`viewer/public/scenes/aux-3d-demo.scene.json`
（13 节点 + 机器人模型 + 4 类辅助能力全部启用）。

### glTF / GLB 导入

1. 左侧「模型库 → 上传模型」选择 `.glb` / `.gltf`（≤20MB）：服务端校验文件名与内容（GLB 必须含 `glTF` 魔数，
   glTF JSON 必须含 `asset.version`，否则 400 拒绝），写入 `viewer/public/models/` 并镜像 `viewer/dist/models/`；
   `/models/*` 由 Studio 中间件与 Viewer 静态托管（同一目录，Studio 所见即 Runtime 所得）。
2. 模型行「+ 引用」即新增 `kind:"gltf"` 节点并打开节点面板，字段：
   - `gltf.url`：模型地址（如 `/models/robot.glb`，约定放在 `/models/` 资源目录）；
   - `gltf.unitScale`：单位换算倍率（默认 1；glTF 约定建模单位=米=场景单位，乘在实例根节点缩放上）。
   节点其余属性（位置/旋转/缩放 gizmo、材质覆盖按子网格克隆、可见性、`entityRef`）与其他节点一致，
   绑定规则与批量规则可直接指向模型节点。
3. Runtime 用 `LoadAssetContainerAsync` + `instantiateModelsToScene`：同一 URL 的 AssetContainer 只加载/解析
   一次，多节点引用复用容器实例化（多实例）；加载失败自动生成占位线框 + toast 告警并置
   `root.metadata.gltfFallback=true`（子网格 `<id>.fallback`），场景其余节点不受影响。
4. 随附示例模型（均无版权限制）：
   - `viewer/public/models/robot.glb`（约 20KB）：`node tools/gen-sample-glb.mjs` 纯 Node 生成的低模 AGV 巡检
     机器人（底盘/立杆/传感器 + 4 轮，11 个子网格，glTF 2.0 单 buffer），可随时重新生成；
   - `viewer/public/models/duck.glb`（约 118KB）：Khronos glTF Sample Assets 的 Duck（CC0 / 公有领域），
     用于多实例与容器缓存的补充验证。

### 3D 辅助（Studio「3D 辅助」面板 → scene.json 字段）

| 能力 | Studio 操作 | schema 字段 | Runtime 行为 |
| --- | --- | --- | --- |
| 剖切 | 启用开关、轴向 x/y/z、位置滑杆（-15~15m，0.1 步进）、翻转保留侧、作用范围（`global` 全局 / 指定节点局部） | `clipping` `{enabled, axis, position, flip, scope}` | global 用 `scene.clipPlane`；局部按节点子网格克隆材质设 `Material.clipPlane`（与 heat/color 绑定同机制） |
| 标注 | 选中节点后「+ 添加标注」；文本、图标 dot/warn/info、锚点节点、颜色、xyz 偏移、可见 | `annotations[]` `{id, anchor, text, icon, offset, color, visible}` | HTML 标记按 `Vector3.Project` 跟随锚点世界位置（相机背后自动隐藏）；与 3D 标签层独立 |
| 漫游 | 「📷 捕获当前视角」记录相机快照（α/β/r/target，可改名/删除）；段时长（默认 4s）、循环、▶ 预览 / ■ 停止 | `tour` `{enabled, segmentSeconds, loop, points[]}` | 右下角「漫游 (n)」按钮（`enabled≠false` 且 ≥2 点才显示）；smoothstep 逐段插值 α/β/r/target，支持循环 |
| 特效 | 添加 烟 / 火 / 雨 模板；挂载节点（缺省世界坐标）、强度滑杆 0.1~2、xyz 偏移 | `effects[]` `{id, type, enabled, node, offset, intensity}` | Babylon 粒子模板：烟（灰、上升膨胀）、火（加法混合橙焰）、雨（竖条纹理顶部落雨）；发射率与尺寸随 intensity 缩放 |

### 说明与限制（P2-M2）

- 未打包 Draco / Meshopt 解码器（`@babylonjs/loaders` 默认未注册），含压缩扩展的 glTF 需先转成未压缩 GLB；
  不支持 .fbx/.obj 等格式（上传校验拒绝）。`.gltf` 的分离式外部资源（.bin/贴图）不会随上传保存，
  建议统一使用单文件 `.glb`。
- 局部剖切通过克隆材质实现，同一节点同时叠加多个材质通道（剖切 + heat/color）时以最后应用者为准；
  剖切面不参与阴影/辉光掩膜，剖切边缘无封口面（非实体切割）。
- 标注为固定屏幕大小的 HTML 标记（不随距离缩放），不做遮挡深度测试（锚点在物体后仍可能可见）。
- 漫游仅支持 ArcRotate 参数插值（无自由相机/贝塞尔路径）；播放期间用户拖拽相机不会中断插值。
- 粒子为模板化参数（发射率/速度/颜色写死在 `aux3d.js` 模板注册表），schema 只开放 type/node/offset/intensity；
  schema 与 Studio 类型下拉同步扩展即可新增模板。
- 模型上传重名直接覆盖（无版本管理）；暂无独立 3D 模型资源库（2D 资源库见 P2.6-M1；对象存储规划 SeaweedFS）。
- Studio 仍为手动启动（`npm run studio`），viewer/simulator 自启不受影响。

### 一键验证（P2-M2）

`cd tools/verify && node verify-studio-3d.mjs`（需 Studio 5190 与 Viewer 5180 已启动）覆盖：
UI 上传 `robot.glb`（伪造 GLB 被 400 拒绝）→ 引用建 gltf 节点（11 子网格）→ 剖切 x@2.0m → 添加标注 →
捕获 2 个漫游快照并预览 → 挂 3 种粒子特效 → 断链 URL 触发兜底占位 → 保存 `aux-3d-demo.scene.json`
（public+dist 双写）→ Studio 重载 → Runtime 加载并断言 datasets / 漫游按钮。

## P2-M3：Monaco 脚本 + 沙箱执行（Studio + Runtime）

scene schema 升级到 **v1.3**（`version` 枚举 `[1, 1.1, 1.2, 1.3]`，v1/v1.1/v1.2 场景无需修改即可加载）。
事件动作新增 `type:"script"`：内联 `script` 代码或引用顶层 `scripts` 复用表的 `scriptId`；可选 `timeoutMs`
（100~5000，默认 2000）。脚本在 Runtime 的 **Web Worker 沙箱**中执行，通过只读 `ctx` API 读取遥测快照并登记
受控动作，由主线程校验后应用，与内置动作（select/toast/highlight/jump…）并存。示例场景：
`viewer/public/scenes/script-demo.scene.json`（「转速>1500 高亮电机 3 秒」+「点击储罐弹出液位 toast」）。

### schema v1.3 变化

| 位置 | 字段 | 说明 |
| --- | --- | --- |
| 根 | `scripts` | 复用脚本表 `{ id: code }`，id 匹配 `^[A-Za-z_][A-Za-z0-9_.-]*$`，代码 1~20000 字符 |
| `events[].actions[]` | `type:"script"` | 新增动作类型；需提供 `script` 或 `scriptId` 二者之一（JSON Schema `allOf/if/then/anyOf`） |
| `events[].actions[]` | `script` | 内联 JS 代码（1~20000 字符） |
| `events[].actions[]` | `scriptId` | 引用 `scripts` 表中的脚本 id |
| `events[].actions[]` | `timeoutMs` | 单次执行超时（100~5000ms，默认 2000；运行时上限 5000） |

保存时双端校验：Studio 前端 `validateNow()` 与服务端 `/api/scene` POST 均调用共享的
`viewer/src/runtime/scriptSandbox.js#checkScriptSyntax`（轻量 parser = `new Function` 仅解析不执行），
校验脚本长度上限、语法、`scriptId` 引用完整性与 scripts 表 id 规范；非法脚本返回 400「脚本校验失败」
（含 `path/message` 明细）。Runtime 加载旧版本场景不受影响（v1/v1.1/v1.2 无 scripts 字段照常渲染）。

### Studio：Monaco 编辑器 + 调试面板

「事件」页签 → 事件卡片「+ 脚本」新增脚本动作 → 「编辑脚本…」打开全屏弹窗：

- **Monaco 编辑器**（vs-dark 主题，仅开发态按需动态加载）：通过 `addExtraLib` 注入 `ctx` 的 TypeScript
  类型声明（`DTScriptEvent` / `DTEntitySnapshot` / `DTNodePropertyPath` / `DTScriptContext`），输入 `ctx.`
  即出现 select/clearSelection/highlight/toast/setNodeProperty 等补全；TS Worker 走 Vite `?worker` 独立线程。
- **调试面板**：手动构造触发事件（type/entity/key/value/node）+ 模拟遥测快照 JSON，点「▶ 手动运行」在
  **真实 Worker 沙箱**中执行（与 Runtime 同一实现，不影响场景），回显 `ctx.log` 输出、执行耗时、登记的
  动作清单；超时/语法/运行错误以红色行显示（超时标注「已强制终止 Worker」）。
- **scripts 复用表**：事件页签底部「复用脚本」区可新建/重命名/删除脚本条目；脚本动作「来源」切到
  「引用 scripts 表」即可跨事件复用同一份代码（重命名自动改写引用方的 `scriptId`）。
- 脚本动作卡片显示前 3 行预览与超时输入；应用/保存进 `scene.json`（`ensureV13` 自动把版本升到 1.3）。
- 无头钩子：弹窗打开期间暴露 `window.__DT_SCRIPT_EDITOR__`（`getValue/setValue/run/logs/apply/close`），
  `body.dataset.scriptEditorOpen/scriptEditorReady` 供自动化断言。

### Runtime 沙箱安全边界（防御纵深，非对抗恶意代码）

| 层 | 实现 |
| --- | --- |
| 隔离 | 每次执行 `new Worker(Blob URL)` 独立线程，完成/超时/异常立即 `terminate()`：死循环不阻塞主线程、运行间无残留状态 |
| 无 DOM/网络 | Worker 环境本身无 DOM；执行前把 `fetch/XMLHttpRequest/WebSocket/EventSource/importScripts/Worker/SharedWorker/WebAssembly/indexedDB/caches/navigator/postMessage/close/self/globalThis/window/document/localStorage/sessionStorage` 以同名参数遮蔽为 `undefined`（严格模式函数包裹） |
| 只读数据 | `ctx.event`（深冻结）、`ctx.snapshot()/get()/getNodes()` 为结构化克隆的只读副本，脚本无法回写遥测/场景 |
| 受控动作 | 脚本只能登记动作，由主线程白名单应用：`select`（需节点有 entityRef）/`clearSelection`/`highlight`/`toast`（level 白名单、文案截断 300 字）/`setNodeProperty`（路径白名单 `visible / position|rotation|scaling.[xyz] / material.(alpha|baseColor|emissiveColor)`，颜色解析失败忽略，仅运行时生效不写回 JSON） |
| 资源上限 | 超时默认 2s（可配 100~5000ms，超时 +50ms 强制终止并回显错误）；动作 ≤50（超出标记 overflow）、日志 ≤200 条×500 字符；单脚本 ≤20000 字符 |
| 错误回显 | 语法错误在执行前拦截；运行异常/超时返回 `{ok:false,error,timedOut}`，Runtime toast 错误提示 + `body.dataset.scriptRuns/scriptErrors/scriptLastActions/scriptLast` 数据集供监控/无头断言 |

已知局限：同源 Worker 内仍可通过 `Function` 构造器触达真实全局（浏览器同源策略决定，无法在 Worker 内
彻底封死），因此脚本应视为**操作者信任域内**的场景片段（类似电子表格宏），不要执行不可信第三方代码；
需要强隔离时应升级为独立 origin iframe sandbox / 服务端执行。沙箱不做网络白名单代理，`ctx` 之外无 I/O。

### ctx API（类型声明同步于 `studio/src/editor/monaco.js#SCRIPT_DTS`）

| API | 说明 |
| --- | --- |
| `ctx.event` | `{type:'click'|'telemetry'|'manual', entity, key, value, node, ts}` 只读；**v1.5** 组件事件另含 `component / componentTrigger(click|hover) / bindingIndex` |
| `ctx.get(entity, key)` | 读取实体测点最新值（entity 不区分大小写，未命中返回 `undefined`） |
| `ctx.snapshot()` / `ctx.getNodes()` | 全部实体遥测快照 / 场景节点列表（只读） |
| `ctx.log(...args)` | 写入运行日志（Studio 调试面板 / 无头验证回读） |
| `ctx.select(target)` / `ctx.clearSelection()` | 选中实体名或节点 id / 清除选中 |
| `ctx.highlight(target, {color, ttlMs})` | 高亮节点/实体（事件高亮层，独立于选中高亮） |
| `ctx.toast(message, level, ttlMs)` | 弹出提示（info/warning/error） |
| `ctx.setNodeProperty(target, path, value)` | 运行时修改白名单属性（变换/可见性/材质通道） |
| `ctx.effect(id, opts)` | **②粒子增强** 控制粒子特效：`{enabled, burst(1~500), intensity(0~4), emitRate(0~5000), color, colorEnd, param:'intensity'\|'emitRate'\|'color', value, min, max, outMin, outMax}`；与 `effect` 动作同构，未知 id 只告警不抛异常（详见「视觉轨 ②：粒子增强」） |
| `ctx.selection` / `ctx.getSelection()` | **v1.5** 当前选中只读快照 `{nodeId, entity, dataEntity, twinId}`（无选中为 `null`） |
| `ctx.setSelection(target)` | **v1.5** 受控切换选中（实体名/节点 id，未命中不改变），经主线程白名单应用并广播（来源 `event`，与组件动作一致）；清除用 `ctx.clearSelection()` |

### 说明与限制（P2-M3）

- Monaco 仅存在于 Studio（开发工具），Runtime 产物不含编辑器；语法标记（红线）关闭，改由保存校验与
  调试面板错误行反馈（规避 Monaco TS Worker 在弹窗快速关闭时的诊断竞态）。
- 遥测事件仍按**上升沿**触发一次；脚本内如需迟到数据（如点击时读当前液位），用 `ctx.get()` 主动读取快照。
- 脚本动作在 `_runActions` 中**异步**执行（不阻塞其余动作），同一事件多个脚本并行；执行顺序不保证。
- `setNodeProperty` 为一次性写入（非绑定），下一帧其他绑定/事件仍可能覆盖同一属性；持久化修改请写回 scene.json。
- `jump` 脚本动作不支持（属于内置动作）；脚本不能发起网络请求、读写存储或跨 worker 通信。
- 脚本长度上限 20000 字符；无 source map 调试（调试面板仅回显日志与动作）。

### 一键验证（P2-M3）

`cd tools/verify && node verify-script.mjs`（需 Studio 5190 与 Viewer 5180 已启动）27 项断言全过，覆盖：
Studio 新建遥测事件（Motor-* rpm>1500）→「+脚本」→ Monaco 弹窗打开/写入/调试运行（日志+动作回显）→
应用到动作 → 新建 scripts 表条目并重命名 `tank-level-toast` → Monaco 编辑示例 2 → 新建点击事件（tank01）
切换「引用 scripts 表」→ 客户端语法校验拦截非法脚本 → 保存 `script-demo.scene.json`（public+dist 双写，
v1.3/scripts=1/scriptActions=2）→ 服务端非法脚本 POST 400 → Runtime 遥测上升沿触发脚本（高亮+toast，
runs=1/errors=0）→ 沙箱逃逸面遮蔽断言 → 死循环 300ms 超时强制终止 → 语法错误回显 → 真实 canvas 点击
储罐触发液位 toast+选中 → v1 factory 场景向后兼容 → 双端 console 零错误。截图：`logs\p2m3-studio-mono.png`
（Monaco 编辑器）、`logs\p2m3-studio-debug.png`（调试面板回显）、`logs\p2m3-studio-events.png`（事件/脚本配置）、
`logs\p2m3-runtime-script.png`（转速超限高亮+toast）、`logs\p2m3-runtime-click.png`（点击储罐液位 toast）。

## P2.5-M1：2D ↔ 3D 双向联动（Studio + Runtime，schema v1.5）

scene schema 升级到 **v1.5**（`version` 枚举新增 `1.5`，v1~v1.4 场景无需修改即可加载）。核心是让 2D 图表/卡片、
3D 场景与脚本共享同一份「当前选中」，并允许组件事件驱动 3D 选中、高亮与相机动画：

- **选中总线（SelectionBus）**：Runtime 维护单一选中态 `{nodeId, entity, dataEntity, twinId}`，3D 拾取、
  2D 图表点击（`bindingIndex` 对应绑定实体）、组件动作、脚本 `setSelection` 统一入总线；每次变化广播
  `window` CustomEvent `dt-selection`，并发布 `body.dataset.selectionVersion / selectionNode / selectionEntity /
  selectionTwin / selectionDataEntity / selectionSource / lastSelectionEvent` 供 UI 与无头验证消费。
  实体名解析不区分大小写，兼容 `twin://<实例id>`（`dataEntity` 取孪生体绑定的设备名）。
- **2D 组件事件**：`ui.components[].events[]`（**v1.5**）支持 `trigger.type = click | hover`，`actions[]` 复用
  场景事件动作体系并新增 `selectNode / highlightNode / flyTo`（原有 `clearSelection / toast / highlight /
  script` 同样可用）。动作目标 `node`/`entity` 支持两个占位符：`$binding`（当前点击序列对应的绑定实体，
  未命中时退回组件首条绑定）与 `$selection`（当前选中）；`toast` 模板新增 `{component}`。
  ECharts 序列点击会把 `seriesIndex` 映射为 `bindingIndex`，同一图表的组件级 click 用 350ms 去重，避免
  一次点击触发两遍动作。
- **相机 `flyTo`**：按目标节点（含子网格）世界包围盒计算中心与半径，ArcRotateCamera 以 `CubicEase` 平滑
  聚焦（默认 900ms，可配 `durationMs 100~10000`、`radiusFactor 0.2~5`）；运行中再次触发会重新取景，
  `body.dataset.flyCount / flyTarget / flyTargetFinal / flying / flyRadius` 可观测。
- **跟随选中（`$selection` 绑定）**：`ui.components[].bindings[].entity` 可写 `"$selection"`，组件自动使用
  当前选中实体的数据源（孪生体选中时用其设备名），选中切换即时刷新折线图/指标卡/文本；历史曲线用全局
  历史按实体回放，因此切换后能立即画出该实体最近的趋势。文本组件模板 `{entity}` 会显示当前实体名。
- **脚本 ctx 扩展**：`ctx.selection` / `ctx.getSelection()` 返回选中快照；`ctx.setSelection(target)` 登记受控
  动作，由主线程白名单应用（选中广播来源 `event`）；组件事件中 `ctx.event` 增加 `component / componentTrigger /
  bindingIndex`。沙箱边界（Worker、无 DOM/网络、超时、动作白名单）保持不变。
- **Studio**：2D 组件属性面板每条绑定新增「跟随选中」勾选框（写入/移除 `$selection`），实体输入框
  提示 `Motor-01 或 $selection`；新增「组件事件」区，可按 click/hover 添加事件、编辑 id 与动作列表，
  动作编辑器与场景事件共用（含脚本弹窗、AI 生成入口）。保存仍走 Ajv + 语义校验：事件 id 唯一、
  触发类型合法、字面量目标节点存在、脚本语法与 `scriptId` 引用有效，保存后 `version` 为 1.5。
- **示例场景** `viewer/public/scenes/linkage-demo.scene.json`：3D 电机/泵/储罐与管道，2D 柱状图（3 条绑定）、
  跟随选中的「当前设备」文本与详情指标卡、脚本切换卡。点击柱体 → `$binding` 选中并高亮对应设备 +
  相机 flyTo + toast；点击 3D 设备 → 跟随卡切换数据源；点击脚本卡 → `ctx.setSelection` 在
  Motor-01 → Pump-01 → Tank-01 间轮换。访问：
  `http://127.0.0.1:5180/?demo=1&scene=/scenes/linkage-demo.scene.json`。
- **一键验证**：`cd tools/verify && node verify-linkage.mjs`（需 Studio 5190 与 Viewer 5180 已启动）
  **23/23 PASS**：Studio 回读 v1.5 场景、切换「跟随选中」、事件卡片与 `$binding` 目标、添加 hover 事件与
  脚本动作、Monaco 共享事件上下文、保存临时场景双写并清理；Runtime 真实 3D 指针点击进入选中总线
  （`source=3d`）、`dt-selection` 广播与跟随卡刷新、组件 hover、柱体点击 `$binding` 选中 + flyTo、
  脚本 `setSelection` 轮换。截图：`logs\p25-studio-linkage.png`、
  `logs\p25-runtime-linkage-initial.png`、`logs\p25-runtime-linkage-chart.png`、
  `logs\p25-runtime-linkage-script.png`。

### 说明与限制（P2.5-M1）

- 选中为**单选**（无多选/框选联动）；选中态仅存于 Runtime 会话，不写回 scene.json，刷新后清空。
- `selectNode / highlightNode / flyTo` 的目标需能解析到场景节点（节点 id 或实体名）；仅存在于遥测中的
  实体可以「跟随选中」取数，但不会有 3D 高亮/相机动作（控制台 warning，不报错）。
- `flyTo` 只适配 ArcRotateCamera（`tour` 漫游启用时可能与其相机动画竞争，建议联动场景不开启自动漫游）。
- 2D 事件目前只有 click / hover；无 dblclick、长按、数据点框选。overlay 模式下组件矩形会拦截指针事件
  （为支持 click/hover），组件覆盖区域不能直接点选其下 3D 设备；组件外空白区域可正常拾取 3D。
  （P2.6-M1 起可用「隐藏 2D 层」临时穿透点选，见下节。）
- 图表序列点击与组件级 click 的 350ms 去重窗口意味着极快连点同一柱体可能被合并为一次动作。
- 下一步：模型格式扩展（OBJ / STL / FBX / CAD / 点云），持续围绕「模型 → 场景 → 数据 → 交互」补齐导入链路。

## P2.6-M1：Studio 同屏编辑 + 2D 资源库 v1

目标：不再在「3D 场景 / 2D 画布」两个模式间来回切换，默认在**一个页面同时编辑 3D 与 2D**；2D 侧提供
可搜索、可拖拽、可上传的资源库。scene JSON schema 保持 v1.5 不变，Runtime 不受影响。

### 一、同屏编辑（默认视图）

- **同一画布叠加**：中央 Babylon canvas 上覆盖一层与 Runtime 完全同源的 2D overlay（复用
  `viewer/src/runtime/ui2d.js` 的 `createComponentView / UiDataStore / getCanvasConfig`，以及相同的
  `contain/cover + 居中 scale` 算法），因此编辑态看到的组件位置、图表样式与 5180 Runtime 一致。
  overlay 根节点 `pointer-events:none`，组件矩形 `pointer-events:auto`，空白处点击穿透到 3D。
- **统一场景树**：左栏场景树分「3D 场景 / 2D 组件」两段，2D 按 zIndex 倒序；搜索框同时过滤节点 id/名称/kind/
  设备与组件 id/名称/类型；各段带「显示/隐藏」按钮，等价于画布工具栏的 2D/3D 层开关。
- **选择互斥**：真实点击 2D 组件 → `selectedComponentIds` 生效、清空 3D 选中与 gizmo、右侧自动切到组件属性；
  点击 3D 网格 → 选中节点、清空 2D 选择、显示位移/旋转/缩放 gizmo。同一时刻只有一个选中对象。
- **编辑能力**：选中 2D 单组件后 moveable 提供拖拽/缩放/旋转，成组组件支持整体拖拽；几何在 dragEnd 写回
  scene 草稿（下一帧即校验）。双击组件切换锁定，`Delete/Backspace` 删除，`Esc` 取消选择。3D 继续使用 gizmo
  与右侧数值面板；材质、绑定、事件、组件事件、孪生体等原有面板全部保留，按选中类型切换。
- **图层显隐**：`隐藏 2D 层` 将 overlay 设为 `opacity:0 + pointer-events:none`，可直接点选原本被图表遮住的
  3D 设备；`隐藏 3D 层` 调用 `editor.setContentVisible(false)` 禁用全部 3D 根节点（相机/网格保持），
  只编辑 2D。恢复后原选中状态按当前选择重新计算。
- **聚焦 2D**：保留旧版纯 2D 画布（多选/框选/标尺/图层列表）用于像素级排版；顶部「聚焦 2D」即切换，
  「同屏编辑」随时返回。AI 大屏生成仍直接进入聚焦 2D。
- **保存/预览**：仍写同一份 `state.scene` 与同一 `/api/scene`，版本号不强制升级；保存后可用 Runtime
  一键预览。新增 `editor.screenPosition(id)` 仅用于测试/投影调试，不写回场景。

### 二、2D 资源库 v1

- **入口**：左栏模式 Tab「场景树 / 资源库」，与模型库上下并列；顶部搜索框 + 分类按钮
  （全部 / 基础组件 / 图表预设 / 工业图标 / 背景装饰 / 我的上传）。
- **内置资源（只读，26 个）**：7 类基础组件；3 个带默认配置与绑定的图表预设（产线转速折线、三点位温度柱状、
  0–120°C 仪表盘）；12 个自绘 SVG 工业图标（泵/阀/储罐/电机/风机/管道/传感器/传送带/机械臂/压力表/过滤器/
  空压机）；4 个背景/装饰（网格、电路、科技边框、标题分隔线）。
- **拖拽/点击添加**：拖拽卡片写入 `application/x-dt-asset`（组件另写 `application/x-dt-component`），
  释放到画布即创建；点击卡片在画布中心创建。图表预设创建后自带 `config/bindings`；图标与上传图片使用
  `image` 组件 + `config.src`，尺寸取资源元数据并夹取在画布内。
- **上传与持久化**：`POST /api/assets?name=...`（≤5MB）按文件内容识别 PNG/JPEG/WebP/SVG，写入
  `viewer/public/assets/library/uploads/` 与 `viewer/dist/...` 双份，并更新 `data/library/manifest.json`；
  `GET /api/assets` 列出（按创建时间倒序，过滤丢失文件）；`DELETE /api/assets?id=up-...` 仅允许删除上传资源。
  刷新 Studio 后「我的上传」仍在。SVG 额外消毒（拒绝 script/foreignObject/on*/javascript:/DOCTYPE/ENTITY 等），
  静态响应带 `X-Content-Type-Options: nosniff`，SVG 另加 `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'`；
  前端只通过 `<img>` 引用，不内联执行。
- **推荐用法**：大屏先用「图表预设」快速搭骨架 → 用「工业图标」做设备图标/图例 → 上传企业 Logo/机房照片 →
  搜索框按名称/标签过滤；内置资源不可删除，上传资源卡片右上角删除仅影响本地文件与 manifest。

### 三、关键文件与验证

- 新增：`studio/src/editor/assetCatalog.js`、`studio/src/editor/assetStore.js`、
  `studio/src/components/SceneOverlayEditor.vue`、`studio/src/components/AssetLibrary.vue`、
  `data/library/manifest.json`；修改：`studio/src/App.vue`、`store.js`、`editorScene.js`、`SceneTree.vue`、
  `styles.css`、`studio/vite.config.js`。
- 一键验证：`cd tools/verify && node verify-studio-unified.mjs`。覆盖：默认 unified 与 overlay 数量/缩放；
  真实点击 tank01（3D 选中 + gizmo + 高亮）与仪表盘（2D 选中 + moveable）；`setTransformAxis` 移动 3D；
  真实拖拽 2D（几何偏差 <6px）；2D 层隐藏后点选被挡 motor01；3D 层隐藏/恢复；保存临时场景 public+dist 双写；
  Runtime 回读 3D/2D 位置一致；资源库搜索、拖入预设/图标/上传图、SVG 上传元数据与安全头、恶意 SVG 400、
  刷新后上传仍在、清理。截图：`logs\p26-unified-initial.png`、`p26-unified-2d-selected.png`、
  `p26-unified-2d-hidden.png`、`p26-unified-assets-drop.png`、`p26-unified-upload.png`、
  `p26-unified-reload.png`、`p26-runtime-unified.png`。
- 回归：`validate:scene` 全过；`verify-runtime / studio / studio-3d / studio-2d / linkage / script / twin /
  ai / dashboard / mcp` 全部 PASS。

### 四、说明与限制（P2.6-M1）

- 同屏模式下 2D 组件矩形仍会拦截指针（这是 Runtime 点击/悬停语义），被遮挡的 3D 用「隐藏 2D 层」点选；
  未做 3D 半透明穿透或点击优先级菜单。
- 同屏模式仅支持 2D 单选（moveable 单组件缩放/旋转、成组拖拽）；多选/框选/批量对齐仍在「聚焦 2D」旧画布。
- 资源库只接受位图与 SVG，不接受 PDF/AI/字体/3D 模型；上传文件名会清洗，不做去重（同图可多次上传）。
- 资源库 API 自 P5 起要求登录（editor+ 可上传；见「P5：权限管理 + 多租户」章节）；上传目录与 manifest 均在本机项目内。
- 下一步：3D 材质/特效/动画编辑器（待调研结论，本里程碑不做）；资源库后续可扩展文件夹、标签、缩略图缓存与
  模板发布。

## P3-M1：孪生体语义层（Studio + Runtime）

对标 INDICS「孪生体」核心概念，在**不改动既有场景/绑定**的前提下增加一层设备语义模型：

- **类型（twin type）**：设备类型 → 常数属性 / 感知属性（TB telemetry）/ 业务属性（本地表达式派生）
  + 事件（阈值判断）+ 行为（control/notify/script 定义）。
- **实例（twin instance）**：↔ ThingsBoard Device（按设备名绑定），可覆盖常数属性、关联场景节点、启停用。
- **存储**：`data/twins/types/<id>.json`、`data/twins/instances/<id>.json` 为唯一真源；Studio API 每次写入后
  重建 `viewer/public/twins/twins.json` 并同步 `viewer/dist/twins/twins.json`（与场景双写策略一致）。
- **Runtime**：启动时可选加载 `twins/twins.json`（404 时完全保持旧行为），把业务属性合并进对应设备的遥测值，
  因此现有 3D label、2D 指标卡、Inspector 无需改动即可显示派生值；同时提供 `twin:<id>` / `twin://<id>` 伪实体
  供绑定寻址。

### 模型结构（`viewer/public/schemas/twin-type.schema.json` / `twin-instance.schema.json`）

```jsonc
// data/twins/types/centrifugal-pump.json（节选，完整示例见 data/twins/examples/）
{
  "schemaVersion": 1, "id": "centrifugal-pump", "name": "离心泵", "version": 1,
  "attributes": {
    "constant": [{ "key": "model", "name": "型号", "dataType": "string", "value": "CP-200" },
                 { "key": "ratedRpm", "name": "额定转速", "dataType": "number", "unit": "rpm", "value": 1500 }],
    "sensed":   [{ "key": "rpm", "name": "转速", "dataType": "number", "telemetryKey": "rpm" },
                 { "key": "temperature", "name": "温度", "dataType": "number", "telemetryKey": "temperature" }],
    "business": [{ "key": "efficiencyGrade", "name": "效率分级", "dataType": "string",
                   "expr": "rpm >= 1100 ? 'A' : rpm >= 900 ? 'B' : 'C'" },
                 { "key": "loadPercent", "name": "负载率", "dataType": "number", "unit": "%",
                   "expr": "clamp(rpm / ratedRpm * 100, 0, 130)" }]
  },
  "events": [{ "id": "overheat", "name": "超温", "attr": "temperature", "op": "gt", "threshold": 52,
               "level": "warning", "message": "温度 {value}°C 超过阈值 {threshold}°C（孪生体超温）",
               "cooldownMs": 15000 }],
  "behaviors": [{ "id": "shutdown", "name": "停机", "type": "control",
                  "params": { "rpc": "setPower", "value": false } }]
}
```

实例：`{ schemaVersion, id, name, typeId, deviceName, sceneNode?, enabled, constantOverrides, createdAt? }`。
校验分两层：Ajv 结构校验 + 共享语义校验（`validateTwinType/validateTwinInstance`：id/key 规范、类型匹配、
表达式可编译、变量必须来自模型属性、业务属性依赖环检测、事件属性/行为类型、实例覆盖 key 必须存在）。

### 业务属性：安全表达式（`viewer/src/runtime/twinExpr.js`）

不使用 `eval` / `new Function`，手写 Lexer + Pratt Parser + AST 解释器；无属性访问、赋值、循环、网络/DOM。
白名单函数：`abs round floor ceil sqrt pow min max clamp fixed str num len if contains`；常量 `PI/E`；
支持三元 `?:`、`??`、`|| &&`、比较/算术。长度 ≤2000、AST 深度 ≤64、函数参数 ≤8。依赖自动从表达式推导，
多轮求值兼容业务属性互相引用；Studio 保存前与 Runtime 使用同一实现。示例：`rpm >= 1100 ? 'A' : ...`。

### 绑定寻址（scene schema v1.4，向后兼容 v1/v1.1/v1.2/v1.3）

```jsonc
{ "source": { "entity": "twin://pump-01", "key": "rpm" } }     // 路径写法（可带 attr 段：twin://pump-01/rpm）
{ "source": { "twin": "pump-01", "attr": "temperature" } }     // 结构写法
```

两种写法在 Runtime 统一归一化为伪实体 `twin:pump-01`，`{entity,key}` 旧规则完全不变。2D 组件 binding 的
`entity` 也可直接填 `twin://pump-01`。事件仪表上：孪生体事件仅在场景确实引用该实例时触发（上升沿 + cooldown），
避免对既有 factory 场景产生额外 toast；twin 伪实体不进入原有遥测事件引擎（不会命中 `alarm` 通配告警）。

### Studio API（`studio/vite.config.js`，127.0.0.1:5190）

| 方法/路径 | 说明 |
| --- | --- |
| `GET /api/twins` | 类型 + 实例列表，并重建 twins.json bundle（返回 `types/instances/bundle/written`） |
| `GET /api/twin?kind=type|instance&id=` | 读取单个 JSON |
| `POST /api/twin` | `{kind,data}`：Ajv + 语义校验 → 400「孪生体校验失败」（含 `path/message`）；成功后写 `data/twins` 并双写 bundle |
| `DELETE /api/twin?kind=&id=` | 删除；类型仍被实例引用时返回 409 并列出实例 id |
| `GET /api/tb/devices` | 服务端代理 ThingsBoard `/api/tenant/devices`（tenant token 仅内存缓存 30 分钟，密码读 `logs/.tenant-password`，不落盘），供实例绑定一键拉取 |

### Studio「孪生体」面板（P3-M1）

右侧新增「孪生体」Tab（3D/2D 模式均可用）：类型列表 + 编辑器（类型 id/名称/描述、常数/感知/业务属性表、
事件表、行为表）、实例树（按类型分组，显示绑定的 TB 设备 chip）+ 实例编辑器（id/名称/类型/TB 设备输入 +
「从 TB 拉取」/场景节点/启停/常数覆盖）、导入 JSON 文件、导出类型/实例 JSON、保存/删除与校验错误列表。
绑定面板对 `{twin,attr}` 规则显示专属行并可在设备寻址/孪生体寻址间切换；校验器会检查孪生体实例是否存在。
无头钩子：`window.__DT_TWINS__`（state/loadTwins/saveType/saveInstance/fetchTbDevices/exportTwin/importTwinText…），
`body.dataset.twinTypes/twinInstances/twinDraftType/twinDraftInstance/twinTbDevices`。

### 示例与验证入口

- 示例类型/实例：`data/twins/examples/centrifugal-pump.example.json`、`pump-01.instance.example.json`
  （pump-01 → Pump-01，覆盖型号 CP-200B）。
- 示例场景：`viewer/public/scenes/twin-demo.scene.json`（v1.4）——泵标签增加 `efficiencyGrade`，
  三张 2D 指标卡展示效率分级/负载率/健康指数，规则分别使用 `twin://pump-01` 与 `{twin,attr}`。
- 一键验证：`cd tools/verify && node verify-twin.mjs`（Studio 5190 + Viewer 5180 已启动）。

### 说明与限制（P3-M1）

- 行为（behaviors）目前是**模型定义**（control/notify/script + params），执行/编排留待 P3-M2（LogicFlow）；
  Runtime 当前只执行属性派生与事件提示。
- 业务属性为**本地计算**，未回写 ThingsBoard 服务端属性；需要共享给其他系统时可在后续里程碑通过 TB REST 写入。
- 感知属性按 `telemetryKey` 从同一实体遥测取值；未收到的 key 不参与派生（依赖未齐的业务属性跳过本轮）。
- 事件提示仅 toast + `body.dataset.twinLastEvent`，尚未进入告警中心；复杂动作可先通过既有 scene 事件脚本实现。
- 表达式不支持字符串方法/属性访问/自定义函数；需要更复杂逻辑时用脚本事件（P2-M3 沙箱），两者边界清晰。
- twin bundle 为构建期/保存期快照；直接手改 `data/twins` 文件后需调用 `GET /api/twins` 或经 Studio 保存以重建 bundle。
- 类型 id 重命名受保护：仍有实例引用旧 id 时 Studio 会阻止保存（避免新旧文件并存）；实例 id 重命名目前不检查
  场景绑定引用，改名后需同步修改 scene 中 `twin://<id>` / `{twin:<id>}` 寻址。

## P3-AI：AI 辅助开发（Studio，OpenAI 兼容）

Studio 顶部「AI 助手」打开统一侧栏，四项能力都遵循同一条安全链路：
**自然语言指令 → Studio 服务端代理调用模型 → JSON/代码解析 → Ajv + 语义校验 → diff/结果预览 → 用户确认 → 只写入当前草稿**
（不会自动保存到磁盘，也不会自动执行诊断建议）。

| 能力 | 输入 | AI 返回契约 | 校验与应用 |
| --- | --- | --- | --- |
| 场景生成/修改 | 指令（≤6000 字）+ 当前 scene.json | `{type:"scene",summary,patch:[RFC6902...]}`，过大时可返回 `scene` 全量对象 | 服务端应用 patch 子集（add/remove/replace/test/copy/move，≤200 操作，禁止 `__proto__` 等键）得到候选；Ajv schema + 语义校验（id 重复、parent/绑定目标/跳转目标、脚本语法、组件类型、构建器参数兼容）；客户端按 id 语义 diff；确认后写入编辑器草稿；若 3D 构建仍失败自动回滚 |
| 大屏生成 | 指令 + 当前场景/实体列表 | `{type:"ui",summary,ui:{canvas,components[]}}` | 强制 1920×1080、`mode:"screen"`；只允许现有 7 类组件；id 去重、几何数字/范围归一化；合并进 `scene.ui` 保留原 3D 节点与绑定；确认后应用并切到 2D 画布 |
| 脚本生成 | 指令 + 事件上下文 + 当前脚本/选区 + ctx API 白名单 | 纯 JavaScript 代码（可带 Markdown 代码块，服务端剥离） | 服务端 `checkScriptSyntax` 语法校验；UI 内插入 Monaco；有选区则替换选区并再次校验**合并后的完整脚本**，失败自动恢复原代码；无选区则替换编辑器全文，避免重复声明 |
| 诊断助手 | 最近 console 错误、校验错误/警告、脚本调试日志、事件摘要、场景统计 | `{type:"diagnosis",summary,severity,causes[],suggestions[],refs[]}` | 只展示原因/建议/引用，**不自动修改**任何文件或场景；可一键收集/清空当前捕获 |

### 配置方式（不含真实 Key）

1. Studio 顶部「AI 助手」→「设置」，填写：
   `enabled`、`baseUrl`（OpenAI 兼容根地址，例如 `https://api.deepseek.com/v1`）、`apiKey`、`model`、
   `temperature`（0~2）、`maxTokens`（256~16384）。
2. 保存到本机 `data/ai/config.json`；`data/ai/config.example.json` 是字段样例。
3. `baseUrl` 只需填到 `/v1`；服务端会自动补 `/chat/completions`（已包含则不重复追加）。
4. 环境变量可覆盖文件配置（适合临时切换网关/CI）：
   `DT_AI_ENABLED`、`DT_AI_BASE_URL`、`DT_AI_API_KEY`、`DT_AI_MODEL`、`DT_AI_TEMPERATURE`、`DT_AI_MAX_TOKENS`；
   设置面板会显示当前被环境变量覆盖的字段。环境变量优先级高于 `config.json`。
5. 未配置/停用时请求返回 409（`AI_NOT_CONFIGURED` / `AI_DISABLED`），前端显示配置引导，不报错、不崩溃。

### Key 与服务端安全边界

- `apiKey` 只从 `data/ai/config.json` 或服务端环境变量读取；`GET /api/ai/config` **永不返回 apiKey 字段**，
  只返回 `hasKey` 与掩码 `apiKeyMasked`（形如 `••••••••1234`）。
- 浏览器只调用本机 `/api/ai/*`；生成请求体不含 Key。只有 `POST /api/ai/config` 会携带 Key（用于保存到本机文件）。
- 上游 `Authorization: Bearer <key>` 只存在于 Studio 服务端进程内；服务端日志不输出请求头/请求体/Key。
- `baseUrl` 仅允许 http/https，禁止内嵌用户名/密码；上游请求 `redirect:"error"`，超时 120s，响应上限 6MB。
- 上游错误只回显 HTTP 状态与提示，不回显上游响应体（避免意外回显密钥）；生成结果只作为候选，不直接写盘。
- Key 在本机配置文件中为明文（与多数本地开发工具一致），请勿把 `data/ai/config.json` 提交/发给他人。

### Studio API（`studio/server/ai.mjs`，经 Vite 中间件挂载）

| 方法/路径 | 请求体 | 说明 |
| --- | --- | --- |
| `GET /api/ai/config` | - | 返回公开配置（enabled/baseUrl/model/temperature/maxTokens/hasKey/apiKeyMasked/configured/envOverrides/configFile） |
| `POST /api/ai/config` | `{enabled?,baseUrl?,apiKey?,model?,temperature?,maxTokens?,clearApiKey?}` | 保存到 `data/ai/config.json`；空 apiKey 视为保持不变，`clearApiKey:true` 清除 |
| `POST /api/ai/scene` | `{instruction,scene}` | 场景候选：`{ok,type:"scene",summary,patch?,candidate,validation:{valid,schemaOk,errors,warnings},meta}` |
| `POST /api/ai/screen` | `{instruction,scene}` | 大屏候选：`type:"ui"`，`candidate.ui.canvas` 固定 1920×1080 screen |
| `POST /api/ai/script` | `{instruction,scene,context,currentCode,selection}` | 脚本候选：`type:"script",code`，服务端已做语法检查 |
| `POST /api/ai/diagnose` | `{diagnostics,note?,scene}` | 诊断结果：`type:"diagnosis"`，仅建议不执行 |

`meta` 只包含 model/usage/durationMs，不包含 baseURL 或 Key。AI 候选应用到草稿后仍需用户点击「保存」才会写回
`viewer/public/scenes` 与 `viewer/dist/scenes`。

### 快捷入口

- 顶部 `AI 助手`：打开侧栏，默认场景 Tab。
- 画布设置（2D）：「用 AI 生成 1920×1080 大屏」。
- 事件面板 → 动作脚本 → Monaco 弹窗：「AI 生成…」自动带入事件触发/动作上下文与当前选区。
- 校验面板标题：「AI 诊断」自动收集当前 console/校验/事件摘要。

### 测试与 Mock（不访问真实外部 API）

- `tools/mock-openai/server.mjs`：本地 OpenAI 兼容 Mock，默认 `127.0.0.1:5299`；E2E 用 `MOCK_OPENAI_PORT=0`
  启动到随机端口。按系统消息中的 `DT-AI-CAPABILITY: scene|screen|script|diagnose` 返回固定样例；
  提供 `GET /health`、`GET /debug/stats`、`POST /debug/reset`，不向外网发起请求。
- 一键验证：`cd tools/verify && node verify-ai.mjs`（需 Studio 5190 已启动；Puppeteer + 系统 Chrome）。
  测试开始会把 `data/ai/config.json` 备份到内存并重置为空，结束时按字节恢复；场景草稿恢复为 `factory.scene.json`。
- 最新结果：**33/33 PASS**（详见「P3-AI 验证」）；截图：`logs\p3ai-ai-no-config.png`、
  `p3ai-ai-settings.png`、`p3ai-ai-scene-diff.png`、`p3ai-ai-scene-applied.png`、`p3ai-ai-screen-diff.png`、
  `p3ai-ai-screen-applied.png`、`p3ai-ai-script-preview.png`、`p3ai-ai-script-insert.png`、`p3ai-ai-diagnosis.png`。

### 说明与限制（P3-AI）

- **单轮指令**：不做多轮对话/上下文记忆；每次只带当前场景与必要摘要。大场景受模型上下文与 `maxTokens` 限制。
- **诊断范围**：只收集 Studio 当前页面的 console 错误、编辑器校验、脚本调试日志、事件定义摘要；
  Runtime 独立窗口的跨页 console/事件日志尚未接入（仅尝试读取同页 `window.__DT_EVENT_LOG__`）。
- **诊断只给建议**：按需求本阶段不做“一键自动修”；需用户手动修改并重新校验。
- **场景 patch 子集**：不支持任意 JSON Patch 扩展；操作数上限 200，禁止原型污染键。候选即使通过校验，
  若 3D 构建器拒绝（如平台参数结构不兼容），应用会回滚到生成前草稿并提示。
- **大屏约束**：固定 1920×1080 / screen 模式；只支持现有 7 类组件；不生成图片资源；绑定实体应已存在于场景遥测中。
- **脚本应用**：仅在事件脚本弹窗内插入/替换；选区替换会校验合并后的完整脚本，失败恢复原文；应用后写回事件动作仍需保存事件。
- **Key 存储**：本地明文配置；无加密/系统钥匙串集成。请限制文件访问权限，勿提交公开仓库。
- **隐私与费用**：调用真实服务时，指令、当前场景 JSON、诊断摘要会发送给所配置的模型服务商；请按需最小化敏感信息。
  测试全程只使用本地 Mock，不消耗外部额度。

## P4-M1：3D 材质/特效编辑器 v1（Studio + Runtime，schema v1.6）

scene schema 升到 **v1.6**（`version` 枚举新增 `1.6`，v1~v1.5 场景原样加载）。锁定 Babylon.js **9.39.0**，
接入官方 Inspector / NME（NodeMaterialEditor）/ NPE（NodeParticleEditor），编辑器代码全部懒加载，
Runtime 不加载编辑器包。GSAP（许可冲突）与 Theatre.js（AGPL + 停更）排除；动画时间线在 P4-M2 自研（见下节）。

### Schema 变化（v1.6，向后兼容）

| 字段 | 说明 |
| --- | --- |
| `materials[]` | 材质库：`id`、`name`、`type`（pbr/standard/node）、`params`（baseColor/metallic/roughness/emissiveColor/emissiveIntensity/alpha/specularColor）、`textures`（albedo/normal/emissive，限 `/assets/textures/` 或 `/assets/library/uploads/`）、`nodeMaterial`（NME 序列化，node 类型必填） |
| `nodes[].materialRef` | 引用 `materials[].id`，应用到节点下全部网格；**优先于旧 `nodes[].material`** |
| `effects[].nodeParticleSystemSet` | NPE 保存的 NodeParticleSystemSet 序列化对象；`types` 扩展 steam/spark/custom（custom 必填该字段） |
| `postProcessing`（顶层） | 后处理：`enabled`、`bloom{enabled,intensity,threshold,weight,kernel}`、`vignette{enabled,weight,color,stretch}`、`toneMapping{enabled,type:standard/aces/neutral,exposure}`。v1.5 的 `effects` 是数组，无法放 `effects.postProcessing`，因此放顶层并保持旧 `effects[]` 结构不变 |

语义校验（Studio 保存 + 服务端双重）：材质 id 唯一、纹理路径合法且文件存在、`materialRef` 必须指向存在材质、
custom 特效必须含 `nodeParticleSystemSet`。

### 低代码用法（Studio 5190）

- **材质页签**：12 个预设（拉丝钢/抛光钢/喷涂钢/紫铜/铝材/工业塑料/橡胶/玻璃/混凝土/木材/发光青 + Standard 警示橙）
  一键新建；「NodeMaterial」新建默认节点材质。选中材质可改基础色/金属度/粗糙度/自发光/透明度/高光色，
  上传/选择 albedo、normal、emissive 纹理（`/api/textures`，PNG/JPG/WebP ≤10MB，public+dist 双写，
  元数据 `data/textures/manifest.json`）；复制/重命名/删除（被引用时禁止删除，显示引用节点）；
  「引用当前材质/解除」写 `nodes[].materialRef`，视口即时生效。
- **特效页签**：烟/火/雨/蒸汽/火花五种内置模板 + 「自定义 NPE」；挂载节点/强度/偏移/启用照旧；
  「转为自定义（NPE）」把内置模板转成可编辑的 NodeParticleSystemSet。
- **后处理**：启用开关 + Bloom（强度/阈值/权重）+ 暗角（颜色/权重）+ 色调映射（ACES/Standard/KHR Neutral + 曝光），
  存 `scene.postProcessing`，Studio 视口与 Runtime 同一套 `postFx.js`。

### 高级编辑（官方编辑器，懒加载）

- **Inspector**：材质页签/后处理面板「Inspector…」挂载 `ShowInspector`（Scene Explorer / Materials / Textures /
  Rendering Pipelines）。仅供调试预览，Inspector 内修改**不写回** scene JSON。
- **NME**：仅 `type:"node"` 材质。`NodeEditor.Show({nodeMaterial, hostElement, customSave})`，「应用」时
  `serialize()` 写回 `materials[].nodeMaterial`；官方 block 全量注册，不支持自定义 block。
- **NPE**：custom 特效卡片「NPE 高级编辑…」。`NodeParticleEditor.Show({nodeParticleSet, hostScene, hostElement, customSave})`，
  「应用」时序列化写回 `effects[].nodeParticleSystemSet`。
- 适配层 `studio/src/editor/babylonEditors.js` 统一封装 Show/序列化/保存，业务组件不直接依赖编辑器 API；
  三者均通过动态 `import()` 加载（NME ≈1.9MB、NPE ≈1.8MB、Inspector 所在 lib ≈1.6MB 独立 chunk），
  Runtime 首屏资源清单不含任何编辑器 chunk（E2E 断言）。
- Babylon 9.39 已知 bug 绕过：① NPE `setToDefault` 只登记 `_systemBlocks`，serialize 前需逐个 `_initializeBlock`；
  ② 生产分包下 NodeMaterial 的 `InputBlock._deserialize` 取不到 `GetClass('BABYLON.Color4')` 导致值丢失、渲染整帧抛错；
  Runtime `materials.js` 在 `Parse` 后按序列化数据回填输入值（`restoreNodeMaterialInputValues`）。

### 代码模式（Monaco JSON）

材质/特效/后处理面板均有「代码模式 JSON…」：Monaco 编辑完整对象 → 应用时 JSON.parse + Ajv + 语义校验
（id 不可变、纹理文件存在、挂载节点存在、custom 必含粒子数据）→ 失败时弹窗保留并列出错误，成功后写回草稿。
保存仍需点「保存」，写 `viewer/public/scenes` 与 `viewer/dist/scenes`。

### 示例与验证

- 示例场景 `viewer/public/scenes/matfx-demo.scene.json`：`mat-brushed-steel`（PBR #3366AA / 金属 0.8 / 粗糙 0.4 + 纹理）
  引用到 tank01；`mat-nodematerial` 引用到 motor01；custom 粒子（NPE 8 块）挂 pump01；后处理 Bloom 0.7 + 暗角 0.35 + ACES。
  预览：`http://127.0.0.1:5180/?demo=1&scene=/scenes/matfx-demo.scene.json`。
- 一键验证：`node tools/verify/verify-studio-materials.mjs`（无头 Chrome 驱动 Studio+Runtime，含截图与非黑屏像素断言）。
  最新结果 **42/42 PASS**；截图 `logs\p4m1-studio-materials.png`、`p4m1-nme.png`、`p4m1-inspector.png`、
  `p4m1-material-json.png`、`p4m1-studio-effects.png`、`p4m1-npe.png`、`p4m1-postfx-json.png`、`p4m1-runtime.png`。

### 限制（P4-M1）

- Inspector 修改不持久化；NME/NPE 必须点「应用」才写回场景。
- NodeMaterial/NodeParticleSystemSet 直接内嵌 scene JSON（每个 4~10KB），未拆 `data/materials/<id>.json`。
- NME/NPE 仅官方 block，不支持自定义 block 注册/脚本；NPE 全局粒子块依赖 `Particles/Node` 全量注册（体积换易用）。
- 纹理无压缩/通道打包/切线生成；复杂模型法线贴图需模型自带切线。
- 后处理仅 DefaultRenderingPipeline 的 Bloom/暗角/色调映射三项，无 SSAO/景深/自定义后处理链。
- 内置粒子为 CPU 粒子（Babylon ParticleSystem），大数量时性能有限；自定义 NPE 为 GPU 粒子，能力以官方块为准。
- 动画时间线不在本里程碑范围（P4-M2 已实现，见下节）。

## P4-M2：动画时间线（Studio + Runtime，schema v1.7）

scene schema 升到 **v1.7**（`version` 枚举新增 `1.7`，v1~v1.6 场景原样加载）。时间线引擎
`viewer/src/runtime/timeline.js` 由 Studio 编辑视口预览与 Runtime 播放**共用同一实现**，行为一致。

### Schema 变化（v1.7，向后兼容）

| 字段 | 说明 |
| --- | --- |
| `animations[]`（顶层） | 动画：`id`、`name`、`duration`（秒，0~3600）、`loop`、`trigger{type:load/click/select/script, nodePattern}`、`tracks[]`（≤64） |
| `animations[].tracks[]` | 轨道：`kind`（node/material/camera/gltf）+ `channel`；目标 `node` / `material` / glTF `group`；`keyframes[]`（≤512） |
| 轨道通道 | node：position/rotation/scaling（值 `[x,y,z]`）；material：color（`#RRGGBB`）/ alpha（0~1）；camera：alpha/beta/radius（数字）/ target（`[x,y,z]`）；gltf：group（无关键帧，按动画时长线性映射 AnimationGroup 进度） |
| `keyframes[]` | `{t 秒, v 值, easing}`；缓动 linear/easeIn/easeOut/easeInOut/step 属于「进入该关键帧」的一段，step=保持前值直到跳变 |
| 事件动作 `type:"playAnimation"` | 新增：`animation`（动画 id）+ `restart`（默认 true）；脚本沙箱同步新增 `ctx.playAnimation(id, {restart})` |

语义校验（Studio 保存 + 服务端 `/api/scene` 双重）：动画/轨道 id 唯一、node/gltf 目标节点存在、
gltf 目标必须是 gltf 节点、material 必须引用存在材质、非 gltf 轨道必须有合法关键帧、关键帧值按通道类型校验、
`playAnimation` 引用的动画必须存在。schema 校验报告 `stats.animations` 统计动画数。

### Studio（5190，「动画」页签）

- 动画列表：新建/复制/删除/切换；名称、时长、循环、触发器（script/load/click/select + 匹配模式，支持通配
  节点 id/实体名/kind）。
- 轨道编辑：10 种 kind+channel 组合一键添加；节点/材质/glTF 节点（含 AnimationGroup 名）下拉选择；
  关键帧行内编辑 t / 值 / 缓动（vec3 三输入、颜色取色器、数字输入按通道切换）。
- 时间轴：0~duration 拖动 seek（直接采样轨道值）、播放/暂停/继续/停止；「+ 捕获当前值」把视口当前变换/颜色/相机
  采样成关键帧；「停止（还原）」回到播放前基线。预览走共享 TimelineEngine，不写回 scene.json。
- 代码模式：单个动画完整 JSON 走 Monaco（Ajv + 语义校验，id 不可改、悬空目标/错误值类型被拒绝）。
- 数据集（E2E/调试）：`body.dataset.animations / animationTracks / animationKeyframes / animationId / animationPreview`。

### Runtime（5180）

- 场景加载后自动执行 load 触发器；3D 点击拾取与事件规则并行驱动 click 触发器；selectionBus 选中变化驱动
  select 触发器；事件动作 `playAnimation` 与脚本 `ctx.playAnimation` 进入同一时间线。
- glTF 轨道复用实例化时保留的 AnimationGroup（`root.metadata.animationGroups`）：`start(false)` + `pause()` 后，
  按动画时长把进度映射到 `goToFrame(from + (to-from)*t/duration)`，不复制模型关键帧数据。
- 停止/结束：`stop()` 恢复播放前基线（节点变换/材质颜色+透明度+背面剔除/相机/glTF 归零）；
  播放一次结束停末帧，循环动画取模回绕。
- 数据集：`animations / animationRuns / animationFinishes / animationTriggerRuns / animationLast / animationState`；
  `window.__DT_RUNTIME__.timeline`（list/debug/play/stop/handleClick…）。Runtime 首屏不加载任何编辑器 chunk（E2E 断言）。

### 示例与验证

- 示例场景 `viewer/public/scenes/animation-demo.scene.json`（5 个动画覆盖四类触发）：
  load 循环 = 电机旋转（node rotation 4s）+ 信标悬浮（glTF「Pulse」组 1s）；click = 货箱弹跳（node position，播一次）；
  select = 储罐信标材质闪烁（material color+alpha）；script = 相机环绕（camera alpha/radius）。
  事件 `evt-crate-camera`（playAnimation 动作）与 `evt-pulse-script`（沙箱 ctx.playAnimation）分别触发相机动画。
  模型 `/models/pulse.gltf` 由 `tools/gen-pulse-gltf.mjs` 生成（24 顶点立方体 + 内嵌 base64 buffer + Pulse 动画组）。
  预览：`http://127.0.0.1:5180/?demo=1&scene=/scenes/animation-demo.scene.json`。
- 一键验证：`node tools/verify/verify-animation.mjs`（无头 Chrome 驱动 Studio + Runtime）**46/46 PASS**：
  计数与 dataset、面板增删动画/轨道、捕获关键帧、预览播放/暂停/停止还原/拖动 seek、JSON 代码模式
  （合法应用/悬空节点/id 不可改）、校验与保存、Runtime load 循环/点击触发/选中材质闪烁/事件动作/脚本动作/
  glTF 组进度、无编辑器 chunk、非黑屏像素断言。
  截图 `logs\p4m2-studio-animation.png`、`p4m2-studio-json.png`、`p4m2-runtime.png`。

### 限制（P4-M2）

- 插值仅线性（vec/number/颜色）；旋转按欧拉角插值（未做四元数 slerp / 贝塞尔手柄）；step 为瞬时跳变。
- 同一目标被并发动画驱动会互相覆盖（各自捕获基线，停止按基线还原）；无动画混合/叠加。
- glTF 轨道按组整体进度线性映射（from→to），不支持单独子动画/时间缩放/动画事件标记。
- 相机轨道只驱动 ArcRotateCamera（alpha/beta/radius/target），不做多相机切换。
- 预览无曲线编辑器/时间线缩放/多动画叠加轨道视图；播放不写回 scene.json。


## 视觉轨 ①：动画 v2（Studio + Runtime，schema v1.7 向后兼容扩展）

在 P4-M2 动画时间线之上做「时间线增强」：**不升 schema 版本号**（新增字段均为可选、带默认值，v1 场景行为不变）；
示例场景 `animation-v2-demo.scene.json` 使用 `version: 2`。`viewer/src/runtime/timeline.js` 仍由 Studio 预览与 Runtime 共用同一实现。

### Schema 新增字段（全部可选）

| 字段 | 说明 |
| --- | --- |
| `animations[].blend` | `replace`（默认，按权重向采样值混合）/ `additive`（在当前合成结果上叠加「采样值 − 首帧值」× weight，数值与 vec3） |
| `animations[].layer` | 合成层 0~100（默认 0）；同一属性被多条动画驱动时按 `layer` 升序（同层按声明顺序）依次合成 |
| `animations[].markers[]` | 时间标记 `{t(>0, ≤3600), name?(≤80), actions[1..8]}`（≤64 个）；播放头**向前**穿过 t 时触发 `actions`（复用 `eventAction`：toast / highlightNode / playAnimation / script 等）；循环每圈触发，seek 不触发 |
| `keyframes[].interp` | `linear`（默认）/ `spline`（Catmull-Rom 平滑，number 与 vec3；颜色/step 退化为普通插值）；`easing` 枚举增 `sineInOut / backOut / bounceOut / elasticOut` |
| `playAnimation` 动作（事件/编排/标记/脚本） | 新增 `weight`（0~1，默认 1）与 `speed`（0.1~8，默认 1）；`ctx.playAnimation(id, {restart, weight, speed})` 同步支持 |

### 引擎行为（timeline.js v2）

- 基线按「节点/材质/相机 × 属性通道」缓存（v1 为整对象互斥）：多个动画可同时驱动同一节点的不同属性，或同一属性的不同层；
  停止/结束后只还原「不再被任何活跃动画驱动」的通道，其余保持合成结果。
- 合成顺序：活跃动画按 `(layer, 声明顺序)` 稳定排序逐条合成——`replace` 用 `lerp(当前合成值, 采样值, weight)`；
  `additive` 在当前合成值上加 `(采样值 − 首帧值) × weight`（颜色等非数值/vec3 通道退化为 replace 语义）。
- `play(id, {restart, weight, speed, layer})` / `pause` / `resume` / `seek` / `stop(id, {restore})` / `stopAll`；
  `state.speed` 参与推进（`dt` 钳制 ≤250ms）；循环多圈一次 update 用取模回绕。
- 标记投递：`update(dt)` 把 `(prev, next]` 内的标记入队并逐个派发（防重入），`onEvent('marker', m)` → Runtime 统一调用
  `events._runActions(m.actions, {triggerType:'marker', …})`；统计 `animationMarkerRuns` / `body.dataset.animationMarkersFired`。

### Studio（5190，「动画」页签 v2）

- 每个动画新增「混合 blend（覆盖 replace / 叠加 additive）」「合成层 layer 0~100」；每条关键帧新增「插值 interp（linear / spline）」
  下拉；缓动下拉新增 4 种。
- 新增「标记 Markers」区：回显每条标记的时间/名称/动作摘要（`mk-row / mk-time / mk-name / mk-summary / mk-remove`），
  「+ 在 {当前时间轴位置}s 添加标记」按钮（默认 toast 动作，按 t 排序，名称 `marker-N` 去重），可改时间/名称、删除；
  `body.dataset.animationMarkerCount` 同步。
- 预览走共享 TimelineEngine：`onEvent('marker')` 仅在面板显示「预览标记触发：{name} @ {t}s（仅提示；动作由 Runtime 执行）」
  （`dataset.animationPreviewMarker / animationPreviewMarkerRuns`）；预览不执行动作、不写回场景。
- 校验：Studio 语义校验 + 服务端 `validateSceneSemantics`（`studio/vite.config.js`）新增标记时间校验（t≤0 错误、t>duration 警告）
  与标记动作 `playAnimation` 引用校验（悬空动画 id 错误、自引用警告）；代码模式（Monaco JSON）非法 blend/interp/t 与悬空引用
  被 Ajv schema + 语义校验拒绝并列出 JSON Pointer 路径。

### Runtime（5180）

- 首屏不加载任何编辑器 chunk（E2E 断言）；`timeline.list()` 返回 `blend / layer / markers`，`timeline.debug()` 返回
  `markerRuns / markersFired` 与各状态 `weight / speed / layer / blend`。
- `body.dataset` 新增 `animationMarkerRuns / animationMarkersFired`；`showToast` 额外写入 `body.dataset.toast = {text, level, ts}`（E2E/调试用）。
- 事件动作 / 编排动作 / 标记动作 / 脚本沙箱的 `playAnimation` 统一透传 `restart / weight / speed`。

### 示例与验证

- 示例场景 `viewer/public/scenes/animation-v2-demo.scene.json`（`version: 2`，7 个动画 / 6 条轨道 / 15 个关键帧 / 3 个标记）：
  - 混合：`anim-v2-base-move`（layer0，4s，crateA x: -2→6）+ `anim-v2-half-move`（layer1，weight 0.5，crateA x: -2→8）→ t=2s x=2.5；停上层保持 x=2.0；全停还原 -2。
  - 叠加：`anim-v2-b-base`（load 循环，crateB z 2→4→2）+ `anim-v2-additive-bob`（additive layer5 循环，crateB y 0.8→1.8→0.8）→ y=1.8 / z=3；weight 0.5 @0.5s → y=1.05。
  - 新缓动：`anim-v2-ease-bounce`（bounceOut 1→1.5）t=0.5s → 1.3828，末帧 1.5。
  - 样条：`anim-v2-spline`（motor01 rotation.y 2s 循环，spline）t=0.5 / 1.5s → 0.8836（线性为 0.7854）。
  - 标记：`anim-v2-showcase`（3s，tracks 空）含 m-toast（t=1，toast + highlightNode）、m-play（t=1.5，playAnimation additive-bob weight 0.5 speed 2）、m-script（t=2，沙箱脚本 toast）。
  - 预览：`http://127.0.0.1:5180/?demo=1&scene=/scenes/animation-v2-demo.scene.json`；Studio：`http://127.0.0.1:5190/?scene=animation-v2-demo.scene.json`。
- 一键验证：`node tools/verify/verify-animation.mjs` **91/91 PASS**（v1 原 46 项全部保留 + v2 新增 45 项：Studio v2 计数 / 控件 / 标记 CRUD /
  代码模式拒绝 / 预览标记 / 预览与 Runtime 一致性；Runtime 混合 2.5 / 2.0 / −2、叠加 1.8 / 1.05 / 0.8、bounceOut 1.3828、
  spline 0.8836、marker toast / playAnimation / script 真实时间触发、还原与无错误、无编辑器 chunk、非黑屏）。
  截图 `logs\p4m2-studio-animation-v2.png`、`logs\p4m2-runtime-v2.png`。

### 限制（动画 v2）

- 混合仅针对「同一属性通道」跨动画合成；旋转仍按欧拉角插值（无四元数 slerp），无曲线编辑器 / 时间线缩放。
- 颜色通道的 `additive` 退化为 replace 语义（`addDelta` 仅支持 number / vec3）。
- 标记只在播放推进时触发（`seek` / 拖动时间轴不触发）；Studio 预览只提示不执行动作；脚本标记仍受沙箱白名单与超时约束。
- glTF 轨道仍按 AnimationGroup 整体进度映射，不支持子动画 / 时间缩放 / glTF 自身动画事件。


## 视觉轨 ②：粒子增强（Studio + Runtime，schema v2.0 向后兼容扩展）

在 P4-M1 材质/特效编辑器之上做「粒子增强」：**不升 schema 版本号**（新增字段全部可选、缺省走预设默认值，v1~v2.0 旧场景行为不变）；
示例场景 `effects-demo.scene.json` 使用 `version: 2`。Studio 预览与 Runtime 共用 `viewer/src/runtime/aux3d.js` 的 `EffectsEngine`
（内置预设走 Babylon `ParticleSystem`（CPU）；`type:"custom"` 仍走 NPE `NodeParticleSystemSet.Parse + buildAsync`）。

### 预设库（8 个内置 + custom）

| 预设 | 用途 | 发射率 | 寿命(s) | 尺寸(m) | 混合 | 贴图形状 |
| --- | --- | --- | --- | --- | --- | --- |
| `fire` | 火焰 | 90/s | 0.4~1.0 | 0.3~0.85 | additive | soft（原色火焰贴图） |
| `rain` | 雨幕 | 380/s | 0.9~1.25 | 0.08~0.12 | standard | streak |
| `steam` | 蒸汽 | 34/s | 1.4~2.6 | 0.35~0.8 | standard | soft |
| `spark` | 火花 | 140/s | 0.25~0.7 | 0.025~0.08 | additive | soft |
| `smoke` | 烟雾 | 26/s | 2.2~3.8 | 0.6~1.2 | standard | soft |
| **`smokePlume`（②新增）** | 浓烟柱（更高更密、上升更快） | 44/s | 2.8~5.0 | 0.55~1.15 | standard | soft |
| **`flow`（②新增）** | 定向气流 / 流量指示（+x 方向锥，可映射 rpm→强度） | 72/s | 0.6~1.1 | 0.07~0.15 | additive | soft |
| **`alarmPulse`（②新增）** | 告警脉冲环（向外扩张的发光环） | 18/s | 0.8~1.2 | 0.8~1.2 | additive | **ring** |
| `custom` | NPE 自定义（`nodeParticleSystemSet` 必填） | 由 NPE 决定 | — | — | — | — |

贴图全部**内嵌程序化生成**（`tex(type)` / `neutralTex(shape)`，零外部资源请求）：预设原色贴图用于默认配色；
一旦写了 `colors` 覆盖，改用**中性灰度贴图**（soft / streak / ring）由 `color1/color2` 着色，避免原色贴图与自定义颜色互相污染。

### Schema 新增字段（`effects[]`，全部可选）

| 字段 | 取值 | 说明 |
| --- | --- | --- |
| `type` | 枚举增 `smokePlume / flow / alarmPulse` | 原 `smoke/fire/rain/steam/spark/custom` 不变 |
| `colors` | `{start,end,dead:#RRGGBB, alphaStart,alphaEnd:0..1}` | 颜色渐变覆盖；设置后改用中性贴图着色（`end` 缺省跟随 `start`） |
| `lifetime` | `[min,max]`，0.05~30 | 粒子寿命（秒）覆盖 |
| `size` | `[min,max]`，0.001~10 | 粒子尺寸（米）覆盖 |
| `emitRate` | 0~5000 | 发射率（粒子/秒）覆盖；**0 = 暂停持续发射但仍可 burst** |
| `maxParticles` | 整数 1~4000 | 粒子上限；缺省 `1200×max(1,scale)`，全局硬上限 4000 |
| `direction` | vec3（非零） | 速度方向锥主轴；与 `spread` 任一存在即覆盖预设方向 |
| `spread` | 0~180 | 方向锥半角（度）；0=平行，≥85 退化为全向立方 |
| `gravity` | vec3 | 重力加速度（m/s²）覆盖 |
| `blendMode` | `standard / additive` | 混合模式覆盖 |

### `effect` 动作（事件 / 编排 / 动画标记 / 脚本通用）

| 字段 | 说明 |
| --- | --- |
| `effect`（必填） | 目标特效 id（`effects[].id`）；悬空引用被 Studio 语义校验 + 服务端校验拒绝 |
| `enabled` | 激活开关：`true` 按需构建并启动（`enabled:false` 的特效为**延迟构建**，不占渲染），`false` 停止发射 |
| `burst` | 一次性发射 1~500 个粒子（`manualEmitCount`，2 个 tick 后自动复位，不影响持续发射率） |
| `intensity` / `emitRate` | 运行时强度（0~4）/ 发射率（0~5000）覆盖 |
| `color` / `colorEnd` | 运行时改色：`color` 同时改 `color1/color2`，`colorEnd` 只改 `color2` |
| `param` + `value` / `valueExpr` | 参数映射：`intensity`（默认输出 0~2）/ `emitRate`（默认输出 0~500）/ `color`（默认输入 0~100 → 冷蓝 `#3aa0ff` → 暖黄 `#ffd24a` → 热红 `#ff3b1f` 三段渐变） |
| `min` / `max` / `outMin` / `outMax` | 映射输入/输出区间（输入钳制后线性映射；`color` 只用 `min/max`） |

`valueExpr` 走既有**安全表达式**求值（上下文 `telemetry / variables / selection / event`），例如
`telemetry['Pump-01'].rpm`；编排触发支持 `edge: change / each`，事件触发支持 `when: truthy / falsy`（告警上升沿激活、恢复时关闭）。

### 引擎行为与优先级（aux3d.js EffectsEngine）

- 归一化：`scale` 钳制 0.1~20、`intensity` 钳制 0.05~2；低质量档 `qf=0.5`（容量与发射率同时减半）。
- **显式 `emitRate` 优先于 `intensity`**：写入 `emitRate` 后记为 `rateOverride`，此后改 `intensity` 不再改动发射率（只影响尺寸等）；
  未写 `emitRate` 时 `emitRate = 预设发射率 × intensity × scale × qf`。
- 容量：`maxParticles` 覆盖 > `1200×max(1,scale)`，再乘 `qf`，最终钳制 8~4000。
- 方向锥：`direction`（主轴）+ `spread`（半角）→ `direction1/direction2`（绕主轴的正交锥边界，保持预设速度量级）。
- API：`apply(json, roots)` / `list()` / `states()` / `state(id)` / `setEnabled(id,on)` / `burst(id,n)` /
  `setParam(id,key,value)` / `runAction(action,ctx)` / `setQuality('low'|'high')` / `tick()` / `clear()` / `dispose()`；
  未知 id 只 `console.warn` 并返回 `false`（不抛异常）。
- `states()` 暴露每项的 `active/enabled/pending/isSet/started/emitRate/blendMode/intensity/capacity/quality/neutralTexture/color1/color2/gravity/direction1/direction2/minLifeTime/maxLifeTime/minSize/maxSize/bursts/burstParticles`（E2E 与调试用）。

### Studio（5190，「特效」页签）

- **预设一键添加**：8 个 `fx-add-<type>` 按钮（含 3 个新预设），新特效默认挂当前选中节点、`enabled:true`、`offset:[0,1,0]`、`intensity:1`。
- **参数控件**（覆盖字段留空即走预设默认，占位符显示默认值）：类型/挂载节点/强度、颜色 `start/end` + `alphaStart/alphaEnd`、
  寿命 `min/max`、尺寸 `min/max`、发射率、粒子上限、混合模式、方向锥 `x/y/z` + 半角、重力 `x/y/z`、「重置参数」（清空全部覆盖字段）。
- **质量档位** `fx-quality`（low / high）：只改预览与 `body.dataset.fxQuality`，**不写回场景**（运行时用 `?fxQuality=low`）。
- **代码模式 JSON**（Monaco）：特效 id 不可改、挂载节点必须存在、`lifetime/size` 的 min>max 与零向量 `direction` 被语义校验拒绝并给出 JSON Pointer 路径。
- **事件动作 UI**：「+ 粒子特效」（`add-effect-action`）→ 特效下拉 / 激活开关 / burst / 强度 / 发射率 / 改色 / `param`+`value` 映射。
- **编排动作 UI**：「+ 粒子特效」（`orch-add-effect`）→ 特效下拉 / `param` / `valueExpr` / `min/max/outMin/outMax`。
- 预览与 Runtime 同语义：`body.dataset.effects` 由 `EffectsEngine` 统一发布为**当前生效数**；场景内特效总数改用 `body.dataset.fxCount`
  （修复了此前 App.vue 与引擎双写同一 key 互相覆盖的问题）。

### Runtime（5180）

- `?fxQuality=low` 全局低档位（容量/发射率减半）；运行时 `aux.effects.setQuality('high')` 可即时复原。
- `body.dataset`：`effects`（生效数）/ `effectTypes` / `fxQuality` / `fxBursts` / `fxBurstParticles` / `fxStates`（JSON）。
- 脚本沙箱新增 `ctx.effect(id, opts)`，`opts` 支持 `enabled / burst / intensity / emitRate / color / colorEnd / param / value / min / max / outMin / outMax`
  （与 `effect` 动作同构，数值/颜色在沙箱侧先做范围与格式归一化）。
- 遥测 → 事件（上升沿/下降沿）与编排（`valueExpr` 映射）均可驱动粒子：告警激活脉冲环、rpm→气流强度/发射率、温度→烟柱颜色。

### 示例与验证

- 示例场景 `viewer/public/scenes/effects-demo.scene.json`（`version: 2`，13 节点 / **5 特效 / 5 事件 / 3 编排**）：
  - `fx-flow`（flow，`emitRate:60`、`maxParticles:600`、additive、方向锥 +x/18°）、`fx-plume`（smokePlume，`emitRate:36`、寿命 2.8~4.6）、
    `fx-pulse`（alarmPulse，**`enabled:false` 延迟构建**，告警时激活）、`fx-burst`（spark，**`emitRate:0` 仅一次性 burst**）、`fx-mist`（steam，`intensity:0.9`、`emitRate:24`）。
  - 事件：`evt-alarm-pulse`（Motor-* alarm truthy → 激活 + burst 12 + 改色 `#ff3b1f`）、`evt-alarm-clear`（falsy → 关闭）、
    `evt-click-fx-script`（点击主电机 → 脚本 `ctx.effect('fx-burst',{burst:60})` + `fx-flow` 强度 1.9 + `fx-mist` 变色 + toast）。
  - 编排：`orch-rpm-flow`（`telemetry['Pump-01'].rpm` 800~1100 → 强度 0.4~2 / 发射率 20~180）、
    `orch-temp-plume-color`（Motor-01 温度 45~85 → 烟柱颜色）、`orch-fx-burst`（custom 事件 `fx-burst` → burst 40）。
  - 预览：`http://127.0.0.1:5180/?demo=1&scene=/scenes/effects-demo.scene.json`（低档位加 `&fxQuality=low`）；
    Studio：`http://127.0.0.1:5190/?scene=effects-demo.scene.json`。
- 一键验证：`node tools/verify/verify-effects.mjs` **81/81 PASS**（Studio 面板/一键添加/参数回写/非法值拒绝/重置/代码模式正负例/质量档位/
  事件与编排 effect UI；服务端 validate 正例 + 6 负例 + 非法保存 400 不写盘；Runtime 高/低档位静态参数、burst 与复位、`setEnabled`、`setParam`、
  `runAction` 映射、遥测告警上升沿与恢复、rpm/温度编排映射、custom burst、点击脚本 `ctx.effect`、非黑屏与全程无页面异常）。
  截图 `logs\p4m2-fx-studio-panel.png`、`logs\p4m2-fx-studio-quality-low.png`、`logs\p4m2-fx-studio-orch.png`、
  `logs\p4m2-fx-runtime.png`、`logs\p4m2-fx-runtime-driven.png`、`logs\p4m2-fx-runtime-low.png`。

### 限制（粒子增强）

- 内置预设为 **CPU 粒子**（`ParticleSystem`），未启用 GPU 粒子；GPU/NPE 路径仅 `type:"custom"`（`NodeParticleSystemSet`）。
- 无粒子碰撞 / 子发射器 / 贴图序列动画 / 拖尾；`spread` 为锥角近似（≥85° 退化为全向立方），不支持任意形状发射体。
- 颜色映射为固定三段渐变（冷蓝→暖黄→热红），不支持自定义色带；`colors.dead` 只影响消亡色，不参与渐变插值。
- 质量档位只有 low/high 两档（全局 ×0.5 / ×1），不按设备自适应；`burst` 单次 ≤500、`manualEmitCount` 累计 ≤1000。
- Studio 的质量档位与预览参数不写回场景（场景只保存 `effects[]` 覆盖字段）；低档位需运行时 URL 参数或 `setQuality` 显式指定。


## 视觉轨 ③：光照 / 阴影 / 渲染质量（Studio + Runtime，schema v2.0 向后兼容扩展）

在不升 schema 版本号的前提下为 `environment` / `lights` / `glow` / `postProcessing` 增加一批**全部可选**的渲染质量字段
（缺省即旧行为：IBL/阴影/后处理关闭、灯光高光与点光 range 走 Babylon 默认），并新增两档**渲染质量档位**（不写场景）。
实现集中在 `viewer/src/runtime/lighting.js`（IBL 全景、阴影配置、灯光扩展）、`viewer/src/runtime/postFx.js`（后处理管线）、
`viewer/src/runtime/buildScene.js`（投影/接收登记）、`studio/src/components/EnvironmentPanel.vue` / `EffectsPanel.vue`、
`studio/src/editor/store.js` 与服务端 `studio/vite.config.js`（同源语义校验）。

### IBL 环境反射（`environment.ibl`）

程序化生成 2:1 全景图（canvas 渐变天空 + 地面 + 地平线光带 + 径向光斑，`paintPanorama` → dataURL 缓存，≤24 张）→
`EquiRectangularCubeTexture(url, scene, size, false, false, onLoad, onError)`（**零外部 HDRI 资源**，异步就绪后 `info.ready=true` 并刷新 dataset）→
`scene.environmentTexture` / `scene.environmentIntensity`；`texture.name = "ibl.<preset>"`。

| 字段 | 类型/约束 | 默认 | 说明 |
|---|---|---|---|
| `enabled` | bool | `false` | 关闭时不创建环境贴图（`metadata.render.ibl=null` 语义由 dataset `ibl=off` 表达） |
| `preset` | `studio / sky / night / warm / neutral` | `studio` | 5 个内置配色：studio 中性冷灰 + 顶部主光带；sky 蓝天绿地暖阳；night 深蓝夜空冷月；warm 暖橙室内光；neutral 纯中性渐变（无光带/光斑） |
| `intensity` | 0..3 | 1 | 写入 `scene.environmentIntensity` |
| `rotationY` | 0..360（度） | 0 | 通过水平平移全景图实现环绕（缓存键含 rotationY） |
| `blur` | 0..1 | 0.25 | 映射 `texture.lodGenerationScale = 0.4 + blur × 1.6`（0.4~2.0） |
| `size` | `64 / 128 / 256` | 128 | 立方体贴图单面分辨率；**低质量档位强制 `min(64, size)`**（`info.size` 记实际值、`info.baseSize` 记配置值） |

### 阴影（`environment.shadows`）

仅当存在且启用的 `directionalLight` 时创建 `ShadowGenerator(shadowMapSize(cfg, quality), dir)`，并 `dir.autoCalcShadowZBounds = true`
自动估算 Z 范围；`registerShadowCasters` 每次重建**先清空旧 renderList** 再登记全部投射网格，`metadata.render.shadows` 回写 `casters / receivers` 统计。

| 字段 | 类型/约束 | 默认 | 说明 |
|---|---|---|---|
| `enabled` | bool | `false` | 开启阴影；平行光缺失/禁用时开启会产生语义**错误**（见下） |
| `filter` | `none / pcf / pcss / blurredExponential / closeExponential` | `pcf` | 互斥过滤开关每次先全部清零再设其一：`usePercentageCloserFiltering` / `useContactHardeningShadow` / `useBlurExponentialShadowMap` / `useCloseExponentialShadowMap` |
| `quality` | `low / medium / high` | `medium` | 映射 `filteringQuality = QUALITY_LOW(2) / QUALITY_MEDIUM(1) / QUALITY_HIGH(0)` |
| `mapSize` | int 256..4096 | 2048 | 阴影贴图边长；**低质量档位减半**（`max(256, round(base/2))`） |
| `darkness` | 0..1 | 0.35 | 阴影浓度 |
| `bias` / `normalBias` | 0..0.05 / 0..0.2 | 0.004 / 0.05 | 深度偏移 / 法线偏移（防阴影条纹） |
| `blurScale` / `blurBoxOffset` | 1..8 / 1..16 | 2 / 1 | 仅 `blurredExponential` 有效（面板仅该过滤器下解锁输入） |
| `frustumEdgeFalloff` | 0..1 | 0 | 视锥边缘淡出 |
| `transparencyShadow` | bool | false | 半透明网格投射阴影 |

### 三灯与辉光扩展

- `hemisphericLight` / `directionalLight` / `pointLight` 各增 `enabled`（bool，默认 true，`light.setEnabled`）与 `specular`（`#RRGGBB`，`Color3.FromHexString` 覆盖高光色）；
  `pointLight` 另增 `range`（1..500，缺省 80 写为 `light.range`；未提供时保持 Babylon 默认不衰减）。
  未提供这些字段的旧场景观感不变（`applyLightExtras` 只覆盖显式给出的字段）。
- `environment.glow` 增 `blurKernelSize`（int 16..256，默认 64）与 `samples`（`1 / 2 / 4`，默认 1，映射 `GlowLayer` 的 `mainTextureSamples`）；
  **低质量档位强制 `samples=1`**；重建辉光层时先 dispose 旧层，保证场景中只有一个 `glow` 层（`highlight` / `eventHighlight` 为 HighlightLayer，不受影响）。

### 后处理扩展（`postProcessing`）

`enabled === true` 时才创建 `DefaultRenderingPipeline`（布尔严格判定，仅缺省/false 时不建管线）。除既有的 bloom / vignette / toneMapping（standard/aces/neutral）外新增：

| 字段 | 类型/约束 | 默认 | 说明 |
|---|---|---|---|
| `samples` | `1 / 2 / 4` | 1 | MSAA 采样数；**低质量档位强制 1**（FXAA 保留） |
| `fxaa` | bool | true | `pipeline.fxaaEnabled` |
| `sharpen.enabled` | bool | false | 锐化总开关（默认关闭，开启增加一遍全屏 pass） |
| `sharpen.edgeAmount` / `colorAmount` | 0..1 / 0..1 | 0.3 / 0.3 | 边缘锐化 / 色彩锐化 |
| `imageProcessing.enabled` | bool | true | 图像处理阶段总开关；关闭时色调映射与暗角一并跳过 |
| `imageProcessing.contrast` | 0..4 | 1 | 对比度 |

**实现注意**：`postFx.apply()` 必须**先设 `pipeline.imageProcessingEnabled` 再访问 `pipeline.imageProcessing`**——关闭期间 Babylon 会释放该后处理（getter 返回 `null`），
反之开启后才会重建；`postFx.state()` 同样对 `imageProcessing` 做空值防护。

### 渲染质量档位（两档，不写入场景）

- **入口**：Runtime URL `?renderQuality=low|high`；运行时 `window.__DT_RUNTIME__.aux.render.setQuality('low'|'high')` / `state()`；
  Studio「环境/相机」页签顶部的「渲染质量」下拉（`state.renderQuality`，改后不写场景文件，只驱动预览与 `dataset.renderQuality` / `renderState`）。
- **低档位规则**（`setQuality('low')` 时即时生效，回 `high` 完整恢复；环境重建幂等，不会叠加灯光/辉光层）：

| 子系统 | high（默认） | low |
|---|---|---|
| 阴影 | 按配置（如 pcss / 2048 / quality 按配置） | `mapSize` 减半（≥256）；`pcss → pcf`；`quality → low`（`filteringQuality=2`） |
| IBL | 按配置（如 128 / 256） | `size = min(64, size)`；`baseSize` 保留配置值；`intensity` 不变 |
| 辉光 | 按配置 `samples` | `samples = 1`（核大小不变） |
| 后处理 | 按配置 `samples`（MSAA）+ `fxaa` + `sharpen` + `contrast` | MSAA `samples = 1`，**FXAA / 锐化 / 对比度 / bloom 保留** |

### dataset 与调试接口

- **Runtime** `document.body.dataset`：`renderQuality`（`low|high`）、`shadows`（生成器配置 JSON，未启用为 `off`）、
  `ibl`（`{enabled,preset,size,baseSize,intensity,rotationY,blur,ready,error}` JSON，未启用为 `off`）、`lights`（三灯 JSON）、
  `glow`（`{blurKernelSize,samples,intensity}` JSON 或 `off`）、`postFx`（管线状态 JSON 或 `off`）。
- **Studio** `document.body.dataset`：`renderQuality`、`shadows`、`ibl`、`lights`、`glow`、`renderState`（JSON 汇总 `{quality, ibl, shadows, glow, lights, postFx}`）；
  加载场景后、面板改值（120ms 防抖）、`applyAux`（后处理面板/代码模式）后均经 `publishRenderState()` 刷新。

### 语义校验（`renderSemanticIssues`，Studio 客户端 `store.js` 与服务端 `vite.config.js` 等价实现）

- **error**：`阴影依赖平行光：environment.directionalLight 缺失或已禁用`（`shadows.enabled === true` 且平行光缺失/`enabled:false`，path `/environment/shadows`）。
- **warning**：`PCSS + 4096 贴图开销较大，建议降低贴图或使用低质量档位`；`IBL 强度为 0，环境反射与漫反射不可见`；
  `后处理未启用，MSAA / 锐化 / 对比度不会生效`（配置了非默认 samples/fxaa/sharpen/contrast 但 `postProcessing.enabled !== true`）；
  `图像处理已关闭，色调映射与暗角不会生效`。
- `POST /api/scene/validate` 返回同样的 errors/warnings；`POST /api/scene` 带非法字段（如 `samples: 3`）→ **400 且不落盘**。

### Studio（5190，「环境/相机」+「特效」页签）

- **环境/相机** 新增 27 个渲染类 testid：
  - 渲染质量：`render-quality`（下拉 low/high）。
  - IBL：`ibl-enabled`、`ibl-preset`、`ibl-intensity`、`ibl-rotation`、`ibl-blur`、`ibl-size`。
  - 三灯：`hemi-enabled`、`hemi-specular`、`dir-enabled`、`dir-specular`、`point-enabled`、`point-specular`、`point-range`。
  - 辉光：`glow-kernel`、`glow-samples`。
  - 阴影：`shadows-enabled`、`shadows-filter`、`shadows-quality`、`shadows-mapsize`、`shadows-darkness`、`shadows-bias`、`shadows-normalbias`、
    `shadows-blurscale`、`shadows-blurbox`（后两者仅 `blurredExponential` 可编辑）、`shadows-falloff`、`shadows-transparency`。
  - 禁用平行光而阴影开启时，面板给出内联 `.hint.warn` 提示且 `dataset.validation=error`、预览阴影移除。
- **特效** 页签后处理区新增：`pp-samples`、`pp-fxaa`、`pp-sharpen-enabled`、`pp-sharpen-edge`、`pp-ip-enabled`、`pp-contrast`（及既有 bloom/vignette/toneMapping 控件与 `pp-code` 代码模式弹窗，
  代码模式经 `validatePostProcessing` 校验，非法字段/越界值被拒且弹窗保持打开）。

### 示例 `render-demo.scene.json`（`version: 2`）

6 节点 / 4 材质；17 个投影网格、18 个接收网格；三灯：hemi `intensity 0.68` specular `#2a3444`、dir `intensity 2.4` specular `#fff6e8`、point（accent）`intensity 0.7` specular `#ffffff` `range 45`；
阴影 `pcf / high / 2048 / darkness 0.32 / bias 0.003 / normalBias 0.04 / frustumEdgeFalloff 0.3`；
IBL `studio / 128 / intensity 1.1 / rotationY 35 / blur 0.2`；辉光 `intensity 0.6 / blurKernelSize 96 / samples 2`；
后处理 `enabled / samples 4 / fxaa / bloom / vignette / toneMapping aces / exposure 1.2 / sharpen edge 0.35 / imageProcessing contrast 1.15`。

- 预览：`http://127.0.0.1:5180/?demo=1&scene=/scenes/render-demo.scene.json`（低档位加 `&renderQuality=low`）；
  Studio：`http://127.0.0.1:5190/?scene=render-demo.scene.json`。
- 一键验证：`node tools/verify/verify-render.mjs` **76/76 PASS**（Studio 面板/回显/代码模式正负例/质量档位；服务端 validate 正例 + 8 负例 + 4 警告 + 非法保存 400 不写盘；
  Runtime 高/低档位、阴影像素对比、`?renderQuality=low` 初始相、旧场景 `factory.scene.json` 兼容与切档不崩）。

### 限制（光照 / 阴影 / 渲染质量）

- IBL 为**程序化 5 预设全景**（非 HDR/EXR 外部文件）；`rotationY` 通过水平平移全景图实现（非实时球面旋转）；`blur` 是 LOD 偏移近似，非真实预滤波 mip；无反射探针/局部环境/逐物体环境覆盖。
- 阴影仅支持**单个平行光、单张 shadow map**；无级联阴影（CSM）/点光阴影/聚光阴影；PCSS 在默认 `contactHardeningLightSizeUVRatio` 下柔化很强，容易把阴影几乎抹平（示例默认用 `pcf`）；关闭平行光时阴影被移除并报校验错误。
- 灯光 `specular` 仅支持颜色覆盖，未暴露各自方向的光源半径/阴影视锥手动调参（视锥由 `autoCalcShadowZBounds` 自动估算）；透明阴影仅 `transparencyShadow` 开关。
- 后处理仅覆盖 `DefaultRenderingPipeline` 的 bloom / vignette / toneMapping（standard·aces·neutral）/ sharpen / contrast / MSAA / FXAA；未做 SSAO / DOF / TAA / CRT；`imageProcessing.enabled=false` 时 toneMapping 与 vignette 一并跳过。
- 质量档位只有 `low` / `high` 两档，不按设备自适应，也不写回 `scene.json`（需 URL 参数、`aux.render.setQuality` 或 Studio 下拉显式指定）；`low` 的阴影/IBL 降级只在运行时生效，场景里保留原始配置值。
- Studio 渲染类控件覆盖常见参数，未在面板暴露的字段（如 `toneMapping` 各类型细分参数、`imageProcessing` 其它色彩参数）仍可通过 JSON 代码模式编辑（受 schema 约束）。


## P4-M3：Unity-like 编辑器 UX v1（Studio，schema v1.7 不变）

面向「操作相关做成 Unity 那种」的一批编辑体验升级，全部在 Studio（5190）内：Unity 式工具栏与快捷键、
多选与整体 gizmo、中央命令栈 Undo/Redo、基础 Play（iframe 复用 Runtime）、底部 Console。
**scene schema 保持 v1.7、Runtime 数据格式未变**；Play 也不写 scene.json。

### 功能清单

- 布局向 Unity 靠拢：左 Hierarchy（3D 节点 + 2D 组件、搜索、显/隐、锁定）、中 Scene 视图（同屏 3D+2D）、
  右 Inspector（节点/Transform/材质/特效/动画/事件/绑定分区折叠）、底部 Console（级别过滤、搜索、清空、
  错误角标、点击定位节点/组件）。
- 工具栏：选择/移动/旋转/缩放、World/Local、吸附、撤销/重做（悬停显示命令标签）、Play/暂停/继续/Stop、保存；
  状态栏显示当前选中与 `撤销 i/n`。资源库/材质/特效/动画入口保留。
- 多选：3D 视口或场景树 Shift/Ctrl 点击加选，Shift+空白拖拽框选（带半透明矩形）；共享 gizmo 平移，
  旋转/缩放围绕平均枢轴；场景树/状态栏/Inspector 同步。2D 同屏单选，聚焦 2D 保留原多选/框选。
- Undo/Redo：整场景快照命令栈，280ms 防抖、最多 60 步，覆盖 3D 变换/属性（防抖合并）、节点增删复制、
  场景树显隐/锁定、2D 拖拽/属性、资源拖入创建、材质/特效/动画/事件/绑定修改；命令带中文标签（如
  「移动 tank01」「变换 2 个对象」），撤销/重做同步场景树/Inspector/画布；保存不清栈、重开场景清栈。
- Play（基础）：Studio 内先校验，再写 `__play-draft.json` 临时草稿，用 iframe 加载 Runtime `?demo=1`
  运行当前场景（动画/绑定/事件/材质/特效正常）；Pause 通过 postMessage 停止 Runtime 渲染循环（动画冻结），
  Continue 恢复；Stop 移除 iframe、删除草稿、回到编辑态，编辑数据与 Play 前一致。Play 期间编辑快捷键与面板禁用。
- Console：捕获 `console.error/warn`、全局异常、Studio 错误/警告、事件日志、命令日志（Undo/Redo、Play 生命周期）；
  支持过滤/搜索/清空/错误角标，带 nodeId 的日志可点击定位。

### 快捷键

| 快捷键 | 行为 |
| --- | --- |
| Q / W / E / R | 选择 / 移动 / 旋转 / 缩放 |
| F | 聚焦选中（多选取包围盒中心） |
| Delete / Backspace | 删除选中（可撤销） |
| Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y | 撤销 / 重做 |
| Ctrl+D | 复制选中 |
| Ctrl+S | 保存场景 |
| Esc | 取消选中 / 退出工具 |

输入控件内不触发（Ctrl+S 除外）；Play 激活时编辑快捷键全部禁用。

### 验证

- 新增 `node tools/verify/verify-unity.mjs`（无头 Chrome + CDP，仿 verify-animation）**52/52 PASS**：
  工具栏/Inspector 分区/状态栏；Q/W/E/R、Local/World、吸附 0.5/π/12°/0.1、F、锁定节点；移动→Undo→Redo；
  Inspector 改位置→Undo；双选平均枢轴 gizmo→整体平移 +2/+0.5→Undo/Redo；Shift 框选；Ctrl+D/Delete/Esc；
  Ctrl+S 保存回读（位置 1e-3 精度）、保存不清栈、重开清栈；Console 捕获/过滤/定位/清空；Play 草稿→
  Runtime 就绪→动画 runs≥1→Pause runs 冻结→Continue→Stop 编辑数据逐字节一致、草稿删除、草稿不进场景列表、
  非法草稿 400；Play 期间编辑快捷键 no-op；截图亮度断言非黑屏。
- 截图：`logs\p4m3-toolbar.png`、`p4m3-multi-select.png`、`p4m3-undo.png`、`p4m3-console.png`、`p4m3-play.png`。
- 全量回归：既有 verify 脚本（studio/2d/3d/materials/unified/runtime/script/linkage/twin/dashboard/ai/animation）+
  `npm run validate:scene` + studio/viewer build；schema 仍为 v1.7（本批未改）。

### 限制（P4-M3）

- 命令栈为整场景快照，无对象级 diff；60 步上限，超大场景内存占用随快照增长。
- 多选旋转/缩放围绕平均枢轴，不支持每对象独立枢轴；框选按屏幕矩形中心判定，无遮挡过滤。
- Play 复用 Runtime 演示数据流（`?demo=1`），未接 ThingsBoard 实时数据/事件回放；Pause 是停渲染循环，
  页面 DOM/网络不冻结；iframe 源固定 `http://127.0.0.1:5180`。
- Console 捕获文本，不解析对象；仅显式带 nodeId/componentId 的日志可定位。

### 下一步

组件化 Inspector 与 Prefab/模板 v1 已在 P4-M4 完成（见下节）。

## P4-M4：组件化 Inspector + Prefab/模板 v1（Studio + Runtime，schema v1.8）

Unity-like 第二批：右侧 Inspector 改为组件列表，Runtime 按组件启用状态门控；新增复制式 Prefab/模板库
（3D 子树 + 2D 组件组）。schema v1.8 仅新增可选 `nodes[].componentState`，兼容 v1–v1.7；Prefab 仅 Studio 使用，
Runtime 永不加载模板文件，实例化结果就是普通 scene 节点。

### 组件化 Inspector

- 节点固定「节点信息 + Transform」；Material / Effects / Animation / Events / Bindings / Label 按实际数据出现，
  未挂载组件收在「未挂载组件」折叠区，可一键添加；添加菜单只列缺失组件。
- 组件头支持折叠、启用复选框、重置、删除（确认）；删除/启用/禁用/添加均入中央命令栈（Ctrl+Z 可撤销）。
  删除 Events 只移除节点专用事件，不删除全局 `*` 事件。
- Material 槽接收材质库拖拽（`application/x-dt-material`）；纹理槽接收资源库图片（`application/x-dt-texture`），
  按 Albedo/Emissive/法线等角色写入。
- 多选显示「N 个对象」聚合面板：批量显示/隐藏、锁定/解锁、按组件批量启用/禁用、删除选中；
  Transform 多选只读，位置/旋转/缩放由共享 gizmo 完成。
- `componentState` 只记录显式禁用（如 `{"fx":{"enabled":false}}`），启用后自动清理；旧场景不带该字段，
  Runtime 一律视为启用。禁用不删数据，重新启用立即恢复。

Runtime 门控：Material 禁用回落默认材质；Effects 不构建粒子；Animation 轨道不更新；Events 不触发；
Bindings 规则不进入运行时；Label 不创建标签。目标支持子网格名（如 `motor01.shaft`），按最长节点前缀匹配。

### Prefab/模板 v1（复制式）

- 存储 `data/prefabs/<id>.json` + `manifest.json` + `<id>.thumb.*`，record `schema:"dt-prefab@1"`、
  `kind:"node"|"ui"`、`builtin`、`counts`。内置泵组/储罐组只读。
- 3D：SceneTree「另存为 Prefab」保存选中节点及子树，并收集子树相关 effects/events/animations/rules/overlays/scripts，
  自动生成视口缩略图；左侧「模板」卡片可搜索/刷新/放入场景/重命名/删除，拖拽到画布创建副本。
- 实例化：节点 id 加 `-p<seq>`（唯一），两遍修正 parent，`mapRef` 改写规则目标、标签锚点、事件 nodePattern、
  动画轨道、特效挂载、脚本引用与 playAnimation；拖入点 X/Z 对齐、Y 保留模板离地高度；一次历史可 Undo。
- 2D：选中一/多个组件「另存选中为模板」；拖入画布生成新 id 副本（样式/绑定/事件保留），可 Undo/Redo，保存刷新后持久。
- API：`GET /api/prefabs`（列表）、`GET /api/prefabs?id=`（内容）、`GET /api/prefabs/thumb?id=`、
  `POST`（新建/覆盖，≤2MB）、`PATCH`（重命名）、`DELETE`；内置模板写操作 403。
- 限制：无嵌套 Prefab、override diff、live link；修改模板需手动重新实例化；库文件删除/重命名不走 Undo，
  场景实例操作走 history。

### 验证（P4-M4）

- 新增 `node tools/verify/verify-prefab.mjs`（无头 Chrome + CDP）**37/37 PASS**：
  Inspector 组件占位/添加 Material/预设赋值/材质行与资源纹理拖拽/保存回读 componentState/删除组件 Undo；
  多选聚合、批量显隐/锁定/组件启停/删除 Undo；
  3 节点子树模板保存（counts 3 节点+1 特效+1 事件+1 动画+1 规则+1 标签+缩略图）、拖入两次生成
  `grp-test-p1/p2` + 子节点唯一 ID，规则/标签/事件/动画/特效/componentState 全部改写、保存刷新保持；
  2D 模板保存/真实拖入创建副本/Undo/Redo/刷新/重命名；Runtime 门控六项（材质默认、粒子仅启用项、标签不建、绑定不转、
  事件禁用无 toast/启用触发、动画禁用不应用/启用按关键帧）+ 运行时切换特效 1→2→1。
- 截图：`logs\p4m4-inspector-components.png`、`p4m4-prefab-library.png`、`p4m4-prefab-instances.png`、
  `p4m4-2d-template.png`、`p4m4-runtime-gating.png`。
- 全量回归：既有 13 个 verify 脚本 + `npm run validate:scene` + Studio/Viewer 构建全部通过。
  `verify-dashboard` 与 `verify-twin`（46/46）在 Docker Desktop 重启后复测通过（仅重启引擎，未改 TB 数据卷/配置）；
  schema v1.8 通过 10 个场景校验，旧场景不带 componentState 行为不变。

## P4-M5：事件编排 v2 + 会话变量（Studio + Runtime，schema v1.9）

把「事件 → 动作」升级为可编排的自动化层：Studio 用低代码动作树或 Monaco 代码模式定义触发与动作，
Runtime 异步执行条件/分支/延时/序列，并维护会话变量。schema v1.9 只新增可选顶层字段
`variables[]`、`orchestrations[]`、`orchestrationConfig`，兼容 v1–v1.8；旧场景不创建编排，行为不变。

### 数据模型与能力

- `variables[]`：`id/name/type(number|string|boolean|json)/initial/description`；场景内名称唯一，
  加载时写入 Runtime 会话内存（`VariableStore`），刷新即重置；Studio 变量表增删/改类型/改初始值。
- `orchestrations[]`：`id/name/enabled/trigger/condition?/actions[]`；编排 id 唯一，可禁用，支持复制。
- 触发器 8 类：`load`、`click`（3D 节点/2D 组件）、`hover`、`selection`（any/selected/cleared）、
  `telemetry`（实体通配 + 测点 + 比较 + 边沿）、`variable`（rising/change/each）、`interval`（≥100ms）、
  `custom`（`emitEvent` 事件名）。编排级 `condition` 为假时记 `skipped` 不执行。
- 动作 20 种：`select/selectNode/clearSelection/highlight/highlightNode/flyTo/toast/jump/script/
  playAnimation` + 新增 `setVariable`（值或安全表达式）、`setNodeVisible`、`setNodeProperty`、
  `setComponentProp`（visible/text/style）、`deviceRpc`（参数 + 返回值可写变量）、`emitEvent`、
  `delay`（≤60s）、`if`（condition/then/else）、`sequence`；`if`/`sequence` 可递归嵌套。
  **②粒子增强**再增 `effect`（粒子特效：`enabled` 激活 / `burst` 一次性发射 / `intensity` / `emitRate` / `color`·`colorEnd` 改色 /
  `param`+`value|valueExpr`+`min/max/outMin/outMax` 参数映射，见「视觉轨 ②：粒子增强」）。
- 表达式为白名单求值器：根 `telemetry/variables/selection/event`，支持比较/逻辑/三元/可选链，
  禁止函数调用与 `__proto__/constructor/prototype`；Studio 静态校验 + Runtime 兜底。
- 安全配置：`orchestrationConfig.deviceRpc.enabled`（默认 false）+ `allow[]` 设备/方法通配白名单；
  未开启或不在白名单直接报错记日志，不发送 RPC。`interval` 最小 100ms、`delay` 最大 60s、
  自定义事件深度 4、单次 300 步/嵌套 16 层、并发 24、速率 120 次/秒。

### Studio 低代码面板与代码模式

- 新增「编排」页签（3D/2D/统一布局均可用）：编排列表（启用/复制/删除）、触发器表单、动作树
  （类型下拉 + 参数、if 双分支、底部添加、拖拽同级重排）、变量表、RPC 白名单、校验提示；
  所有增删改走中央命令栈，Ctrl+Z/Ctrl+Shift+Z 可撤销。
- Monaco 代码模式编辑 `{variables, orchestrations, orchestrationConfig}` JSON：Ajv + 语义校验通过后
  原子应用（一条历史）；失败自动带原文重开并提示首条错误（路径 + message），不丢输入；表单与代码双向同步。
- Play 运行中可在面板调试：触发当前编排、模拟自定义事件、刷新日志；Studio↔Viewer 跨域 postMessage
  （`dt-play-orch-*`），返回日志与变量快照。
- 语义校验覆盖：引用不存在的变量/脚本/动画、`deviceRpc` 未授权、`emitEvent` 环、表达式未知根/危险成员、
  delay/interval 越界、缺少必填字段。

### Runtime 执行与日志

- `OrchestrationEngine` 异步执行动作树，错误按动作捕获（不 crash、不中断后续）；`delay` 不阻塞渲染。
- 触发接入既有拾取/选中/遥测/2D 组件事件；变量变化异步触发 variable 编排（防动作栈递归）；
  `emitEvent` 链支持等待完成（`emitCustomAndWait`），深度/速率保护防环。
- 日志含编排 id、触发源、耗时、步数、动作 trace（≤40）、错误列表；`?orchdebug=1` 显示 `#orchDebug`
  面板（变量快照 + 最近 40 条 + 运行/错误计数）；`body.dataset.orchestrationRuns/orchestrationErrors/variables`
  供外部监控；`window.__DT_RUNTIME__.orchestration/variables` 提供无头验证入口。

### 验证（P4-M5）

- 新增 `node tools/verify/verify-orchestration.mjs`（无头 Chrome + CDP）**30/30 PASS**：
  Studio 面板/变量/编排 CRUD 与 Undo/Redo、语义拒绝（危险成员/未定义变量/emit 环/RPC 白名单）、
  代码模式打开与失败重开、保存回读 v1.9、Studio Play 触发/事件/日志；
  Runtime 点击 → 条件分支 → 高亮 + toast → delay → 清空、else 分支、interval 文本跟随、
  selection 显隐、variable 上升沿、脚本动作、sequence、RPC mock、RPC 拒绝、emit 链、环路保护与页面存活。
- 截图：`logs\p4m5-orchestration-panel.png`、`p4m5-variables.png`、`p4m5-code-mode.png`、
  `p4m5-runtime-logs.png`。
- 全量回归：14 个既有 verify 脚本串行重跑（`logs\p4m5-regression.log`）全部通过；`npm run validate:scene`
  10 个场景通过；Studio 与 Viewer 生产构建通过。schema v1.9 兼容旧场景（无新字段不创建编排）。

### 限制（v1）

- 变量仅会话内存：无持久化/历史/时间窗口；刷新恢复 initial，Play 与页面共享会话。
- 控制流仅 `if/else`、`sequence`、`delay`：无 while/for、并行分支、等待条件、重试/补偿。
- `telemetry` 条件只看当前快照，无聚合/持续时长；`interval` 按帧检查，后台标签页会节流。
- 脚本动作不能直接读写变量/触发编排；用 `setVariable`/`emitEvent` 动作串接（沙箱 2s 超时）。
- `deviceRpc` 依赖宿主注入传输（演示为 mock），未注入/白名单拒绝时记错误但不影响其他动作。
- 2D `setComponentProp` 仅 visible/text/style 四个样式字段，不开放 config/bindings 结构修改。

## P4-M6：发布中心 + Web 静态导出 v1（Studio + Runtime）

Studio 新增「发布」页签：选择场景与版本、填写名称与服务地址、可选演示数据模式与资源包，
一键构建 Web 发布包并下载 zip；EXE / Android / iOS 为占位目标（「后续接入」）。scene schema 保持 v1.9 不变。

### 发布面板与任务

- 目标：Web 可用；EXE/Android/iOS 禁用占位。
- 表单：场景（默认跟随当前编辑场景）、版本（`[0-9A-Za-z][0-9A-Za-z._-]{0,31}`）、名称（≤80）、
  TB REST / TB WS / MQTT WS / Studio / AI 地址（可空，http(s)/ws(s)）、demo（默认关）、
  包含资源包（默认开，整包 `assets/library` + `assets/textures`）。
- 任务：内存队列并发 1，状态 `pending/running/success/failed`；持久化 `data/releases/jobs.json`（最多 50 条），
  重启后残留运行任务标记 failed；构建 10 分钟超时强杀；日志逐行落盘并轮询显示（超 300KB 保留头 30KB + 尾 270KB）。
- 历史：时间/场景/版本/状态/大小/文件数，下载 zip、删除（running 拒绝 409；zip/log/stage 一并清理）。

### API（`/api/releases*`，仅本机回环）

| 方法/路径 | 说明 |
| --- | --- |
| `GET /api/releases` | 任务列表 + running/queued |
| `POST /api/releases` | 创建任务（JSON ≤64KB，202）；非法 target/场景/版本/地址返回 400 且不建任务 |
| `GET /api/releases/status?id=` | 单任务完整状态（config/errorDetails/warnings/stats） |
| `GET /api/releases/log?id=` | 构建日志（头尾截断） |
| `GET /api/releases/download?id=` | zip 下载（`dt-<sceneStem>-<version>.zip`） |
| `DELETE /api/releases?id=` | 删除任务与产物；running 409 |

安全：仅 127.0.0.1/::1 可访问（其他 403）；构建命令固定为 viewer 内 `npm run build`，不接受任意命令；
场景/版本/地址/资源路径均有白名单正则与存在性校验；发布接口不经过 MCP token，不与 MCP 混用。

### 发布包结构

```
index.html + assets/（构建产物，可选 library/textures 整包）
scenes/<scene>.scene.json     # 所选场景（从 public 源读取）
models/…                      # 场景引用资源（glTF sidecar 自动展开）
schemas/                      # scene.schema.json（Runtime 启动校验）
twins/twins.json              # 存在则携带
runtime-config.json           # dt-runtime-config@1（见下）
manifest.json                 # dt-release-manifest@1（版本/场景/构建时间/文件清单/git:null）
```

发布前校验：场景 Ajv2020 + 全部脚本语法；资源检查深度遍历 `/models /assets /twins /scenes` 引用，
缺失则 failed 并在 UI/日志列出（`errorDetails[]`）；外部 http(s) 资源仅警告需联网。

### runtime-config 与部署

- 字段：`title / releaseId / version / buildTime / defaultScene / demo / tbRest / tbWs / mqttWs /
  studioBase / aiBase / target`，由发布表单注入，不写死。
- Runtime 优先级：内置默认（localhost）< 包内 `runtime-config.json` < `window.__DT_CONFIG__`；
  解析结果写入 `window.__DT_CONFIG_RESOLVED__`，`title` 同步页面标题。
- URL 参数：`?scene=` 覆盖默认场景；`?demo=1/0` 强制开关，否则跟随配置。
- 部署：解压 zip 到静态目录即可（纯静态）；Nginx 示例（必须站点根路径，场景资源为 `/models` 等绝对路径）：

```nginx
server {
  listen 80;
  server_name dt.example.com;
  root /var/www/dt-release;
  index index.html;
  location / { try_files $uri $uri/ /index.html; }
  location ~* \.(json|glb|gltf|bin)$ { add_header Cache-Control "no-cache"; }
}
```

- 改服务地址：编辑包内 `runtime-config.json` 后刷新，或在宿主页面加载前注入 `window.__DT_CONFIG__`，无需重新构建。

### 验证（P4-M6）

- 新增 `node tools/verify/verify-release.mjs`（无头 Chrome + CDP）**25/25 PASS**：5 项 API 非法输入、
  面板渲染（4 目标/3 禁用）、非法版本就地报错、任务入队、构建成功 + 实时日志、配置注入、
  缺资源失败 + errorDetails、历史渲染、删除清理、zip 下载与包结构/manifest/runtime-config、
  静态托管直跑（默认场景自动加载 / demo / glTF / 画布 / 无 4xx/5xx）。
- 截图：`logs\p4m6-release-panel.png`、`p4m6-build-log.png`、`p4m6-history.png`、`p4m6-static-runtime.png`。

### 限制（v1）

- 仅 Web；EXE/Android/iOS 后续接入。无取消/重试（删除重建），队列并发固定 1。
- 构建会重建 `viewer/dist`，5180 预览页会短暂刷新；包体较大（演示包 zip ≈7MB / 解压 ≈27MB）。
- 发布包仅支持站点根路径部署，子路径（如 `/dt/`）暂不支持。
- 构建日志含 rolldown `MODULE_LEVEL_DIRECTIVE` 警告较多（约 951 条），已做 1MB 上限与头尾截断。
- 仅本机浏览器可操作发布，无远程发布入口。

下一步：Windows EXE 打包（Tauri），复用本批产物结构 + runtime-config 约定。

## P5：权限管理 + 多租户 v1（Studio 鉴权 / RBAC / 租户隔离）

Studio 5190 自本版起**全量鉴权**：本地账号库 + 会话 Cookie + 角色矩阵（服务端逐请求强制校验），
并将场景/资源/发布包/MCP/审计按租户隔离。Viewer 5180 保持**匿名只读**（刻意保留，见限制）。
不接外部身份提供商，全部本机运行。

### 默认账号与初始密码

| 账号 | 角色 | 租户 | 能力 |
| --- | --- | --- | --- |
| `admin@local` | 超级管理员 superadmin | 全部（可切换） | 用户/租户/令牌管理 + 全部编辑/发布/AI |
| `editor@local` | 编辑者 editor | default | 场景读写、发布、AI 生成、绑定孪生，无管理权 |
| `viewer@local` | 查看者 viewer | default | 只读；可调用 AI 诊断（读级） |

- 首次启动生成随机初始密码，写入 **`logs/.auth-initial-passwords.json`**（首次登录后建议改密并删除该文件）；
  也可用环境变量 `DT_AUTH_ADMIN_PASSWORD` / `DT_AUTH_EDITOR_PASSWORD` / `DT_AUTH_VIEWER_PASSWORD` 指定。
- 密码只存 scrypt 哈希；会话 Cookie `dt_studio_sid`（HttpOnly、SameSite=Strict、7 天），库内只存 SHA-256。
- 忘记密码/账号救援（先停 Studio，否则运行中的 Studio 会覆盖修改）：
  `npm run auth:cli -- list`、`npm run auth:cli -- reset --email admin@local --generate`（打印新密码，
  也可 `--password <新密码>`）；另有 `set-role` / `set-tenant` 子命令。
- 登录限速：同一 IP+邮箱 10 分钟内 8 次失败后返回 429。

### 角色矩阵（`studio/server/auth.mjs` PERMISSIONS，服务端校验）

| 能力 | viewer | editor | admin | superadmin |
| --- | --- | --- | --- | --- |
| 读场景/列表/孪生/遥测/发布列表 | ✓ | ✓ | ✓ | ✓ |
| 写场景/上传资源/绑定孪生/发布/AI 生成 | - | ✓ | ✓ | ✓ |
| AI 配置（`/api/ai/config`，含 Key） | - | - | ✓ | ✓ |
| 用户管理（`/api/admin/users`） | - | - | 本租户 | 全部 |
| 租户管理（`/api/admin/tenants`） | - | - | - | ✓ |
| 创建 API 令牌（`/api/admin/tokens`） | - | - | ✓（本租户） | ✓（任意租户） |
| 切换 activeTenantId（`/api/auth/switch-tenant`） | - | - | - | ✓ |

- 未登录统一 `401 UNAUTHENTICATED`；越权 `403 FORBIDDEN`；跨租户资源一律 **404**（不泄露存在性）。
- CSRF：Cookie 会话的非 GET 请求需带 `X-DT-Studio: 1` 头或同源 Origin（前端已自动附带）；Bearer 令牌免 CSRF。
- 前端只是门禁的一部分：viewer 隐藏保存/AI/管理按钮与发布页签，但拦截以服务端校验为准。

### 数据存储与目录隔离

- 用户库 `data/auth/db.json`（原子写、0600，含 tenants/users/sessions/apiTokens）；
  MCP 服务密钥 `data/auth/mcp-service.key`（首启自动生成，0600）。
- **default 租户沿用历史扁平路径，现有数据零迁移**；其它租户使用 `tenants/<id>/` 后缀：
  - 场景 `viewer/public/scenes/tenants/<id>/`（发布同步 `viewer/dist/scenes/...`）
  - 资源 `viewer/public/assets/{library,textures}/tenants/<id>/`、模型 `viewer/public/models/tenants/<id>/`
  - 孪生体 `data/twins/tenants/<id>/`、Prefab `data/prefabs/tenants/<id>/`
  - 发布包 `dist/releases/tenants/<id>/`；`/api/releases` 列表按租户过滤并返回 `releasesDir`
- Studio 顶栏显示角色胶囊；superadmin 可用租户下拉切换会话的 activeTenantId。

### MCP 与 API 令牌

- MCP 默认自动读取 `data/auth/mcp-service.key` 作为 Bearer（固定 default 租户 editor），启动横幅打印解析出的身份；
  可用 `mcp/config.json` 的 `apiToken` 或环境变量 `DT_MCP_API_TOKEN` 覆盖（如指向某租户的 API 令牌）。
- API 令牌在 Studio「管理」面板创建（`at_` 前缀，明文只显示一次），角色限 viewer/editor 且绑定创建者租户，删除即失效；
  MCP 写操作因此携带租户+角色并写审计（条目含 `tenantId/actor/role`；非 default 租户写 `data/mcp/tenants/<id>/audit.log`）。
- 旧的 `token` 写门控保留（向后兼容），与 Bearer 身份校验叠加生效。

### 一键验证

```bash
npm run verify:auth   # 67 项：401/CSRF/角色矩阵/令牌/租户隔离与 404/切换租户/改密闭环/UI 门禁/清理（含清理结果状态断言）
```

既有 16 个 verify 脚本已统一接入登录（`tools/verify/lib/studio-auth.mjs`，自动读取初始密码文件）。

### 说明与限制（v1）

- **Viewer 5180 仍是匿名只读**：scene.json 非机密且仅监听 127.0.0.1；如需登录墙可后续加。
- **静态文件匿名可读**：`/scenes/*.json`、`/assets/*`、`/models/*` 等静态路径不经鉴权（与 Viewer 一致）；全部 `/api/*` 已鉴权。
- 用户库为单进程 JSON（写操作串行 + Windows 文件锁重试），适合本机/小团队；未做邮件找回、MFA、外部 IdP。
- `data/auth/db.json`、`data/auth/mcp-service.key`、`logs/.auth-initial-passwords.json` 属敏感文件，勿提交公开仓库。

## MCP Server v1（平台 Agent 接口，stdio）

外部 Agent（Claude Desktop / Qoder / Cursor）可通过 `mcp/` 下的 MCP Server 直接操作平台。完整配置与示例对话见
[`README-mcp.md`](README-mcp.md)。

```bash
cd D:\digital-twin-mvp
npm run mcp:install     # 安装 mcp 本地依赖（无需管理员权限）
npm run mcp             # 前台启动排查；正常由 MCP 客户端拉取
npm run verify:mcp      # 官方 SDK 客户端 E2E（需 Studio 5190 / viewer 5180 / TB 8080）
```

- **工具（18）**：`scene.list/get/validate/create/update/publish`、`twin.listTypes/get/listInstances/bindInstance`、
  `device.list`、`telemetry.query`、`ai.generateScene/generateBoard/generateScript/diagnose`、
  `runtime.status`、`model.list`。`scene.update` 支持 `dryRun`；`scene.publish` 写 viewer/dist。
- **资源（3 类）**：`scene://list`、`scene://<id|file>`、`schema://scene`（v1.7）。
- **安全**：只跑 stdio，不新增监听端口；4 个写工具必须携带与 `mcp/config.json` / `DT_MCP_TOKEN` 一致的 token；
  写操作先写 `data/mcp/audit.log`（JSONL，start/finish，条目含 `tenantId/actor/role`）再执行，日志脱敏且不含脚本源码/完整 scene；
  配置、schema、审计路径限制在 `allowedRoots`（默认项目根），HTTP 只访问配置中的 Studio/TB/viewer origin。
- **身份（P5 起）**：MCP 自动以 `data/auth/mcp-service.key`（default 租户 editor）作为 Bearer 访问 Studio，
  可用 `apiToken` / `DT_MCP_API_TOKEN` 换成某租户的 API 令牌；Studio 按角色/租户强制校验，`401 AUTH_REQUIRED` / `403 FORBIDDEN` 时按提示处理。
  服务密钥或 Studio 未启动时，启动横幅会打印 `identity=...` 或解析失败原因。
- **只读默认**：`mcp/config.json` 的 token 默认为空，读取/查询/AI 生成可用，写工具返回 `WRITE_DISABLED`（与 Bearer 身份校验叠加生效）。
- **Studio 小幅增补（端口不变）**：`POST /api/scene/validate`（纯校验）、`POST /api/scene/publish`（public→dist）、
  `GET /api/tb/telemetry`（复用 Studio 的 TB 登录）；`POST /api/scene` 增加语义校验，MCP 直写也不能绕过。
- **验证**：新增 `mcp/scripts/verify-mcp.mjs`，覆盖工具/资源、场景读写与 dryRun/发布、token 缺失/错误、路径穿越、
  孪生体绑定、设备与遥测（名称 + UUID）、4 类 AI mock、AI 无配置错误、运行状态、模型列表、审计与错误后存活，
  当前 **68 项断言**（新增 Bearer 身份/审计 `tenantId/actor/role` 断言；其中设备/遥测/TB 可达性 5 项依赖 ThingsBoard 8080 在线）；
  验证使用独立 `logs/mcp-verify-audit.log` 与临时场景，结束后恢复 AI 配置并清理。
- **运维**：MCP 是开发/Agent 接口，不做开机自启、不常驻；Studio 需运行。Studio 5190 已启用本地账号鉴权（RBAC，见上节），
  且仅监听 127.0.0.1，不要将 5190 暴露到局域网/公网。

## 登录自启（viewer + 模拟器）

已创建**当前用户级 Windows 计划任务**（无需管理员权限），登录 Windows 时隐藏启动两个 Node 服务：

| 项 | 值 |
| --- | --- |
| 任务名 | `DigitalTwinMVP-Services` |
| 触发 | 当前用户登录时（At log on） |
| 动作 | `powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "D:\digital-twin-mvp\scripts\services.ps1" start` |
| 设置 | 无执行时长上限；失败每 1 分钟重试，最多 3 次；窗口隐藏 |
| 状态（已验证） | 2026-12-11 手动触发：LastTaskResult = 0，新 PID 启动，viewer HTTP 200，模拟器持续发布 |

管理命令：

```powershell
powershell -ExecutionPolicy Bypass -File scripts\autostart.ps1 status     # 查看是否配置
powershell -ExecutionPolicy Bypass -File scripts\autostart.ps1 test       # 立即触发一次（等效登录）
powershell -ExecutionPolicy Bypass -File scripts\autostart.ps1 uninstall  # 取消自启
powershell -ExecutionPolicy Bypass -File scripts\autostart.ps1 install    # 重新安装（幂等）
```

说明：

- `services.ps1 start` 本身幂等：已在运行时不会重复拉起（依据 `logs\*.pid`）。
- 直接 `schtasks /Create /SC ONLOGON` 在本机被拒绝（需管理员）；`autostart.ps1` 改用
  `Register-ScheduledTask` 注册**当前用户**任务成功，无需提权。
- 若某台机器连用户级任务也被策略禁止，脚本会自动降级为**启动文件夹 VBS**：
  `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\DigitalTwinMVP.vbs`（同样隐藏运行，无需管理员）。
- 临时停服务：`services.ps1 stop`；想彻底禁止自启：`autostart.ps1 uninstall`。
- 自启依赖：Docker Desktop 已在运行（否则 ThingsBoard 容器不可用，viewer/模拟器仍会启动）；
  如需 Docker 也随登录启动，请在 Docker Desktop 设置中勾选 “Start Docker Desktop when you sign in”。

## 数据持久化与备份/恢复

Postgres 数据存放在命名卷 `tb39-postgres-data`（`docker volume ls` 可见），删除/重建容器不丢数据。

### 备份（已验证：约 19 MB，归档有效）

```powershell
# 自定义格式备份到容器内再拷出
docker exec digital-twin-mvp-postgres-1 pg_dump -U postgres -Fc -f /tmp/thingsboard.dump thingsboard
docker cp digital-twin-mvp-postgres-1:/tmp/thingsboard.dump D:\digital-twin-mvp\backups\thingsboard-YYYYMMDD.dump
```

> Git Bash 执行时给两条命令都加 `MSYS_NO_PATHCONV=1` 前缀，否则 `/tmp/...` 会被改写成本机路径。

### 恢复（先停 ThingsBoard，再覆盖）

```powershell
docker compose stop thingsboard-ce
docker cp D:\digital-twin-mvp\backups\thingsboard-YYYYMMDD.dump digital-twin-mvp-postgres-1:/tmp/restore.dump
docker exec digital-twin-mvp-postgres-1 pg_restore -U postgres -d thingsboard --clean --if-exists /tmp/restore.dump
docker compose start thingsboard-ce
```

`--clean --if-exists` 会删除并重建原有对象，恢复前请确认备份文件。恢复能力已实测：
将备份还原到临时库 `tb_restore_test`，69 张业务表与 `Motor-01` 设备记录完整，随后已删除临时库。

### 整卷冷备份（可选，更彻底）

```powershell
docker compose stop
docker run --rm -v tb39-postgres-data:/data -v D:\digital-twin-mvp\backups:/backup alpine `
  tar czf /backup/tb39-pgdata-YYYYMMDD.tar.gz -C /data .
docker compose start
```

## 自定义 Widget 的复用方式

Widget 类型位于 Widgets 包 `dt_twin`（「数字孪生」）下的 `twin_3d`（「数字孪生 3D 视口」），
其仪表盘引用 FQN 为 `tenant.dt_twin.twin_3d`；系统图表/卡片分别使用 `system.time_series_chart`、`system.cards.html_value_card`。
Widget 壳只做 iframe 尺寸与 `postMessage` 数据转发（协议版本 `protocol: 1`），场景渲染全部在 Runtime SPA 内完成。

1. 仪表盘编辑模式 → 「添加 Widget」→ 选择「数字孪生」包 → 拖入「数字孪生 3D 视口」。
2. 数据源：添加设备（如 `Motor-01`），勾选 `rpm / temperature / alarm` 等测点（timeseries）。
   数据源实体名需与场景节点 `entityRef` 一致（默认 `Motor-01`、`Pump-01`、`Tank-01`），
   批量绑定规则按 `entityPattern`（如 `Motor-*`）自动匹配，无需逐台配置。
3. Widget 的「设置 → 高级」JSON 中可改 `sceneUrl`（默认 `http://localhost:5180/?embed=1`），
   指向不同场景时可写成 `http://localhost:5180/?embed=1&scene=/scenes/other.scene.json`。
4. 用 REST 接口复用同一 Widget 到其他仪表盘：`POST /api/dashboard`，`typeFullFqn` 填 `tenant.dt_twin.twin_3d`（参考 `scripts/provision.mjs` 的 `buildDashboard()`）。

> 3.9.1 与 4.4.x 的 Widget 模型一致：唯一键为 `fqn`（= 包别名 + '.' + 类型别名），与包的关联存放在
> `widgets_bundle_widget` 关联表；provision 通过 `POST /api/widgetsBundle/{id}/widgetTypes` 自动维护。
> 3.9.1 下 `provision.mjs` 无需修改即可原样运行。

## 场景 JSON（scene.schema.json v2.0）

场景定义入口：`viewer\public\schemas\scene.schema.json`（JSON Schema 2020-12，运行时有 Ajv 校验）；
工厂示例：`viewer\public\scenes\factory.scene.json`。**v2.0 向后兼容 v1 / v1.1 / v1.2 / v1.3 / v1.4 / v1.5 / v1.6 / v1.7 / v1.8 / v1.9**：
`version` 枚举 `[1, 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9, 2]`（JSON 数字 `1.10 === 1.1`，故 M2 新版本记为 2.0），旧场景原样加载；孪生体寻址（`source.twin` 或
`entity: twin://…`）、2D 组件事件、`$selection` 绑定、`selectNode/highlightNode/flyTo` 动作、材质库与后处理、
动画时间线、组件门控、编排/会话变量均按字段语义解析（Runtime 依据字段识别）。
顶层结构：

| 字段 | 说明 |
| --- | --- |
| `version` / `id` / `title` | `version` ∈ `1`、`1.1`、`1.2`、`1.3`、`1.4`、`1.5`、`1.6`、`1.7`、`1.8`、`1.9`、`2`（=2.0，M2）；`id` 为小写字母开头的稳定标识 |
| `camera` | ArcRotate 相机：alpha/beta/radius/target 及各类限制 |
| `environment` | 背景色、雾、半球光/平行光/点光、Glow、skybox 占位；**③光照/阴影/渲染质量（v2.0 向后兼容可选扩展）**：`ibl{enabled,preset,intensity,rotationY,blur,size}`、`shadows{enabled,mapSize,darkness,filter,quality,bias,normalBias,blurScale,blurBoxOffset,frustumEdgeFalloff,transparencyShadow}`、三灯 `enabled/specular`（点光另 `range`）、`glow{blurKernelSize,samples}`——详见「视觉轨 ③：光照 / 阴影 / 渲染质量」 |
| `nodes[]` | 节点：`kind`（group/ground/grid/**gltf**/**obj/stl/fbx/pointcloud（v2.0）**/procedural.motor/pump/tank/pipe/crate）、`parent`、`entityRef`、`visible`、`transform`、`material`、**`materialRef`（v1.6 引用材质库，优先于 material）**、`params`（可为空数组：纯 2D 场景）；`kind:"gltf"` 时另有 `gltf.url` / `gltf.unitScale`（**v1.2**）；`obj/stl/fbx` 有 `{url, unitScale?}`、`pointcloud` 有 `{url, format?, pointSize?, maxPoints?}`（**v2.0**，见「M2」章节） |
| `materials[]` | **v1.6** 材质库：`id`/`name`/`type`（pbr/standard/node）、`params`（baseColor/metallic/roughness/emissiveColor/emissiveIntensity/alpha/specularColor）、`textures`（albedo/normal/emissive，限 `/assets/textures/` 等白名单路径）、`nodeMaterial`（NME 序列化，node 必填） |
| `bindings.rules[]` | 直接规则：`source` → `target.node`，`type` ∈ spin/heat/blink/level/property/color + `params`。**v1.4** `source` 支持两种形态：设备遥测 `{entity,key}`；孪生体属性 `{twin,attr}`（或 `entity:"twin://<实例id>[/attr]"`） |
| `bindings.batchRules[]` | 批量规则：`match.entityPattern`（支持 `*`）+ `match.key` → `target.nodeTemplate`（`{root}`/`{entity}` 占位） |
| `ui.canvas` | **v1.1** 2D 画布：`width`/`height`（设计像素，默认 1920×1080）、`mode`（`overlay` 3D 上叠加 / `screen` 纯 2D 大屏）、`background`/`backgroundAlpha`、`fit`（`contain`/`cover`） |
| `ui.components[]` | **v1.1** 2D 组件：`id`/`type`（echarts.line/bar/gauge、text、image、progress、metric）、绝对定位 `x/y/w/h`、`rotation`、`zIndex`、`locked`、`groupId`、`visible`、`style`、`config`、`bindings[]`（多测点 `{entity,key,label,unit,precision,color}`；**v1.5** `entity:"$selection"` 跟随选中） |
| `ui.components[].events[]` | **v1.5** 组件事件：`id`、`enabled`、`trigger.type`（`click`/`hover`）、`actions[]`（与场景事件同构，新增 `selectNode`/`highlightNode`/`flyTo`；目标支持 `$binding`/`$selection`，`flyTo` 可配 `durationMs`/`radiusFactor`） |
| `ui.overlays[]` | label（3D 浮动标签，已实现）；metric/panel 由 `ui.components` 取代（旧字段仍兼容读取） |
| `clipping` | **v1.2** 剖切：`enabled`、`axis`（x/y/z）、`position`（米）、`flip`、`scope`（`global` 或节点 id 局部） |
| `annotations[]` | **v1.2** 3D 标注：`id`/`anchor`（节点 id）/`text`/`icon`（dot/warn/info）/`offset`/`color`/`visible` |
| `tour` | **v1.2** 相机漫游：`enabled`、`segmentSeconds`（默认 4）、`loop`、`points[]`（`{id,name,alpha,beta,radius,target}`） |
| `effects[]` | 粒子特效：`id`、`type`（**v1.6** smoke/fire/rain/steam/spark/custom；**②粒子增强** 增 smokePlume/flow/alarmPulse）、`enabled`（`false`=延迟构建，不占渲染）、`node`（挂载节点，缺省用世界坐标）、`offset`、`intensity`（0~2，默认 1）、`scale`（0.1~20）、**`nodeParticleSystemSet`（v1.6，custom 必填，NPE 序列化）**；**②粒子增强可选覆盖**：`colors{start,end,dead,alphaStart,alphaEnd}`、`lifetime[min,max]`（0.05~30s）、`size[min,max]`（0.001~10m）、`emitRate`（0~5000，0=仅 burst）、`maxParticles`（1~4000，缺省 1200×max(1,scale)）、`direction`（非零 vec3）、`spread`（0~180°半角）、`gravity`（vec3）、`blendMode`（standard/additive）——详见「视觉轨 ②：粒子增强」 |
| `postProcessing` | **v1.6** 顶层后处理：`enabled`（严格 `=== true` 才建管线）、`bloom{enabled,intensity,threshold,weight,kernel}`、`vignette{enabled,weight,color,stretch}`、`toneMapping{enabled,type,exposure}`；**③渲染质量可选扩展**：`samples`（MSAA 1/2/4）、`fxaa`、`sharpen{enabled,edgeAmount,colorAmount}`、`imageProcessing{enabled,contrast}`；Runtime 用 DefaultRenderingPipeline 应用 |
| `scripts` | **v1.3** 复用脚本表：`{ id: JS 代码 }`，id `^[A-Za-z_][A-Za-z0-9_.-]*$`，代码 1~20000 字符 |
| `events[]` | trigger（click / telemetry 上升沿 + 条件）→ actions（select / clearSelection / toast / highlight / jump / **script**`[script|scriptId, timeoutMs]`，**script 为 v1.3**；**v1.5** 新增 `selectNode / highlightNode / flyTo`，可与组件事件共用动作结构） |
| `animations[]` | **v1.7** 动画时间线：`id/name/duration/loop`、`trigger`（load/click/select/script）、`tracks[]`（节点/材质/相机/glTF 轨道 + 关键帧 `{t,v,easing}`） |
| `nodes[].componentState` | **v1.8** 组件启用门控：仅显式 `{"<component>":{"enabled":false}}`；禁用不删数据，Runtime 按启用状态决定材质/特效/动画/事件/绑定/标签是否生效 |
| `variables[]` | **v1.9** 会话变量：`id/name/type(number|string|boolean|json)/initial/description`；Runtime 内存态，刷新重置 |
| `orchestrations[]` | **v1.9** 事件编排：`id/name/enabled/trigger/condition?/actions[]`；8 类触发器、19 种动作（含 if/delay/sequence/emit/deviceRpc），动作树可嵌套；**P3-M2** 可选 `layout?`（LogicFlow 画布节点坐标，仅编辑器布局，Runtime 忽略） |
| `orchestrationConfig` | **v1.9** 编排安全：`deviceRpc.enabled`（默认 false）+ `allow[]`（`{devicePattern,methodPattern}` 通配白名单） |

示例：电机转速驱动旋转 + 温度批量色带（所有 `Motor-*` 通用）；孪生体属性寻址（v1.4）：

```jsonc
"bindings": {
  "rules": [
    { "id": "motor01-rpm-spin", "source": { "entity": "Motor-01", "key": "rpm" },
      "target": { "node": "motor01.shaft" }, "type": "spin", "params": { "factor": 0.02, "axis": "y" } },
    { "id": "pump01-rpm-spin-twin", "source": { "entity": "twin://pump-01", "key": "rpm" },
      "target": { "node": "pump01.flywheel" }, "type": "spin", "params": { "factor": 0.03, "axis": "y" } },
    { "id": "pump01-temp-heat-twin", "source": { "twin": "pump-01", "attr": "temperature" },
      "target": { "node": "pump01.body" }, "type": "heat", "params": { "min": 30, "max": 90 } }
  ],
  "batchRules": [
    { "id": "motors-temperature-heat", "match": { "entityPattern": "Motor-*", "key": "temperature" },
      "target": { "nodeTemplate": "{root}.body" }, "type": "heat", "params": { "min": 30, "max": 95 } }
  ]
}
```

> 旧版 `public/config/mapping.json` 与 `src/factory.js`、`src/bindings.js` 已删除，映射全部由 scene.json 承载。

2D 组件示例（v1.1，折线图绑定 Tank-01.level）：

```jsonc
"ui": {
  "canvas": { "width": 1920, "height": 1080, "mode": "overlay", "background": "#05080f", "backgroundAlpha": 0, "fit": "contain" },
  "components": [
    { "id": "echarts-line-1", "type": "echarts.line", "x": 596, "y": 211, "w": 520, "h": 260,
      "rotation": 0, "zIndex": 1, "locked": false, "visible": true,
      "style": { "background": "rgba(10,20,34,.82)", "borderColor": "#1e3a52", "borderWidth": 1, "borderRadius": 10, "padding": 10 },
      "config": { "title": "转速趋势", "smooth": true, "area": true, "showLegend": true, "maxPoints": 60 },
      "bindings": [{ "entity": "Tank-01", "key": "level", "label": "", "unit": "%", "precision": 0, "color": "#7ee787" }] }
  ]
}
```

2D↔3D 联动示例（v1.5，图表点击 + 跟随选中）：

```jsonc
"components": [
  { "id": "link-bar", "type": "echarts.bar", "x": 120, "y": 620, "w": 420, "h": 260,
    "bindings": [
      { "entity": "Motor-01", "key": "rpm", "label": "电机", "color": "#58a6ff" },
      { "entity": "Pump-01",  "key": "rpm", "label": "泵",   "color": "#7ee787" },
      { "entity": "Tank-01",  "key": "level", "label": "储罐", "color": "#ffa657" }
    ],
    "events": [
      { "id": "bar-click-link", "trigger": { "type": "click" }, "actions": [
        { "type": "selectNode", "node": "$binding" },
        { "type": "highlightNode", "node": "$binding", "color": "#ffd33d", "ttlMs": 2500 },
        { "type": "flyTo", "node": "$binding", "durationMs": 900, "radiusFactor": 1.8 },
        { "type": "toast", "message": "已定位 {entity}", "level": "info" }
      ] }
    ] },
  { "id": "follow-detail", "type": "metric", "x": 1500, "y": 120, "w": 300, "h": 140,
    "bindings": [{ "entity": "$selection", "key": "temperature", "unit": "°C", "precision": 1 }] }
]
```

材质/自定义粒子/后处理示例（v1.6，取自 `matfx-demo.scene.json`，NodeMaterial 与粒子数据略）：

```jsonc
"materials": [
  { "id": "mat-brushed-steel", "name": "拉丝钢", "type": "pbr",
    "params": { "baseColor": "#3366aa", "metallic": 0.8, "roughness": 0.4 },
    "textures": { "albedo": "/assets/textures/tex-mxivft86-13la68.png" } },
  { "id": "mat-nodematerial", "name": "NME 材质", "type": "node",
    "nodeMaterial": { "blocks": [ /* NME serialize() 输出 */ ] } }
],
"nodes": [
  { "id": "tank01", "kind": "procedural.tank", "materialRef": "mat-brushed-steel" },
  { "id": "motor01", "kind": "procedural.motor", "materialRef": "mat-nodematerial" }
],
"effects": [
  { "id": "fx-custom-1", "type": "custom", "node": "pump01",
    "nodeParticleSystemSet": { "blocks": [ /* NPE serialize() 输出 */ ] } }
],
"postProcessing": {
  "enabled": true,
  "bloom": { "enabled": true, "intensity": 0.7, "threshold": 0.85, "weight": 0.3 },
  "vignette": { "enabled": true, "weight": 0.35, "color": "#000000" },
  "toneMapping": { "enabled": true, "type": "aces", "exposure": 1.0 }
}
```

使用真实模型（glTF，P2-M2 已实现）：`.glb` 放到 `viewer/public/models/`（或经 Studio 模型库上传），节点声明
`kind: "gltf"` + `gltf.url`（可选 `gltf.unitScale`）；`buildScene.js` 的 `gltf` builder 用 `LoadAssetContainerAsync`
加载并缓存容器、`instantiateModelsToScene` 实例化。模型节点同样可声明 `entityRef`，绑定规则直接指向节点 id 或
模型子网格名即可复用现有绑定/事件；加载失败自动降级为占位线框。

多格式模型（M2，v2.0）：`obj/stl/fbx` 与 `gltf` 同构（`{url, unitScale?}`），`pointcloud` 为 `{url, format?, pointSize?, maxPoints?}`，
由 `models.js` 的 `preloadModels` / `instantiateModelNode` 统一加载（网格容器缓存按 URL 复用，点云按 `url+format+maxPoints` 缓存解析结果）。
示例：

```jsonc
{ "id": "valve01", "kind": "obj", "obj": { "url": "/models/m2-valve.obj", "unitScale": 1 }, "transform": { "position": [-12.5, 0, 4] } },
{ "id": "tank01", "kind": "pointcloud", "pointcloud": { "url": "/models/m2-scan.ply", "pointSize": 2.5, "maxPoints": 150000 } },
{ "id": "site01", "kind": "pointcloud", "pointcloud": { "url": "/models/m2-scan.las", "format": "las", "pointSize": 2.5, "maxPoints": 5000 } }
```

新增绑定类型：在 `viewer/src/runtime/bindings.js` 中扩展 `case`，并同步 schema 的 `ruleType` 枚举。
新增节点类型：在 `buildScene.js` 的 `BUILDERS` 注册表添加 builder，并同步 schema `kind` 枚举。

## P1-M1 验证（2026-12-11）

- `npm run validate:scene`：`factory.scene.json` 通过 schema 校验（id=factory-mvp，12 节点）。
- Runtime 无头 Chrome（`?demo=1`）：`data-scene-ready=1`、sceneId=factory-mvp、12 节点、9 条解析后绑定、
  3 个实体/3 个标签；电机转轴持续旋转、储罐液位随遥测变化；console errors 为空。
  截图：`logs\p1-runtime-demo.png`。
- Inspector（`?demo=1&debug=1`）：`scene.debugLayer.isVisible()===true`，选中/变换/材质面板可用。
  截图：`logs\p1-runtime-debug.png`。
- Widget 壳 + Dashboard 回归（provision 更新 `dt_twin.twin_3d` 后）：3 个 Widget、3D iframe 正常、
  折线图实时刷新、液位卡片实时、`Development mode` 水印不存在、console errors 为空。
  截图：`logs\p1-dashboard.png`、`logs\p1-dashboard-3d.png`。
- 编辑器 v0 面板字段清单：`docs\editor-fields.md`。

## P1-M2 验证（2026-12-11，Studio 编辑器 v0）

无头 Chrome 脚本 `tools/verify/verify-studio.mjs`（Puppeteer + 系统 Chrome，软渲染）全流程 PASS：

- 打开 `http://127.0.0.1:5190/`：sceneId=`factory-mvp`、12 节点、场景树 12 项、3 条直接规则、4 条批量规则、
  2 个事件、校验 OK、Babylon canvas 正常渲染。截图：`logs\p1m2-studio.png`。
- 选中 `motor01`：属性 Tab 打开、gizmo 附着、HighlightLayer 命中（`highlight.hasMesh(...)`=true）。
  截图：`logs\p1m2-studio-selected.png`。
- 绑定 Tab：直接/批量规则表单与参数渲染正常。截图：`logs\p1m2-studio-bindings.png`。
- 修改并保存为 `studio-test.scene.json`：节点位置 X=-9.5、材质基础色 `#3fa7ff`、
  `motor01-rpm-spin` 倍率 0.035；服务端返回 `已保存（public + dist）`。截图：`logs\p1m2-studio-saved.png`。
- 回读 JSON 与 Runtime 加载均一致：`viewer/?demo=1&scene=/scenes/studio-test.scene.json` →
  sceneId=`studio-test`、12 节点、9 条解析绑定、motor X=-9.5、factor=0.035、body 色 `#3FA7FF`、console errors 为空。
  截图：`logs\p1m2-runtime-studio-scene.png`。
- 非法场景 POST（`version:2`）被服务端 Ajv 拒绝：HTTP 400（`/version must be equal to constant`）。
- 测试后已删除 public/dist 下的临时场景，JSON 留档 `logs\p1m2-studio-test.scene.json`。
- Studio `npm run build` 通过（仅 Babylon 大 chunk 警告）；`services.ps1 status` viewer/simulator 正常，
  `autostart.ps1 status` 计划任务仍在（lastResult=0）——Studio 未加入自启。
- 回归：`verify-runtime.mjs` 与 `verify-dashboard.mjs` 均 PASS（factory 场景、仪表盘 3 Widget、
  iframe、折线图/液位卡片实时、无水印），截图 `logs\p1m2-dashboard*.png`。

## P2-M1 验证（2026-12-11，2D 自由画布）

无头 Chrome 脚本 `tools/verify/verify-studio-2d.mjs`（Puppeteer + 系统 Chrome）全流程 PASS：

- Studio（5190）切到 2D：组件库拖入折线图（HTML5 DnD，落点即创建 `echarts-line-1`）、点击添加指标卡、
  属性面板把折线绑定改为 `Tank-01 / level`（多测点行可增删）。截图：`logs\p2m1-studio-2d.png`。
- 交互几何：拖动 80×40 屏幕像素 → 设计坐标位移 170×85（页面缩放 0.4719，moveable `beforeTranslate`
  已折算设计像素）；多选成组 → 点击组内成员整组选中 → 组拖拽两组件同步位移 +127；锁定后拖动位置不变。
  截图：`logs\p2m1-studio-group.png`。
- 保存 `studio-2d-e2e.scene.json`：服务端 Ajv 通过，`public` + `dist` 双写，`version=1.1`，含 2 个 2D 组件
  与 `Tank-01.level` 绑定。截图：`logs\p2m1-studio-save.png`。
- Runtime overlay（`?demo=1&scene=/scenes/studio-2d-e2e.scene.json`）：3D 工厂 + 2D 折线/指标卡同页；
  `uiMode=overlay`、2 组件、ECharts canvas 渲染、实时值 `Tank-01.level≈58.7`、`Motor-01.rpm≈1537`，
  指标卡显示数值。截图：`logs\p2m1-runtime-overlay.png`。
- Runtime 纯 2D 大屏（`screen-2d-demo.scene.json`）：`uiMode=screen`、`body.ui-screen`、8 组件、
  指标/折线/仪表盘/进度条显示实时值。截图：`logs\p2m1-runtime-screen.png`。
- 叠加看板示例（`factory-board.scene.json`）：6 个组件（指标×2、仪表盘、折线、进度条、标题）实时渲染，
  两条序列 rpm 曲线 + 温度仪表；console 0 error。截图：`logs\p2m1-runtime-board.png`。
- 3D 回归：factory 场景 `?demo=1` 转轴持续旋转（1.5s 内 ΔY=4.73 rad）、console 0 error；
  `verify-runtime.mjs` PASS；仪表盘回归 `verify-dashboard.mjs`：3D Widget iframe/Babylon canvas 正常、
  状态「ThingsBoard 实时遥测」、折线图/液位卡片实时、无水印，截图 `logs\verify-dashboard*.png`。
- 修复记录：`viewer/src/main.js` 合并 2D 绑定实体时 Set 构造错误导致 `entityMap` 键变成逗号串、
  演示数据 0 命中（回归时发现，已修复并复测）；Studio 拖拽期间 selecto 误判框选导致选择集被改写的
  手势守卫已加入 `Canvas2DEditor.vue`。
- 构建：`viewer npm run build` 通过（先 Ajv 校验三个场景，再打包 ECharts/ui2d）；
  Studio 仍为手动启动（`npm run studio`），未加入开机自启。

## P2-M2 验证（2026-12-11，glTF + 3D 辅助）

无头 Chrome 脚本 `tools/verify/verify-studio-3d.mjs`（Puppeteer + 系统 Chrome）全流程 PASS：

- 模型库：UI 上传 `robot.glb`（19,976B）成功进入模型列表；伪造 `bad-test.glb`（无 glTF 魔数）POST 被拒
  HTTP 400「不是合法 GLB（缺少 glTF 魔数）」。截图：`logs\p2m2-studio-gltf.png`（模型特写 + 场景树 gltf 节点）。
- 「+ 引用」生成 `robot01` 节点（kind=gltf），容器实例化出 11 个子网格；gizmo/材质/绑定面板正常，
  场景树黄色圆点标识 gltf 节点，`data-gltf-nodes=1`。
- 剖切：启用 X 轴 @2.0m 全局剖切，场景网格被平面截断且位置滑杆实时生效。截图：`logs\p2m2-studio-clip.png`。
- 标注：在 `robot01` 锚点添加「机器人 A 区 · 就绪」，HTML 标记随相机投影跟随。截图：`logs\p2m2-studio-anno.png`。
- 漫游：捕获特写/全景 2 个相机快照，▶ 预览 1.5s 内相机 alpha 由 -1.53 插值至 -1.46（平滑飞行）。
  截图：`logs\p2m2-studio-tour.png`。
- 特效：挂 3 个模板（fire/smoke/rain @robot01，intensity=1），烟/火/雨同屏渲染。截图：`logs\p2m2-studio-fx.png`。
- 兜底：`gltf.url` 改为不存在的 `/models/not-exist.glb` → 404 后节点生成占位线框
  （`metadata.gltfFallback=true`，子网格 `robot01.fallback`），其余场景正常；随后恢复原值。
- 保存 `aux-3d-demo.scene.json`：Ajv v1.2 校验通过，`public` + `dist` 双写，`version=1.2`，含 gltf 节点、剖切、
  标注、2 漫游点、3 特效与相机；Studio 以 `?scene=aux-3d-demo.scene.json` 重载后全部字段回读正常。
  截图：`logs\p2m2-studio-save.png`、`logs\p2m2-studio-reload.png`。
- Runtime（`?demo=1&scene=/scenes/aux-3d-demo.scene.json`）：datasets `gltfNodes=1`、`gltfLoaded=1`、
  `clipping=x@2 (global)`、`annotations=1`、`tourPoints=2`、`effects=3`；三个粒子系统全部 started；
  右下角出现「▶ 漫游 (2)」按钮。截图：`logs\p2m2-runtime-aux.png`。
- 点击漫游按钮：相机按快照平滑拉远（alpha 变化），按钮变「■ 停止漫游」。截图：`logs\p2m2-runtime-tour.png`。
- 回归：`verify-runtime.mjs`（factory 转轴旋转 + Inspector）、`verify-studio.mjs`（保存/回读/非法场景 400）、
  `verify-studio-2d.mjs`（2D 大屏/overlay/3D 回归）、`verify-dashboard.mjs`（TB 仪表盘 3 Widget、实时遥测、
  无水印）全部 PASS；console 0 意外错误（仅白名单内的预期 400/404 资源错误）。
- 构建：`viewer npm run build` 通过（构建前 5 个场景 Ajv 校验全过）；`tools/gen-sample-glb.mjs` 可重新生成
  示例机器人模型；viewer/simulator 服务与 `DigitalTwinMVP-Services` 自启任务未改动。

## P2-M3 验证（2026-12-11，Monaco 脚本 + 沙箱）

无头 Chrome 脚本 `tools/verify/verify-script.mjs`（Puppeteer + 系统 Chrome）27/27 断言全 PASS：

- schema v1.3：`script-demo.scene.json` 通过 Ajv 校验（`version=1.3`、`scripts=1`、`scriptActions=2`）；
  旧场景（factory v1、studio-2d-e2e v1.1、aux-3d-demo v1.2）构建前校验与 Runtime 加载均无回归。
- Studio 编辑链：新建遥测事件 `rpm-over-speed`（Motor-* / rpm / gt / 1500）→「+ 脚本」→「编辑脚本…」打开
  Monaco 弹窗（动态加载就绪，`scriptEditorReady=1`）→ 输入 `ctx.` 触发补全（列表含 highlight/toast/
  setNodeProperty 等，extraLib 类型声明生效）→ 写入「转速>1500 高亮电机 3 秒」→「▶ 手动运行」：
  调试面板回显 `log 转速 Motor-01 1600` 与 `完成 64ms · 动作 2 个：highlight(Motor-01), toast` →
  应用代码。截图：`logs\p2m3-studio-mono.png`、`logs\p2m3-studio-debug.png`。
- scripts 复用表：新建条目重命名为 `tank-level-toast`（Monaco 写入「点击储罐弹液位 toast」）；
  新建点击事件 `tank-click-level`（nodePattern=tank01）→「来源」切换「引用 scripts 表」→ `scriptId` 自动指向。
- 双端脚本校验：客户端 `validateNow()` 对损坏脚本报「语法错误」且 `validation.ok=false`；服务端
  POST 非法脚本 HTTP 400「脚本校验失败」（含 `/scripts/bad` 与引用动作两处明细）。
- 保存 `script-demo.scene.json`（public + dist 双写），事件页签截图：`logs\p2m3-studio-events.png`。
- Runtime（`?demo=1&scene=/scenes/script-demo.scene.json`）：demo 曲线于 t≈3s 越过 1500，遥测上升沿触发脚本
  → `scriptRuns=1`、`scriptErrors=0`、`scriptLastActions=highlight,toast`、`scriptLast.ok=true`（10ms）；
  电机平台高亮 + 底部 toast「Motor-01 转速超限：1511 rpm」。截图：`logs\p2m3-runtime-script.png`。
- 沙箱安全：`typeof fetch/document/window/self/importScripts/WebAssembly/XMLHttpRequest/localStorage` 全部
  `undefined`；`while(true){}` 配置 300ms → 实测 354ms 终止（`timedOut=true`）；`function (` 语法错误即时回显。
- 点击储罐：以 `Vector3.Project` 计算 tank01 包围球中心的屏幕坐标并真实鼠标点击 → 液位 toast
  「储罐液位：58.7%」+ 右侧选中面板「3# 储液罐」，`scriptRuns 1→2`。截图：`logs\p2m3-runtime-click.png`。
- 回归：`verify-runtime.mjs`、`verify-studio.mjs`（含非法场景 400）、`verify-studio-2d.mjs`（overlay/screen/3D）、
  `verify-studio-3d.mjs`（glTF/剖切/标注/漫游/特效）、`verify-dashboard.mjs`（TB 3 Widget 实时遥测、无水印）
  全部 PASS；双端 console 0 意外错误。viewer/simulator 服务与自启任务未改动（LastTaskResult=0，端口/进程不变）。

## P2.5-M1 验证（2026-12-11，2D↔3D 双向联动）

无头 Chrome 脚本 `tools/verify/verify-linkage.mjs`（Puppeteer + 系统 Chrome）**23/23 断言全 PASS**：

- **Studio 编辑链**：加载 `linkage-demo.scene.json` → v1.5 校验通过、4 个组件、`link-bar` 2 个事件；
  详情卡绑定 `entity=$selection`，属性面板「跟随选中」勾选态回显；关闭开关回退 `Motor-01`、再打开恢复
  `$selection`，校验保持通过。截图：`logs\p25-studio-linkage.png`。
- **组件事件 UI**：事件卡片渲染 click/hover 两种触发与 `$binding` 目标；新增点击事件 → 添加脚本动作 →
  打开共享 Monaco 弹窗，`__DT_SCRIPT_EDITOR__.context()` 返回 `kind=component-event`、`componentId=link-bar`。
- **保存**：临时场景 `linkage-edit-verify.scene.json` 写 public + dist，回读 `version=1.5`、`link-bar` 3 个事件
  （含 script 动作）、`follow-detail` 绑定 `$selection`；测试后已删除临时文件，Studio 无 console 错误。
- **3D → 2D**：真实指针点击（投影 `motor01.body` 包围球中心）→ 选中总线 `node=motor01 / entity=Motor-01 /
  source=3d`，`dt-selection` CustomEvent ≥1 次，跟随文本卡即时显示 `Motor-01`。
- **2D → 3D**：图表 hover 触发组件 hover 事件 toast；点击第 2 条柱（Pump-01，ECharts 布局中心）→
  `bindingIndex=1`、`$binding` 解析为 `Pump-01`、选中 `pump01`、高亮 + 相机 `flyTo` 完成（`flying=0`、
  `flyTargetFinal=pump01`）、toast 插值「循环泵 / Pump-01」、跟随详情卡切到 `Pump-01`。
  截图：`logs\p25-runtime-linkage-initial.png`、`logs\p25-runtime-linkage-chart.png`。
- **脚本联动**：点击 `sel-toggle` 卡片 → 脚本 `ctx.getSelection()` 读取当前 `Pump-01` → `ctx.setSelection('Tank-01')`
  → 选中切到 Tank-01（`source=event`）、toast「脚本切换选中」、跟随卡同步；`scriptRuns` 递增且
  `scriptErrors=0`；广播序列同时含 `source=3d` 与 `source=event`。截图：`logs\p25-runtime-linkage-script.png`。
- **回归**：`verify-runtime`、`verify-studio`、`verify-studio-2d`、`verify-studio-3d`、`verify-script`（27/27）、
  `verify-twin`（46/46）、`verify-dashboard` 全部 PASS；2D/3D/脚本/孪生能力无回归。viewer/simulator 服务与
  `DigitalTwinMVP-Services` 自启任务未改动（端口 5180/2940/8080 与进程保持）。

## P2.6-M1 验证（2026-12-11，Studio 同屏编辑 + 2D 资源库）

无头 Chrome 脚本 `tools/verify/verify-studio-unified.mjs` **全部断言 PASS**（Studio 5190 + Viewer 5180）：

- **默认同屏**：`viewMode=unified`，12 个 3D 节点 + 6 个 2D 组件；统一树 12+6 条、overlay 6 项；
  overlay 页面 970×546 / 画布 1920×1080、`scale≈0.51`，与 Runtime contain 算法一致。
- **3D 选中与移动**：真实指针点击 `tank01` 投影点 → `selectedId=tank01`、2D 选择为空、属性 Tab=node、
  位移 gizmo 开启、6 个网格高亮；`setTransformAxis` 把 x 从 13 改到 14.2 → scene 草稿与 Babylon 根节点同步。
- **2D 选中与拖拽**：真实点击仪表盘 → `selectedComponentIds=[echarts-gauge-1]`、3D 选中/高亮清空、
  moveable 控制框出现；真实拖拽 (+64,+36)px → 组件 x/y 129/438 → 256/509（期望 254.5/508.6，误差 <2px）。
- **图层穿透**：隐藏 2D 层后 overlay `is-hidden`、2D 选中清空，真实点击原本被仪表盘覆盖的 `motor01` 投影点
  → 选中 3D；恢复 2D。隐藏 3D 层后 `contentVisible=false`、`tank01` 根节点 `isEnabled=false`，2D 仍可选；
  恢复后 3D 根节点重新启用。
- **保存与 Runtime 回读**：保存临时场景 `studio-unified-e2e.scene.json`（public+dist 双写，dirty=false，
  校验通过，version 保持 1.1）；JSON 中 tank x=14.2、gauge (256,509)。5180 加载后 `sceneId=factory-mvp`、
  6 个 `.dt-ui-item`，仪表盘 `style.left/top=256px/509px`、tank 根节点 x=14.2，完全一致；截图
  `logs\p26-runtime-unified.png`。测试后临时场景已删除。
- **资源库**：26 张内置卡片、6 个分类；搜索「泵」仅命中 `icon-pump`；拖入 `preset-line-production` →
  `echarts.line`（双绑定、标题「设备转速趋势」、平滑/面积）；拖入 `icon-pump` → 96×96 `image` +
  `data:image/svg+xml`；上传 `unified-sample.svg`（120×80）→ `GET /api/assets` 1 条、静态 200 且
  `content-type=image/svg+xml`、`nosniff`、CSP 生效、「我的上传」自动切换；搜索 `sample` 命中；拖入画布 →
  `/assets/library/uploads/...`；恶意 `<script>` SVG 返回 400；刷新后上传卡片仍在、布局保持 unified；
  测试后已通过 DELETE 清理（manifest 归零）。截图：`logs\p26-unified-initial.png`、
  `logs\p26-unified-2d-selected.png`、`logs\p26-unified-2d-dragged.png`、`logs\p26-unified-2d-hidden.png`、`logs\p26-unified-assets-drop.png`、
  `logs\p26-unified-upload.png`、`logs\p26-unified-reload.png`。
- **回归**：`npm run validate:scene` 8 个场景全过；`verify-runtime / verify-studio / verify-studio-3d /
  verify-studio-2d / verify-linkage（23/23）/ verify-script（27/27）/ verify-twin（46/46）/
  verify-ai（33/33）/ verify-dashboard / verify:mcp（66/66）` 全部 PASS；无 console/page 错误。

## P3-M1 验证（2026-12-11，孪生体语义层）

无头 Chrome 脚本 `tools/verify/verify-twin.mjs`（Puppeteer + 系统 Chrome）**46/46 断言全 PASS**：

- **Studio 面板**：打开 `twin-demo.scene.json` → 右侧「孪生体」Tab → 数据集 `twinTypes=1 / twinInstances=1`；
  类型列表含 `centrifugal-pump`、编辑器回显名称/业务表达式；实例树按「离心泵」分组并含 `pump-01`，
  设备 Pump-01 / 类型 / 场景节点 pump01 / 常数覆盖 CP-200B 正确回显。
- **TB 拉取**：点击「从 TB 拉取」→ 代理返回 12 台设备（含 Pump-01），datalist 同步填充（30 分钟内存 token）。
- **保存闭环**：实例改名保存 → API 读回持久化 → 还原；类型常数 `model` 改 CP-200X 保存 → 读回 → 还原 CP-200。
- **校验**：业务表达式改为 `rpm >` → 本地报「表达式意外结束」且服务端文件保持原表达式；还原后保存成功。
- **行为编辑**：`shutdown` 行为 params JSON 正常回显；改为非法 JSON → 面板提示「行为 params JSON 无效」并阻断保存，
  服务端 params 保持原值；还原后保存成功。
- **导入导出**：`exportTwin` 返回 `centrifugal-pump.twin-type.json` 且可解析；通过面板文件输入重新导入同类型成功。
- **API 负向**：非法表达式类型 POST 400；不存在类型的实例 POST 400；删除仍被 pump-01 引用的类型 DELETE 409。
- **Runtime**：`?demo=1&scene=/scenes/twin-demo.scene.json` → `twinTypes=1 / twinInstances=1 / twinBindings=2`；
  首帧温度 >52 触发超温上升沿，toast「孪生体 · 温度 55.1°C 超过阈值 52°C」可见，`twinLastEvent` 含
  `{instanceId:pump-01,eventId:overheat,value>52}`；派生值 `efficiencyGrade=B / loadPercent≈66 / healthIndex≈86`，
  常数覆盖 `model=CP-200B`。
- **展示链路**：3 张 2D 指标卡显示 `B / 66.5 / 86`；泵 3D label 行「997 rpm · 55.1 °C · B · 正常」；
  `twin://pump-01` 规则驱动 `pump01.flywheel` 持续旋转；Inspector 选中 Pump-01 展示派生属性。
  截图：`logs\p3m1-runtime-twin.png`。
- **Studio 截图**：`logs\p3m1-studio-twins.png`（类型编辑器）、`logs\p3m1-studio-twin-instances.png`（实例树）。
- **回归**：factory 场景（bundle 已加载但不激活）`twinBindings=0`、`twinEvents=0`、无孪生体 toast，
  泵标签仍为原 3 项；`verify-runtime`、`verify-studio`、`verify-studio-2d`、`verify-studio-3d`、`verify-script`
  全部 PASS；`verify-dashboard` 3 个 Widget 实时遥测正常且无水印。viewer/simulator 服务与自启任务未改动。
- 产物归档：`logs\p3m1-twin-type.json`、`logs\p3m1-twin-instance.json`、`logs\p3m1-twins-bundle.json`。

## P3-AI 验证（2026-12-11，AI 辅助开发）

无头 Chrome 脚本 `tools/verify/verify-ai.mjs`（Puppeteer + 系统 Chrome + 本地随机端口 Mock OpenAI）**33/33 断言全 PASS**，
全程不访问真实外部 API，测试结束恢复原配置与场景草稿：

- **配置与安全**：测试前重置为空 → `GET /api/ai/config` 不含 `apiKey` 字段 → 无配置 `POST /api/ai/scene` 返回 409
  且 mock 调用数为 0 → UI 显示引导不崩溃 → 通过 UI 保存 Mock 配置 → 状态「已配置」、Key 仅显示 `••••••••1234`。
- **场景**：Mock 返回 2 条 patch（冷却塔 + 回水管）→ 服务端 Ajv + 语义校验 0 错误 → diff 预览 2 项 →
  确认后草稿节点 12→14、编辑器校验通过、Babylon 网格实际包含 `coolingtower01.shell` 与 `pipe-cooling01`
  （防止“树已变但 3D 未重建”的假成功）；截图可见冷却塔与连接管道。
- **大屏**：生成 7 个组件（text/metric/echarts.gauge/echarts.line/progress）→ 固定 1920×1080 screen →
  diff 预览 → 应用后自动切 2D，组件数 7 且 `body.dataset.uiComponents=7`。
- **脚本**：从 Monaco 事件动作唤起，带入事件 `select-on-click` / 触发 click / 动作上下文 → 服务端语法通过、
  含 `// AI 生成（mock）` 标记 → 插入 Monaco → 应用回事件动作后编辑器校验仍通过。
- **诊断**：收集 console 错误 1 条 + 事件摘要 → 返回 severity/causes/suggestions/refs，仅建议不修改。
- **安全回归**：7 条 `/api/ai/*` 生成请求均不含 Key；只有配置保存请求可能包含；mock 统计
  `{"scene":1,"screen":1,"script":1,"diagnose":1}`；浏览器无未预期 console/page 错误。
- **截图**：`logs\p3ai-ai-no-config.png`、`p3ai-ai-settings.png`、`p3ai-ai-scene-diff.png`、
  `p3ai-ai-scene-applied.png`、`p3ai-ai-screen-diff.png`、`p3ai-ai-screen-applied.png`、
  `p3ai-ai-script-preview.png`、`p3ai-ai-script-insert.png`、`p3ai-ai-diagnosis.png`。
- **回归**：`verify-runtime`、`verify-studio`、`verify-studio-2d`、`verify-studio-3d`、`verify-script`、
  `verify-twin`、`verify-dashboard` 全部 PASS（详见各里程碑章节）；端口/服务/自启未改动。

## P4-M1 验证（2026-12-11，3D 材质/特效编辑器）

无头 Chrome 脚本 `tools/verify/verify-studio-materials.mjs` **42/42 PASS**（Studio 5190 + Runtime 5180 真实浏览器驱动，
截图 8 张，含画布像素亮度断言防止“对象属性正确但 3D 黑屏”的假成功）：

- **Studio 数据**：读回 v1.6 场景，材质 2 / materialRef 2 / 特效 1（custom NPE 8 块）/ postProcessing 启用，Ajv+语义校验通过。
- **材质低代码**：12 预设 + 材质行/复制/删除/纹理 3 行 UI；PBR 参数（#3366AA / 金属 0.8 / 粗糙 0.4）与纹理选择/上传；
  引用/解除 materialRef 即时应用；材质 JSON 代码模式回显完整对象。
- **高级编辑器**：NME 打开（`NodeEditor` 9.39.0 挂载、应用回写）、Inspector 打开（Scene Explorer/Materials/Textures/
  Rendering Pipelines）、NPE 打开（图 8 节点、serialize blocks=8、应用回写）。三者均为懒加载 chunk。
- **特效与后处理**：内置模板/自定义卡片、NPE 入口、后处理开关与 Bloom/暗角/色调映射滑杆；
  Bloom 开关切换写入 `scene.postProcessing` 并还原；特效 JSON 代码模式合法应用（弹窗自动关闭）、
  悬空挂载节点 `ghost01` 被拒绝（错误保留 `挂载节点不存在`）；后处理 JSON 代码模式；非法 JSON 被拒绝且弹窗保留错误。
- **Runtime**：PBR 材质参数/纹理与场景一致（`#3366AA/0.8/0.4/tex-*.png`）；motor01 为 `NodeMaterial`（8 blocks）；
  custom 粒子 `isStarted=true`；`DefaultRenderingPipeline` bloom/vignette/ACES(toneMappingType=1) 生效；
  `scene.isReady()===true` 且画布非黑屏（中心区域 brightFrac 0.126）；`performance` 资源清单无任何编辑器 chunk。
- **构建/回归**：`studio npm run build`、`viewer npm run build` 通过；`npm run validate:scene` 9/9 场景通过；
  `verify-linkage / verify-runtime / verify-script / verify-studio / verify-studio-3d / verify-studio-2d /
  verify-studio-unified / verify-ai` 8 个既有脚本 PASS。
  `verify-dashboard`、`verify-twin` 本次因 **ThingsBoard 8080 HTTP 无响应**卡住（容器 Up、MQTT/规则引擎日志正常、
  内存 1.2G/3.8G；两个脚本分别卡在登录页 goto 与 TB 设备拉取步骤，均在 TB REST 调用处超时）。
  本里程碑未改动 ThingsBoard 容器/数据卷，按约束不做重启；恢复 TB 后可重跑这两项。
- **截图**：`logs\p4m1-studio-materials.png`、`p4m1-nme.png`、`p4m1-inspector.png`、`p4m1-material-json.png`、
  `p4m1-studio-effects.png`、`p4m1-npe.png`、`p4m1-postfx-json.png`、`p4m1-runtime.png`。

## P4-M2 验证（2026-12-11，动画时间线）

无头 Chrome 脚本 `tools/verify/verify-animation.mjs` **46/46 PASS**（Studio 5190 + Runtime 5180，截图 3 张 +
画布像素亮度断言），示例场景 `animation-demo.scene.json` + `pulse.gltf`：

- **Studio 数据**：读回 v1.7 场景，动画 5 / 轨道 7 / 关键帧 15，Ajv + 语义校验通过，
  `body.dataset.animations|animationTracks|animationKeyframes` 同步。
- **面板低代码**：新增动画（6 个，自动选中）→ 添加 position 轨道（默认目标 motor01、2 关键帧）→ 编辑视口时间线
  同步重建 → 拖动时间轴到 1s 后「捕获当前值」得到第 3 帧（实时插值 `[-6, 1.378, 0]`）→ 删除动画回到 5 个。
- **预览控制**：播放 0.8s 后 motor01 rotation.y=1.27 且状态 `playing`；暂停后旋转冻结、状态 `paused`；
  停止回到 0（基线还原）、状态 `stopped`；拖动到 2s 旋转≈π、状态 `seek`。
- **代码模式**：动画 JSON 合法应用（弹窗关闭）；把轨道 node 改为 `ghost01` 被拒绝（目标节点不存在）；
  修改 `id` 被拒绝（id 不可改）。
- **校验/保存**：`validateNow` ok（0 错误 0 警告）、保存 `/api/scene` 成功。
- **Runtime 触发链路**：load 自动播放 2 个（电机旋转进行中 rotY=2.88、信标 glTF 组 `pulse01.Pulse` started 且
  frame∈(0,60]）；click 触发 cargo 弹跳（0.5s y=2.6 → 1s 结束回位 0.8，finishes≥1）；select 触发材质闪烁
  （alpha 0.94 → 结束回 1、颜色 `#39D2FF` 还原）；事件动作 `playAnimation` 相机环绕（1.6s alpha -0.39，
  animationLast type=action）→ stop 还原 -1.532；脚本沙箱 `ctx.playAnimation` 经 Worker 异步触发同一相机动画；
  累计 triggerRuns=5 / runs=8 / finishes=4；`timeline.lastError` 全程为空。
- **Runtime 约束**：`performance` 资源清单无编辑器/Monaco chunk；画布非黑屏（brightFrac 0.49）；
  `studio npm run build`、`viewer npm run build`、`viewer npm run validate:scene`（10/10 场景）通过。
- **补充回归**：Docker Desktop 重启（不动数据卷/镜像）后 `verify-dashboard` PASS、
  `verify-twin` **46/46 PASS**，P4-M1 遗留的两项回归补完；动画改动后全量既有 verify 脚本与构建均通过。
- **截图**：`logs\p4m2-studio-animation.png`、`p4m2-studio-json.png`、`p4m2-runtime.png`。

## 视觉轨 ① 动画 v2 验证（2026-12-15，spline / 新缓动 / 混合叠加 / markers）

无头 Chrome 脚本 `tools/verify/verify-animation.mjs` **91/91 PASS**（v1 原 46 项全部保留 + v2 新增 45 项；日志 `logs\verify-animation.out.log`）：

- **Studio v2（`?scene=animation-v2-demo.scene.json`）**：`version=2`、校验通过 0 错误；动画 7 / 轨道 6 / 关键帧 15 / 标记 3 与 `dataset.animations|animationTracks|animationKeyframes|animationMarkerCount` 一致。
- **面板控件**：`anim-v2-additive-bob` 回显 `blend=additive`（选项 replace/additive）、`layer=5`；改为 replace 后 `state.scene` 同步且校验仍通过，再改回 additive；`anim-v2-spline` 三帧 `kf-interp` 回显 `linear/spline/spline`；`kf-easing` 选项含 `sineInOut/backOut/bounceOut/elasticOut`。
- **标记 CRUD**：`anim-v2-showcase` 回显 3 条 `m-toast/m-play/m-script`（摘要含 `playAnimation:anim-v2-additive-bob`、`script`）；点「+ 添加标记」→ 4 条（`marker-1 @1s`，默认 `toast`，`dataset.animationMarkerCount=4`，按 t 排序落在 1 与 1.5 之间）；点该行删除 → 回到 3 条且顺序恢复 `m-toast/m-play/m-script`、dataset 回到 3。
- **代码模式拒绝**（Monaco JSON + `ed.apply()`，弹窗保持打开）：marker 动作 `animation='ghost-anim'` → 语义错误「playAnimation 引用的动画不存在」；`markers[0].t=0` → schema `must be > 0` + 语义「标记时间必须大于 0」且场景状态未变；`blend='screen'` → schema `/blend must be equal to one of the allowed values`。
- **预览标记（仅提示）**：播放 showcase → `dataset.animationPreviewMarker` 依次为 `m-toast` → `m-play`（actions=1）→ `m-script`，`animationPreviewMarkerRuns` +3，面板显示「预览标记触发：m-script @ 2.00s（仅提示；动作由 Runtime 执行）」。
- **预览一致性**：`anim-v2-spline` 拖动到 0.5s → Studio 视口 motor01 `rotation.y=0.8836`（线性应为 0.7854），停止还原 0；`anim-v2-additive-bob` 拖动到 1s → crateB `y=1.8`，停止还原 0.8。
- **Runtime v2（`?demo=1&scene=/scenes/animation-v2-demo.scene.json`）**：`sceneJson.version=2`、`timeline.list().length=7`、bob `blend=additive/layer=5`、showcase `markers=3/tracks=0`；load 触发 `anim-v2-b-base` 循环（crateB y≈0.8、x=2.5）。
- **混合（确定性同步断言）**：layer0 + layer1（weight 0.5）seek 2s → crateA `x=2.5, y=0.8`；停止上层 → `x=2.0`；全停 → `x=-2, y=0.8`。
- **叠加**：b-base@1s（z=3）+ bob@1s（weight 1）→ `y=1.8, z=3`（blend=additive, layer=5）；weight 0.5 @0.5s → `y=1.05, z=3`；停止 bob → 底层保持 `y=0.8, z=3`。
- **bounceOut**：0.5s → `scaling.y=1.3828`，末帧 1.5，停止还原 1。
- **spline**：0.5s / 1.5s → `rotation.y=0.8836` / 0.8836，停止还原 0；与 Studio 预览值差 <0.01。
- **markers（真实时间播放 showcase）**：t=1 → `dataset.toast` 含「动画标记：t=1」；t=1.5 → additive-bob 启动且 `playing=true / weight=0.5 / speed=2 / active=true`；t=2 → 沙箱脚本 toast 含「脚本动作：标记触发」；crateB 升离基线 `y>0.95`；结束时 `markersFired` 含 `m-toast / m-play / m-script`、`animationMarkerRuns` +3、showcase `finished=true`、bob 状态 `weight 0.5 / speed 2 / blend additive / layer 5`。
- **还原与约束**：停止 bob 后 crateB 回到 `y=0.8, x=2.5`；`timeline.lastError` 全程空；Runtime 首屏无编辑器/Monaco chunk；Runtime 截图非黑屏（`p4m2-runtime-v2.png`，brightFrac 0.45）。
- **截图**：`logs\p4m2-studio-animation-v2.png`、`logs\p4m2-runtime-v2.png`。
- **全量回归**：`bash tools/regression/run-regression.sh`（23 套验证 + 2 个构建，共 25 项）。2026-12-15 第 10 轮：**25/25 PASS**（`logs\regression\summary.txt`，归档 `logs\regression-summary.round10-pass.txt`；其中 `verify-animation` 91/91、`verify-governance` 68/68、`verify-analysis` 80/80、`verify-simulation` 183/183）。第 9 轮 24/25：`verify-governance` 67/68，仅「删除版本快照：DELETE 200，列表回到 2 条」失败（`n=3`；失败轮日志 `logs\regression\round9-verify-governance-fail.log`、摘要归档 `logs\regression-summary.round9-fail-gov.txt`）。证据：该轮 `v-mxoek3vx` / `v-mxoek3w5` / `v-mxoek3wj`（restore 快照）在 22ms 内连续写入 `data/governance/versions/index.json`，DELETE 后 restore 快照仍留在列表与最终 UI（`sceneVer=v-mxoek3wj-a39327`），说明该次 DELETE 未生效；单独复跑 `verify-governance` 连续 3 次均 **68/68 PASS**（`logs/verify-governance.standalone.log` / `standalone-1.log` / `standalone-2.log`），第 10 轮全量亦通过，判定为快速连续写 index 时的偶发文件操作失败（Windows 文件瞬时占用），非用例断言问题。测试脚本仅补充该断言的失败 detail（`status / n / ids / err`），断言本身未改、未弱化。回归后 `data/governance/versions` 保持 4 条种子快照（1 rules + 3 registry），无临时场景/快照残留。

## 视觉轨 ② 粒子增强验证（2026-12-16，预设 / 参数覆盖 / 事件与遥测驱动 / 质量档位）

无头 Chrome 脚本 `tools/verify/verify-effects.mjs` **81/81 PASS**（Studio 5190 + 服务端校验 + Runtime 5180 高/低档位；
日志 `logs\verify-effects-run4.log`、摘要 `logs\verify-effects-summary.txt`）：

- **Studio 基线与预览**：`?scene=effects-demo.scene.json` → `version=2`、5 特效 / 5 事件 / 3 编排、校验 0 错误；
  `dataset.effects=4`（`fx-pulse` `enabled:false` 为 **pending 延迟构建**，`isSet/started=false`、不占渲染）、`fxStates` 5 条、`fxQuality=high`；
  `fx-flow` 预览落地 `emitRate=60 / capacity=600 / additive`。
- **面板控件与回显**：3 个新预设一键添加按钮齐全；颜色/alpha/寿命/尺寸/发射率/上限/混合/方向锥 xyz/半角/重力/重置/代码模式控件齐全；
  回显场景值（寿命 0.6、发射率 60、方向 x=1）。
- **一键添加 + 参数回写**：添加 `alarmPulse` → 6 个特效、预览即时构建（18/s、1200 上限、原色 ring 贴图、`#ff6a4d`）；
  改寿命 1.5~2.5 / 尺寸 0.4~0.9 → `state.scene` 与预览同步；改发射率 40 / 上限 200 / 混合 standard → 预览同步；
  改颜色 `#3366ff→#ff9900` + `alphaStart 0.35` → **切换中性贴图**且 `ps.color1.a=0.35`；
  改方向主轴 `[0,0,1]` → `direction1/2=[0,∓0.332,0.456]`，半角 20°→40° 锥角变宽（y −0.332→−0.765）、重力 `[0,2,0]` 落地。
- **校验与重置**：非法寿命（5 > 2.5）被拒并给出 `/effects/<id>/lifetime` 路径，修正后恢复通过；「重置参数」清空全部覆盖字段且预览回到预设默认（18/s、1200、`#ff6a4d`）。
- **代码模式（Monaco JSON）**：全参数正例应用成功（弹窗自动关闭 + 预览同步 33/s、150、`#ff00aa`）；7 个负例被拒且弹窗保持打开——
  lifetime 反向 / size 反向 / direction 零向量 / blendMode 非法枚举 / 未知字段（`must NOT have additional properties`）/ 挂载节点不存在 / **id 不可修改**。
- **质量档位（预览）**：low → `dataset.fxQuality=low`、flow 300/30、plume 400/18、新增特效 75/16.5（×0.5）；**不写入 scene.json**；回 high 恢复 600/60、150/33。
- **事件 / 编排动作 UI**：事件页回显 `fx-pulse / on / burst 12`（7 个特效可选）；编排页回显 2 个映射动作（`intensity`+`emitRate`、`valueExpr=telemetry['Pump-01'].rpm`）；
  两处「+ 粒子特效」空引用均被校验拒绝（`effect 动作缺少 effect（粒子特效 id）`），选择特效后恢复通过。
- **服务端校验**：正例 valid（0 错误 0 警告）；6 个负例被拒——事件 effect 悬空引用、lifetime 反向、direction 零向量、**特效 id 重复**、
  编排 effect 缺 `effect`（schema `must have required property 'effect'`）、挂载节点不存在；非法场景 `POST /api/scene` → **400 且未写盘**。
- **Runtime 高档位**：`dataset.effects=4 / effectTypes=flow,smokePlume,spark,steam / fxQuality=high`；
  `fx-flow` 60/s·600·additive·中性贴图·`#8feaff`、寿命 0.6~1.1、尺寸 0.08~0.16、方向锥沿 +x（`d1/d2 x≈1.016`，半角 18°）；
  `fx-plume` 36/s·800·standard、`fx-mist` 24/s·500（`intensity 0.9` 但**显式 emitRate 优先**）；`fx-burst` 发射率 0、`fx-pulse` pending；
  粒子真实存活（flow 49 / plume 62 / mist 37 / burst 0），画布非黑屏（brightFrac 0.18）。
- **引擎 API**：`setEnabled` 激活延迟构建特效（5 生效、16/s、240）；`burst(25)` → 全局与单特效计数 +1/+25、粒子真实生成、
  `manualEmitCount` 2 tick 后复位 −1；发射率 0 的特效 burst 后自然衰减到 0（不持续发射），连续发射器 burst 后恢复 16/s；
  `setParam` 改色（`color1/color2`）与强度 2（显式 emitRate 仍保持 60）；`runAction` 映射 rpm 1025→强度 1.6、rpm 950→发射率 100、
  温度三档→`#3aa0ff / #ffd24a / #ff3b1f`；未知 id 返回 `false` 不抛异常。
- **遥测驱动**：Motor-01 `alarm` 上升沿 → 事件激活 `fx-pulse` + burst 12 + 改色 `#ff3b1f`（5 生效）；恢复 falsy → 关闭（4 生效）；
  编排 `Pump-01.rpm=1050` → 强度 1.733 / 发射率 153.33（与按快照重算的期望值一致）；`Motor-01.temperature=85` → 烟柱 `#ff3b1f`；
  custom 事件 `fx-burst` → burst 40；点击主电机 → 沙箱脚本 `ctx.effect` 三连（burst 60 / 气流强度 1.9 / 蒸汽变色 `#ffd24a`）+ toast 可见，画布仍正常渲染。
- **Runtime 低档位**：`?fxQuality=low` → flow 300/30、plume 400/18、burst 150/0、pulse 12/250（×0.5），粒子仍正常发射（flow 28 / plume 26）；
  运行时 `setQuality('high')` 即时恢复 600/60；画布非黑屏（brightFrac 0.16）。
- **稳定性**：全程无 `Runtime.exceptionThrown` / `console.error`（favicon 404 除外）。
- **截图**：`logs\p4m2-fx-studio-panel.png`、`logs\p4m2-fx-studio-quality-low.png`、`logs\p4m2-fx-studio-orch.png`、
  `logs\p4m2-fx-runtime.png`、`logs\p4m2-fx-runtime-driven.png`、`logs\p4m2-fx-runtime-low.png`。
- **本轮修复的 2 个真实产品 bug**（E2E 首轮暴露，非测试侧问题）：
  ① `studio/src/components/EffectsPanel.vue` 的 `FX_DEFAULT_PARAMS` 用 `life:` 键而读写函数查 `lifetime` → 无 lifetime 覆盖的内置特效（如新添加的 alarmPulse）
  渲染即抛 `Cannot read properties of undefined (reading '0')`，整个特效页崩溃；统一改为 `lifetime:`（8 处）。
  ② `studio/src/App.vue` 与 `EffectsEngine._publish()` **双写 `body.dataset.effects`**（场景总数 vs 当前生效数）互相覆盖 →
  场景总数改用 `dataset.fxCount`，`dataset.effects` 由引擎统一发布（Studio 预览与 Runtime 同语义）。
- **测试侧迭代**（断言未弱化）：CDP `returnByValue` 无法序列化 Vue reactive Proxy → 页面内先 `JSON.parse(JSON.stringify(...))` 归一化；
  页签点击限定 `.right-panel nav.tabs`（底部 Console 过滤器也有「事件」按钮，曾误点）；Studio 校验有 **250ms 防抖** → 改值后等 500ms 再读 `validation.ok`；
  编排缺 `effect` 由 schema 层拒绝（文案 `must have required property 'effect'`）属正确产品行为，负例正则兼容两种文案；
  显式 `emitRate` 优先于 `intensity` → 相关期望值按引擎真实优先级修正（mist 24/s、setParam 后仍 60/s）。

- **全量回归**：`bash tools/regression/run-regression.sh`（24 套验证 + 2 个构建，共 **26 项**，新增 `verify-effects`）。
  2026-12-16 第 11 轮：**26/26 PASS**（`logs\regression\summary.txt`，归档 `logs\regression-summary.round11-pass.txt`；
  其中 `verify-effects` 81/81、`verify-animation` 91/91、`verify-governance` 68/68、`verify-analysis` 80/80、`verify-simulation` 183/183、`verify-mcp` 74/74）。
  回归后 `data/governance/versions` 保持 4 条种子快照（1 rules + 3 registry），无临时场景/快照残留。
- **环境事件（第 11 轮首次启动被中止，非产品/用例问题）**：2026-12-15 18:00 首次启动第 11 轮时 `verify-mcp` 69/74，
  失败项全部指向 TB 不可达（`runtime.status` 的 `tb.ok=false / status=0 / latencyMs=3007`）。取证：宿主与**容器内** `curl 8080` 均无响应
  （TCP 可连接、端口仍 LISTENING），而 MQTT/SQL 写入队列仍在正常 flush；`jstack 1` 附加挂死（>120s 无输出），
  `docker restart` 卡在停止阶段 8 分钟且 `docker inspect` 被容器锁阻塞，同一 Docker 内其它容器 `exec` 正常 →
  判定 TB 容器进程僵死（与 12-11 那次 Docker Desktop 虚拟机内核级卡死同类，容器级操作无法解开）。
  处置：中止该轮回归（摘要归档 `logs\regression-summary.round11-abort-tb-hang.txt`、失败日志 `logs\regression\round11-verify-mcp-fail-tb-hang.log`），
  经用户确认**重启 Docker Desktop**（数据卷未动，postgres / thingsboard / dt-tb-gateway 随 `unless-stopped` 自动拉起），
  TB `/` 与 `/login` 恢复 200；用回归脚本的 `.versions-backup` 恢复被中止轮次留下的 6 个临时治理快照至 4 条种子基线，随后重跑第 11 轮全量 26/26 PASS。

## 视觉轨 ③ 光照 / 阴影 / 渲染质量验证（2026-12-16，IBL / 阴影 / 三灯 / 辉光 / 后处理 / 质量档位）

无头 Chrome 脚本 `tools/verify/verify-render.mjs` **76/76 PASS**（Studio 5190 + 服务端校验 + Runtime 5180 高/低档位 + 旧场景兼容；
摘要 `logs/verify-render-summary.txt`）：

- **Studio 基线与环境页回显**：`?scene=render-demo.scene.json` → `id=render-demo`、`version=2`、6 节点 / 4 材质、校验 0 错误；
  `dataset` 的 IBL（`studio / 128 / 1.1 / 35° / 0.2`）、阴影（`pcf / high / 2048 / darkness 0.32`）、三灯（hemi/dir/point 强度与高光色）、辉光、postFx 与场景一致；
  环境/相机页 **27 个渲染类 testid** 全部存在且值回显正确（含 `render-quality=high`）。
- **IBL 编辑**：preset→`night`、intensity→1.5、rotationY→90、blur→0.5、size→256 → 场景同步；预览环境贴图 `ibl.night`·256、`lodGenerationScale≈1.2`（0.4+0.5×1.6）、`scene.environmentIntensity=1.5`。
- **阴影编辑**：filter→`pcss`、quality→`medium`、mapSize→1024、darkness→0.5、bias→0.01、normalBias→0.08、frustumEdgeFalloff→0.15、transparencyShadow 开 →
  生成器 `useContactHardeningShadow=true`、`filteringQuality=1(QUALITY_MEDIUM)`；pcss+4096 触发警告文案；
  切 `blurredExponential` 后 `blurScale` / `blurBoxOffset` 解锁可编辑并生效（`useBlurExponentialShadowMap=true`）；恢复基线 pcf/high/2048。
- **三灯与语义错误**：禁用平行光而阴影开启 → 语义错误「阴影依赖平行光…」、面板 `.hint.warn`、预览 shadow 移除（`editor.shadow===null`）、`dataset.validation=error`；
  恢复后正常。hemi/dir 高光改 `#ff0000`/`#00ff00`、point `range=60` → 灯光 hex 为 `#FF0000`/`#00FF00` 且 range 生效；hemi/point 关闭→恢复基线。
- **辉光与后处理面板**：`glow-kernel=128`、`glow-samples=4` → 预览 GlowLayer 核 128 / 采样 4；特效页后处理回显；
  改 `samples=2 / fxaa 关 / sharpen.edgeAmount=0.6 / contrast=1.3` → 场景、管线与 `renderState` 同步；
  关闭 `pp-enabled` → 警告「后处理未启用…」+ 管线释放（`postFx.off`）；重新开启 → 恢复。
- **代码模式（Monaco JSON）**：正例（关闭 `imageProcessing`）应用成功并出现警告「图像处理已关闭…」、管线 `imageProcessingEnabled=false`；恢复后警告清 0；
  3 个负例（`samples=3`、`sharpen.edgeAmount=2`、未知字段 `unknownField`）均被拒、弹窗保持打开、场景值不变。
- **Studio 质量档位**：`shadows-filter=pcss` 下切 `render-quality=low` → 生成器 `pcf / quality 2 / mapSize 1024`（2048 减半）、IBL 贴图 `ibl.night` 宽 64（`baseSize 128`）、
  辉光 `samples=1`、MSAA `samples=1`（FXAA 关闭状态保留）；**场景 JSON 递归扫描无 `renderQuality` 键**（不写场景）；辉光层数仍为 1；
  切回 `high` → PCSS / 2048 / IBL 256 / 辉光 4 / MSAA 2 完整恢复。
- **IBL 强度 0 警告**：intensity→0 出现警告「IBL 强度为 0…」、`environmentIntensity=0`；恢复 1.5 后警告消失。
- **服务端校验**：`POST /api/scene/validate` 正例 valid（0 错误）；8 个负例被拒——阴影依赖平行光（error）、`samples=3`、`filter` 非法枚举、`ibl.preset` 非法枚举、
  `ibl/intensity` 5（`must be <= 3`）、`shadows/mapSize` 100（`must be >= 256`）、`sharpen/edgeAmount` 1.5（`must be <= 1`）、`glow.samples=3`；
  4 个警告文案命中（PCSS+4096、IBL 强度 0、后处理未启用、图像处理已关闭）；`POST /api/scene` 带非法 `samples:3` → **400 / ok:false 且未落盘**。
- **Runtime 高档位**：`dataset` 基线一致；环境贴图 `EquiRectangularCubeTexture` `ibl.studio`·128、`lodGenerationScale≈0.72`、球谐/环境强度 1.1 生效；
  ShadowGenerator 2048·PCF·quality 0·darkness 0.32·bias 0.003·normalBias 0.04·falloff 0.3·renderList 17·接收网格 18·`autoCalcShadowZBounds=true`；
  三灯各唯一实例（specular `#2A3444` / `#FFF6E8` / `#FFFFFF`、accent `range 45`）；辉光层唯一且 `blurKernelSize=96`；
  管线 MSAA 4·FXAA·sharpenEdge 0.35·contrast 1.15·exposure 1.2·ACES·imageProcessing·bloom·vignette；`aux.render.state()` 与 dataset 一致；整屏非黑屏（brightFrac 0.81）。
- **阴影像素对比（真实渲染）**：固定区域 `x 45%~62% / y 45%~63%` 统计 luma——开启阴影 `darkFrac 0.0618 / mean 26.84`，
  运行时关闭阴影 `darkFrac 0.0090 / mean 27.98`（暗像素占比 +0.053、平均亮度下降），证明阴影确实投到地面而非仅元数据。
- **Runtime 档位往返**：高画质 PCSS → `aux.render.setQuality('low')` → 生成器 `pcf / quality 2 / 1024`、IBL 64（`baseSize 128`）、辉光采样 1、
  后处理采样 1·FXAA true·锐化/对比度保留、管线 MSAA 1，灯光/辉光层各仍 1、环境强度 1.1 不丢，画面非黑屏；
  回 `high` → PCSS / 2048 / quality 0 / IBL 128 / 辉光 2 / MSAA 4 / FXAA / 锐化 0.35 恢复。
- **`?renderQuality=low` 初始相**：首屏即 low（1024 / IBL 64 / 辉光 1 / MSAA 1·FXAA 保留·bloom 保留 / 非黑屏），`setQuality('high')` 可即时恢复。
- **旧场景兼容**：`factory.scene.json` → `renderQuality=high`、`shadows/ibl/postFx` 均 `off`（无生成器/环境贴图/管线），`setQuality('low')` 与回 `high` 正常、无异常。
- **稳定性**：全程 `Runtime.exceptionThrown` / `console.error`（过滤 favicon）为 0。
- **截图**：`logs\p4m3-render-studio-env.png`、`logs\p4m3-render-studio-low.png`、`logs\p4m3-render-runtime.png`、
  `logs\p4m3-render-runtime-shadow-off.png`、`logs\p4m3-render-runtime-low.png`、`logs\p4m3-render-runtime-restored.png`、
  `logs\p4m3-render-runtime-url-low.png`、`logs\p4m3-render-legacy-factory.png`。
- **本轮修复的真实产品 bug**（E2E 首轮暴露，均为产品侧问题，断言未弱化）：
  ① `viewer/src/runtime/postFx.js`：`apply()` 先读 `pipeline.imageProcessing` 再设 `imageProcessingEnabled=true`，关闭图像处理后再开启（代码模式恢复）抛
  `Cannot set properties of null (setting 'toneMappingEnabled')`；`state()` 亦未判空（imageProcessing 关闭后读 `.vignetteEnabled` 抛错会中断 `publishRenderState`）。→ 调整赋值顺序 + 判空。
  ② `studio/src/editor/editorScene.js`：`rebuildEnvironment` 未把最新 `env` 回写 `this.json.environment`，切换渲染质量档位时用旧基线环境重建，
  覆盖面板改过的 IBL/阴影/灯光/辉光（回 `high` 后环境配置丢失）。→ 函数开头同步 `this.json.environment = env`。
  ③ `studio/src/editor/editorScene.js`：`applyAux` 应用后处理后未触发 `onRenderChange`，后处理面板/代码模式改动不刷新 `dataset.renderState/postFx`。→ 末尾补 `onRenderChange()`。
  ④ `viewer/src/main.js`：`aux.render.setQuality` 重建辉光时给标签面片 `addExcludedMesh(entry.plane)` 取错层级（应为 `entry.label?.plane`），
  旧场景（`factory` 带 `ui.overlays` label）切档抛 `Cannot read properties of undefined (reading 'uniqueId')`。→ 修正取值并判空。
  （同轮还修复了 `buildScene.js registerShadowCasters` 重建未清空旧 renderList、`postFx.js` 启用判定收紧为 `enabled===true`、`store.js applyScene` 加载后未立即 `publishRenderState()`。）
- **测试侧迭代**：CDP `returnByValue` 不能序列化 Vue reactive Proxy → 页面内 `JSON.parse(JSON.stringify(...))` 归一化（含 `state.validation.warnings`）；
  Babylon `Color3.toHexString()` 返回带 `#` 大写（`#FF0000` / `#2A3444`），断言按真实格式；Ajv 错误文案为 `must be <= 3` / `must be >= 256` / `must be <= 1`，
  负例正则按 `${e.path} ${e.message}` 匹配；`render-demo` 的 `description` 文本含 `?renderQuality=low` 导致字符串包含误判 → 改为 JSON 递归**键扫描**判断不写场景。
- **全量回归**：`bash tools/regression/run-regression.sh`（25 套验证 + 2 个构建，共 **27 项**，新增 `verify-render`）。
  2026-12-16 第 12 轮：**27/27 PASS**（`logs\regression\summary.txt`，归档 `logs\regression-summary.round12-pass.txt`；
  其中 `verify-render` 76/76、`verify-animation` 91/91、`verify-effects` 81/81、`verify-governance` 68/68、`verify-analysis` 80/80、
  `verify-simulation` 183/183、`verify-mcp` 74/74、`verify-gateway` 34/34，外加 `viewer-build` / `studio-build`）。
  回归后 `data/governance/versions` 无临时场景/快照残留（4 条种子快照 1 rules + 3 registry + 用户自建场景 `jijing-plant` 的 2 条版本记录）。
- **环境事件（第 12 轮期间，与 ③ 功能无关）**：本轮开始前 Docker 守护进程未运行（会话重启后未拉起），ThingsBoard 8080 不可达，
  导致 `verify-mcp` / `verify-twin` / `verify-gateway` / `verify-governance` / `verify-analysis` / `verify-simulation` 首跑失败
  （`ECONNREFUSED ::1:8080`），`verify-render` 本身 76/76 通过。取证与处置：① 启动 Docker Desktop（数据卷未动），
  TB 8080 恢复 200；② 清掉重复的 MQTT 模拟器实例（两个实例共用 clientId `sim-*` 会互踢，导致 Motor-01/Pump-01 间歇断连）
  并常驻 `simulator/plc/modbus-sim.mjs` + `opcua-sim.mjs`；③ 网关容器内 OPC UA 连接器在 Docker 虚拟机重启后进入降级态
  （约 4s 才推一批，规则 `expectedIntervalMs=1000` 判定 missingRate 0.77）→ 重建 `dt-tb-gateway` 容器后恢复 1s 采样
  （observed 60/61、missingRate 0.016）；④ 另有一处偶发项：`verify-governance` 的「注册表删除」在回归内单次返回缺 `tb` 字段，
  单独连跑 3 次均 68/68 PASS，判定为 TB 资产删除的瞬时失败（同第 11 轮出现过一次），断言与用例未改。

## 从 ThingsBoard 4.4.2 迁移说明（本机已执行）

本项目最初部署 4.4.2 非生产模式（NON_PRODUCTION_USE，带 Development mode 水印、累计运行 30 天锁定），
因不满足长期运行要求，已迁移到 3.9.1：

- 旧配置留档：`docker-compose.4.4.2.reference.yml`、`.env.4.4.2.reference`。
- 旧数据卷 `tb-postgres-data` 仍保留（未删除），确认不再需要后可执行
  `docker volume rm tb-postgres-data`（不可恢复，谨慎）。
- 3.9.1 无 license 体系、无 30 天限制、无水印（已在仪表盘页面实测 `Development mode` 不存在）。
- 3.9.1 tb-node 镜像内**没有 `/config` 目录**，但启动脚本硬编码 `-Dlogging.config=/config/logback.xml`
  并 `source /config/thingsboard.conf`，因此必须挂载 `./tb-node/conf:/config:ro`（本仓库已提供两个文件）。
  这是从 4.4.2（镜像自带 /config）迁移时最容易踩的坑。
- 首次安装需显式传 `-Dinstall.data_dir=/usr/share/thingsboard/data`（见“快速开始”的说明与 Git Bash 路径转换坑）。
- Dashboard / Widget / 设备数据已在 3.9.1 新库重新 provision，旧 4.4 数据未迁移（仅演示数据，无迁移价值）。

## 已完成的端到端验证（2026-12-11，3.9.1）

- MQTT 模拟器每 2s 发布，REST `GET /api/plugins/telemetry/DEVICE/{id}/values/timeseries` 返回持续更新的 rpm/temperature/alarm/level。
- 无头 Chrome 实测仪表盘（`tools/verify/verify-dashboard.mjs`）：
  - 3 个 Widget 全部渲染；页脚显示 `ThingsBoard v3.9.1`；
  - 3D iframe 内 Babylon canvas 正常，设备标签显示实时值（postMessage 通道生效）；
  - 时序折线图显示 rpm/温度曲线与「最小/最大/最新」统计；
  - HTML 值卡片显示液位百分比；
  - `document.body.innerText` 不含 `Development mode`（watermark = false），console errors 为空。
- 截图：`logs\verify-dashboard-3.9.png`、`logs\verify-dashboard-3.9-3d.png`。
- 自启验证：`autostart.ps1 test` 触发计划任务后，新 viewer/simulator 进程启动，viewer 返回 HTTP 200，模拟器日志持续输出。
- 备份/恢复验证：pg_dump 自定义格式备份 19 MB；恢复到临时库校验 69 张表与设备记录后清理。

## M1 接入扩展验证（2026-12-14，Modbus / OPC UA 网关）

`npm run verify:gateway` —— 全量回归（19 套验证脚本 + 2 个构建）中的接入链路 E2E，34 项断言全过，覆盖四层：

- **链路层**：5020 / 4840 模拟器可达（缺失时套件临时拉起、结束回收；不会杀掉已在运行的实例）。
- **网关层**：`dt-tb-gateway` 容器运行；日志出现 `Connected to Modbus-Motor-01`、
  `Connected to OPC-UA Server`、`Added device node: Opcua-Pump-01`、`Successfully subscribed to 3 nodes`；
  当前日志窗口无 connector 加载错误、无连接失败循环。
- **平台层**（TB REST）：`Modbus-Motor-01` / `Opcua-Pump-01` 设备存在；两个采样周期内 rpm 数值不同；
  `Tank-01`（MQTT 直连）level 持续变化，旧链路无回归。
- **呈现层**（无头 Chrome）：登录 TB → 打开「接入实验室 · 网关链路」→ 3D iframe 场景 `gateway-lab` 就绪、
  embed 模式、状态条「ThingsBoard 实时遥测」、3 个标签锚定三个实体、绑定引擎收到 3 实体遥测、
  三张标签 lastLine 两采样刷新且无 console 错误。

截图：`logs\verify-gateway.png`、`logs\verify-gateway-3d.png`。
全量回归：`bash tools/regression/run-regression.sh`（19 套验证 + 2 个构建，结果见 `logs/regression/summary.txt`）。

已知限制：

- OPC UA connector 启动时会打一条 `asyncua.ua has no attribute 'Number'`
  （`load_data_type_definitions` 在 1.1.5 下的类型定义加载噪声），不影响订阅与取值。
- 网关上行将 alarm 序列化为字符串（`"0"` / `"false"`），Runtime `toBool` 已归一化，
  标签显示「正常」、无告警误闪烁。
- 无真实 PLC，本轮只做链路级（写 RPC 下行、断网补发、安全策略）后续再接。

## M2 模型格式扩展验证（2026-12-14，OBJ / STL / FBX / CAD / 点云）

`npm run verify:models` —— 全量回归（20 套验证脚本 + 2 个构建）中的模型格式 E2E，覆盖 6 段：

- **A 样例与来源**：8 个 `viewer/public/models/m2-*` 存在非空、`SOURCES.md` 记录每个样例与许可、
  `model-formats.scene.json` 为 v2.0 且含 9 个模型节点（site01 以 `maxPoints:5000` 演示 LAS 抽样）。
- **B 上传与校验（Studio `/api/models`）**：GET 列表含 8 个样例及 `format` 字段；每个样例改名副本 POST 上传
  → 200 + `format/size/url/written` → `GET /models/<name>` 字节一致 → 清理后不可再访问；9 类非法上传全部被拒
  （伪造 obj/stl/fbx/ply/pcd/las → 400 + 对应格式中文原因；`.exe` 与 `..%2F` 路径穿越 → 400 非法文件名；
  超 20MB OBJ → 服务端断连且 public/dist 无产物）；另上传 320000 点大 LAS（≈8MB）供抽样测试，结束清理。
- **C 点云解析器单测**：PLY ascii 18000 点（stride 1）/ 抽样 stride 8→2250 点 / binary_little_endian 3 点夹具；
  PCD binary 12000 点 / ascii 4 点 RGB 拆包；LAS 14000→4667（stride 3）、无 RGB 高程色带、`normalizeMaxPoints` 边界、
  格式魔数嗅探、大 LAS 320000→40000（stride 8）；`binary_compressed` 与 LAZ 均抛出明确中文错误。
- **D CAD CLI**：`cube.stp --up z --scale 0.006` 与 `cube-10x10.igs --up y --scale 0.16` 均 exit 0、输出合法 GLB
  （1 mesh / 12 三角面）且与入库成品 `m2-cad-step.glb` / `m2-cad-iges.glb` **逐字节一致**；无参数退出码非 0。
- **E Viewer Runtime（5180，`?scene=/scenes/model-formats.scene.json`）**：`dataset` 自检
  `modelNodes=9 / modelLoaded=9 / modelKinds=gltf:3/3,obj:1/1,stl:1/1,fbx:1/1,pointcloud:3/3 / pointcloudPoints=34667 / pointcloudTotalPoints=44000`；
  9 个节点全部 `modelFallback=false` 且顶点数 > 0（duck 2399、valve OBJ 3296、impeller STL 840、cabinet FBX 456、
  CAD GLB 各 24、tank PLY 18000、coil PCD 12000、site LAS 4667）；点云元数据与材质 `pointsCloud=true / pointSize=2.5` 正确；console errors 为空。
- **F Studio（5190，登录态）**：模型库列出 8 个样例 + 格式徽标（OBJ/STL/FBX/PLY/PCD/LAS/GLB…）与上传 accept；
  逐个「+ 引用」→ 节点 id（`m2-valve01/impeller01/cabinet01/scan01/scan02/scan03/cad-step01/cad-iges01`）、`kind`、`url`、
  名称前缀、场景树色点、Inspector 区块（gltf 沿用 `insp-section-gltf`；非 gltf 为 `insp-section-model`，点云含 `pc-point-size`/`pc-max-points`）、
  场景版本升至 2.0、`dataset.modelNodes=8` 全部正确；编辑生效：PLY `pointSize 2→4`（材质同步）、`maxPoints→3000`
  （重抽样 stride 6 / 3000 点 / 顶点数 3000）、OBJ `unitScale→0.5`（root.scaling.x=0.5）；无效 URL 兜底
  （OBJ 与 PCD → `modelFallback=true` + `<id>.fallback` 线框盒 → 恢复 URL 后正常）；大 LAS 引用默认抽样 106667（stride 3）、
  `maxPoints=40000` → stride 8 / 40000 点 / 顶点数 40000；UI 上传改名 STL 副本后列表与徽标更新；不保存场景（`dirty=1`，场景文件未改写），
  除预期 404（not-exist）外无 console 错误。

截图：`logs\verify-model-formats-viewer.png`（Runtime 演示场景 9 个模型）、`logs\verify-model-formats-studio.png`（Studio 模型库 + 点云 Inspector）。
全量回归：`bash tools/regression/run-regression.sh`（20 套验证 + 2 个构建，共 22 项）。
2026-12-14 结果：首轮 19 项 PASS；verify-mcp / verify-twin / verify-gateway 3 项因 ThingsBoard HTTP 8080 无响应失败
（容器 running、日志无报错、MQTT 队列仍向 Postgres 落库，但 `/login` 与 REST 均超时；`docker compose restart` 报
`PID ... is zombie and can not be killed`）。`docker desktop restart` 后 `docker compose start thingsboard-ce`，
`/login` 60s 内恢复 200；补跑 verify-mcp 68/68、verify-twin 46/46、verify-gateway 34/34 全部通过，**22/22 PASS**（见 `logs/regression/summary.txt`）。

## M3 数据治理验证（2026-12-14，规则管线 / 质量 / 注册表 / 版本快照）

`npm run verify:governance` —— 全量回归（21 套验证脚本 + 2 个构建）中的治理 E2E，**68/68 PASS**，覆盖以下各段：

- **A 鉴权与初始化**：未登录 `GET /api/governance/rules` → 401；`governance:provision` 幂等（设备 `Gov-Demo-01`、7 条规则、3 条注册表、TB 3 个 Asset `type=equipment` 且 id 与注册表一致、每个 Asset `Contains→Device`）；二次运行 `added=0`、全部 `unchanged`、不新增资产/关系/快照；令牌文件 `logs/.gov-demo-device.json` 含 name/id/token。
- **B 规则校验**：8 类非法文档（非法 id、重复 id、pct 越界、min≥max、outputKey=key、非法 device、scale=0、非对象）+ 非法 JSON → 全部 400 且带中文原因，规则仍 7 条不落盘。
- **C 确定性管线（`Gov-Demo-01` 全管线）**：经 TB HTTP 入库注入 10 个原始 `temperature` 点（0.1°C 单位、乱序/重复时间戳、超量程、跳变、死区）→ `POST /api/governance/run`（7 规则 / 4 设备）→ 质量：observed 10 / aligned 4 / deduped 1 / anomaly 2 / deadband 2 / governed 5，expected 11 / missing 1 / missingRate 0.090909 / anomalyRate 0.2 / deadbandRate 0.2；lastRawTs=b+18300、lastGovernedTs=b+16000、lastGovernedValue 24.5、stale=false；TB 回写 `gov_temperature` 恰 5 点（时间戳对齐为 `[b, +4000, +8000, +14000, +16000]`，值 `[23.5, 25, 26.2, 25.1, 24.5]`）；原始遥测窗口内仍 10 点未动；重复 run 不新增写入（水印幂等，gov 仍 5 点、统计不变）。
- **D 质量查询与 worker**：质量列表 7 条含 `updatedAt`/`lastRun`；按 ruleId / device 过滤命中、未知设备 0 条；实时 6 条规则 observed>0、anomaly=0、missingRate≤0.25、stale=false（r-motor-rpm 29/26、r-motor-temp 29/7、r-pump-rpm 60/52、r-pump-temp 56/22、r-tank-level 30/30、r-tank-temp 30/18）；Modbus-Motor-01 的 `gov_rpm` / `gov_temperature` 已在 TB 非空；`tools/governance-worker.mjs --once` 退出码 0、输出 JSON `ok=true rules=7 devices=4 trigger=worker-once`；viewer 只读（GET 200 / PUT 403）。
- **E 规则版本**：新增临时规则（无数据测点 humidity）→ PUT 200 + 新 `rules` 快照；治理后该规则 observed 0 / missingRate 1 / stale true / lastRawTs null；恢复旧快照 → 规则回 7 条、临时规则消失、生成「恢复自」新快照；再治理后质量列表回 7 条（已删规则统计被清理）；不存在的快照 / 路径穿越 → 404；registry 快照 restore → 400 不支持恢复。
- **F 场景版本**：克隆 `model-formats.scene.json` 为 `gov-e2e.scene.json` 改 id 保存 v1 → 返回 version 非空；改 id 保存 v2 → 新快照；相同内容再存 → `version=null` 不重复；列表恰 2 条且 v2 在前；详情含完整内容（id=gov-e2e-v1）；恢复 v1 → `/api/scene` 与 `viewer/dist/scenes/` 同步回到 v1 并生成「恢复自」快照（3 条）；删除新快照 → 回 2 条；limit / type 过滤生效。
- **G 注册表与 TB 同步**：新增临时资产 `AST-E2E-TMP` → `tb.assetCreated/relationCreated=true`、TB 关系指向 Gov-Demo-01、注册表 4 条；8 类非法（无设备/无节点/非法场景路径/场景文件不存在/模型不存在/非法模型 URL/过短编码/缺名称）全 400 + 中文原因且注册表仍 4 条、TB `AST-*` 仍 4 个；同 code 更新复用 Asset 与关系；删除 → `assetDeleted=true relationsRemoved≥1`、TB Asset 消失、注册表回 3 条、重复删除 404；未知路径 404。
- **H Studio UI（5190，无头 Chrome CDP）**：`/?scene=gateway-lab.scene.json` → 右栏「数据治理」页签 → 4 个子页签与 dataset 计数（规则 7 / 质量 7 / 注册表 3 / 版本 ≥1 / 7 张规则卡）；`r-tank-temp` 停用→保存→再启用→保存，各产生规则快照且 summary 分别含「启用 6」「启用 7」；规则 JSON 编辑器粘贴非法规则 → 提示「规则校验失败」+ 错误列表、磁盘仍 7 条 → 重置清错；质量页 7 行，演示行显示 observed=10 / governed=5 / 异常率 20% / 缺失率 9.1%，实时 motor 行「新鲜」且有数据；点「治理一次」→ 提示「治理完成」且 `lastRun.trigger=studio`、items 7；注册表页 3 张资产卡，motor 行含 `gateway-lab.scene.json # motor01`、`m2-impeller.stl`，设备下拉 26 项含 Gov-Demo-01、场景下拉含 gateway-lab；表单 UI 新增 `AST-E2E-UI` → 列表出现 + TB Asset/Contains 已建 → 点删除（confirm 自动确认）→ 回 3 条、TB 资产消失；版本页含 scene / rules / registry 三类，scene 与 rules 行有「恢复」、全部有「删除」，按 scene 过滤生效且含 E2E 场景快照；全程无 JS 异常、无 5xx。

截图：`logs\verify-governance-rules.png`（规则页：7 张规则卡 + 保存提示版本快照）、`logs\verify-governance-studio.png`（质量页：演示行「陈旧」+ 实时行「新鲜」）。
测试结束自动清理：临时注册表项与 TB `AST-E2E-*` 资产、临时场景 `gov-e2e.scene.json`（public+dist）、临时版本，并用备份恢复 `data/governance/`。

全量回归：`bash tools/regression/run-regression.sh`（21 套验证 + 2 个构建，共 23 项）。
2026-12-14 结果：**23/23 PASS**（`logs/regression/summary.txt`，其中 verify-governance 68/68、耗时 20s；verify-mcp 68/68、verify-twin 46/46、verify-gateway 34/34、其余既有套件与 viewer/studio 构建全部通过）。
说明：回归期间其它套件保存测试场景同样会经 `POST /api/scene` 钩子产生场景快照，回归脚本已在开头备份、结尾恢复 `data/governance/versions`，
避免测试快照进入用户版本历史；回归结束后 `data/governance/` 保持 7 条规则 / 3 条注册表 / 4 条种子版本快照，TB 侧仅 `AST-MOTOR-01 / AST-PUMP-01 / AST-TANK-01` 三个资产。

## M4 分析验证（2026-12-14，告警状态机 / 趋势统计 / 事件钩子 / Studio 面板）

`npm run verify:analysis` —— 全量回归（22 套验证脚本 + 2 个构建）中的分析 E2E，**80/80 PASS**，覆盖以下各段：

- **A 鉴权、初始化与只读基线**：未登录 `GET /api/analysis/alarms` 与 `POST /api/analysis/run` → 401；`analysis:provision` 输出种子摘要（规则 7 / 关注测点 7 / 钩子 1），二次执行 `added=[]`、`unchanged=true`、不新增；`logs/.gov-demo-device.json` 含 name/id/token；运行时状态清空基线（alarms 0 / pending 0 / trends 0 / updatedAt=null）。
- **B 配置校验**：告警规则 12 类非法文档 + 坏 JSON、关注测点 11 类、事件钩子 12 类（空/非法 on、非法 level、外部 webhook、非 http、带凭据 webhook 等）全部 400 且带中文原因；校验失败不落盘（仍 7 规则 / 7 关注测点 / 1 钩子）；未知 `/api/analysis/*` → 404 `未知分析 API`。
- **C 告警状态机（`a-demo-pressure-high` @ Gov-Demo-01，>80 / forMs 3000 / 回差 5）**：经 TB HTTP 入库注入 3 点（30 / 85 / 88）→ `idle→pending`（条件满足但未满 3000ms，不产生告警）→ `pending→firing`（`triggeredAt=b+4500`、`conditionSinceTs=b+1000`、触发值 90、critical）；触发事件 `alarm.triggered` + 种子钩子 `h-demo-notify`，通知模板渲染 `[critical] Gov-Demo-01 pressure=90（演示传感器压力过高）· alarm.triggered`；`firing` 持续累计（last 87 / samples 2 / peak 90 / min 87，不产生新事件）；回差带内 78 不恢复（仍 active，samples 3 / min 78）；50 ≤ 75 恢复（`resolvedAt=b+8500`、`resolvedValue=50`、`durationMs=4000`）+ `alarm.resolved` 通知（通知共 2 条）；重复 run 幂等（水位 `lastTs=b+8500` 之后 `evaluatedPoints=0`、无新事件，记录/事件/通知数仍 1 / 2 / 2）；`state.json` 持久化 `status=idle / lastTs=b+8500 / firingAlarmId=null`；告警列表按 status / level / device / 未知规则过滤正确。
- **D 只读边界与多租户**：5 轮分析运行后 `data/governance/` 目录内容哈希与测试前完全一致（分析不写治理目录）；viewer 只读（GET 200 / PUT 规则 403 / POST run 403）；superadmin 管理 API 建临时租户 T1 + editor 账号 → T1 的 7 个 GET 均 200 + `restricted=true` + `tenant=T1` + 空列表（不泄露 default 数据）；T1 的 4 个写方法（PUT 规则 / 关注测点 / 钩子、POST run）全部 403 `FORBIDDEN_TENANT`（中文说明含当前租户）且 `data/analysis/` 目录哈希不变；superadmin 切到 T1 同样受限（restricted 空集 + 写 403）、切回 default 恢复 7 条规则。
- **E 趋势统计、异常检测与预测**：关注测点 PUT（7 种子 + `w-e2e-pressure` / `w-e2e-vib` / `w-e2e-empty` = 10 条，字段归一化保留）；注入 `Gov-Demo-01` 原始 `temperature` 10 点 + `vibration` 7 点 → 治理层产出 `gov_temperature` 5 点（时间戳 `[b2, +4000, +8000, +14000, +16000]`，值 `23.5 / 25 / 26.2 / 25.1 / 24.5`）→ 趋势运行成功（devices 4 / watches 10 / items 10 / rules 7 全启用 / 无 missingKeys 与 fetchErrors / 无告警触发 / ok=true）。各项指标与独立参考实现（公式）对照一致：
  - `w-demo-gov-temp`（治理后温度，20s 窗口 / 期望 10s / z 2 / spike 15%）：count 5 / first 23.5 / last 24.5 / min 23.5 / max 26.2 / mean 24.86 / 总体标准差 0.877724；斜率 +0.049554/s（rising）、变化率 +4.255%、MA5 24.86；z-score −0.410 不异常、末次跳变 2.39% 非突变、`anomaly=false`、`stale=false`；预测 `method=linear`、`ts=b2+26000`、`value≈25.732143`、`deltaPct≈+5.03%`。
  - `w-e2e-vib`（振动）：count 7 / mean 56.428571 / std 15.74672 / z-score 2.44949 > 2 → `zAnomaly=true`；末次跳变 90% ≥ 15% → `spike=true`、`spikes=1`、`anomaly=true`、trend=rising、MA5=59、forecast≈122.80、stale=false。
  - `w-e2e-pressure`（原始测点 7 点）：count 7 / last 50 / mean 72.571429 / z-score −1.047（不超 2）/ lastJumpPct 35.897% → `spike=true`、`spikes=2`、`anomaly=true`。
  - `w-e2e-empty`（无数据）：count 0 / 各统计 null / trend=flat / forecast=null / anomaly=false / stale=true。
  - 实时 `w-motor-rpm`（`gov_rpm`）：count>0、数值有限、stale=false；趋势查询过滤（device=Gov-Demo-01 → 4、watchId / device+key → 1、未知 → 0）；趋势运行未产生新告警。
- **F 事件钩子编排**：钩子 PUT（种子 `h-demo-notify` + `h-e2e-webhook` / `h-e2e-script` / `h-e2e-fail` / `h-e2e-loop` = 5 条）；第二轮注入 `pressure` 3 点（85 → 90 → 40）→ 触发 1 / 恢复 1 / 事件 2 / 钩子执行 7（失败 2：webhook 拒连 + 脚本超时）/ `activeAlarms=0` / `run.ok=true`（钩子失败不影响运行成功）；本地回环 HTTP 收到 2 次 POST（`alarm.triggered` 90@o+3200、`alarm.resolved` 40@o+5200，携带 `x-dt-analysis-event` 头）；triggered 的 5 项 `hookResults`：notify `已记录通知` / webhook `HTTP 200 · ok` / script `沙箱执行完成（日志 1 条，通知 1 条）`（输出 `script-ok:Gov-Demo-01:undefined:undefined:undefined`，沙箱内无 process / require / fetch）/ fail `fetch failed` / loop 脚本超时失败（ms≥400）；resolved 仅执行 `h-demo-notify` + `h-e2e-webhook`；通知 5 条（notify 4 + script `sandbox:pressure=90`，恢复通知 pressure=40 置顶）；事件过滤（type / resolved+limit=1 → total 2 / items 1 / level+device+ruleId / 未知设备 / 通知 limit）；告警记录（钩子轮新记录 `triggeredAt=o+3200` / `conditionSinceTs=o` / `resolvedAt=o+5200` / `durationMs=2000` / 触发值 90 / 恢复值 40 / samples 1）。
- **G worker 与只读复核**：`tools/analysis-worker.mjs --once` 退出码 0，输出 JSON 摘要 `ok=true / trigger=worker-once / watches=10 / watchItems=10 / rules=7 / enabled=7 / 无新事件（triggered=0 resolved=0 events=0 hooksExecuted=0）/ evaluatedPoints=0`；worker 运行后状态 `status=idle / lastTs=o+5200`，告警 2 条 / 事件 4 条均无重放；`data/governance` 哈希不变；不回写 TB：`Gov-Demo-01` 原始 `pressure` 窗口内仍 10 点、`gov_temperature` 仍 5 点。
- **H Studio「分析」页签（5190，无头 Chrome CDP）**：`/?scene=gateway-lab.scene.json` → 右栏「分析」页签 → 4 个子页签与 dataset 计数（告警 2 / 趋势 10 / 规则 7 / 事件 4；关注测点 10 / 钩子 5 / 通知 5 / 活跃 0 / pending 0）。告警页：2 条 resolved critical 行（首轮：触发值 90 → 持续 4000ms → 恢复值 50，last 78 / samples 3 / peak 90 / min 78；钩子轮：2000ms / 恢复值 40），「持续中」区域存在且为空，「上次 … 评估 N 点 · 触发 / 恢复 · 活跃 · 钩子 · Nms」摘要，status / level 过滤与空提示正常。趋势页：10 张卡，`w-demo-gov-temp` count 5 / mean 24.86 / 无异常 / 线性外推与 API 一致，`w-e2e-vib` 异常 + z-score + 突变 + 上升，`w-e2e-pressure` 异常 + 突变，`w-e2e-empty` 无数据 + 陈旧，`w-motor-rpm` 新鲜；关注测点 JSON 编辑器非法 → 校验失败提示 + 错误列表、磁盘仍 10 条 → 重置清错。规则页：7 张规则卡（演示 critical / gt / >80 / forMs 3000 / 回差 5；液位低 lt；液位高 critical；转速高 info），开关停用→保存→再启用→保存（提示「告警规则已保存」），规则 JSON 编辑器非法（bad id / `device *`）→ 校验失败 + 错误列表（含 device 非法）、磁盘仍 7 条 → 重置恢复。事件页：5 张钩子卡、4 条事件行（含 ok / fail 计数与值）、钩子结果展示（notify 成功 / Webhook HTTP 200 / 沙箱脚本输出 / 失败 webhook / 超时脚本）、通知 5 条（含 `sandbox:pressure=90` 与 pressure=40/90 模板）、外部 webhook 钩子非法 →「仅允许回环地址」+ 重置。点「分析一次」→ `POST /api/analysis/run`（trigger=studio）成功、提示分析完成、`lastRun.ok=true`、无重放（趋势 10 / 告警 2 / 事件 4 / webhook 0 新请求）；全程无 JS 异常、无 5xx。

截图：`logs\verify-analysis-alarms.png`（告警页）、`logs\verify-analysis-trends.png`（趋势页）、`logs\verify-analysis-rules.png`（规则页）、`logs\verify-analysis-events.png`（事件页）。
测试结束自动清理：临时租户 T1 与用户 `ana-editor-*@local`、无头 Chrome profile、本地 hook server；用备份恢复 `data/analysis/` 与 `data/governance/`，并把 `a-demo-pressure-high@Gov-Demo-01` 的水位推进到 TB 中 `Gov-Demo-01.pressure` 的最大时间戳（避免下次运行重放历史注入点）。

调试与回归稳定性修复记录（仅记录，不改产品行为迎合测试）：

- **产品修复①**（`studio/server/analysis.mjs`）：`writeJsonFile` 在 Windows 上 `rename(events.json.tmp-*, events.json)` 偶发 `EPERM`（杀毒 / 索引器瞬时占用）→ 增加短暂同步等待 + 最多 10 次 `EPERM/EACCES/EBUSY` 重试，仍失败则清理临时文件后抛出；改动后已重启 Studio dev server。
- **产品修复②**（`tools/analysis-worker.mjs`、`tools/governance-worker.mjs`）：`--once` 轮次结束时原实现写完 stdout JSON 立即 `process.exit(code)`；在 Windows + Node 24 下，TB `fetch`（undici 连接 / DNS 线程池）尚未完全收尾时强制退出，会偶发触发 libuv 断言 `Assertion failed: !(handle->flags & UV_HANDLE_CLOSING), src\win\async.c`，进程以 `0xC0000409` 中止（`spawnSync.status = 3221226505`；在临时项目目录用探针复现 `runOnce → process.exit` 为 24/30 次中止，改为 `process.exitCode` 自然退出后 0/30 次且无挂起）。改为设置 `process.exitCode` 并让事件循环自然排空退出（常驻模式的 SIGINT/SIGTERM 同样处理），stdout 也得以完整刷出；`--once` 与常驻循环用 `if (once) { … } else { … }` 分开。
- **测试稳定性①**（`tools/verify/verify-governance.mjs`）：注册表页签 `loadRegistryMeta()` 先 `await /api/tb/devices` 再 `await /api/scenes` 异步加载两个下拉，原测试只等设备下拉出现 `Gov-Demo-01` 即读取 → 间歇性 `hasScene:false`；改为额外等待 `gov-asset-scene-file` 出现 `gateway-lab.scene.json` 选项（产品断言未改、未弱化）。
- **测试稳定性②**（`tools/verify/verify-analysis.mjs`、`tools/verify/verify-governance.mjs`）：注入 `Gov-Demo-01` 温度点的基准时间戳原先只取「当前时间向前 18.5s」；全量回归中 `verify-analysis` 紧跟 `verify-governance` 运行时，TB 里残留的上一轮 `temperature` / `gov_temperature` 点（TB 点不做清理）会落入本轮 20s 治理窗口与关注窗口，使 `gov_temperature` 多产出、`w-demo-gov-temp` 计数偏移并引发 12s 超时连锁（`temp=12`、`govTemp=7`、demo 卡 count=9、实时关注测点因延误被判 stale）。改为 prior-aware 基准：先查 TB 近 140s 内 `temperature` / `gov_temperature` 的最大时间戳 `priorMaxTs`，`b = max(floor((now-18500)/1000)*1000, ceil((priorMaxTs+4500)/1000)*1000)`，并睡到最新注入点 `b+18300` 已过且不超治理取数上界 `now+5000`；两套件背靠背（verify-governance → verify-analysis）复测 68/68 + 80/80。
- **测试稳定性③**（`tools/verify/verify-unity.mjs`）：第 2 轮全量回归首步「Studio 加载测试场景」偶发超时（`waitFor` 40s 未就绪，随后读 `undo.disabled` 遇 null 抛错）。加诊断后复现：HTML 已返回（title 正常、`#app` 存在、`scripts: 2`、`readyState=complete`）但 Vue 未挂载（`dataset={}`、`text=""`），`Page.reload` 后立即恢复；独立探针 8/8 正常（约 3s、约 250 个资源），`.vite/deps` 未重新优化，判为 Vite dev 首次加载模块偶发未执行（根因未定论，与产品功能无关）。修复（只改测试）：首次加载等待放宽到 90s（`DT_UNITY_LOAD_TIMEOUT_MS` 可覆盖）；未就绪时打印 `LOADDIAG`（页面状态 + 启动期 `Runtime.exceptionThrown` / `Log.entryAdded(error)` / HTTP≥400 / `Network.loadingFailed` 事件）并 `Page.reload` 重试一次；`undo` / `redo` 的 `disabled` 用可选链读取。就绪条件与全部断言不变；重测 52/52，第 3 轮回归 `verify-unity` PASS（62s）。
- **测试稳定性④**（`tools/verify/verify-analysis.mjs`）：第 3 轮全量回归唯一失败「实时关注测点 w-motor-rpm（gov_rpm）… stale=false」（`{"n":28,"mean":1195.428571,"last":1002,"stale":true,"ageMs":6020}`）。根因：`r-motor-rpm` 死区 `abs=5 rpm`，转速在波谷附近连续几个 2s 采样变化 <5 rpm 时治理层不产出 `gov_rpm`（TB 实测 `14969:1002 → 16971:1000(抑制) → 18977:1006(抑制) → 20971:1020`，间隔 6002ms），恰好越过 `w-motor-rpm` 的 stale 阈值 `max(3×2000, 5000)=6000ms`——测试「刚治理完必新鲜」的假设在死区稀疏期不成立。修复：跑趋势分析前循环触发治理层（最多 12 轮，约 25s 上限），直到 TB 中最新 `gov_rpm` 距当前 ≤3s 再采样（复测实测 ageMs 1075 / 2466 / 2473，分别额外治理 1 / 0 / 0 轮）；`stale === false` 断言与其他全部断言不变。
- **测试稳定性⑤**（`tools/verify/verify-script.mjs`）：第 4 轮全量回归 `verify-script` 在 `page.screenshot`（`p2m3-studio-mono.png`）处抛 `ProtocolError: Protocol error (Page.captureScreenshot): Unable to capture screenshot`（无头 Chrome + SwiftShader 偶发截帧失败，非功能断言）。新增 `shot(pg, file)` 辅助：失败后等 600ms 重试，最多 3 次，仍失败打印 `WARN` 不中止套件（截图只是留档证据）；5 处截图改走 `shot`。重测 27/27。
- **测试稳定性⑥**（`tools/verify/verify-analysis.mjs`）：第 4 轮全量回归失败「规则开关 + 保存」（`off.msg` 读到上一步「关注测点校验失败：watches[0].id 非法…」旧消息，而磁盘上 `enabled=false` 已落盘）。根因是测试竞态：`pollApi` 只看服务端磁盘，PUT 落盘即返回，而前端此时还没收到响应 / 重渲染，`[data-testid=ana-message]` 仍是上一步的旧消息。修复：`pollApi` 之后增加 `waitFor`（最多 6s）等待 UI 消息变为「告警规则已保存」且卡片 `dataset.enabled` 跟上，再读取并在原断言中校验（断言未改、未弱化）；重测 80/80。

全量回归：`bash tools/regression/run-regression.sh`（22 套验证 + 2 个构建，共 24 项）。2026-12-14 第 5 轮结果：**24/24 PASS**（`logs/regression/summary.txt`，约 15 分钟；其中 `verify-analysis` 80/80、`verify-mcp` 74/74（含 `analysis.query` 5 项）、`verify-governance` 68/68、`verify-unity` 52/52、`verify-script` 27/27，其余既有套件与 viewer / studio 构建全部通过）。回归期间各套件保存测试场景产生的治理版本快照由脚本开头备份、结尾恢复；回归后已清理 `data/governance/versions` 中此前独立运行 `verify-mcp` 留下的 4 条 `mcp-verify-*.scene.json` 快照（仅保留 4 条种子快照：`rules` 1 + `registry` 3），并执行 `npm run governance:once` → `npm run analysis:once` 刷新交付态（分析：7 规则全启用 / 7 关注测点 / 1 钩子；告警 0 / 事件 0 / 通知 0，7 条规则状态均 idle；治理：7 规则 / 3 注册表 / 4 快照）。

## M5 仿真验证（2026-12-15，What-if 推演 / 离线回放 3D 联动 / 外接适配 / 事件钩子 / Studio「仿真」面板）

`npm run verify:simulation` —— 全量回归（23 套验证脚本 + 2 个构建，共 25 项）中的仿真 E2E，**183/183 PASS**（连续 3 轮，日志 `logs\verify-simulation.run1.log` / `run2.log` / `run3.log`），覆盖以下各段：

- **A 鉴权、初始化与只读基线**：未登录 `GET config / hooks / runs / replay` 与 `POST whatif` → 401；`simulation:provision` 输出种子摘要（4 场景 / 2 provider（builtin 启用、http 默认停用）/ 1 钩子），二次执行 `added=[]`、`unchanged=true`、不新增；`GET config` 顺序一致且 `errors=[]`、`models` 返回 thermal / speed / pressure；空 `runs.json` / `notifications.json` 基线 total=0；开头跑一轮 `governance`（trigger=e2e-sim-prep）刷新 `gov_*`，TB 设备 `Modbus-Motor-01` / `Opcua-Pump-01` / `Tank-01` 存在且 `gov_rpm` 新鲜。
- **B 配置与钩子校验负例**：配置 32 条（场景 id 非法/重复、测点非 `gov_*`、未知模型、`steps` 0/241、`dtMs` 100/70000/1500.5、`targets` 空 / 超 4、未知参数 `flux`、`tau` 越界、`min ≥ max`、`state=off` 同时设 `driveDelta`、`drive` 与 `driveScale` 同用、未知调整项 `turbo`、阈值 `op/value/level` 非法 / 超 4 条、http provider 外部主机 / 含凭据、builtin 被停用 / 缺失、provider `kind` 非法、`timeoutMs` 过小、场景引用未配置 provider、`schemaVersion=2` 等）+ 钩子 11 条（未知事件、`on` 为空、notify message 为空 / 过长、webhook 外部主机 / 非 http / 含凭据、非法 level / 设备名、id 重复、hooks 非数组、非法 JSON）全部 400 且带中文 `errors[]`；校验失败不落盘（仍 4 场景 / 2 provider / 1 钩子）；未知 `/api/simulation/*` → 404 `未知仿真 API`。
- **C What-if 负例**：缺 `scenarioId` 与 `scenario`、场景不存在 404、停用场景 400（`enabled=false` 场景校验后可保存）、未知 provider、未启用 provider、`anchorTs` 负数 / 非数字、目标设备不存在、内联场景校验失败（key 非 `gov_*` / model 非法 / targets 空）、目标测点无 `gov_*` 数据、非法 JSON、`GET runs/nope` 404；负例后 `runs.json` / `notifications.json` 哈希不变。
- **D 确定性推演（内置模型，锚定真实 `gov_*`）**：
  - run #1 `e2e-shutdown`（`state=off` + 2 个阈值）：逐点曲线 / 对比 / 驱动与独立参考实现一致（rpm `lt` warning、temp `critical` 各 1 个 `sim.alert`，`hooks 执行 2 失败 0`，1 条 `sim.run.completed` + 2 条 `sim.alert`）；通知 2 条，最新在上，模板渲染一致。
  - run #2 `e2e-noop`（无调整）：场景与基线逐点一致（`finalDelta=0 / maxAbsDelta=0`）、无越限、仅 1 个 `run.completed`。
  - run #3 `e2e-base-cross`：基线与场景同一索引越限 → `scenarioCrossed && baselineCrossed`、`alert=false`、`alerts=0`、不执行钩子。
  - run #4 `e2e-already`：起点已满足阈值条件 → 不算穿越（`scenarioCrossed=false`、`alert=false`、`crossings=[]`）。
  - run #5 `e2e-power-off`：`state=off` → `scenarioDrive=0`、`baseDrive>0`，终值低于初始与基线（`finalDelta<0`）。
  - run #6 `s-pump-stop`（种子 live，`anchorTs` 省略取最新 `gov_*`）：dt 1000×30、2 targets、`alerts=1`（转速 `lt 500` warning「转速过低」场景越限而基线未越限，值 483.927576 / 索引 7 / 基线值 1712.90576）+ 钩子 1 成功 → 通知 1 条；`events[0]` 为 `sim.run.completed`（`value=1`、`baseTs=max(目标锚点)`）。
  - run #7 `s-motor-load-half`：dt 2000×20、2 targets、`alerts=0`，rpm `driveScale=0.5` → 场景终值低于基线（Δ −550.93）、temp Δ −0.011。
- **E 只读边界**：锚点 `gov_rpm` 实测值未被改写；未向 TB 写入 `sim_scenario / sim_baseline / sim_run` 时序；`data/governance`、`data/analysis` 目录哈希不变；`data/simulation` 仅 `runs.json`（7 条）与 `notifications.json`（3 条）落盘（schemaVersion=1）。
- **F 外接 HTTP 适配器（本机回环 stub，`dt-simulation-adapter/v1`）**：启用 `http` provider（url=`<stub>/simulate`、timeoutMs 2000）→ run #8 成功，`baseline` 由内置模型生成、`scenario` 采用适配器返回曲线、`adapterMeta` 透传；stub 收到的请求契约正确（`x-dt-simulation-adapter: v1`，body 含 contract / runId / target / baseTs / dtMs / steps / initial / slope / baseParams / params / adjustments / drive / baseline）；4 类失败（`/bad-len` 长度不符、`/bad-first` `scenario[0]` 偏离 `initial`、`/fail` HTTP 500、`/slow` 超时）均 502 `PROVIDER_ERROR`（错误含「长度 / steps+1」「必须等于 initial」「HTTP 500」「调用失败」），失败推演不落盘（runs 仍 8）；还原配置为种子（http 回到 disabled + 8099）。
- **G 事件钩子 webhook（仅回环）**：写入 notify + webhook 两条钩子 → run #9（alerts=1）`hooks 执行 2 失败 0`，`hookResults=[notify ok, webhook ok(HTTP 200)]`，stub 收到 `POST /hook` + `x-dt-simulation-event: sim.alert` + 事件核心字段，通知仍 +1（共 4）；改 webhook 为 `/hook-fail`（HTTP 500）→ run #10 `hooks 执行 2 失败 1`，`hookResults[1].ok=false` 且 detail 含 HTTP 500，notify 仍 ok、通知共 5、run 正常落盘；还原钩子为种子（1 条）。
- **H 回放 API 与绑定**：`GET bindings` 返回 `registry.json` 的 3 个资产（motor / pump / tank）；显式 `from/to` 30 分钟窗口（28 点）回显与 `points / stats / stepMs(2002) / binding=motor01` 与参考逐点一致且时间戳严格升序；默认 `windowMs=1800000` 同理；`limit=5` 抽稀（count=5、limited=true、total=28）；未来窗口空序列（stats=null、binding=tank01）；10 条负例（key 非 `gov_` 前缀、device 非法、缺 `to`、`to≤from`、窗口 <1000ms、>7 天、`limit` 越界等）全部 400；回放不落盘（runs/notifications 不变）。
- **I 多租户与角色**：viewer 写 whatif / PUT config / PUT hooks 均 403 `FORBIDDEN`（提示需要 editor）且 `data/simulation` 哈希不变；superadmin 建临时租户 T1 + editor 账号 → T1 的 8 个 GET（config / hooks / bindings / runs / runs/<id> / notifications / replay 等）均 200 + `restricted=true` + `tenant=T1` + 空集（不泄露 default 数据）；T1 的 3 个写接口全部 403 `FORBIDDEN_TENANT`（中文说明含当前租户）且 `data/simulation` 哈希不变；superadmin 切到 T1 同样受限、切回 default 恢复 4 场景与 10 条推演记录。
- **J Studio「仿真」页签（5190，无头 Chrome CDP，`gateway-lab.scene.json`）**：
  - 推演：点击「仿真」页签挂载面板（config 4 场景 / 2 provider、hooks 1、runs 10、notifications 5），3 个子页签计数 4 / 0 / 1，场景下拉 4 种子默认 `s-motor-load-half`；默认展示最新 run #10（`s-pump-stop` alerts 1 / hooksOk 1 / hooksFailed 1 / 2 events / 越限 `lt 500` alert=1 / 2 目标卡）；点「运行推演」（`trigger:'studio'`）→ 新 run 成为当前结果、消息「推演完成…」、历史 11 条首项一致、通知仍 5；2 张目标卡（`gov_rpm` / `gov_temperature`，节点 `motor01`，rpm 场景终值 < 基线、temp ≤ 基线）；两张 SVG 各 21 点且基线 / 场景两线不同；事件仅 1 个 `run.completed`；`GET runs` total=11、trigger=studio 落盘。
  - 配置：4 张场景卡（顺序 / provider / dt / steps / targets 与种子一致）、provider `builtin enabled=1` 与 `http enabled=0 url=http://127.0.0.1:8099/simulate`、钩子 `h-sim-alert-notify`、5 条通知首条为 `sim.alert warning Opcua-Pump-01`；改 provider 为外部主机 `http://evil.example/x` + 启用 → 应用后显示「仿真配置校验失败」与含「回环」的错误列表，服务端配置不变；重置后恢复 8099 且错误消失；钩子 JSON 插入 `on:['bad.event']` → 显示「仿真钩子校验失败」与含「on 仅支持」的错误列表，服务端仍 1 条种子钩子；重置后恢复。
  - 回放：默认 设备 `Modbus-Motor-01` / 测点 `gov_rpm` / 时间窗 30 分钟 / 3D 联动勾选；加载后 count=total>0、步距 2002ms、节点 `motor01`、场景 `gateway-lab.scene.json`、无场景不匹配、读数 `#1/count`；3D 联动 `editor.replayNodeId=motor01`、`replayHighlightMeshes>0`、`replayColor=#ffb347`、浮动标签指向 `motor01` 且 `highlight=1 / index=0 / ts=首点`；切 4× → 播放 → 游标前进（或 ended）→ 暂停后 0.8s 内 ts / index / cursor / pointTs 完全冻结、`cursor ≥ pointTs`、读数 `#index+1`；拖动进度条到索引 2 → 数据集 / 读数 / 浮动标签三处 index、ts、value 完全一致（`cursor=ts=pointTs`，state 仍 paused）；点击停止 → state=stopped、索引 0、游标回首点、3D 回放高亮清除（`replayNodeId=null`、`replayHighlightMeshes=0`）、浮动标签移除。全程 `Runtime.exceptionThrown=0`、无 5xx（仅 2 次预期内的非法 JSON 400 校验响应）；UI 全程后 `data/governance`、`data/analysis` 哈希仍与测试前一致。

截图：`logs\verify-simulation-whatif.png`（推演结果卡 + 曲线 + 事件）、`logs\verify-simulation-config.png`（配置页 + 校验失败横幅 + providers + 4 场景卡）、`logs\verify-simulation-replay.png`（3D 橙色高亮 + `motor01` 浮动标签 `gov_rpm` 读数 + 暂停状态）。
测试结束自动清理：临时租户 T1 与 `sim-editor-*@local` 用户（switchBack=200）、无头 Chrome profile（`logs\chrome-m5`）、本地 stub server；用备份恢复 `data/simulation/`、`data/governance/`、`data/analysis/`（`CLEANUP 已恢复 …`）。

调试记录（仅测试脚本编写期修正，无产品 bug 修复）：`tools/verify/verify-simulation.mjs` 阶段 10 局部 `const p1` 与阶段 0 `let p1` 同名导致 `node --check` 报 `Identifier 'p1' has already been declared`，重命名为 `p1t` 后通过（3 轮 183/183）。编写期还规避了两处口径细节：回放面板场景不匹配属性为 `data-scene-mismatch`（`dataset.sceneMismatch`）；播放中 `cursor` 可处于两点之间，故「暂停冻结」断言为 `cursor ≥ pointTs && ts === cursor`，仅 seek 后断言 `pointTs === ts === cursor`。

环境失败记录（第 6 轮，2026-12-15 00:54–01:01）：该轮回归前 16 个套件 PASS 后，宿主机出现内存 / 提交内存耗尽（Git Bash `fork: Resource temporarily unavailable`、`0xC000012D`，PowerShell `OutOfMemoryException`）。`verify-release` 在 34s 以 exit=127 中断（日志停在「API：校验失败不产生构建任务」，遗留 `viewer/public/scenes/release-missing.scene.json` 与空的 `data/releases/jobs.json`，已清理）；`verify-unity` 因 `net::ERR_INSUFFICIENT_RESOURCES`（`LayerList.vue` 等模块加载失败）与 `WebGL not supported` 失败（断言未跑完）；其后 7 个套件恢复正常 PASS（含 `verify-simulation` 183/183），该轮 23/25。证据归档 `logs/regression-summary.round6-fail-env.txt` 与 `logs/regression/round6-fail-env/`。重启运行时（Studio dev 5190、Docker Desktop → ThingsBoard 8080 约 90s 就绪、`dt-tb-gateway` 随 Docker 自动拉起）、清理遗留并把单独复跑写入 `data/governance/versions` 的 2 条测试快照还原为 4 条种子后：`verify-release` 单独复跑 **25/25 PASS**（`logs/verify-release.standalone.log`）、`verify-unity` 单独复跑 **52/52 PASS**（`logs/verify-unity.standalone.log`），证实为宿主机环境问题，非产品或用例缺陷。

环境失败记录（第 7 轮，2026-12-15 10:38–10:50）：该轮 **20/25**，失败项 `verify-release`（exit=1, 45s）、`verify-gateway`（exit=1, 45s）、`verify-governance`（exit=1, 10s）、`verify-analysis`（exit=1, 40s）、`verify-simulation`（exit=1, 2s）；证据归档 `logs/regression-summary.round7-fail-env.txt` 与 `logs/regression/round7-fail-env/`。根因两类：

1. **宿主机夜间重启后 PLC 模拟器未常驻**：`modbus-sim.mjs`（5020）/ `opcua-sim.mjs`（4840）未运行，ThingsBoard 中 pump/motor 遥测自 09:42 断流（此前 pump ≈6940 行/小时，此后为 0）；网关 09:44 起在无 OPC UA server 的状态下反复 `Failed to connect to server, retrying...`（约每 6 分钟一条）。表现：`verify-gateway` 2 项失败（「OPC UA rpm 随时间变化（订阅刷新）」1529 → 1529、「OPC UA 标签行随时间刷新」）、`verify-governance` 2 项失败（`r-pump-rpm / r-pump-temp: 0/0`、质量页签实时规则 stale）、`verify-analysis` 1 项失败（「实时关注测点 w-motor-rpm（gov_rpm）… stale=true ageMs=90258」，79/80）、`verify-simulation` 因 `s-pump-stop` 无 `gov_*` 锚点返回 400 而级联失败。`verify-gateway` 的 `ensureSim` 虽临时拉起模拟器，但网关重连后的订阅不送数，需重启网关（或重建容器）才恢复。恢复：以独立进程常驻启动 `modbus-sim` / `opcua-sim` 并重启 `dt-tb-gateway`（15:03 为清掉日志窗口内的旧失败行，用 `docker compose -f deploy/gateway/docker-compose.yml up -d --force-recreate` 重建容器，新日志确认 `Connected to Modbus-Motor-01` / `Connected to OPC-UA Server` / `Added device node: Opcua-Pump-01` / `Successfully subscribed to 3 nodes` 且无 `Failed to connect`）；DB 确认 pump/motor 恢复入库（约 29 行/30s）。期间 11:28:46 MQTT Tank 模拟器进程因 `ENOSPC`（write）退出（`logs/simulator.err.log`；当时 C: 22G / D: 57G 可用，非磁盘满），用 `scripts/services.ps1 start` 重新拉起后 Tank-01 遥测恢复。
2. **`verify-release` 测试时序缺陷（非产品 bug）**：缺资源构建在服务端几乎瞬时失败（`executeBuild` 在首个 `await` 前同步抛出资源缺失），面板 1.5s 轮询会把新任务的 `pending` 直接刷成 `失败`；测试用 250ms 的 DOM 轮询等 `[data-testid=release-job]` 的 `pending/running`，约有 1/6 概率完全错过（残留时长 = 距下一次面板轮询的时间，均匀 0–1.5s）→ `failStarted=false`，而 UI 状态 / 错误文本 / 缺失文件列表本身均正确。单独复跑两次复现（24/25）。另：15:03 重建网关造成的 17–19s 遥测缺口落入 `verify-governance` 的 60s 质量窗口时曾偶发 67/68（`r-motor-temp:22/6`，`missingRate=9/31>0.25`），缺口滚出窗口后恢复 68/68。

单独复跑结果（恢复运行时后）：`verify-release` **25/25**（连续 3 次）、`verify-gateway` **34/34**、`verify-governance` **68/68**、`verify-analysis` **80/80**、`verify-simulation` **183/183**（日志 `logs/verify-{release,gateway,governance,analysis,simulation}.standalone.log`）。

调试记录（2026-12-15，`verify-release` 测试稳定性；仅测试脚本修正，未改产品代码）：`tools/verify/verify-release.mjs` 缺资源失败段——DOM 等待 `pending/running` 缩短为 3s，未捕获时改用等价的 API 证据判定任务进入队列（新任务记录 `startedAt` 非空 且 `/api/releases/log` 含「任务已进入构建队列（并发 1）」）；断言 detail 增加 `failStartedDom / failStartedApi / failed / failUiOk / logTail`。修正后连续 3 次单独复跑均 25/25 PASS，其中一次 `failStartedDom:false`、由 `failStartedApi{startedAt,queuedLog:true}` 兜底通过，验证了兜底路径生效。

全量回归：`bash tools/regression/run-regression.sh`（23 套验证 + 2 个构建，共 25 项；新增 `verify-simulation`）。2026-12-15 第 8 轮结果（15:09–15:22，约 12 分钟）：**25/25 PASS**（`logs\regression\summary.txt`，归档 `logs\regression-summary.round8-pass.txt`；其中 `verify-simulation` 183/183、`verify-analysis` 80/80、`verify-governance` 68/68、`verify-gateway` 34/34、`verify-release` 25/25）。说明：第 6/7 轮为本机环境失败（见上两条环境失败记录），修复运行时、测试时序并复跑确认后，第 8 轮全量通过。回归脚本开头备份、结尾恢复 `data/governance/versions`；回归后 `data/simulation/` 仅保留种子 `config.json` + `hooks.json`（4 场景 / 2 provider / 1 钩子，无 `runs.json` / `notifications.json` 残留）。

## 故障排查

| 现象 | 处理 |
| --- | --- |
| `docker compose up` 报 postgres 连接失败 | 先 `docker compose logs postgres`；确认 healthcheck 通过后再起 tb |
| 8080 打不开 | `docker compose ps` 确认容器 Up；3.9.1 首次启动约 1~2 分钟；`docker compose logs -f thingsboard-ce` 看到 `Started ThingsboardServerApplication` 才就绪 |
| 8080 连接超时但容器 `Up`、日志无报错（MQTT 仍在落库） | TB Web/HTTP 线程挂起。`docker compose restart thingsboard-ce`；若报 `PID ... is zombie and can not be killed`，则 `docker desktop restart`（数据卷不动）后 `docker compose start thingsboard-ce`，等 `/login` 返回 200（约 60s）再补跑 TB 依赖套件 |
| tb 容器反复重启，日志报 `/config/logback.xml` 不存在 | 确认 `tb-node\conf\` 下两个文件存在，且 compose 挂载了 `./tb-node/conf:/config:ro` |
| 安装初始化报 `Not valid working directory: /usr/share/thingsboard/bin` | 安装命令缺少 `-e JAVA_OPTS="-Dinstall.data_dir=/usr/share/thingsboard/data"` |
| Git Bash 下安装报 `Could not find or load main class Files.Git.usr.share...` | 命令前加 `MSYS_NO_PATHCONV=1` |
| 登录报 401 且账号不存在 | 3.9.1 演示账号由 `LOAD_DEMO=true` 创建；确认初始化时带该参数，或重新执行安装命令 |
| 登录报 401 但账号存在 | 密码已由 provision 改为上表值（见 `logs\.*-password`） |
| Widget 内 3D 黑屏 | 确认 `http://127.0.0.1:5180` 可访问（`services.ps1 status`），浏览器 F12 看 iframe 报错 |
| Widget 提示「尚无遥测数据」 | 模拟器没跑：`services.ps1 start`，或看 `logs\simulator.out.log`；设备令牌过期可在 TB 设备详情里复制新 Access Token 更新 `simulator\devices.json` |
| Runtime 报「场景校验失败」 | 看页面红色错误层的 JSON Pointer 路径；本地先跑 `cd viewer && npm run validate:scene`；对照 `public\schemas\scene.schema.json` |
| 绑定不生效 / 动画不动 | 检查规则 `source.entity` 是否等于节点的 `entityRef`；批量规则用 `match.entityPattern` 通配设备名；用 `?debug=1` 在 Inspector 里确认目标子节点名（如 `motor01.shaft`）存在 |
| 标签文字上下颠倒/模糊 | 标签用 DynamicTexture + Billboard，代码已做 V 翻转与字号自适应；若改纹理尺寸需同步 `labels.js` 的翻转逻辑 |
| 需要可视调试 3D | `http://127.0.0.1:5180/?demo=1&debug=1` 打开 Babylon Inspector；检查项包括节点树、变换、材质、性能 |
| 登录后 viewer/模拟器没自动起来 | `powershell -File scripts\autostart.ps1 status`；未配置则 `install`；已配置可 `test` 立即触发 |
| 镜像拉不动 | 本机实测直连 Docker Hub 超时，`thingsboard/tb-node:3.9.1` 从 `docker.m.daocloud.io` 拉取并 `docker tag` 为本地标签；新机器可先 `docker pull docker.m.daocloud.io/thingsboard/tb-node:3.9.1` 再改名 |
| provision 报 `Required request parameter 'page'` / widgetTypes 400 | 列表接口强制分页参数（page/pageSize）或 `isSystem+bundleAlias` 组合，脚本已适配 |
| AI 提示「尚未配置 AI 服务」/ 409 | 打开 Studio 顶部「AI 助手」→ 设置，填写 baseURL/apiKey/model；或设置 `DT_AI_*` 环境变量后重启 Studio |
| AI 报 404 / `AI_UPSTREAM_HTTP` | baseURL 通常需带 `/v1`（DeepSeek/Qwen/网关按各自文档）；服务端会自动补 `/chat/completions` |
| AI 报网络/超时 | 检查本机到模型服务的网络与代理；服务端超时 120s；自建网关确认 OpenAI 兼容路径 |
| AI 设置里 Key 只显示尾号 | 正常安全行为，Key 不回显；需要更换时直接输入新 Key 保存，或勾选清除 |
| 发布构建失败并列出缺失文件 | 补齐 `viewer\public` 下对应资源后重新构建；外部 http(s) 资源只记警告，离线部署需自备 |
| 发布 zip 解压后白屏 / 场景 404 | 必须部署在站点根路径（场景资源为 `/models` 等绝对路径）；确认 schemas/scenes 完整；F12 看 `runtime-config.json` 与场景请求 |
| 发布接口返回 403 | `/api/releases*` 仅回环地址可访问，用 `http://127.0.0.1:5190` 打开 Studio |
| 网关容器起不来 / 网关连不上 TB | `docker logs dt-tb-gateway`；确认 TB 8080/1883 正常、`deploy/gateway/config/tb_gateway.yaml` 存在且含 accessToken（重跑 `npm run gateway:provision`）；首次构建需要能拉取 `thingsboard/tb-gateway:3.7.2` |
| OPC UA 设备不上线，日志每 ~120s `Failed to connect to server` | 确认本地镜像是 `dt-tb-gateway:3.7.2-asyncua1`（`npm run gateway:up` 自动构建）；镜像内置 asyncua 2.2.0 与本版 connector 不兼容，处理见 M1 章节 |
| 网关 Modbus 报 `Failed to poll` | 3.7.2 镜像内置 2025 新版 connector：timeseries 必须是 `functionCode` + `type:"16uint"` 新 schema（见 `modbus.json`），旧式 `"type":"0x03"` 会 KeyError |
| 接入实验室 3D 里缺网关设备数据 | 先在 TB 设备页确认 Modbus-Motor-01 / Opcua-Pump-01 有遥测；再重跑 `npm run gateway:provision`（幂等，会修复仪表盘实体别名） |
| 忘记管理员密码 | 见 `logs\.sysadmin-password` / `.tenant-password` / `.customer-password` |
| OBJ/STL/FBX 模型显示红色线框占位盒 | 看 console `[runtime] 模型加载失败: <url>`：确认文件在 `viewer/public/models/` 且已执行 `npm --prefix viewer run build`（5180 读 `dist`）；OBJ 必须含 `v` 与 `f` 行；模型尺寸不对用 Inspector `unitScale` 换算（mm→0.001） |
| 点云不显示 / 全黑 | 确认 viewer 已按最新源码重建（`pointcloud.js` 需 `mesh.isUnIndexed = true` 与 `emissiveColor` 白）；F12 看 `__DT_RUNTIME__.modelStats.pointcloud`（nodes/loaded/sampled/total）与 `root.metadata.pointCloud`；Z-up 点云把节点绕 X 轴转 `-π/2` |
| 上传模型报「不是合法 OBJ/STL/FBX/PLY/PCD/LAS…」或请求中断 | 对应格式内容校验未过（400 中文原因，不落盘）；网格 >20MB 或点云 >50MB 时服务端直接断开连接（Studio 前端提示「文件超过 NMB 限制」），请先压缩/抽样/拆分 |
| 点云报 `PCD DATA=binary_compressed 不支持` 或 `LAS 为压缩变体（LAZ）` | 用 CloudCompare / PCL 另存为 PCD ascii/binary；LAZ 先解压为标准 `.las`（如 `laszip`）再导入 |
| CAD 转换失败或尺寸/朝向不对 | CLI 只收 `.stp/.step/.igs/.iges`；Z-up 源文件加 `--up z`；按源文件单位设 `--scale`（mm→0.001、10mm 立方体→按实测比例）；报错先看命令 stderr，`npm run convert:cad -- <in> <out> [--up z] [--scale 0.001]` |
| 新场景校验报 `version` 不在枚举内 | 含 `obj/stl/fbx/pointcloud` 节点的场景需 `"version": 2`（Studio 添加这类节点时会自动升 2.0）；仅用旧特性的场景保持 1.x 即可 |
| 数据治理接口返回 401 | Studio 未登录或会话过期：先登录 Studio（Cookie 只在 5190 域内有效）；脚本/curl 调 `/api/governance/*` 需带会话 Cookie，写方法还需 `x-dt-studio: 1` |
| 「治理一次」/ 规则 / 注册表接口报 502（`数据治理执行失败`、`注册表同步失败`） | TB 8080 不可达或凭证失效：先 `curl http://127.0.0.1:8080/login` 与 `docker compose ps`；确认 `logs\.tenant-password` 存在或 `TB_ADMIN_PASSWORD` 正确；治理失败看响应 `run.fetchErrors` / `run.writeErrors` / `run.missingRules` |
| 治理 `missingRules` 含某设备 / worker 输出 `ok=false` | 规则里的 `device` 名在 TB 不存在（需完全一致）；改规则设备名或在 TB 建好设备；`governance:once` 退出码 1 时看输出 JSON 的 `fetchErrors` / `writeErrors` / `missingRules` |
| 质量页实时规则显示「陈旧」或缺失率偏高 | worker 没在跑（`npm run governance:run`）或模拟器/网关停摆：确认 `services.ps1 status`、Modbus/OPC UA 模拟器与 `dt-tb-gateway` 在跑，再点「治理一次」或 `npm run governance:once`；并核对规则 `windowMs` / `expectedIntervalMs` 与真实采样周期；`Gov-Demo-01` 为一次性注入点，约 6s 后变「陈旧」属预期 |
| 注册表保存报 400 `TB 设备不存在` / `场景 … 中不存在节点` / `模型文件不存在` | 校验未过（不落盘、不建 TB 资产）：设备名以 TB 为准；`scene.nodeId` 需存在于场景 `nodes[]`（递归）；模型 URL 必须 `/models/...` 且文件在 `viewer\public\models\` |
| 注册表保存/删除报 502 `注册表同步失败` | TB REST 中途失败，注册表 JSON 未写入；修正 TB 后重试即可（按 `code` 复用 Asset，不会重复建） |
| 恢复场景快照报 400 `快照内容未通过当前 schema 校验` / 403 | 旧快照不兼容当前 schema，或属于其它租户（仅 superadmin 可跨租户恢复）；先 `GET /api/governance/versions/<id>` 查看内容 |
| 恢复注册表快照报 400 `仅支持查看，不支持恢复` | 设计如此：注册表需与 TB 资产/关系同步，请在注册表页手工修改或按快照内容重新 POST |
| 场景保存后 `version=null` / 规则保存提示未产生新快照 | 内容与最近一条同目标快照 sha256 相同（去重），属预期；改动任一字段再保存即可 |
| `governance:provision` 重复运行是否安全 | 幂等：规则按 id 合并不覆盖已有；注册表内容相同返回 `unchanged: true`；不新增 Asset/关系/快照。输出 `added` 非空表示有种子规则缺失被补回 |
| Studio 右侧没有「数据治理」页签 / 改了 `governance.mjs` 行为没变 | 硬刷新（Ctrl+F5）；`studio\server\*.mjs` 不被 Vite 热重载，停掉 5190 的 node 进程后重新 `npm run studio` |
| 分析接口返回 401 | Studio 未登录或会话过期：先登录 Studio（Cookie 只在 5190 域内有效）；脚本 / curl 调 `/api/analysis/*` 需带会话 Cookie，写方法还需 `x-dt-studio: 1` |
| 分析写接口返回 403 `FORBIDDEN_TENANT` / 读取返回 `restricted:true` 空集 | 当前身份不在 default 租户（`data/analysis/` 是 default 租户工作区）：切回 default 租户（superadmin 用 `POST /api/auth/switch-tenant {tenantId:'default'}`）；写操作还需 editor 及以上角色与 CSRF 头 |
| 保存告警规则 / 关注测点 / 钩子返回 400 | 校验未过（不落盘）：看 `errors[]` 中文原因——常见为 id 非法/重复、`device` 用了 `*` 或不存在、`outside/inside` 缺 `threshold2` 或 `threshold >= threshold2`、`forMs`/`windowMs` 越界、webhook 非回环地址或含凭据、脚本源码为空或超过 4000 字符 |
| `POST /api/analysis/run` 返回 502 或 `run.ok=false` | 看响应 `run.missingKeys`（规则/关注测点引用了 TB 中不存在的设备名）与 `run.fetchErrors`（TB 8080 不可达 / 登录失败）；修正后重试即可（已处理的点不会重放） |
| 告警规则不触发 / 一直 pending | ① 先确认 `gov_*` 有新鲜数据（`npm run governance:once` 或 governance worker 在跑；`Gov-Demo-01` 的 `pressure` 为原始遥测，需自行注入或由测试写入）；② 规则 `enabled`、`device`/`key` 完全一致；③ `forMs` 需要后续点的时间戳差 ≥ forMs 才会 firing（pending 阶段条件不再满足会回 idle）；④ `hysteresis` 让恢复更难（回差带内保持 firing）；⑤ 状态机按水位 `lastTs` 只处理 `ts > lastTs` 的新点，想重放历史可删除 `data\analysis\state.json` 中 `规则id@设备` 条目或推进时间戳 |
| 关注测点一直显示「陈旧」/「窗口内无数据」 | governance worker 没跑或 `gov_*` 未生成（先 `npm run governance:once` / `governance:run`）；或 `key`/`device` 写错；`w-demo-gov-temp` 依赖 `Gov-Demo-01` 的一次性演示点，约 20s 窗口过后即「无数据 / 陈旧」属预期；`stale` 阈值是 `max(3 × expectedIntervalMs, 5000)` |
| 钩子 webhook 保存报 400 或 `hookResults` 里 `ok:false` | webhook 仅允许 `http://127.0.0.1` 或 `http://localhost`（禁外部主机与凭据，3s 超时）；`ok:false` 表示本机目标未起 / 非 2xx，会记入 `hookFailures` 但不影响 `run.ok` |
| 钩子脚本报超时 / `require is not defined` | 沙箱为 `node:vm` 新上下文：仅 `event`（同 `alarm`，只读）、`log(...)`、`notify(...)`，无 `require`/`process`/`fetch`；单次执行上限 500ms（死循环会被超时终止并记失败），源码 ≤4000 字符 |
| `analysis:once` 退出码 1 / `analysis:run` 日志 `ok=false` | 看 stdout 最后一行 JSON 的 `missingKeys` / `fetchErrors`：TB 不可达或规则/关注测点里的设备名在 TB 不存在；`hookFailures > 0` 只表示钩子失败，不会让退出码非 0 |
| Studio 右侧没有「分析」页签 / 改了 `analysis.mjs` 行为没变 | 硬刷新（Ctrl+F5）；`studio\server\analysis.mjs` 不被 Vite 热重载，需重启 Studio（`npm run studio`）；页面数据以 `document.body.dataset.ana*` 与 `/api/analysis/*` 为准 |
| 仿真接口返回 401 | Studio 未登录或会话过期（Cookie 只在 5190 域内有效）；脚本 / curl 调 `/api/simulation/*` 需带会话 Cookie，写方法（PUT config/hooks、POST whatif）还需 `x-dt-studio: 1` |
| 仿真写接口返回 403 `FORBIDDEN_TENANT` / 读取返回 `restricted:true` 空集 | 当前身份不在 default 租户（`data/simulation/` 是 default 租户工作区）：切回 default 租户；写操作还需 editor 及以上角色与 CSRF 头；viewer 写返回 403 `FORBIDDEN` |
| 保存仿真配置 / 钩子返回 400 | 校验未过（不落盘）：看 `errors[]` 中文原因——常见为 场景 id 非法/重复、`dtMs` 须 500..60000 整数、`steps` 1..240、`targets` 1..4、`params.tau/gain/bias/min/max` 越界或 `max ≤ min`、`adjustments.drive` 与 `driveDelta/driveScale` 同用、`state:"off"` 与 `drive*` 同用、`thresholds` 超过 4 条或 `op/value/level` 非法、provider `url` 非回环地址、钩子 `on 仅支持 sim.alert / sim.run.completed`、webhook 非回环 |
| `POST /api/simulation/whatif` 返回 400 / 404 / 502 | 404「仿真场景不存在」；400「仿真场景已停用」/「仿真 provider 未启用」/「推演目标设备不存在」/「推演目标无 gov_* 遥测数据」（先 `npm run governance:once` 或让治理 worker / 网关在跑；或设备名/测点写错）/「缺少 scenarioId 或 scenario」；502 `PROVIDER_ERROR` 为外接 http 适配器失败（连接/超时/HTTP 非 2xx/响应长度或 `scenario[0]` 不符契约），502 `TB_ERROR` 为 TB 8080 不可达 |
| 推演结果告警数为 0 但场景曲线明显越限 | 预警口径：仅当场景穿越阈值、且基线未穿越或更晚穿越才记 `sim.alert`；基线本就越限、或起点已越限都不算穿越；可换更贴近现状的 `adjustments`（如 `driveDelta`）或调阈值 |
| 回放加载提示无数据 / 返回 400 | `key` 必须是 `gov_` 前缀测点且该设备在 TB 中存在；`from/to` 必须成对、窗口 ≥1000ms 且 ≤7 天；窗口内无 `gov_*` 点（先跑治理）；`limit` 须 2..5000 整数 |
| 回放时 3D 节点没有橙色高亮 / 没有浮动标签 | 设备在 `data/governance/registry.json` 中需绑定到当前打开的场景与存在的节点（`GET /api/simulation/bindings` 可查）；回放面板勾选「绑定场景高亮」；`data-scene-mismatch` 提示场景不一致时切到绑定场景；节点需在当前场景树可见 |
| Studio 右侧没有「仿真」页签 / 改了 `simulation.mjs` 行为没变 | 硬刷新（Ctrl+F5）；`studio\server\simulation.mjs` 不被 Vite 热重载，需重启 Studio（`npm run studio`）；页面数据以 `document.body.dataset.sim*` 与 `/api/simulation/*` 为准 |
| `verify:simulation` 失败常见原因 | 先确认 Studio 5190 / Viewer 5180 / TB 8080 在线、`logs\.tenant-password` 存在；查看 `logs\verify-simulation.*.log`（若不使用 `--log` 则看终端输出）；测试会自动备份并恢复 `data/simulation`、`data/governance`、`data/analysis`，失败中断后重跑前可先 `npm run simulation:provision` 补齐种子 |

## 下一步计划（P3）

- **P1 收尾（可选）**：Studio 增强撤销/重做、节点复制粘贴、批量映射间距参数、场景另存为对话框。
- **P2-M1 已完成**：2D 自由画布（moveable + selecto）、组件库、多测点绑定、overlay / screen 双模式。
- **P2-M2 已完成**：glTF/GLB 模型导入（模型库 + `gltf` builder + 容器缓存/多实例/失败兜底）、
  3D 辅助（剖切 / 标注 / 相机漫游 / 烟火雨粒子特效）、schema v1.2。
- **P2-M3 已完成**：Monaco 脚本动作（内联 + scripts 复用表）、Worker 沙箱执行（只读 ctx / 受控动作 /
  超时终止）、双端语法校验、Studio 调试面板；schema v1.3。
- **P3-M1 已完成**：孪生体语义层（类型/实例、三态属性、事件/行为、TB 设备映射、安全表达式、twin 绑定寻址、
  Studio 面板与 JSON 导入导出）；scene schema v1.4。
- **P3-AI 已完成**：统一 AI 侧栏（场景/大屏/脚本/诊断）、OpenAI 兼容服务端代理与 Key 掩码、
  Ajv + 语义校验 + diff 预览 + 确认应用、3D 构建失败回滚、本地 Mock E2E 33/33。
- **P2.5-M1 已完成**：2D↔3D 双向联动（选中总线、组件 click/hover 事件、`$selection` 跟随绑定、
  `selectNode/highlightNode/flyTo` 动作、脚本 `getSelection/setSelection`）；scene schema v1.5，
  联动示例 `linkage-demo.scene.json`，E2E 23/23。
- **P2.6-M1 已完成**：Studio 默认 3D+2D 同屏编辑（统一场景树、选择互斥、图层显隐、聚焦 2D 保留）、
  2D 资源库 v1（26 内置资源 + 搜索/拖拽 + 上传 API 与 SVG 消毒）；同屏 + 资源库 E2E 全过。
- **P4-M1 已完成**：3D 材质/特效编辑器 v1（材质库 + materialRef + 纹理库 + Inspector/NME/NPE 懒加载 +
  NPE 自定义粒子 + 后处理 + 三处 Monaco JSON 代码模式）；scene schema v1.6，E2E 42/42。
- **P4-M2 已完成**：动画时间线（节点/材质/相机/glTF 轨道 + 关键帧缓动 + load/click/select/script 触发 +
  Studio 预览/拖动/播放控制 + Monaco JSON 代码模式）；scene schema v1.7，E2E 46/46。
- **P4-M3 已完成**：Unity-like 编辑器 UX v1（工具栏/快捷键、多选与共享 gizmo、中央命令栈 Undo/Redo、
  基础 Play、底部 Console）；schema 保持 v1.7。
- **P4-M4 已完成**：组件化 Inspector + Prefab/模板 v1（组件列表/添加删除启用重置、多选批量、Runtime 组件门控、
  3D 子树模板 + 2D 组件组模板、ID/引用改写、缩略图与库 API）；scene schema v1.8，E2E 37/37。
- **P4-M5 已完成**：事件编排 v2 + 会话变量（8 类触发器、19 种动作、if/delay/sequence/emit/deviceRpc、
  低代码动作树 + Monaco 代码模式、变量面板、RPC 白名单、Play 调试、Runtime 异步执行与保护）；
  scene schema v1.9，E2E 30/30。
- **P4-M6 已完成**：发布中心 + Web 静态导出 v1（发布页签、固定白名单构建、实时日志、历史/下载/删除、
  场景+脚本+资源校验、runtime-config/manifest 注入、解压即静态托管）；E2E 25/25。
- **M1 接入扩展 已完成**：ThingsBoard IoT Gateway 路线接入 Modbus / OPC UA（MQTT 已有），
  开源模拟 PLC（jsmodbus / node-opcua）跑通「模拟设备 → 网关 → TB 设备遥测 → 3D 场景标签实时刷新」，
  新增「接入实验室 · 网关链路」仪表盘与 `verify:gateway` E2E（34/34）。
- **M2 模型格式扩展 已完成**：OBJ / STL / FBX（Babylon 9 内置 loader）、CAD STEP/IGES 离线转 GLB（occt-import-js CLI）、
  点云 PLY/PCD/LAS 轻量抽样渲染（自研解析，默认 15 万点/上限 200 万点）；schema v2.0（向后兼容），Studio 模型库/Inspector
  与 Runtime 共用加载路径，`verify:models` E2E（上传校验/解析器单测/CAD CLI/Runtime/Studio）。长期顺序下一棒：数据治理 → 分析 → 仿真。
- **M3 数据治理 已完成**：服务端预处理层（`studio/server/governance.mjs` 零依赖 + `tools/governance-worker.mjs` +
  `scripts/provision-governance.mjs`）——可配置规则管线（单位换算 → 时间戳对齐/去重 → 异常值 → 死区）→ 回写 TB 同设备 `gov_<key>` 并保持原始遥测不动；
  质量统计（缺失率/异常率/死区率/陈旧）；TB 原生 Asset + Contains 关系 + 资产注册表；场景/规则/注册表版本快照与场景/规则恢复；
  Studio「数据治理」页签；`verify:governance` E2E（68/68），全量回归 23/23 PASS（见 `logs\regression\summary.txt`）。
- **M4 分析 已完成**：服务端分析层（`studio/server/analysis.mjs` 零依赖 + `tools/analysis-worker.mjs` + `scripts/provision-analysis.mjs`）——
  阈值告警规则 + 状态机（idle → pending → firing → resolved，数据时间戳水位幂等、forMs、回差）；关注测点滑动窗口统计（均值/最值/总体标准差/斜率/变化率）+
  z-score / 突变异常检测 + 线性回归外推 / MA5 + 陈旧判定；告警事件 → 钩子编排（notify / 回环 webhook / vm 沙箱脚本）；
  Studio「分析」页签（告警 / 趋势 / 规则 / 事件）；MCP 只读 `analysis.query`（19 工具）；只读 TB 与 `gov_*`、不改治理数据、default 租户隔离；
  `verify:analysis` E2E（80/80），全量回归 24/24 PASS（见 `logs\regression\summary.txt`）。
- **M5 仿真 已完成**：服务端仿真层（`studio/server/simulation.mjs` 零依赖 + `scripts/provision-simulation.mjs`）——
  What-if 推演（一阶惯性模型 thermal / speed / pressure，基线 = `gov_*` 现状 + 近窗斜率反推驱动，调整 `state` / `drive|driveDelta|driveScale` / `params`，
  输出基线 vs 场景曲线、终值 / Δ / Δ% / 最大偏差 / 阈值穿越 / 预警）；离线回放（只读 `gov_*` 历史序列抽稀 + `governance/registry.json` 绑定，
  驱动 Studio 3D 节点橙色高亮 + 浮动读数标签，播放 / 暂停 / 停止 / 1–8 倍速 / 拖动）；外接 HTTP 适配契约 `dt-simulation-adapter/v1`（仅回环，FMU 经网关）；
  事件钩子（`sim.alert` / `sim.run.completed` → notify / 回环 webhook）；Studio「仿真」页签（推演 / 回放 / 配置）；
  只读 TB 与 `data/governance/registry.json`、产物只写 `data/simulation/`、default 租户隔离；
  `verify:simulation` E2E（183/183），全量回归第 8 轮 25/25 PASS（见 `logs\regression\summary.txt`、归档 `logs\regression-summary.round8-pass.txt`）。
- **视觉轨 ① 动画 v2 已完成**：schema v1.7 向后兼容扩展（`blend / layer / markers`、`interp: spline`、4 种新缓动、
  `playAnimation` 的 `weight / speed`），`timeline.js` 按属性通道捕获基线并分层合成（replace / additive + weight）；
  Studio「动画」页签新增混合/合成层/插值/标记区与预览标记提示，Runtime 播放头穿过标记时经事件动作执行
  toast / highlightNode / playAnimation / script；示例 `animation-v2-demo.scene.json`，
  `node tools/verify/verify-animation.mjs` E2E 91/91 PASS，全量回归第 10 轮 25/25 PASS
  （见 `logs\regression\summary.txt`、归档 `logs\regression-summary.round10-pass.txt`）。
- **视觉轨 ② 粒子增强 已完成**：schema v2.0 向后兼容扩展（`effects[]` 的 `colors / lifetime / size / emitRate / maxParticles /
  direction / spread / gravity / blendMode` 可选覆盖 + 新预设 `smokePlume / flow / alarmPulse`），内嵌生成贴图（零外部资源）、
  `enabled:false` 延迟构建、低/高质量档位；新增 `effect` 动作（激活 / burst / 强度 / 发射率 / 改色 / `param`+`value|valueExpr` 映射）
  贯通事件、编排、动画标记与脚本 `ctx.effect`；Studio「特效」页签预设一键添加 + 参数控件 + 实时预览 + 代码模式校验；
  示例 `effects-demo.scene.json`，`node tools/verify/verify-effects.mjs` E2E **81/81 PASS**，全量回归第 11 轮 **26/26 PASS**
  （日志 `logs\verify-effects-summary.txt`、回归见 `logs\regression\summary.txt`、归档 `logs\regression-summary.round11-pass.txt`）。
- **视觉轨 ③ 光照 / 阴影 / 渲染质量 已完成**：schema v2.0 向后兼容扩展（全部可选）——`environment.ibl`（5 个程序化全景预设 + 强度/旋转/模糊/尺寸）、
  `environment.shadows`（5 种 filter / quality / mapSize / bias / normalBias / blur / 淡出 / 半透明）、三灯 `enabled`/`specular`（点光 `range`）、
  `glow.blurKernelSize/samples`、`postProcessing` 增 `samples`(MSAA)/`fxaa`/`sharpen`/`imageProcessing.contrast`；
  渲染质量档位 `?renderQuality=low|high` + Studio 环境/相机页签下拉（不写场景）；Studio 新增 27 个渲染控件 + 语义校验（1 error + 4 warnings，前后端同源）；
  示例 `render-demo.scene.json`，`node tools/verify/verify-render.mjs` E2E **76/76 PASS**，全量回归第 12 轮 **27/27 PASS**
  （见 `logs\regression\summary.txt`、归档 `logs\regression-summary.round12-pass.txt`）。
- **下一步（建议队列）**：能力轨（接入 → 模型格式 → 数据治理 → 分析 → 仿真）已闭环、视觉轨 ① 动画 v2、② 粒子增强、③ 光照 / 阴影 / 渲染质量已完成，继续**视觉轨**：
  ④ 自定义 shader（NodeMaterial / 片段着色器编辑）→ ⑤ 打包（Windows EXE Tauri，复用 Web 产物与 runtime-config 约定），随后 Android / iOS 分批接入；再评估 LogicFlow。
- **P3-M2（后续）**：LogicFlow 可视化逻辑编排 —— 把绑定/事件/孪生体行为（超温 → 停机/通知）节点化，
  复用 P3-M1 模型与 P2-M3 脚本沙箱执行；可在编排节点中调用 P3-AI 生成脚本/场景片段。
  随后做场景/组件模板发布与版本化。
- **P3 后续**：孪生体业务属性回写 TB 服务端属性、告警中心联动；此后 SeaweedFS 资源库、Keycloak SSO、FMPy 仿真接入。
- **告警闭环**：ThingsBoard 告警规则（温度 > 90 触发 ALARM）→ events 面板 toast/告警列表联动（脚本动作可
  直接读取 alarm 并驱动 setNodeProperty）。
- **双向控制**：3D 点击设备 → RPC 控制面板（启停），走 TB RPC API（MQTT `v1/devices/me/rpc/request`）。
- **大屏化**：TB 仪表盘全屏模式（`/dashboards/{id}?showTitle=false`），或 Studio 导出的独立大屏外壳。

## 品牌标识：OpenDigitalTwinStudio（2026-12-17 统一改名）

平台对外可见的名称 / 标识统一为「**OpenDigitalTwinStudio**」（品类描述保留「数字孪生」）。本次只改**品牌自称**，不改**技术标识**。
（改名链路：原始「数字孪生」→ 过渡名「航天云网」→ 现行「OpenDigitalTwinStudio」；TB 侧旧标题已全部清理，`scripts/provision.mjs` 支持对历史标题就地改名。）

| 位置 | 原始名称 | 现行名称 |
|---|---|---|
| Studio 页面标题 | `数字孪生 Studio · 编辑器 v0` | `OpenDigitalTwinStudio · 数字孪生平台 Studio` |
| Studio 顶栏 / 登录页品牌 | `数字孪生 Studio` | `OpenDigitalTwinStudio 数字孪生平台` |
| Studio 发布默认名 | `数字孪生大屏` | `OpenDigitalTwinStudio 大屏` |
| Runtime 页面标题 | `数字孪生 · 工厂产线 MVP` | `OpenDigitalTwinStudio · 数字孪生 Runtime` |
| Runtime HUD 标题 | `数字孪生 · 工厂产线` | `OpenDigitalTwinStudio · 工厂产线` |
| AI 助手自称（场景 / 大屏 / 脚本 / 诊断） | 数字孪生 Studio | OpenDigitalTwinStudio 数字孪生平台 |
| `scene.schema.json` 描述 | 数字孪生 Runtime 场景定义 | OpenDigitalTwinStudio 数字孪生平台 Runtime 场景定义 |
| MCP Server 描述与对外 instructions | 数字孪生平台 MCP 接口 | OpenDigitalTwinStudio 数字孪生平台 MCP 接口 |
| TB Widget 类型名 | `数字孪生 3D 视口` | `OpenDigitalTwinStudio 3D 视口`（FQN `tenant.dt_twin.twin_3d` 不变） |
| TB Widgets 包标题 | `数字孪生` | `OpenDigitalTwinStudio`（别名 `dt_twin` 不变） |
| TB 大屏标题 | `数字孪生 MVP 大屏` | `OpenDigitalTwinStudio MVP 大屏`（历史大屏已清理，`scripts/provision.mjs` 现支持就地改名） |

**刻意保留的技术标识**（改动会破坏兼容或既有数据）：npm 包名 `digital-twin-mvp` / `dt-studio` / `dt-viewer` / `digital-twin-mcp`、
请求头 `x-dt-studio`、会话 Cookie `dt_studio_sid`、Monaco 模型 URI `inmemory://dt-studio/…`、Widget 别名与 FQN、
仪表盘 `name`、目录路径（`D:\digital-twin-mvp`）、场景 / 设备 / 快照 id、审计与日志文件名。

- **验证**：改名后 `bash tools/regression/run-regression.sh` 第 13 轮（过渡名）**27/27 PASS**（归档 `logs\regression-summary.round13-pass.txt`）；
  现行名替换后第 14 轮 **27/27 PASS**（`logs\regression\summary.txt`，归档 `logs\regression-summary.round14-pass.txt`）；
  截图 `logs\brand-studio-login.png`、`logs\brand-viewer-hud.png`。
- **环境事件（与改名无关）**：改名期间 TB 容器主进程变为 zombie、宿主 8080 无响应（`docker restart` 报
  `container … is zombie and can not be killed`），经重启 Docker Desktop + `docker compose up -d` 重建 TB 容器后恢复（数据卷未动）。
- **注意事项**：品牌名为可配置文本，若需再改名，按上表逐项替换即可（技术标识不受影响）；对外商用前请自行确认名称的商标与授权。

## Studio 静态演示版（GitHub Pages，无后端服务）验证（2026-12-18）

需求：GitHub Pages 只能托管静态文件，在线体验改为「纯静态页面展示」，不部署任何服务端（用户明确忽略云服务器）。

- **实现**：
  - 编译期开关 `__DT_DEMO__`（`studio/vite.demo.config.js` 为 `true`，`vite.config.js` 为 `false`）+ `studio/src/editor/demoEnv.js`（`IS_DEMO` / `viewerBaseUrl()` / `demoLocalSceneUrl()` / `mapAssetUrls()`）；
  - 浏览器内演示后端 `studio/src/demo/demoBackend.js`（`main.js` 在演示构建中把 `/api/*` 的 `fetch` 路由到它）：自动演示管理员登录；精选 9 个示例场景（`factory`、`plant-factory-demo`、`waterplant`、`gateway-lab`、`render-demo`、`screen-2d-demo`、`animation-v2-demo`、`effects-demo`、`model-formats`，排除 jijing-* / campus 等）；模型库 = 45 个 git 公开模型，纹理 = 5 张公共纹理；场景读写 `localStorage`（`odts-demo:scene:<file>`，含 Play 草稿 `__play-draft.json`）；治理 / 分析 / 仿真 / 发布 / AI / 上传 / 孪生体等返回明确中文提示（`ok:false` + 原因）；
  - 子路径资源策略：Studio 部署在 `/studio/`，编辑器内部把 `/models/`、`/assets/` 改写为 `../models/`、`../assets/`，保存 / 导出 / Play 草稿落盘时转回规范 `/models/`、`/assets/`；Runtime `viewer/src/runtime/loadScene.js` 新增 `demo-local:<file>`（读 `localStorage`，未保存的示例名回退静态 `scenes/<file>`），并把资产 URL 深度相对化（同时修复站点部署在子路径时材质纹理 404）；
  - Play 与「打开 Runtime 预览」在演示版指向同源站点根 Runtime（`?demo=1&scene=demo-local:...`）；顶栏标注「静态演示版 · 无后端服务」，隐藏退出按钮；
  - 构建：`npm --prefix studio run build:demo` → `studio/dist-demo/`（约 40 MB，已 gitignore）；`pages.yml` 触发路径加 `studio/**`，构建后合并到 `viewer/dist/studio/`；`ci.yml` 增加演示版构建步骤。
- **过程中发现并修复的真实缺陷**：
  1. `validateNow` 把材质 `textures` 里的数值参数（`uScale` / `vScale` / `scale`，如 `plant-factory-demo` 的 `uScale:64`）当纹理路径报「纹理路径不合法」→ 仅校验字符串项（`missingMaterialTextures` / `textureExists` 同步加类型保护）；
  2. 演示版 schema 校验：编辑器内部 `../assets/...` 不匹配 schema 的纹理 pattern → 校验前先转回规范形态再做 Ajv 校验；Runtime `loadScene.js` 改为「先按规范形态校验、再相对化」；
  3. 公开示例模型 `plant-floor-f1..f6.glb` 的 `scenes[0].nodes` 含越界节点索引（Babylon 报 `Failed to find index` 并回退占位体）→ 修正 6 个 GLB 的 JSON chunk，同步更新演示模型表字节数；`node tools/check-public-assets.mjs` 全部通过。
- **验证**：
  - 新增 `tools/verify/verify-pages-studio-demo.mjs`（独立套件，不在 `run-regression.sh` 内，无需 Docker / 服务）：本机静态服务器模拟 Pages 子路径 `/OpenDigitalTwinStudio/`（`/studio/*` → `studio/dist-demo`，其余 → `viewer/dist`，无任何 `/api` 后端），无头 Chrome 全流程 **24/24 PASS**（`logs/verify-pages-studio-demo.json`，截图 `logs/pages-studio-demo.png`、`logs/pages-studio-demo-play.png`、`logs/pages-studio-demo-runtime.png`）：自动登录、9 个内置场景、模型 45 / 纹理相对路径、plant-factory 加载校验 0 错误 0 警告、编辑保存落 localStorage 规范路径、另存为、刷新保留、未支持能力中文提示、Play（iframe `sceneReady`，停止后草稿删除）、Runtime 直开 `demo-local:`（模型/纹理 200，0 console 错误）、`demo-local:` 回退静态场景、全程真实 `/api` 请求 0、console 错误 0、4xx/5xx 0。
  - 全量回归：第 15 轮 22/27，`verify-twin` / `verify-gateway` / `verify-governance` / `verify-analysis` / `verify-simulation` 失败全部指向 ThingsBoard `/login` 超时（容器再次僵死：日志停更、`docker restart` 卡住），证据归档 `logs/regression-summary.round15-fail-tb-hang.txt` 与 `logs/regression/round15-fail-tb-hang/`；重启 Docker Desktop（数据卷未动）→ `docker compose up -d` → `/login` 200 → `docker restart dt-tb-gateway` 后，第 16 轮 **27/27 PASS**（归档 `logs/regression-summary.round16-pass.txt`），回归噪声文件已 `git restore`。

## 视觉轨 ④ 自定义片段着色器验证（2026-12-21，schema v2.0 兼容扩展 `materials[].shader`）

无头 Chrome 脚本 `tools/verify/verify-shader.mjs` **49/49 PASS**（Studio 5190 + 服务端 API + Runtime 5180；
跨材质编辑回归断言；已加入 `tools/regression/run-regression.sh`，回归 27→28 套）。

- **实现**：
  - schema：`viewer/public/schemas/scene.schema.json` 新增 `$defs.materialShader`（`enabled / preset ≤40 / fragment 1~6000 / uniforms ≤16`，`additionalProperties:false`）与 `$defs.shaderUniform`（`float/vec2/vec3/vec4` + `value` 长度 `if/then` 约束），挂在 `materialLibraryItem.properties.shader`（向后兼容扩展，旧场景无影响）；
  - 纯函数模块 `viewer/src/runtime/shaderSource.js`（无 Babylon 依赖）：内置顶点模板 `SHADER_VERTEX_SOURCE`、片段前缀 `SHADER_FRAGMENT_PRELUDE`（9 个内置 uniform：`uTime/uBaseColor/uEmissiveColor/uAlpha/uMetallic/uRoughness/uCameraPos/uAlbedo/uHasAlbedo`；5 个 varying：`vUV/vNormalW/vPositionW/vPositionL/vNormalL`；辅助函数 `dtHash21/dtNoise21`）、`buildFragmentSource`、`parseUniformDeclarations` / `declaredCustomUniforms`、`resolveShaderUniforms`、`validateCustomShader`（预处理指令 / 括号配平 / `void main()` / `gl_FragColor` / 禁止 `varying/attribute/gl_Position` / 内置 uniform 不可重声明 / 自定义 uniform 仅 `float|vec2|vec3|vec4` 非数组 / 类型与值一致性 / 未配置按 0 warning / 未声明忽略 warning）、8 个预设 `SHADER_PRESETS`（scanline 扫描线、hologram 全息投影、pulse 能量脉冲、hazard 警戒条纹、fresnel 边缘光、dissolve 溶解、grid 数据网格、plasma 等离子流动）与 `SHADER_TEMPLATE`；
  - Runtime：`viewer/src/runtime/customShader.js`（`isShaderActive`、`createCustomShaderMaterial`：`ShaderMaterial` + 内置顶点模板 + 用户片段；每材质独立 1×1 白色占位贴图；`scene.__dtShaderMats` + 单一 `onBeforeRenderObservable` 逐帧推进 `uTime` / 同步 `uCameraPos`；`metadata={dtShader,dtShaderPreset}`、`__dtUniforms`、`__dtTime` 诊断字段；校验失败/构建异常 `console.warn` 回退默认材质）；`materials.js` 的 `createMaterialFromDef` 在 PBR/Standard/NodeMaterial 之前分流；
  - Studio：`studio/src/editor/store.js` 新增 `createShaderMaterialFromPreset`（id `mat-shader-<key>` 去重、引用选中节点）、`setMaterialShaderEnabled`、`applyMaterialShaderPreset`、`applyMaterialShaderFragment`（按源码重建 uniform、同类型保留旧值、源码与预设不一致置 `custom`，校验失败不写入）、`setMaterialShaderUniform`（`normalizeUniformValue`）、`clearMaterialShader`；`applyMaterialJson` 与 `validateNow` 追加 `validateCustomShader`；`MaterialPanel.vue` 在纹理区之后新增「自定义着色器 Shader」区（8 个预设新建按钮 `mat-shader-new-*`、启用 `mat-shader-enabled`、移除 `mat-shader-clear`、预设徽标/下拉 `mat-shader-preset-badge` / `mat-shader-preset-select`、源码 `mat-shader-fragment` + 应用 `mat-shader-apply` + 草稿状态 `mat-shader-dirty`、错误/警告 `mat-shader-errors` / `mat-shader-warnings`、参数区 `mat-shader-uniforms` 行 `data-shader-uniform`，vec3 且名称含 color 额外渲染色板 `mat-shader-uniform-<name>-color`）；`styles.css` 新增 `.shader-*` 样式与 .mat-swatch 着色器标识；
  - 服务端：`studio/vite.config.js` 的 `validateSceneSemantics` 材质循环追加 `validateCustomShader`（与 Studio / Runtime 同源）；`/api/scene/validate` 返回 `/materials/<id>/shader...` 的 errors / warnings；保存 `/api/scene` 有 error 即 400；
  - 示例场景：`viewer/public/scenes/shader-demo.scene.json`（version 2，10 节点：`ground` + 8 个预设箱体/等离子储罐 + 1 个 `enabled:false` 停用对照 PBR 箱；9 个材质含 `mat-shader-disabled`；事件 `shader-demo-hint` toast）；`validate:scene` OK；`studio/src/demo/demoBackend.js` `RAW_SCENES` 白名单收录（静态演示版内置示例 9→10）；README / CHANGELOG / `docs/editor-fields.md`（第 26 节）同步。
- **过程中发现并修复的真实缺陷**：
  - Studio 编辑态重建任意一个着色器材质后，**其余 7 个着色器物体在视口消失**（`verify-shader` 截图对比发现）。根因：`customShader.js` 把 1×1 白色占位 `RawTexture` 缓存在 `scene.__dtShaderFallbackTex` 共享，而 `EditorScene.applyLibraryMaterial` 重建材质用 `old.dispose(false, true)`（forceDisposeTextures=true），共享占位贴图被一并 dispose，其它 ShaderMaterial 的 `uAlbedo` 失效。修复：`fallbackAlbedoTexture(scene)` 改为**每材质独立创建**；`verify-shader` 增加回归断言「编辑重建 `shader-grid` 材质后，其余 7 个着色器材质仍为 `ShaderMaterial`、`isReady(mesh)===true` 且 `getActiveTextures()` 无 `isDisposed()`」。
  - 测试环境经验：`selectNode(id)` 会把右侧切到「节点」页签（材质面板 Shader 区卸载），脚本需重新 `clickTab('材质')`；CDP `returnByValue` 对 Vue reactive Proxy（`shader.uniforms`、Monaco 错误列表）序列化为 `{}`，须在页面内 `JSON.parse(JSON.stringify(...))`；5180 由 `scripts/serve-viewer.mjs` 服务 `viewer/dist` 静态目录，**新增/修改场景或 viewer 代码后必须 `npm --prefix viewer run build`**，否则 5180 取不到新场景（回退 index.html 导致 JSON 解析失败）；自定义 uniform 色板仅在 `type==='vec3'` 且名称含 `color` 时显示（如 `uTintColor`）。
- **验证（`verify-shader.mjs` 49/49）**：
  - Studio：`?scene=shader-demo.scene.json` 加载、schema v2.0 校验 0 错误 0 警告、9 材质（9 个含 shader / 8 个启用）、视口 8 节点为 `ShaderMaterial` 且 preset 元数据对应、停用对照回退 `PBRMaterial`；8 个预设按钮 + 9 行材质；`mat-shader-scanline` 回显源码/启用/徽标/4 个 uniform 行/`uDensity=18`/色板。
  - 交互：新建 hazard 预设材质（`mat-shader-hazard-2` 去重、自动引用 `shader-grid`、uniform 4 个、视口 `uStripeScale=6`）；切预设 plasma（uniform/fragment 同步、视口 `uScale=3`）；应用自定义源码（`uTintColor` / `uGain` 自动识别、preset→`custom`、参数区出现色板与分量）；非法源码（`#define` 预处理指令）被拒且草稿保留/显示错误/`dirty=有未应用的修改`，恢复后重应用错误清除；修改 `uGain=2.5`、`uTintColor[0]=0.9`、色板 `#ff8800` → state 与视口 `__dtUniforms` 同步（`[1,0.533,0]`）；**其余 7 个着色器材质仍就绪、贴图未释放**；停用→视口 PBR、再启用→Shader；移除着色器→字段删除、`mat-shader-empty` 出现、视口 PBR。
  - 代码模式：JSON 回显 `shader/scanline/gl_FragColor`；拒绝缺 `gl_FragColor`、花括号不配平、uniform 类型不一致（`uDensity` vec4）3 类非法 JSON；合法 JSON 应用成功。
  - 服务端 `/api/scene/validate`：正例 valid；缺 `gl_FragColor` → `path=/materials/mat-shader-scanline/shader/fragment`；`uFrequency` 类型不一致 → path 含 `uFrequency`；grid 追加未声明进 `uniforms` 的 `uExtra` → valid 且 warnings 含「按 0 处理」。
  - Runtime：`?demo=1&scene=/scenes/shader-demo.scene.json` 就绪、场景 v2 / 9 材质、8 预设节点均 `ShaderMaterial && dtShader && preset 对应 && isReady`、`ShaderMaterial` 实例数 13 === `scene.__dtShaderMats.length`、停用对照回退 PBR（#B87333）、`uDensity=18` / `uProgress=0.62` / hologram `alpha 0.86` 且双面渲染、截图 `logs\verify-shader-runtime.png` 画面正常（mean 97.4 / brightFrac 0.97）、800ms 后 `__dtTime` 递增（1.95→2.89）、零 `console.error`/未捕获异常。
  - 截图：`logs\verify-shader-studio-panel.png`、`logs\verify-shader-studio-custom.png`、`logs\verify-shader-code-mode.png`、`logs\verify-shader-runtime.png`。
  - 静态演示版：`node tools/verify/verify-pages-studio-demo.mjs` **24/24 PASS**（`logs/verify-pages-studio-demo.json`；场景下拉 10 个精选示例含 `shader-demo.scene.json`，`logs/verify-pages-studio-demo.round18.log`）。
  - 全量回归：第 18 轮 **28/28 PASS**（`logs/regression/summary.txt`，归档 `logs/regression-summary.round18-pass.txt`），噪声文件已 `git restore`。
  - 回归过程中的环境问题（非产品/测试缺陷）：本机另一会话的静态预览进程曾占用 8080 导致 ThingsBoard 端口未绑定（Docker Desktop 重启后容器端口映射失效，`docker restart` 卡住 → 重启 Docker Desktop 恢复），TB 恢复后 `verify-mcp/verify-twin/verify-release/verify-simulation` 重跑通过；`verify-governance/verify-analysis` 因持续喂数的 `simulator/plc/modbus-sim.mjs` + `opcua-sim.mjs` 未常驻而报 stale（常驻后通过）；`verify-gateway` 因 `dt-tb-gateway` 容器累计旧日志（含重启期间 paho 重连 traceback）撑爆 `docker logs --tail 5000` 的 1MB 缓冲导致日志窗口截断误判（`docker compose -f deploy/gateway/docker-compose.yml up -d --force-recreate` 换新日志窗口后通过）。
- **限制**：仅片段阶段 GLSL（顶点模板固定）、自定义 uniform 仅 `float/vec2/vec3/vec4` 且为静态参数（未接遥测/孪生体属性/事件驱动）、不支持数组与自定义 sampler、无预处理指令、不做 GLSL 完整编译（语法错误时 WebGL 编译失败回退默认材质并 `console.warn`）、不参与 PBR 光照/阴影/IBL。

## P3-M2 LogicFlow 可视化逻辑编排画布验证（2026-12-22，schema v1.9 兼容扩展 `orchestrations[].layout`）

无头 Chrome 脚本 `tools/verify/verify-orch-flow.mjs` **27/27 PASS**（Studio 5190 + 服务端 API；
已加入 `tools/regression/run-regression.sh`，回归 28→29 套）。

- **方案与取舍**：把事件编排 `orchestrations[]` 渲染为 LogicFlow 节点图（触发 → 动作，if 分 then/else，sequence 子序列），
  作为「事件编排」页签顶部的总览与布局画布；**结构与语义编辑仍由既有动作树 / 代码模式完成**，画布只做展示、选中联动、
  拖拽坐标持久化与模板新建；不引入新后端、不改 Runtime 执行语义（`layout` 仅编辑器布局，Runtime 忽略）。
- **依赖**：`studio/package.json` 新增 `@logicflow/core@2.2.5`（MIT，精确版本，+10 packages；依赖 preact/mobx5/lodash-es 等均为包内自带）。
- **实现**：
  - 纯函数图模型 `studio/src/editor/orchFlow.js`（无 DOM / LogicFlow 依赖）：`ORCH_FLOW` 常量、`orchNodeId(orchId,key)`、
    `triggerSummary` / `actionSummary`（节点摘要，32 字符截断）、`buildOrchGraph(orchestrations)`（顶层顺序串联；if 分 `then`/`else`
    带标签边，空分支 fall-through 落到下一动作，分支出口汇合；sequence 子列表展开；边 `source=>target` 去重）、
    `autoLayoutOrch(graph)`（最长路径分层：trigger=第 0 列，按编译块纵向分块，同列冲突顺延）、`validFlowPosition`、
    `buildOrchFlowData(orchestrations)`（坐标优先 `orch.layout[key]`，否则自动布局；输出 LogicFlow `nodes/edges` 与 `stats`）；
  - 画布组件 `studio/src/components/OrchFlowCanvas.vue`：`new LogicFlow({...})`（深色点阵网格、`edgeType:'polyline'`、禁用边调整/节点缩放旋转/文本编辑/锚点、
    `guards.beforeDelete=()=>false` 禁止删除节点连线、`stopScrollGraph/stopZoomGraph` 由按钮控制缩放）；
    自定义 `HtmlNode` / `HtmlNodeModel`（`orch-node`，重写 `setHtml` 每次清空重建 DOM，避免默认 append 重复）；
    事件 `node:click` / `edge:click` → `emit('select', orchId)`，`node:drop` → `setOrchFlowPosition(orchId, key, x, y)`；
    视口 `fitView(16,16)` / `zoom(clamp(cur×factor, 0.2, 2.2))` / 重渲染时还原 `graphModel.transformModel` 四字段；
    内容签名未变时跳过重绘；`ResizeObserver` 同步尺寸；全屏浮层 `.expanded`（`z-index:400`）双 rAF 后 resize+fit；卸载时 `lf.destroy()`；
  - 模板 `studio/src/editor/defaults.js`：`ORCH_FLOW_TEMPLATES`（`overheat` 遥测超温 → 高亮 + 告警、`click-sequence` 点击 → 延时序列、
    `alarm-branch` 变量告警 → if/else 分支，含变量 `alarmOn`）与 `findOrchFlowTemplate(key)`；
  - Store `studio/src/editor/store.js`：`addOrchestrationFromTemplate(key)`（模板变量按 name 去重补建）、
    `setOrchFlowPosition(orchId, key, x, y)`（取整、有限校验、同值不写、撤销标签「编排画布拖动 <id>」）、
    `clearOrchestrationLayout()`（删除全部 `layout`，撤销标签「编排画布自动重排」）；三者经 `App.vue` 暴露到 `window.__DT_STUDIO__`；
  - 面板 `studio/src/components/OrchestrationPanel.vue`：标题下方新增 `orch-flow-card`（3 个模板按钮 `orch-flow-tpl-*` + 画布组件，
    `:selected-id` 与 `@select` 联动编排列表与右侧编辑区）；`studio/src/styles.css` 追加全局 `.orch-flow-node*` 节点样式
    （kind-trigger 绿 / kind-if 黄菱点 / kind-seq 紫 / action 蓝、`.disabled` 半透明、`.current` 蓝色高亮框）与 `.lf-graph` 透明背景覆盖；
  - schema：`viewer/public/schemas/scene.schema.json` 的 `$defs.orchestration.properties` 新增可选 `layout`
    （`additionalProperties: { type:object, required:['x','y'], additionalProperties:false, properties:{x:number,y:number} }`）；
    `npm --prefix viewer run build` 同步 dist 内 schema。
- **过程中发现并处理的问题**：
  - **修改 schema 后必须重启 Studio 开发服务器**：`studio/vite.config.js` 在启动时 `ajv.compile(JSON.parse(readFileSync(SCHEMA_PATH)))`，
    热更新不会重载 schema → 保存时服务端报 `/orchestrations/0 must NOT have additional properties`（浏览器端 Ajv 读的是新 schema 无错）。
    重启 vite 后保存通过（`SAVE r:true`）。这是测试/运行环境注意事项，不是产品缺陷；
  - **CDP `returnByValue` 对 Vue reactive Proxy 序列化差异**：把 `orch.layout` 直接 return 会被序列化成 `{}`，页面内 `JSON.stringify` 后才是真实值
    （`{"trigger":{"x":223,"y":322}}`）——验证脚本统一在页内 `JSON.stringify` 再返回（与视觉轨 ④ 经验一致）；
  - 测试场景的既有无关 warning：`factory.scene.json` 派生场景带 `/ui/components/image-1` warning，模板断言只检查
    `/orchestrations|/variables|/orchestrationConfig` 路径下无 warning；
  - 边标签（`then` / `else` / `sequence`）在 LogicFlow 渲染为 SVG `text`（`.lf-edge text` / `.lf-text`），断言用合并选择器。
- **验证（`verify-orch-flow.mjs` 27/27）**：
  - 场景：`factory.scene.json` 派生 `orch-flow-e2e.scene.json`（v1.9）：`orch-if`（变量 `flagOn` rising → if `variables.flagOn == true` then/else toast → 汇合 toast）、
    `orch-seq`（遥测 `Pump-01 temperature > 50` rising → sequence[delay, toast] → highlightNode）、`orch-off`（禁用 click → toast）；
    共 3 编排 / 12 节点 / 10 连线；
  - 渲染：`orch-flow-card` / `svg.lf-graph` / 节点 12（trigger 3 / if 1 / seq 1 / action 7，禁用编排 2 节点 `.disabled`）/ `.lf-edge` 10 /
    统计「3 编排 · 12 节点 · 10 连线」/ 边标签含 `then` `else` `sequence` / 全部节点在画布内 / `.lf-graph` 背景透明；
    自动分层几何 5 项（if 在 trigger 右、分支在 if 右、then 在 else 上、汇合在分支右、sequence 逐列）；
  - 交互：点击 `orch-seq::trigger` → `.orch-row.active=orch-seq`、当前节点高亮 5 个均属 orch-seq、编辑区 id 回显；
    拖拽 `orch-if::0` → `layout['0']={x:484,y:134}`、Undo 标签「编排画布拖动 orch-if」、深度 +1；松手 500ms 不回弹；
    Undo 移除 layout / Redo 恢复同坐标；「自动重排」→ 全部 layout 为 null、撤销标签「编排画布自动重排」、节点仍 12；Undo 自动重排恢复 layout；
    缩放＋（节点宽 63.1→74.1）/－（→62.7）；全屏放大 1558×834 节点仍 12、按钮变「还原」；还原 385×300；「适应」全部节点回可视区；
  - 模板：①overheat → 4 编排、「遥测超温告警」telemetry `highlightNode,toast`、自动选中、节点 15、0 error；②click-sequence → 5 编排、
    「点击延时序列」sequence `delay,highlightNode,toast`、节点 20；③alarm-branch → 6 编排、「变量告警分支」variable、自动补建变量
    `alarmOn:boolean:false`（与预置 `flagOn` 共 2 个）、if 节点 2 个、边标签含 then/else、节点 24、0 error 且编排/变量无 warning；
    重复新建 alarm-branch → 7 编排、`alarmOn` 仍 1 个；
  - 持久化：模板后再次拖拽 `orch-seq::0` → `layout['0']={x:357,y:224}`；`saveScene()` 成功（`已保存 orch-flow-e2e.scene.json（public + dist）`）；
    磁盘回读 7 编排 / 2 变量 / `orch-if.layout['0']={x:484,y:134}` / `orch-seq.layout['0']={x:357,y:224}`；
    服务端 `/api/scene/validate` `valid:true`；重载场景后 `layout` 保留、画布「7 编排 · 28 节点 · 22 连线」；
  - 截图：`logs\p3m2-orch-flow-canvas.png`、`logs\p3m2-orch-flow-dragged.png`、`logs\p3m2-orch-flow-expanded.png`、`logs\p3m2-orch-flow-all-templates.png`；
  - 构建：`npm --prefix studio run build`、`npm --prefix studio run build:demo`、`npm --prefix viewer run build` 均成功。
- **限制**：画布不支持连线增删/结构编辑（走动作树与代码模式）；仅持久化节点坐标，不持久化视口缩放/平移与全屏状态；
  拖动单个节点后其它自动布局节点不自动避让可能重叠（「自动重排」恢复）；节点仅一行标题 + 一行 32 字符摘要；
  未做节点虚拟化，适用于数十个编排以内的场景。
- **全量回归（2026-12-22 晚，29/29 项 = 27 套验证 + viewer/studio 2 个构建，全绿）**：
  - 本轮环境三轮障碍与处理：① Docker Desktop Hyper-V 引擎启动失败——backend 日志 `engine linux/hyperv failed to start: DockerDesktopVM 无法启动`，
    根因宿主机空闲内存仅约 2.7GB（另一会话的 ComfyUI python 进程 `D:\minimax\main.py` 占约 27GB 工作集）而 Docker VM 默认分配 4096MB；
    将 `%APPDATA%\Docker\settings-store.json` 的 `MemoryMiB` 4096→2048（原文件备份于 `logs/docker-settings-store.backup.json`）后 Docker 正常启动，
    postgres/thingsboard-ce/dt-tb-gateway 容器自动恢复；② 宿主机 8080 被另一会话进程（PID 88248 `node tools/serve-webgl.cjs`）占用不可杀、不可碰，
    ThingsBoard 无法绑定 8080 → 临时用 `logs/tb-port.override.yml`（`ports: !override`，仅 logs/ 下 gitignored）把 TB 映射到 `18080:8080` 并 `up -d` 重建容器；
    Studio dev 以 `TB_URL=http://localhost:18080` 重启；TB 相关套件以 `TB_URL=http://localhost:18080` 环境变量运行（`verify-gateway/governance/analysis`、`studio/vite.config.js`、
    `studio/server/governance.mjs` 本就支持；`mcp/scripts/verify-mcp.mjs` 顺手补了 `TB_URL` 环境变量覆盖，与其它 verify 脚本一致）；③ `modbus-sim`（127.0.0.1:5020）/`opcua-sim`（4840）在 Docker 恢复后才启动，
    `dt-tb-gateway` 容器日志残留 10:36:06 一条 `Failed to connect to server, retrying...` 导致 `verify-gateway` 首跑 33/34（仅「无 OPC UA 连接失败循环」一项）→ `docker compose -f deploy/gateway/docker-compose.yml up -d --force-recreate` 清空日志窗口后重跑 **34/34 PASS**；
  - 非 TB 批次 `logs/_run-regression-notb.sh`（22 套）：20 PASS；`verify-mcp`（70/74，4 项为 TB 设备/遥测）、`verify-twin` 因当时 TB 尚未恢复失败，随后在 TB 批次全部 PASS；
  - TB 批次 `logs/_run-regression-tb.sh`（7 套）：verify-mcp PASS、verify-twin PASS、verify-release PASS、verify-gateway PASS（重跑）、verify-governance PASS、verify-analysis PASS、verify-simulation PASS；
  - 构建：viewer-build、studio-build 复跑 PASS；`SKIP_BUILD=1 node tools/verify/verify-pages-studio-demo.mjs` **24/24 PASS**（`logs/verify-pages-studio-demo-p3m2.log`）；
  - 汇总归档：`logs/regression-summary.round19-pass.txt`；回归产生的噪声文件（aux-3d-demo/studio-2d-e2e 场景、twins.json、connected_devices.json）已还原。

## 视觉轨 ⑤ 桌面端打包验证（2026-12-23，Tauri v2 · Windows x64）

- **目标与取舍**：用 Tauri v2 把已有 Web Runtime 产物（`viewer/dist`）装进 Windows 原生窗口（系统 WebView2），复用 `runtime-config.json`（`dt-runtime-config@1`）与 Studio 发布包约定；**Runtime 与 Studio 产品代码零改动**，不引入 IPC / 文件系统 / Shell / HTTP 权限（`src/main.rs` 仅 `tauri::Builder::default().run(generate_context!())`，`capabilities/default.json` 仅 `core:default`）。
- **新增内容**：
  - `desktop/package.json`（`@tauri-apps/cli@2.13.1` 精确版本；脚本 `prepare:frontend` / `gen:icon` / `build:exe` / `build:msi` / `build` / `build:nsis`）与 `desktop/package-lock.json`；
  - `desktop/scripts/prepare-frontend.mjs`：复制 `viewer/dist`（或 `--from <发布包>`）到 `desktop/frontend`（`frontendDist`），写 `runtime-config.json`（`schema: dt-runtime-config@1`、`target: "desktop"`、`demo: true`、`defaultScene: "scenes/waterplant.scene.json"`、`title: "数字水厂 · 全流程孪生监控"`、`tbRest/tbWs/mqttWs/studioBase/aiBase` 空串）与 `desktop-manifest.json`（`dt-desktop-manifest@1`）；支持 `--scene` / `--title` / `--out` / `--check`；删除发布包里的 `manifest.json`；实测默认来源 758 文件 / 96.6 MB，`--from dist/releases/rel-mxqzzn28-sa8oo` 复用发布包 1482 文件 / 28.6 MB（`releaseId`/`version` 沿用发布包、`target` 强制改写为 `desktop`）；
  - `desktop/scripts/gen-icon.mjs`：纯 Node（zlib）生成 1024×1024 RGBA 图标源图（深蓝渐变圆角底 + 白色等轴测立方体），再由 `tauri icon` 派生 `32x32.png` / `64x64.png` / `128x128.png` / `128x128@2x.png` / `icon.png` / `icon.ico`（仅保留 Windows 所需文件，`source.png` 入库）；
  - `desktop/src-tauri/`：`Cargo.toml`（包 `odts-desktop 0.1.0`，`[[bin]] name = "OpenDigitalTwinStudio"` 让 exe 与产品同名；`tauri 2` + `tauri-build 2` + `custom-protocol`；`strip = true` 避免低内存 LTO）、`build.rs`、`src/main.rs`、`tauri.conf.json`（productName `OpenDigitalTwinStudio`、identifier `cn.opendigitaltwinstudio.desktop`、窗口 1440×900 最小 1024×640、标题 `OpenDigitalTwinStudio · 数字孪生桌面端`、`bundle.targets = ["msi"]`、`nsis.currentUser` 配置保留给可选 `build:nsis`）、`capabilities/default.json`（仅 `core:default`）、`Cargo.lock`、`icons/`；
  - `.gitignore` 增加 `desktop/frontend/`、`desktop/src-tauri/target/`、`desktop/src-tauri/gen/`；
  - `tools/verify/verify-desktop.mjs`（独立验证，24 项）；`docs/desktop-packaging.md`（构建 / 组装约定 / 安全配置 / 验证 / 常见问题 / 限制）；README 与 CHANGELOG 同步。
- **过程中发现并处理的问题**：
  - **Rust 工具链**：以 `rustup-init.exe -y --profile minimal --default-toolchain stable-x86_64-pc-windows-msvc --no-modify-path` 用户级安装到 `%USERPROFILE%\.cargo`（不改系统 PATH、不需要管理员）；Git Bash 中需 `export PATH="/c/Users/caoti/.cargo/bin:$PATH"`。官方源下载慢（~20–160 KB/s）但最终完成，`rustc/cargo 1.100.1`；
  - **Tauri bundler 工具下载 `timeout: global`**：GitHub Releases 不可达 → 使用 Tauri bundler 原生支持的环境变量 `TAURI_BUNDLER_TOOLS_GITHUB_MIRROR_TEMPLATE`（占位符 `<owner>` `<repo>` `<version>` `<asset>`，已在 tauri-bundler 源码确认）指向 `https://gh-proxy.com/https://github.com/<owner>/<repo>/releases/download/<version>/<asset>`，成功下载 NSIS 3.13 与 WiX 3.14；
  - **Windows Defender 拦截 `makensis.exe`（`os error 225`）**：NSIS 打包失败（误报，未关闭/排除防护），改用 WiX MSI 作为默认安装包目标（`bundle.targets = ["msi"]`、`build:msi` / `build`），NSIS 保留为可选脚本，文档记录该已知问题；
  - **exe 名称产品化**：Cargo 默认产物为 `odts-desktop.exe`，检查生成的 `main.wxs` 后增加 `[[bin]] name = "OpenDigitalTwinStudio"`，重打得到 `OpenDigitalTwinStudio.exe` 与同名 MSI；
  - **WebView2 仅暴露 page 级 CDP**：`puppeteer.connect` 发 browser 级命令报 `Protocol error (Target.getBrowserContexts): Not allowed` → 验证脚本改用 Node 内置 `WebSocket` 直连 `/json/list` 的 page target（与 `verify-orch-flow` 同类 CDP 实现），以 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9229 --remote-allow-origins=*` 与隔离 `WEBVIEW2_USER_DATA_FOLDER` 启动；
  - **冒烟断言选型**：首版检查 `motor01.shaft` 为 null（该节点属 factory 场景）→ 改为 waterplant 场景真实的 `tank1.liquid`（`scaling.y` 随演示遥测 `WP-ClearTank.level` 变化）与 `guard1` 巡逻位置（时间线动画）；截图为完整水厂驾驶舱。
- **验证结果（`logs/verify-desktop-p3m3.log`，24/24 PASS）**：
  - 静态 10 项：`tauri.conf.json`（productName / identifier / frontendDist / targets 含 msi / 窗口）、版本三处一致（`tauri.conf.json` = `desktop/package.json` = `Cargo.toml` = 0.1.0）、`Cargo.toml`（tauri 2 / tauri-build 2 / custom-protocol）、`capabilities/default.json` 仅 `core:default` 且 `windows` 含 `main`、图标齐全且 `icon.ico` 头合法、`frontend/` 的 `index.html` / `runtime-config.json`（schema / target / demo / title）/ `defaultScene` 存在 / `desktop-manifest.json`（schema / version / fileCount / uncompressedSize）/ 资源目录非空；
  - 产物 2 项：`target/release/OpenDigitalTwinStudio.exe`（32,189,440 B / 30.7 MB）、`bundle/msi/OpenDigitalTwinStudio_0.1.0_x64_en-US.msi`（25,608,192 B / 24.4 MB）；
  - 冒烟 12 项（真实启动 exe）：page target 就绪且来源 `http://tauri.localhost/`；`document.body.dataset.sceneReady === '1'`；`__DT_CONFIG_RESOLVED__` 为 `dt-runtime-config@1 / demo=true / defaultScene=scenes/waterplant.scene.json / version=0.1.0`；页面标题 `数字水厂 · 全流程孪生监控`；`__DT_RUNTIME__`（engine / scene / roots=122 / rules=16 / labels=7）；canvas 1440×900 且 `canvas.width > 600`；UA 含 `Edg/`（WebView2）；`tank1.liquid` 液位缩放两次采样变化（演示遥测绑定生效）；`guard1` 巡逻位置 3s 内变化（时间线动画运行）；零 `127.0.0.1`/`localhost` 请求（不依赖 5180/8080 服务）；控制台零错误；截图 `logs/desktop-smoke.png`；结束时 `taskkill /PID <pid> /T /F` 清理进程树。
- **回归与合规**：本轮 `viewer/`、`studio/`、`mcp/` 等产品代码零改动，上一轮 29/29 全量回归结论保持有效；`verify-desktop` 需 Rust + Windows WebView2，**不进入** `tools/regression/run-regression.sh` 与 GitHub Actions；`node tools/check-public-assets.mjs` 全部通过（`desktop/` 仅含源码、配置、图标、lockfile，无 `target/`、`frontend/`、凭据或个人路径）。
- **限制**：仅 Windows x64（免安装 exe + MSI 安装包；NSIS 脚本可选，本机因 Defender 拦截 `makensis.exe` 未产出 NSIS 包）；未做代码签名与自动更新；MSI 为机器级安装（需 UAC）；Android / iOS / macOS / Linux 未开始；默认离线演示（`demo: true`），如需连接 TB/MQTT/Studio 需手填 `runtime-config.json` 后重打；`target/` 缓存约 1.3 GB、`desktop/frontend` 约 97 MB 均已 gitignore。

## Studio 特效视口拖拽定位验证（2026-12-23，发射点标记 + 位移 gizmo 写回 `effects[].offset`）

- **需求**：「特效能改动位置么 能否当做一个物体」→ 选中特效即可在 3D 视口直接拖动发射点，松手写回 `effects[].offset`（schema 不变；挂节点时 offset = 标记世界坐标 − 锚点节点世界坐标，无节点时 offset = 世界坐标）。
- **实现**：
  - `studio/src/editor/editorScene.js`：常驻发射点标记球 `fxMarker`（名 `__dt_fx_marker`、`metadata.dtFxMarker`、`renderingGroupId = 1`，`buildNodes` 跳过、不写入场景 JSON）；`selectedFxId`、`selectEffect(id)`、`_fxList/_fxDef/_fxOffsetOf/_fxWorldPos`、`_refreshFxMarker()`、`_syncFxMarkerFrame()`（渲染循环每帧：拖动中 → 预览；未拖动且有锚点 → 标记跟随锚点世界坐标）；`_applyFxDragPreview()` 由标记位置反算 offset（4 位小数）并同步 `EffectsEngine.records` 的 `rec.offset` 与发射点（自定义 `ps.emitterNode` / 内置 `ps.emitter`）；`_applyGizmoMode` / `_attachGizmo` 在 fx 选中时只启用位移 gizmo 并挂到标记球（`updateGizmoRotationToMatchAttachedMesh = false` 世界轴）；`_onGizmoDragStart/End` 的 fx 分支（松手 `callbacks.onEffectMove(id, offset)`）；`POINTERPICK` 监听忽略 `metadata.dtFxMarker`、`pickPoint` 射线排除标记、`focusSelection` fx 分支飞到标记；`select()` 选节点时清 fx；`applyAux` 后刷新标记；
  - `studio/src/editor/store.js`：`state.selectedFxId`、`selectEffect(id)`（清 3D/2D 选中、`tab='fx'`、切 `move` 工具）、`syncEffectOffset(id, offset)`（去噪 → `markUndoLabel('移动特效 <id>')` → 写 `fx.offset` → `applyAuxToEditor()` → `validateNow()`）、`clearEffectSelection()`；`selectNode / selectComponent / selectComponents / clearMaterial / rebuildScene` 等入口清 fx 定位；`setGizmoMode` 在 fx 选中时把非 `none/move` 钳制为 `move`；`removeEffect` 清选中；`historyGoto / rebuildScene / clearMaterial / clearNodeMaterialRef` 在重建后按 id 重新选回 fx；
  - `studio/src/components/EffectsPanel.vue`：卡片 `.selected` 高亮、`data-fx` / `data-testid="fx-card-<id>"`；第一行新增「定位/拖动」按钮（`data-testid="fx-locate"`，选中后 `✓ 拖动中`、`title="取消视口定位（Esc）"`）；`studio/src/styles.css` 新增 `.aux-card.selected` / `.fx-locate-btn` / `.fx-locate-btn.active`（`flex: none; white-space: nowrap` 防换行挤压）；
  - `studio/src/App.vue`：`selectionInfo` fx 分支（「已选特效 fx-flow（flow · 挂载 pump01）」）、画布工具栏「特效 fx-flow · 拖动视口箭头改位置（Esc 取消）」、状态栏 `status-selection` 计入 fx、`onEffectMove → syncEffectOffset`、`__DT_STUDIO__` 新增 `selectEffect / syncEffectOffset`、`body.dataset.selectedFxId`；`Esc` 分支：先取消特效定位 → 再清节点/组件选择 → 最后回到「选择」工具；
  - **真实产品 bug 修复**：`SceneOverlayEditor.vue`（同屏编辑）与 `Canvas2DEditor.vue` 的 window `keydown` 原先对 `Esc` 无条件 `selectComponent(null)`（store 里会 `state.tab = 'canvas2d'`），导致在视口按 `Esc` 取消特效定位时右侧页签被切到「画布」、特效面板卸载 → 改为仅当 `state.selectedComponentIds.length > 0` 时才清空 2D 选中。
- **新增验证 `tools/verify/verify-fx-gizmo.mjs`（**46/46 PASS**，无头 Chrome 9227 + Studio 5190，`logs/verify-fx-gizmo-summary.txt`）**：
  - 基线 4 项：加载 `effects-demo.scene.json`、5 特效且校验通过、标记球已创建但隐藏（`__dt_fx_marker` / `dtFxMarker` / 渲染组 1）、未选中无 gizmo；
  - 面板 4 项：5 张卡片均有「定位/拖动」按钮且默认未选中；点击 `fx-locate` → store / editor / dataset 三处 `selectedFxId='fx-flow'` 且 `tab='fx'`；卡片高亮 + 按钮「✓ 拖动中」；标记位于 `pump01 + [0,2.6,0] = [0,3.1,0.0094]`；仅位移 gizmo 挂 `__dt_fx_marker`；工具栏 / 状态栏提示（截图 `logs/fx-gizmo-studio.png`）；
  - 互斥与工具 6 项：`selectNode('motor01')` 退出特效定位（标记隐藏、gizmo 改挂 motor01）；切回特效页再选 fx-flow 清空节点选择；`setTool('rotate')` 被钳制为 `move`（rot/scale 关闭、position 仍挂标记）；切「选择」工具隐藏 gizmo 但保留标记/选中、切回 `move` 恢复；
  - 挂节点拖拽 8 项：程序化驱动 gizmo（`_onGizmoDragStart` → `pivot.position += [1.5,0.75,0]` → `_applyMultiDrag` 前的 `_syncFxMarkerFrame` 预览）——预览 `rec.offset=[1.5,3.35,0]`、世界发射点 `[1.5,3.85,0.0094]`、store 仍 `[0,2.6,0]`（不写脏）；松手 `_onGizmoDragEnd` → `offset [1.5,3.35,0]`、历史标签「移动特效 fx-flow」、校验通过、标记/发射点落到新位置（截图 `logs/fx-gizmo-dragged.png`）；Undo / Redo / 再 Undo 后 offset、标记、选中态、gizmo 均正确；
  - 面板改字段 3 项：offset `[0.5,3,0.25]` → 标记 `[0.5,3.5,0.2594]`；改挂载 `tank01` → 标记 `[13.5,3.5,0.25]`；还原 `pump01 / [0,2.6,0]`；
  - 无节点特效 5 项：新建 `fire`（默认 `[0,1,0]`）定位后标记 `[0,1,0]`（截图 `logs/fx-gizmo-world.png`）；拖拽预览 offset/emitter `[-2.25,1,1.5]` 且 store 仍 `[0,1,0]`；松手写回世界坐标 `[-2.25,1,1.5]`；标记与发射点一致；Undo 复位；
  - POINTERPICK 守卫 2 项（`PointerEventTypes.POINTERPICK = 0x10`，曾误用 `0x04` POINTERMOVE 导致观察者不处理）：点标记球保持特效选中 / 标记 / gizmo；点 `motor01` 网格退出特效定位（`selectedFxId=null`、`dataset.selectedFxId=''`、标记隐藏、`selectedIds=['motor01']`、gizmo 改挂 motor01）；
  - 取消 / 删除 5 项：切回特效页选 fx-flow；`Esc` 取消（选中清空、标记隐藏、gizmo 卸载、按钮「定位/拖动」、卡片去高亮、右侧仍 `tab='fx'` 且面板在）；点面板删除按钮删掉正在定位的 `fire`（选中/标记/gizmo 清理、卡片移除、5 特效、校验通过）；撤销删除恢复 `fire`（6 特效、offset `[0,1,0]`、无残留选中）；
  - 持久化 7 项：拖动 fx-flow `[1.25,2.1,0]` → 页面内 POST `/api/scene` 保存副本（200 / ok）→ 宿主机 GET 回读 `offset [1.25,2.1,0]` + `/api/scene/validate` valid → 重新导航加载副本 → 再定位 fx-flow：offset、标记/发射点 `[1.25,2.6,0.0094]` 与保存前一致（截图 `logs/fx-gizmo-reloaded.png`）；全程无页面异常 / `console.error`。
  - 脚本 `finally` 清理临时场景 `fx-gizmo-verify.scene.json`（`viewer/public/scenes` 与 `viewer/dist/scenes`）、Chrome 与 profile；已加入 `tools/regression/run-regression.sh`（29→30 套）。
- **回归**：`verify-effects` **81/81 PASS**、`verify-unity` **52/52 PASS**（`SceneOverlayEditor.vue` Esc 改动）、`verify-studio-2d` **PASS**（`Canvas2DEditor.vue` Esc 改动）。
- **限制**：仅平移（`offset` 三轴，沿世界轴；吸附沿用全局开关 0.5 m 步进）；标记为固定外观球体；一次只定位一个特效；无「自动创建锚点 group」；2D overlay 无特效层。

## Studio Unity 风格停靠布局验证（2026-12-23，可拖拽分隔条 / 页签拖出浮动 / 停靠左栏与底栏 / 重排 / 持久化）

- **需求**：「这个页面支不支持动态调整栏的高度之类的 做成类似 unity 那种」→ 选 V2 方案：不仅要能拖分隔条，还要像 Unity 一样把页签拖出来成浮动窗口、再拖到任意停靠区。
- **实现**：
  - `studio/src/editor/dockStore.js`（新建）：`reactive dockState = { leftW:278, rightW:432, consoleH:240, right:[18 个面板], left:[], bottom:[], rightActive:'node', bottomActive:'console', floating:[], zTop:100 }`；`DOCK_LIMITS = { leftW:[190,560], rightW:[300,760], consoleH:[96,640], centerMin:320, floatMinW:280, floatMinH:180 }`；localStorage key `odts-studio-dock-v2`（`{v:2,…}`，去 `z` 存储），deep watch 150ms 防抖保存；载入 `normalize()` 钳制数值、按 right→left→bottom→floating 去重、缺失面板补齐到右侧末尾、校验 `rightActive/bottomActive`、浮动窗 `z = 101+序号`；
  - 操作函数：`dockPanelTo(id, dock, index=-1)`（同容器向后移动索引 -1 修正；停靠 right/bottom 同步激活）、`floatPanel(id, x, y)`（已有浮动窗只置顶；新建窗宽 `clamp(vw*0.3,280,460)` 高 `clamp(vh*0.52,180,520)`，左上角偏移 `(-70,-16)` 并钳制在视口内）、`moveFloat`（x 允许 `-w+120 .. vw-120`，y `0 .. vh-36`）、`resizeFloat`（宽高钳制到视口 16px 内）、`bringFloatToFront`、`resetDockLayout`、`isDockCustom`；
  - `hitTestDock(x, y)` 纯 DOM 矩形几何（不依赖 `elementFromPoint`，避免被拖动中的浮动窗自身遮挡）：先测 `[data-dock-tabs]` 页签条（按 `[data-dock-panel]` 按钮中点计算插入 `index` 与落点竖线 `lineX/top/bottom`），再测 `.left-panel / .right-panel / .dock-bottom` 容器空白区（`index:-1` 追加到末尾），否则返回 `{type:'float'}`；
  - `studio/src/App.vue`：网格列改为 `var(--left-w, 278px) minmax(0,1fr) var(--right-w, 432px)`（`mainStyle` 注入）；三条分隔条热区（`split-left / split-right / split-console`，均为绝对定位 7px / 8px 宽热区，不占布局），`startSplit(which, e)` 的 window pointermove/up 拖动，左 `clamp(start.leftW+dx, 190, min(560, mainW-rightW-10-320))`、右 `clamp(start.rightW-dx, 300, min(760, mainW-leftW-10-320))`、Console `clamp(start.consoleH-dy, 96, max(140, centerH*0.72))`；`scheduleEditorResize()` rAF 节流调 `editor.engine.resize()` + `overlayRef.layout()`；ResizeObserver 监听 `main/center` 尺寸变化；双击分隔条 `resetSplit(which)`；工具条「重置布局」`onResetDock()`；
  - 底栏 `.dock-bottom` 是 `.center-panel` 内 `position:absolute; left:0; right:0; bottom:0; z-index:12` 的覆盖层（沿用旧 ConsolePanel 的定位/背景/边框/blur，**不挤压画布**，默认 240 时画布几何与旧版一致）；`.dock-bottom .console-panel` 改为 `position:static; flex:1; min-height:0; border-top:0; background:transparent; backdrop-filter:none; box-shadow:none`；`bottomDockAuto = bottomActive==='console' && !consoleState.open` 时 `height:auto`；底部页签条 `.dock-tabs-bottom` 仅在 `bottomTabsView.length > 0` 时渲染（默认无 → 旧 DOM 不变），含内置「Console」（`data-testid="bottom-tab-console"`）与停靠页签；`ConsolePanel` 改 `v-show="activeBottom==='console'"`；
  - 页签拖拽：`onTabPointerDown(id, e)`（仅左键）记录起点，位移 ≥5px 进入 `tabDrag = { panel, x, y, over: hitTestDock(x,y) }`（渲染 `.dock-drag-ghost` 与 `.dock-drop-line`）；pointerup 记录 `lastTabDragEnd = performance.now()`，按最终命中执行 `dockPanelTo(panel, over.dock, over.index)` 或 `floatPanel(panel, x, y)` 并 `activatePanel(panel)`；`onTabClick` 在 200ms 内忽略以防止拖动后误切；
  - 激活态与 `state.tab` 解耦又双向同步：`availableTabIds`、`rightTabsView / leftTabsView / bottomTabsView = viewTabs(dockState.x)`；`activeRight`（`state.tab` 在 right 且可用优先，否则 `rightActive`，否则首个右栏页签）、`activeBottom`（`bottomActive` 若为有效底部页签则用之，否则 `'console'`）、`leftActiveExtra`（`state.tab` 在 left 且可用时即它）；`watch(() => state.tab)` → `syncDockActiveFor(id)` 让 store 里任何 `state.tab = …`（NodeInspector / aiStore / prefabStore / selectEffect 等）自动同步停靠激活态并置顶浮动窗；`watch(activeRight)` 回写 `rightActive`；`activatePanel(id)` 校验可用 → `syncDockActiveFor` → `state.tab = id`；`PANEL_COMPONENTS` 映射 18 个面板（`release` 仍走 `can('canPublish')` 门禁，无权限时显示空态）；
  - 左栏三套视图（unified / 3d / 2d）页签条加 `data-dock-tabs="left"`，内置按钮加 `data-dock-builtin="1"` 与 `!leftActiveExtra &&` 激活条件、点击改走 `onLeftBuiltinClick(tab)`（有停靠面板激活时点内置页签会同时 `activatePanel(rightActive || 'node' || tabs[0])` 回到内置视图），停靠页签 `v-for="t in leftTabsView"` 追加在内置按钮之后（2D 的 `.tabs-mini button:nth-child(2)` 仍是「图层」）；3D 左栏仅当 `leftTabsView.length` 时渲染停靠页签条，否则三堆叠结构逐字不变；
  - `studio/src/components/DockFloating.vue`（新建）：`fixed` 定位浮动窗（inline `left/top/width/height/zIndex`），标题栏 `data-testid="float-head"` 拖动（`moveFloat` + 拖动中 `hitTestDock` 写 `body.dataset.dockDrop`，松手 `emit('dockto', dock)` 停靠）、双击 `emit('redock')`；⇥ 按钮 `data-testid="float-redock"`；右下角 `data-testid="float-resize"` 拖动缩放；`@pointerdown` 置顶并 `emit('focus')`；z-index 101+（低于弹窗模态 1180+），ghost 200、落点线 199、分隔条 14；
  - `window.__DT_STUDIO__.dock = { state: dockState, reset: onResetDock, dockPanelTo, floatPanel, activatePanel, isCustom: isDockCustom }`；`body.dataset` 新增 `dockFloating / dockRight / dockLeft / dockBottom / dockBottomActive / dockSizes("leftW,rightW,consoleH") / dockCustom('1'|'0')`。
- **新增验证 `tools/verify/verify-dock.mjs`（**42/42 PASS**，无头 Chrome 9228 + Studio 5190，1600×1000 视口，`logs/verify-dock-summary.txt`）**：
  - 全部交互用 CDP `Input.dispatchMouseEvent` 真实指针事件驱动：
  - A 默认布局：18 个页签全在右栏、无浮动窗、无底部页签条、Console 可见、`dockCustom='0'`，真实点击「材质」「节点」页签生效；
  - B 左分隔条拖动 +90（278→368，引擎 `renderWidth` 890→800）→ 拖到上限 560 → 下限 190 → 双击复位 278；
  - C 右分隔条拖动 -80（432→512）→ 下限 300 → 复位 432；
  - D Console 高度 +90（240→330）→ 下限 96 → 复位 240（截图 `logs/dock-default.png`）；
  - E 拖「特效」页签到视口中部 → 浮动窗 460×520 @ (690,414)、右栏移除 fx、`state.tab='fx'`、`dockFloating='1'`、`dockCustom='1'`、`rightActive` 回退 `'node'`（截图 `logs/dock-float.png`）；
  - F 浮动窗标题栏拖动 +55/+35、右下角缩放 +20/+30；
  - G 点 ⇥ → fx 回到右栏末尾并激活、右栏显示特效面板、`dockFloating='0'`；
  - H 再拖出 fx，再把标题栏拖到底栏空白区松手 → `bottom=['fx']`、`bottomActive='fx'`、底部页签条含 Console + 特效、底栏显示特效面板且 Console 隐藏；点底部「Console」/「特效」页签互切（截图 `logs/dock-bottom.png`）；
  - I 右栏页签条滚回最左后把「材质」拖到「环境/相机」前 → 右栏顺序 `node,component,canvas2d,materials,env,…`（截图 `logs/dock-reorder.png`）；
  - J 把「事件」拖到左栏 → `left=['events']`、左栏渲染事件面板、`tab='events'`；点左栏内置「场景树」→ 回到内置视图、`tab` 回到右侧激活页签；点左栏「事件」页签恢复（截图 `logs/dock-left.png`）；
  - K 等防抖后读 localStorage 与内存一致（right 不含 events/fx）；`Page.reload` 后布局完整保留（activeRight=node、底栏 fx 显示、Console 隐藏、左栏 events 页签仍在、左栏回到内置视图、`dockCustom='1'`），刷新后点左栏 events 页签仍能显示（截图 `logs/dock-reloaded.png`）；
  - L 点工具条「重置布局」→ 尺寸与 18 页签顺序全部恢复默认、`dockCustom='0'`、Console 可见 240、localStorage 同步默认（截图 `logs/dock-reset.png`）；
  - M 全程零页面异常 / `console.error`。
  - 脚本 `finally` 关闭 ws、kill Chrome、删除临时 profile；已加入 `tools/regression/run-regression.sh`（30→31 套）。
- **回归**（2026-12-23，全量 31 套 `bash tools/regression/run-regression.sh`）：
  - 通过 25 套：validate-scene、verify-auth、verify-runtime、verify-studio、verify-studio-2d、verify-studio-3d、verify-script、verify-linkage、verify-ai、verify-animation、verify-effects、verify-fx-gizmo、verify-dock（67s）、verify-orchestration、verify-orch-flow、verify-prefab、verify-studio-unified、verify-studio-materials、verify-shader、verify-release、verify-unity、verify-model-formats、viewer-build、studio-build（首轮 24 套，`verify-render` 修复后重跑 **76/76 PASS** 共计 25 套）；
  - **连带发现并修复的真实产品 bug**：上一里程碑的定位标记球 `__dt_fx_marker` 被 `registerShadowCasters` 计入阴影投影/接收，Studio 基线阴影计数变成 18/19（期望 17/18）导致 `verify-render` 失败 → `viewer/src/runtime/buildScene.js` 跳过 `metadata.dtFxMarker` 辅助网格并 `receiveShadows = false`；修复后重跑 `verify-render` **76/76 PASS**，`verify-runtime`、`verify-effects` **81/81**、`verify-fx-gizmo` **46/46**、`verify-unity` **52/52** 均 PASS；
  - 环境受限未通过 6 套（与本次改动无关，本机 ThingsBoard 8080 / Docker Desktop 网关未运行，`curl 127.0.0.1:8080` 返回 000、`docker ps` 连不上 npipe）：`verify-mcp`（runtime.status tb 不可达）、`verify-twin`（`twin-fetch-devices` 等 TB 设备）、`verify-gateway`（网关容器 dt-tb-gateway 未运行）、`verify-governance` / `verify-analysis` / `verify-simulation`（`fetch failed ECONNREFUSED 8080`）；启动 Docker Desktop + ThingsBoard 后需重跑这 6 套确认。
- **限制**：不做跨浏览器窗口撕出、不做停靠网格嵌套再拆分（仅左/右/底三区）；浮动窗尺寸与位置仅存本机 localStorage（不随场景 JSON 同步）；左栏 3D 视图需先把页签拖入左栏后才出现页签条；底部 Console 为覆盖层而非挤压画布（与旧版一致，可拖 Console 高度看清下方画布）；不支持同时多选页签。

## 安全说明与遗留风险

- 所有服务仅监听本机（127.0.0.1 / localhost），未对局域网开放；请勿在公网暴露 8080/1883 端口。
- `simulator\devices.json` 与 `logs\.*-password` 含凭据，勿提交到公开仓库。
- `data\ai\config.json` 含 AI 服务 API Key（本地明文）；接口只返回掩码，但文件本身需妥善保管，勿提交/外发。
  AI 生成请求只发往所配置的模型服务商，调用前请确认数据合规与费用。
- 2D 资源库上传（`/api/assets`）自 P5 起要求 editor+ 会话或 Bearer 令牌（服务端校验）；仍仅限本机 Studio 开发态，
  另有 5MB 与图片类型限制，SVG 会拒绝脚本/事件/外部实体并只通过 `<img>` 引用，`data/library/manifest.json` 与
  `viewer/public|dist/assets/library/uploads` 需纳入备份/清理范围。
- `data\auth\db.json`（用户库，仅存 scrypt 哈希）、`data\auth\mcp-service.key`、`logs\.auth-initial-passwords.json`
  属敏感文件，勿提交到公开仓库；初始密码文件建议在首次改密后删除。
- `data\governance\`（规则/注册表/质量/版本快照）不含凭据，可随备份；`logs\.gov-demo-device.json` 含演示设备
  `Gov-Demo-01` 的 Access Token（位于已忽略的 `logs\`），勿提交/外发；令牌泄露时在 TB 设备「凭证」重置后重跑
  `npm run governance:provision` 即可刷新该文件。治理 API 沿用 P5 鉴权（读 viewer、写 editor+CSRF），TB 登录令牌仅存服务端内存、不落盘。
- `data\analysis\`（告警规则 / 关注测点 / 钩子 / 状态 / 告警 / 指标 / 事件 / 通知）不含凭据，可随备份；分析 API 沿用 P5 鉴权
  （读 viewer、写 editor+CSRF），非 default 租户只读空集 + 写 403 `FORBIDDEN_TENANT`；MCP `analysis.query` 只读。
  分析层不写 TB 遥测 / 属性、不触发 RPC。事件钩子的 webhook **仅允许回环地址**（防 SSRF / 数据外带），脚本在 `node:vm` 沙箱中运行
  （无 require/process/fetch、500ms 超时）——它是「受信本机脚本的防误用隔离」，**不是**对抗恶意代码的安全边界，请勿在钩子中运行不可信代码。
- `data\simulation\`（仿真配置 / 钩子 / 推演记录 / 通知）不含凭据，可随备份；仿真 API 沿用 P5 鉴权（读 viewer、写 editor+CSRF），
  非 default 租户只读空集 + 写 403 `FORBIDDEN_TENANT`；仿真层不写 TB 遥测 / 属性、不改 `data\governance` 与 `data\analysis`。
  外接仿真适配器 `provider.url` 与钩子 webhook **都只允许回环地址**（`127.0.0.1` / `localhost`，禁凭据、3s 超时，防 SSRF / 数据外带）；
  默认种子 `http` provider 为停用状态；启用前请确认目标端口确为本机可信服务。
- `deploy\gateway\config\tb_gateway.yaml`（网关 MQTT accessToken）与 `deploy\gateway\logs\` 已被根 `.gitignore` 排除；
  网关令牌泄露时在 TB 设备「Gateway → 凭证」重置即可，然后重跑 `npm run gateway:provision`。
- `samples/m2/cad/` 两个 CAD 输入为 occt-import-js 仓库自带公开测试模型（出处见 `samples/m2/SOURCES.md`）；
  `occt-import-js`（LGPL-2.1）仅作根 `devDependencies` 的离线 CLI 工具，不进入任何运行时 bundle。
- 3.9.1 是 3.9 线最后一个补丁（2025-02 发布），3.9 线已停止功能演进，长期使用需关注安全公告；
  如未来需要官方支持，可评估升级到带正式 license 的新版本。
- 登录自启依赖用户登录与会话；Docker Desktop 需已启动（建议开启其 “Start Docker Desktop when you sign in”）。
- 本机其他项目与数据（含 `D:\HuanCun` 微信数据）未做任何改动。

## 2026-12-24 边界补齐（一）：渲染（HDRI / CSM 与点光阴影 / 三档 + auto + 可持久化）

- 背景：诚实边界里「IBL 仅程序化全景、阴影仅单平行光单张 map、质量仅 low/high 且不自适应不写回 scene.json」三条。
- 改动：`lighting.js` 新增 `resolveRenderQuality(requested, caps)` / `detectDeviceCaps()` / `detectRenderQuality()` / `shadowCascadeCount()`；`createEnvironmentTexture` 支持 `source:'file'`（.hdr → `HDRCubeTexture`，图片 → `EquiRectangularCubeTexture`；空 url 写入 `info.error`）；`buildScene.js` 支持 `CascadedShadowGenerator`（2/3/4 级 + lambda + stabilize）与点光 cube shadow map；`configureShadowGenerator` 对 CSM 跳过 ESM/Poisson 开关（CSM `_validateFilter` 会报错）；medium 档：贴图 75%、IBL ≤128、MSAA/辉光 ≤2、过滤质量封顶 medium；low 档 PCSS→PCF。Runtime 质量解析 URL > scene.json > high，`aux.render.setQuality('auto')` 设备推断并发布 `renderQualityRequested / renderDevice`；Studio 面板新增 auto/medium、可选「写入 environment.renderQuality」、IBL source/url、级联层级/lambda、点光阴影开关，vite 增加 `/textures/*` 静态路由；schema 向后兼容扩展；示例 `textures/ibl/demo.hdr` 与 `scenes/render-ext-demo.scene.json`。
- 验证：新增 `verify-render-ext.mjs` 25/25 PASS；`verify-render.mjs` 76/76 PASS；`validate:scene` 全 OK；回归脚本 32 套。

## 2026-12-24 边界补齐（二）：自定义着色器扩展（自定义顶点 / uniform 数组 / sampler2D / 遥测·孪生体绑定）

- 背景：诚实边界里「自定义 shader 仅支持片段阶段 GLSL、uniform 仅 float/vec2/vec3/vec4 不支持数组与自定义 sampler、且为静态参数未接入遥测/孪生体绑定」一条。
- 改动：`shaderSource.js` 增加 `buildVertexSource`（内置顶点前缀 + 用户 vertex）、`parseVaryingDeclarations`、`collectDeclaredUniforms`、数组/sampler2D 归一化与默认值、`parseUniformBind` / `applyUniformBinding` / `collectShaderBindEntities`，并重写 `validateCustomShader`（顶点 gl_Position/内置声明保护/自定义 varying 配对/跨阶段 uniform 冲突/数组长度/sampler2D 值/绑定参数校验，未配置 uniform 仍仅 warning「按 0 处理」）；`customShader.js` 使用自定义顶点、绑定数组与 sampler 纹理、每帧 tick 应用绑定并记录 `__dtBindingState`、metadata 增 `dtShaderVertex / dtShaderBindings`；`main.js` 收集绑定实体并挂 `scene.__dtBindingEngine`；schema 扩展 `vertex / sampler2D / pick value / bind`；Studio `store.js`（`applyMaterialShaderVertex`、`setMaterialShaderUniformBind`、fragment 保留 bind）与 `MaterialPanel.vue`（顶点编辑、数组输入、sampler URL 输入、绑定输入回显；数组 uniform 与 vecN 按源码声明区分）；`vite.config.js` schema 校验按 mtime 热加载；示例场景 `shader-ext-demo.scene.json`。
- 验证：新增 `verify-shader-ext.mjs` 29/29 PASS；`verify-shader.mjs` 49/49 PASS；`validate:scene` 全 OK；回归脚本 33 套。

## 2026-12-24 边界补齐（三）：仿真模型扩展（二阶 / FOPDT / PID）+ 孪生体运动学求解

- 背景：诚实边界里「仿真为轻量一阶惯性模型」「孪生体不含物理/运动学求解」两条。
- 仿真：`studio/server/simulation.mjs` 新增 `secondOrder`（ζ 阻尼比、输出夹紧、自定义初始值）、`fopdt`（纯滞后 delayMs、delayMs=0 退化一阶）、`pid`（kp/ki/kd、积分限幅与抗饱和、执行器一阶）三种模型，`simulateModel` 统一分派；`PARAM_BOUNDS` / `MODEL_DEFAULTS` 扩展；`SimulationPanel.vue` 文案与徽标更新。验证：新增 `verify-simulation-models.mjs` 16/16 PASS（纯 Node）。
- 孪生体运动学：`twin-type.schema.json` 增可选 `kinematics`（初始位姿/速度/偏航、驱动属性→加速度/偏航角速度、阻尼、速度上限、边界、`syncNode`）；`viewer/src/runtime/twins.js` 增 `TWIN_KINEMATICS_KEYS/DEFAULTS`、`validateTwinType` kinematics 校验、`adoptNodePositions`、`kinematicsSnapshot`、`_stepKinematics`（半隐式欧拉：`a = axis·((drive+offset)·scale) − damping·v`；v 夹 maxSpeed；p 夹 bounds 并清零同向速度；yaw wrap）；ingest 写入 11 个派生键到设备增强值 / `twin:` / `twin://` / `rec.values`，并按 `activeIds` + `kin.stepped` 门控；`main.js` 增 `syncTwinKinematics()` 同步 `sceneNode` 位置与绕 Y 偏航；`TwinPanel.vue` 增 kinematics JSON 编辑/校验/应用/清除；示例 `centrifugal-pump` 启用（`loadPercent` → +X 加速，maxSpeed 2，bounds ±1.2，阻尼 0.5）。
- 验证：新增 `verify-twin-kinematics.mjs` 46/46 PASS（Node 单测：校验正负例、积分/限幅/边界/偏航 wrap/默认参数/initial 与 syncNode/enabled:false/activeIds 门控；Studio CDP：回显、非法 JSON 与语义错误拦截、应用+保存+API 回读、清除、还原；API 负向 400；Runtime twin-demo：pump01 位移至 bounds 1.2、speed≤2、accelX>0.5、yaw>3°、节点位姿同步、11 键进 valuesSnapshot 与 twinLast；factory 回归：pump-01 未求解、节点位置不变；零 console 错误）；`validate:scene` 全 OK；回归脚本 35 套。
- 说明：ThingsBoard(8080) 在本机不可达，`verify-twin` 中依赖 TB 设备列表的步骤与 `verify-analysis / verify-simulation` 的 TB 相关断言属环境性失败（与本次改动无关，代码级断言均已通过）。

## 2026-12-24 边界补齐（四）：部署与高可用叠加层（HA 网关 / 健康检查 / Viewer 横向扩展）+ 只读与产物边界核实

- 背景：诚实边界里「平台面向单机自托管（127.0.0.1），未做集群、网关高可用、横向扩展」一条；并核实「分析层只读 gov_* 与原始遥测、不修改治理数据；仿真产物只写 data/simulation/」。
- 部署/HA：新增 `scripts/ha-gateway.mjs`（零依赖 Node 反向代理：`/api/*` → Studio 单写上游，其余 → Viewer 轮询池；主动探测 + 被动失败计数；连接失败/超时自动故障转移；全部 down 时 fail-open；`/healthz` 输出 ok/degraded/down 与副本明细；`--check` 配置校验、非法配置退出码 2；`X-Forwarded-*` / `X-Request-Id` / `X-DT-Gateway` / `X-DT-Upstream` / `X-DT-Instance`；SIGINT/SIGTERM 优雅停机；默认 127.0.0.1:8088，不改既有端口）；`scripts/serve-viewer.mjs` 增 `/healthz`、`X-DT-Instance/X-DT-Role`、`DT_INSTANCE_ID`、优雅停机；Studio `vite.config.js` 增匿名 `/api/health`（鉴权前，单写标记，无凭据）；新增 `deploy/ha/nginx.conf`、`deploy/ha/viewer-site.conf`、`deploy/ha/docker-compose.ha.yml`（viewer-a/viewer-b + ha-gateway:8088，healthcheck，不触碰 TB 数据卷）；新增 `docs/deployment-ha.md`（拓扑/配置/限制）；`package.json` 增 `ha:gateway`、`verify:ha`。运行状态约束：默认仍单机自托管；Studio 为单写（会话/CSRF 内存态、`data/` 本地盘），未做分布式会话、网关互备、TB 集群与自动扩缩容。
- 只读/产物边界核实（代码审计）：`studio/server/analysis.mjs` TB 调用仅 `tb.listDevices()`（GET）与 `tb.getTimeseries()`（GET），落盘仅 `data/analysis/*`（alarm-rules/watches/hooks/state/alarms/metrics/events/notifications），不写 `data/governance`；唯一的 POST 是回环 webhook（`LOOPBACK_HOSTS` 校验）。`studio/server/simulation.mjs` TB 调用仅 `tb.login()`（认证）+ `listDevices() / getTimeseries()`（GET），落盘仅 `data/simulation/*`（config/hooks/runs/notifications），`data/governance/registry.json` 仅 `readJsonFile` 只读；外部 POST 仅回环 webhook 与回环外接适配器 `provider.url`。
- 验证：新增 `tools/verify/verify-ha.mjs` 27/27 PASS（静态：`--check` 默认/非法配置、nginx/compose/viewer-site 结构、compose 仅暴露 8088 不占既有端口、健康端点与优雅停机代码、文档覆盖、`docker compose config -q` 通过；运行时：2 个 Viewer 子进程 + 哑 Studio + 网关 —— `/healthz` 2/2、轮询命中 viewer-a/viewer-b、杀掉 viewer-a 后 6 次请求全部 200 落 viewer-b、主动探测标 down 且记录 ECONNREFUSED、Studio 宕机 502 `UPSTREAM_UNAVAILABLE`、网关 degraded 仍 200、Viewer 全宕 503 down 且 `/` 502；真实 Studio 5190 `/api/health` 200）；回归脚本 36 套。注：Studio dev 已重启以加载 `/api/health`。
