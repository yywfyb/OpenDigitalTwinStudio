# 更新日志（Changelog）

本项目遵循 [语义化版本](https://semver.org/lang/zh-CN/)。所有重要变更记录在此。

## [Unreleased]

- **部署与高可用（HA 网关 / 健康检查 / Viewer 横向扩展，可选叠加）**：
  - 新增零依赖反向代理 `scripts/ha-gateway.mjs`（`npm run ha:gateway`，默认 `127.0.0.1:8088`，不改动 8080/1883/5180/5190）：`/api/*` → Studio 单写上游；其余 → Viewer 副本轮询池（连接失败/超时自动故障转移到下一个副本，全部标 down 时 fail-open）；后台主动探测 + 真实代理结果被动计数（`GW_FAIL_THRESHOLD / GW_RECOVER_OK`）；网关 `/healthz` 返回 `ok|degraded|down` 与每个副本状态（全部 Viewer 不可用时 503）；追加 `X-Forwarded-For/Proto/Host`、`X-Request-Id`、`X-DT-Gateway`，响应带 `X-DT-Upstream`、`X-DT-Instance`；`--check` 配置校验；`SIGINT/SIGTERM` 优雅停机；
  - `scripts/serve-viewer.mjs`（Viewer 副本）：新增匿名 `GET /healthz`（`role=viewer/stateless`）、`X-DT-Instance / X-DT-Role` 响应头、`DT_INSTANCE_ID`、优雅停机与 keepAlive 超时；
  - Studio（`vite.config.js` 中间件）：新增匿名 `GET /api/health`（位于统一鉴权之前，`role=studio / mode=single-writer / instance / pid / uptimeSec / tbUrl`，不含凭据）；
  - 参考生产部署：`deploy/ha/nginx.conf`（`upstream dt_viewer` least_conn + `max_fails=2 fail_timeout=5s` + keepalive、`upstream dt_studio` 单写、`/api/` 写请求不重试、Viewer `proxy_next_upstream` 故障转移、`/healthz`、gzip、TLS 示例）、`deploy/ha/viewer-site.conf`（副本站点：`/healthz`、`/assets/` immutable 长缓存、SPA 回退）、`deploy/ha/docker-compose.ha.yml`（viewer-a / viewer-b + ha-gateway，healthcheck、日志轮转、仅暴露 `127.0.0.1:8088`、不触碰 ThingsBoard 数据卷）；
  - 文档 `docs/deployment-ha.md`：拓扑、环境变量表、健康端点、故障转移行为、Nginx + Compose 用法、备份与升级、**诚实限制**（非集群：Studio 单写、网关单进程、`data/` 单盘，无分布式会话/TB 集群/自动扩缩容）；
  - 边界核实（只读/产物约束）：`studio/server/analysis.mjs` 仅 `tb.listDevices / getTimeseries`（GET）并只写 `data/analysis/`（外部 POST 仅回环 webhook）；`studio/server/simulation.mjs` 仅 `tb.login / listDevices / getTimeseries` 并只写 `data/simulation/`，`data/governance/registry.json` 只读，外部 POST 仅回环 webhook / 外接适配器；
  - 验证：新增 `tools/verify/verify-ha.mjs` 27/27 PASS（静态 + 真实子进程轮询/故障转移/健康降级/502/503 + 真实 Studio `/api/health` + `docker compose config -q`）。

- **孪生体运动学求解（`twin-type.kinematics`）**：
  - schema 向后兼容扩展：类型可选 `kinematics` 对象（`enabled / syncNode / initial{position,velocity,yaw,yawRate} / accel{attr,axis,scale,offset} / yawRate{attr,scale} / damping / maxSpeed / bounds{min,max}`，`additionalProperties:false`）；
  - `TwinEngine` 半隐式欧拉积分：`a = axis·((drive+offset)·scale) − damping·v`（`drive` 取驱动属性值），速度限幅 `maxSpeed`，位置限幅 `bounds`（触界清零该轴同向速度），偏航 `yaw += yawRate·dt` 并 wrap 到 [-180,180]；`dt` 夹在 [0,2] 秒；默认值 `damping 0.2 / maxSpeed 50 / accelScale 0 / yawRateScale 1 / syncNode true`；
  - 派生 11 键 `posX/posY/posZ/velX/velY/velZ/speed/yaw/accelX/accelY/accelZ`（`TWIN_KINEMATICS_KEYS`）写入设备实体增强值、`twin:` / `twin://` 伪实体与 `rec.values`，可被绑定与表达式引用；
  - 仅对场景引用的实例（`activeIds`）求解且仅同步已求解实例（`kin.stepped`），不影响 `factory` 等既有场景；类型未给 `initial.position` 时由 `adoptNodePositions` 取场景节点当前位置；
  - Runtime `syncTwinKinematics()` 每帧 ingest 后同步实例 `sceneNode` 的 `position` 与 `rotation.y`（yaw 转弧度，`syncNode:false` 可关）；
  - Studio 类型面板新增「运动学 kinematics」JSON 编辑区（`twin-type-kinematics` / `twin-type-kinematics-apply` / `twin-type-kinematics-error`）：JSON 解析 + `/kinematics` 路径校验、应用写入草稿、留空清除；
  - 示例类型 `centrifugal-pump` 启用 kinematics（`loadPercent` 驱动 +X 加速、阻尼 0.5、maxSpeed 2、bounds ±1.2、偏航 0.02°/s 每负载率），`twin-demo` 中 `pump01` 随之产生位姿变化；
  - 验证：新增 `tools/verify/verify-twin-kinematics.mjs` 46/46 PASS（Node 单测 + Studio CDP + API 负向 + Runtime/Factory 回归）。

- **仿真模型扩展（二阶惯性 / 一阶纯滞后 / 闭环 PID）**：
  - `studio/server/simulation.mjs`：`MODEL_KINDS` 扩为 `thermal / speed / pressure / secondOrder / fopdt / pid`，新增 `simulateSecondOrder`（`tau²y''+2ζτy'+(y−target)=0`，半隐式欧拉 8 子步）、`simulateFopdt`（`delayMs` 内保持初值，边界步分数混合）、`simulatePid`（设定值 `bias+gain·drive`、误差按 gain 归一、积分限幅 ±500、输出 [0,100]、抗饱和回退 + 执行器一阶惯性）、`simulateModel` 分派（未知模型回退一阶，保持向后兼容）；
  - 参数边界 `PARAM_BOUNDS` 新增 `zeta [0.05,5] / delayMs [0,600000] / kp [0,50] / ki [0,10] / kd [0,10]`，`MODEL_DEFAULTS` 新增三模型默认值；
  - Studio `SimulationPanel` 模型说明与徽标配色更新（6 种模型，明示「演示与试算级，不替代专业仿真」）；
  - 验证：新增 `tools/verify/verify-simulation-models.mjs` 16/16 PASS（纯 Node，无需 TB/浏览器）。

- **着色器扩展（自定义顶点阶段 / uniform 数组 / sampler2D / 遥测与孪生体属性绑定）**：
  - `shader.vertex`（可选，≤4000 字符）：自定义顶点阶段 GLSL；内置前缀提供 `position/normal/uv` 与 `worldViewProjection/world/uTime/uCameraPos`、5 个内置 varying（`vUV/vNormalW/vPositionW/vPositionL/vNormalL`）；必须写 `gl_Position`，可声明自定义 `varying`（须与片段同名同类型），禁止重复声明内置 attribute/uniform/varying、禁止预处理指令与 `gl_FragColor`；未提供 `vertex` 时片段仍禁止声明 varying；
  - 片段 uniform 支持数组（`float/vec2/vec3/vec4 uX[N]`，N=1..16，值为扁平数字数组）与自定义 `sampler2D`（值=图片 URL / data URL，材质用独立 `Texture` 绑定，空值回退 1×1 占位贴图）；跨阶段同名 uniform 类型冲突报错；
  - 数据绑定：uniform 配置新增可选 `bind: { source, scale?, offset?, min?, max?, component? }`，`source` 为 `<实体>.<属性>`（遥测/BindingEngine 实体）或 `twin://<实例id>/<属性>`（孪生体伪实体）；Runtime 每帧经 BindingEngine 取值并按 `v*scale+offset` 后夹到 `[min,max]` 写入 uniform（`vecN` 可按 `component` 只写一个分量）；绑定实体自动纳入 BindingEngine 订阅；sampler 不允许绑定；
  - Studio：材质面板新增顶点源码 `mat-shader-vertex` + 应用 `mat-shader-vertex-apply` + 草稿状态、数组 uniform 扁平值输入、`sampler2D` URL 输入、每行绑定输入 `mat-shader-bind-<name>`；store 新增 `applyMaterialShaderVertex` / `setMaterialShaderUniformBind`，`applyMaterialShaderFragment` 合并两阶段 uniform 并保留既有 `bind`；vite 服务端 schema 校验按 mtime 热加载（修改 `scene.schema.json` 无需重启 Studio dev）；
  - Schema 向后兼容扩展：`materialShader.vertex`、`shaderUniform.type` 增 `sampler2D`、`value` 兼容数字数组/字符串、`shaderUniform.bind`；示例场景 `viewer/public/scenes/shader-ext-demo.scene.json`（`shader-ext` 节点：顶点波动位移 + `uBands float[3]` + `uMask sampler2D` + `uGain←Motor-01.rpm` + `uTint←Motor-01.temperature`）；
  - 新增验证 `tools/verify/verify-shader-ext.mjs`（**29 项**：纯函数单测 + Runtime 绑定每帧刷新 + 服务端/Studio 校验与控件 + 零控制台错误），加入 `tools/regression/run-regression.sh`（32→33 套）；回归 `verify-shader` **49/49 PASS**、`validate:scene` 全部通过；
- **渲染边界补齐（HDRI 文件 IBL / 级联阴影 CSM / 点光阴影 / 三档 + auto 设备自适应 / 可写回 scene.json）**：
  - IBL 支持 `source: "procedural" | "file"` 与 `url`：`source=file` 时 `.hdr` 走 Babylon `HDRCubeTexture`（Radiance RGBE 全景，预过滤生成 PBR 反射/环境漫反射），png/jpg/webp 走 `EquiRectangularCubeTexture`；`texture.name = ibl.file.<文件名>`；空 url 不抛错而是写入 `info.error`（`IBL 文件地址为空（environment.ibl.url）`）；`info` 新增 `source / url / format / textureClass`；随仓库提供示例 HDRI `viewer/public/textures/ibl/demo.hdr`（64×32 RGBE，8 KB），Studio 新增 `/textures/*` 静态路由（仅 hdr/png/jpg/webp，禁路径穿越）供预览加载；
  - 阴影：`shadows.cascades`（0/1=单张 shadow map；2/3/4=`CascadedShadowGenerator` 级联阴影，设置 `numCascades` / `lambda=cascadeLambda` / `stabilizeCascades=true`）、`cascadeLambda`（0–1，默认 0.5）、`pointEnabled`（以 `accent` 点光为光源的全向 cube shadow map，独立生成器并存于 `scene.metadata.pointShadowGenerator`）；CSM 不支持 ESM 系列过滤（`_validateFilter` 会报错）→ 在 CSM 下 `blurredExponential / closeExponential / none` 统一退化为 `none`；`dataset.shadows` 新增 `className / cascades / cascadeLambda / point`，新增 `dataset.pointShadows`；Studio 预览与 Runtime 均按 `buildSceneFromJson` 重新登记点光阴影投射者；
  - 渲染质量档位扩展为 `low / medium / high / auto`：`resolveRenderQuality(requested, caps)` 纯函数按 CPU 核数 / 内存 / GPU 型号（软件渲染直接 low）/ DPR / 移动端评分；`detectDeviceCaps()` 读取 `navigator.hardwareConcurrency / deviceMemory / devicePixelRatio / WEBGL_debug_renderer_info`；`medium`：阴影贴图 75%（≥256）、过滤质量至少 medium、IBL 面尺寸 ≤128、辉光与后处理 MSAA ≤2；`low` 行为保持不变；Runtime 解析优先级 `URL ?renderQuality` > `scene.json environment.renderQuality` > 默认 `high`，`aux.render.setQuality()` 支持 `auto` 并回写 `requestedQuality`，`dataset` 新增 `renderQualityRequested / renderDevice`；Studio 面板支持 `auto/medium` 选项与「保存时写入 environment.renderQuality」复选框（默认不勾选，保持旧场景不被改写；打开含该字段的场景时自动勾选并同步档位）；
  - Schema：`environment.renderQuality`（enum auto/low/medium/high）、`environment.shadows.{cascades,cascadeLambda,pointEnabled}`、`environment.ibl.{source,url}`（均向后兼容，旧场景无需改动）；
  - 新增验证 `tools/verify/verify-render-ext.mjs`（**25 项**：纯函数单测 + Runtime `render-ext-demo.scene.json` 的 medium / CSM 4 级 / 点光阴影 / HDRI 文件 IBL + `setQuality(high|auto)` + URL `low` 覆盖 + Studio 场景档位读取/新控件/预览态 + 零控制台错误），加入 `tools/regression/run-regression.sh`（31→32 套）；回归 `verify-render` **76/76 PASS**、`validate:scene` 全部通过；
- **Studio Unity 风格停靠布局（可拖拽分隔条 / 页签拖出浮动 / 停靠到左栏与底栏 / 页签重排 / 持久化）**：
  - 新增 `studio/src/editor/dockStore.js`：`reactive dockState`（`leftW/rightW/consoleH`、`right/left/bottom` 页签队列、`rightActive/bottomActive`、`floating[]`、`zTop`），默认布局与旧版完全一致（左 278 / 右 432 / Console 240、18 个页签全在右侧）；localStorage 持久化（key `odts-studio-dock-v2`，150ms 防抖）并在载入时净化（数值钳制、未知/重复面板丢弃、缺失面板按默认顺序补回右侧、校验激活页签、浮动窗 `z` 重排）；导出 `dockPanelTo / floatPanel / moveFloat / resizeFloat / bringFloatToFront / locatePanel / resetDockLayout / isDockCustom / hitTestDock`；
  - 分隔条：左栏（`data-testid="split-left"`）、右栏（`split-right`）、底栏 Console 高度（`split-console`）三条拖动热区，拖动中实时更新 `--left-w / --right-w` 与底栏高度（左 190–560、右 300–760、Console 96–640，且保证中间画布 ≥ 320px），ResizeObserver + rAF 节流调用 `editor.engine.resize()` 与 2D overlay 重排；双击分隔条复位单项，工具条「重置布局」（`data-testid="dock-reset"`）复位全部；
  - 底栏改为 `.center-panel` 内 `position:absolute` 覆盖层（默认高度 240 时视觉与画布几何与旧版一致，不挤压画布）；底部页签条仅在停靠了面板时出现（内置「Console」+ 停靠面板），Console 与停靠面板按 `bottomActive` 切换；
  - 页签拖拽：右栏页签按住拖动 ≥5px 进入拖拽（ghost 标签 + 落点竖线），松手按 `hitTestDock` 结果：落在左/右/底栏页签条（按按钮中点算插入位置）或容器空白区 → 停靠，落在其它区域 → 以松手位置为基准弹出浮动窗（默认宽 `clamp(视口宽*0.3, 280, 460)`、高 `clamp(视口高*0.52, 180, 520)`）；同容器内可重排；拖动后 200ms 内抑制 click 防止误切页签；
  - 浮动窗口 `studio/src/components/DockFloating.vue`：标题栏拖动移动（保证标题栏不会完全拖出视口）、右下角拖动缩放（最小 280×180）、`data-testid="float-head"` / `float-resize` / `float-redock`（⇥ 停靠回右侧末尾）与标题栏双击停靠、点击置顶（`zTop` 自增）；拖动标题栏经过停靠区域时写 `body.dataset.dockDrop` 高亮该区域，松手即停靠；
  - 左栏停靠：`unified/3d/2d` 三种视图的页签条均可接收停靠面板（内置按钮 `data-dock-builtin="1"`，停靠页签追加在内置按钮之后，不影响 2D「场景树/图层」等既有 `nth-child` 选择器）；选中停靠页签时左栏切换为该面板，点内置页签（如「场景树」）自动回到内置视图并恢复右侧激活页签；3D 视图仅在存在停靠面板时渲染页签条，否则三堆叠结构不变；
  - 激活态与 `state.tab` 双向同步：`state.tab` 变化自动同步 `rightActive / bottomActive / floating 置顶`，右栏 / 底栏 / 左栏停靠页签点击或 `activatePanel(id)` 也会回写 `state.tab`，`release` 面板沿用 `can('canPublish')` 权限门禁；
  - 无头钩子：`window.__DT_STUDIO__.dock = { state, reset, dockPanelTo, floatPanel, activatePanel, isCustom }`；`body.dataset` 新增 `dockFloating / dockRight / dockLeft / dockBottom / dockBottomActive / dockSizes / dockCustom`；
  - 新增验证 `tools/verify/verify-dock.mjs`（**42 项**，无头 Chrome + CDP 真实指针事件：默认布局与真实点击、左/右分隔条拖动/上下限/双击复位（含引擎 `renderWidth` 联动）、Console 高度拖动/下限/复位、拖出「特效」为浮动窗、浮动窗移动与缩放、⇥ 停靠回右侧、拖到底栏并切换 Console/特效页签、右栏页签重排、拖到左栏停靠与内置页签切换、localStorage 内容、`Page.reload` 后布局完整保留、重置布局、零控制台错误），加入 `tools/regression/run-regression.sh`（30→31 套）；
- **Studio 特效视口拖拽定位（发射点标记 + 位移 gizmo，写回 `effects[].offset`，可撤销）**：
  - 特效面板每张卡片新增「定位/拖动」按钮（`data-testid="fx-locate"`，选中后变为 `✓ 拖动中`，卡片带 `data-fx` / `fx-card-<id>` 与 `.selected` 高亮）；选中特效后视口显示常驻发射点标记球 `__dt_fx_marker`（`metadata.dtFxMarker`、叠加渲染组 1，不写入场景 JSON）并挂位移 gizmo（旋转/缩放 gizmo 关闭，`Q/W/E/R` 切旋转/缩放时被钳制为 `move`，切到「选择」工具只隐藏 gizmo、保留标记与选中）；
  - 拖动规则：挂节点特效 `offset = 标记世界坐标 − 锚点节点世界坐标`，无节点特效 `offset = 标记世界坐标`；拖动中只做运行时预览（实时更新标记球与 `EffectsEngine` 记录的发射点 `ps.emitter` / `ps.emitterNode`，不写脏场景 JSON）；松手后经 `onEffectMove → syncEffectOffset` 四舍五入到 4 位小数写回 `effects[].offset`，Undo 标签「移动特效 `<id>`」，一次拖动一个撤销步，Undo/Redo 后选中态、标记与 gizmo 保持；面板改 `offset` / 改挂载节点时标记跟随，锚点节点被动画/遥测移动时每帧跟随；
  - 互斥与取消：特效选中与 3D 节点 / 2D 组件选中互斥；`POINTERPICK` 点中标记球不当作点空白（保持特效选中），点中 3D 物体退出特效定位并选中该节点；`Esc` 取消特效定位且右侧停留在特效页签；删除正在定位的特效时选中 / 标记 / gizmo 一并清理；
  - 修复：`SceneOverlayEditor.vue` / `Canvas2DEditor.vue` 的 window `keydown` 对 `Esc` 无条件 `selectComponent(null)`（会把右侧页签切到「画布」并打断特效定位）→ 仅当确实选中 2D 组件时才清空；
  - 修复：`viewer/src/runtime/buildScene.js` 的 `registerShadowCasters` 把编辑器辅助网格（`metadata.dtFxMarker` 的定位标记球 `__dt_fx_marker`）计入了阴影投影/接收（Studio 基线 18/19，期望 17/18，`verify-render` 失败）→ 跳过辅助网格并 `receiveShadows = false`，`verify-render` 恢复 **76/76 PASS**；
  - 无头钩子：`window.__DT_STUDIO__` 新增 `selectEffect(id)` / `syncEffectOffset(id, offset)`，`body.dataset.selectedFxId`；工具栏 / 状态栏显示「已选特效 fx-flow（flow · 挂载 pump01）」与「特效 fx-flow · 拖动视口箭头改位置（Esc 取消）」；
  - 新增验证 `tools/verify/verify-fx-gizmo.mjs`（**46 项**：基线、面板按钮/选中态/提示、3D 节点互斥、工具钳制、挂节点拖拽（预览/写回/历史标签/校验/Undo/Redo）、面板改 offset 与挂载节点后标记跟随、新建世界坐标特效拖拽、POINTERPICK 守卫、Esc 取消、删除与撤销恢复、保存到服务端 + 校验 + 重载持久化、零控制台错误），加入 `tools/regression/run-regression.sh`（29→30 套）；回归 `verify-effects` 81/81、`verify-unity` 52/52、`verify-studio-2d` PASS；
- **视觉轨 ⑤ 桌面端（Tauri v2 · Windows EXE / MSI，复用 Web 产物与 `dt-runtime-config@1` 约定）**：
  - 新增 `desktop/` 子项目（`@tauri-apps/cli@2.13.1` 精确版本；Rust 侧仅 `tauri 2` + `tauri-build 2` + `custom-protocol`，`src/main.rs` 只有 `tauri::Builder::default().run(generate_context!())`，不注册任何 IPC 命令）；
  - `desktop/scripts/prepare-frontend.mjs` 把 `viewer/dist`（或 `--from <发布包目录>`）复制到 `desktop/frontend`（`frontendDist`，758 文件 / 96.6 MB），并写入 `runtime-config.json`（`dt-runtime-config@1`：`target: "desktop"`、`demo: true`、`defaultScene: "scenes/waterplant.scene.json"`、`title: "数字水厂 · 全流程孪生监控"`、`tbRest/tbWs/mqttWs/studioBase/aiBase` 空串）与 `desktop-manifest.json`（`dt-desktop-manifest@1`）；支持 `--scene` / `--title` / `--out` / `--check`；Runtime 侧零改动（`loadRuntimeConfig()` 在 Tauri 内置协议下直接 fetch 内置资源）；
  - `desktop/src-tauri/`：`productName=OpenDigitalTwinStudio`、`identifier=cn.opendigitaltwinstudio.desktop`、`[[bin]] name = "OpenDigitalTwinStudio"`，主窗口 1440×900（最小 1024×640）标题 `OpenDigitalTwinStudio · 数字孪生桌面端`；`capabilities/default.json` 仅 `core:default`（不授予 fs / shell / http）；`bundle.targets = ["msi"]`（WiX 3.14，`bundle.windows.nsis` 的 `currentUser` 配置保留给可选 `build:nsis`）；
  - 图标：`desktop/scripts/gen-icon.mjs` 纯 Node（zlib）生成 1024×1024 RGBA PNG（深蓝渐变圆角底 + 白色等轴测立方体），再由 `tauri icon` 派生 `32x32.png` / `64x64.png` / `128x128.png` / `128x128@2x.png` / `icon.png` / `icon.ico`（`source.png` 一并入库）；
  - 脚本：`prepare:frontend`、`gen:icon`、`build:exe`（`tauri build --no-bundle`）、`build:msi` / `build`（`--bundles msi`）、`build:nsis`（可选）；产物 `target/release/OpenDigitalTwinStudio.exe`（30.7 MB）与 `target/release/bundle/msi/OpenDigitalTwinStudio_0.1.0_x64_en-US.msi`（24.4 MB），`target/`、`frontend/`、`gen/` 均已 gitignore；
  - 新增验证 `tools/verify/verify-desktop.mjs`（**24 项**全通过，独立脚本、不进入 29 项全量回归）：静态校验（tauri.conf.json / 版本三处一致 / Cargo.toml / capabilities / 图标 / frontend 约定与 manifest）+ 产物存在与体积 + 真实启动 exe 的 WebView2 page 级 CDP 冒烟（`WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9229`、隔离 `WEBVIEW2_USER_DATA_FOLDER`；来源 `http://tauri.localhost/`、`sceneReady=1`、`__DT_CONFIG_RESOLVED__` schema/demo/defaultScene/version/title、`__DT_RUNTIME__` 122 节点 / 16 规则 / 7 标签、canvas 1440×900、UA 含 `Edg/`、`tank1.liquid` 液位缩放随演示遥测变化、`guard1` 巡逻位置 3s 内变化、零本地 5180/8080 请求、零控制台错误、截图 `logs/desktop-smoke.png`、`taskkill /T /F` 清理）；
  - 文档：新增 [`docs/desktop-packaging.md`](docs/desktop-packaging.md)（构建/组装约定/安全配置/验证/常见问题/限制），README 路线图与功能表、`docs/development-log.md` 同步；
  - 环境备注（本机构建）：Rust 1.100.1 stable-x86_64-pc-windows-msvc 以 rustup `--profile minimal --no-modify-path` 用户级安装；crates.io 依赖正常拉取；Tauri bundler 工具下载 GitHub Releases 超时（`timeout: global`）→ 用 `TAURI_BUNDLER_TOOLS_GITHUB_MIRROR_TEMPLATE` 指向 gh-proxy 镜像后完成；NSIS 的 `makensis.exe` 被 Windows Defender 以 `os error 225` 拦截（未关闭防护），改用 WiX MSI 作为默认安装包目标；
- **P3-M2 LogicFlow 可视化逻辑编排画布（schema v1.9 向后兼容扩展 `orchestrations[].layout`）**：
  - 新增依赖 `@logicflow/core@2.2.5`（精确版本），Studio「事件编排」页签顶部新增 LogicFlow 节点画布：把 `orchestrations[]` 展开为「触发 → 动作」有向图（顶层顺序串联；`if` 分 `then` / `else` 带标签边并汇合，空分支直连；`sequence` 子序列逐列展开），节点按类型着色（trigger / action / if / seq）、禁用编排节点置灰、当前选中编排节点高亮；
  - 纯函数图模型 `studio/src/editor/orchFlow.js`（`buildOrchGraph` / `autoLayoutOrch` / `triggerSummary` / `actionSummary` / `buildOrchFlowData`），无 DOM / LogicFlow 依赖，可在组件与测试中复用；自动分层布局按最长路径列号分列、同列冲突顺延、按编排纵向分块；
  - 交互：点击节点或连线选中对应编排（与编排列表、右侧编辑区联动）；拖动节点松手后坐标写入 `orchestrations[].layout[节点key] = {x,y}`（可撤销/重做，Undo 标签「编排画布拖动 <id>」）；工具栏「适应 / 自动重排（清空全部 layout，一个撤销步）/ － / ＋ / 放大（全屏浮层，双 rAF 后 resize+fitView）/ 还原」；重渲染时还原视口 transform，内容签名未变跳过重绘；
  - 3 个编排模板一键新建（`ORCH_FLOW_TEMPLATES`）：遥测超温 → 高亮 + 告警、点击 → 延时序列、变量告警 → if/else 分支（自动补建变量 `alarmOn` 并按 name 去重）；
  - Store 新增 `addOrchestrationFromTemplate` / `setOrchFlowPosition` / `clearOrchestrationLayout`（经 `window.__DT_STUDIO__` 暴露）；
  - schema：`$defs.orchestration.properties` 新增可选 `layout`（节点 key → `{x,y}`，`additionalProperties:false`），仅编辑器布局、Runtime 忽略，旧场景完全兼容；`validate:scene` 与 `/api/scene/validate` 通过；
  - 新增验证 `tools/verify/verify-orch-flow.mjs`（27 项断言：渲染/分层几何/标签、点击联动、拖拽持久化 + Undo/Redo、自动重排、缩放/适应/全屏、3 模板与变量去重、保存回读 + 服务端校验 + 重载恢复、零控制台错误），全量回归 28 → 29 套；`mcp/scripts/verify-mcp.mjs` 支持 `TB_URL` 环境变量覆盖 ThingsBoard 地址（与其它 verify 脚本一致）；
  - 文档：`docs/editor-fields.md` 第 27 节、`docs/development-log.md`、README（验证表 / 路线图 / 致谢）；
- **视觉轨 ④ 自定义片段着色器（schema v2.0 向后兼容扩展 `materials[].shader`）**：
  - 材质可选 `shader` 字段：`{ enabled, preset, fragment, uniforms }`，`enabled !== false` 且 `fragment` 非空时以 Babylon `ShaderMaterial` 覆盖渲染，默认走内置顶点着色器 + 用户 GLSL 片段；校验不通过 / 构建异常 / `enabled:false` 自动回退 PBR / Standard / NodeMaterial；
  - 内置 uniform：`uTime`（逐帧推进）、`uCameraPos`、`uBaseColor`、`uEmissiveColor`、`uAlpha`、`uMetallic`、`uRoughness`、`uAlbedo`、`uHasAlbedo`；内置 varying：`vUV` / `vNormalW` / `vPositionW` / `vPositionL` / `vNormalL`；辅助函数 `dtHash21` / `dtNoise21`；自定义参数在片段源码里用 `uniform float|vec2|vec3|vec4 名字;` 声明；
  - 8 个内置预设：扫描线 / 全息投影 / 能量脉冲 / 警戒条纹 / 边缘光 / 溶解（`discard`）/ 数据网格 / 等离子流动；
  - 前后端同源校验模块 `viewer/src/runtime/shaderSource.js`（纯函数，无 Babylon 依赖）：Studio 面板、`validateNow`、代码模式、服务端 `/api/scene/validate` 与 `/api/scene` 保存、Runtime 构建前共用同一套规则（禁预处理指令、括号配平、必须有 `void main()` 并写 `gl_FragColor`、禁 varying/attribute/gl_Position、内置 uniform 不可重声明、自定义 uniform 仅 4 种类型且非数组、类型/值一致性、未配置参数告警等）；
  - Studio 材质面板新增「自定义着色器 Shader」区：8 个预设一键新建（自动赋给选中节点、id 去重）、切换预设、源码编辑 + 「应用源码」（校验失败内联报错且不写入）、uniform 参数控件（float / vec 分量 + 名称含 color 的 vec3 色板）、启用开关、移除着色器；
  - Runtime 新增 `viewer/src/runtime/customShader.js`（`createCustomShaderMaterial` / `isShaderActive` / 逐帧 tick）并接入 `materials.js`；
  - 新示例场景 `viewer/public/scenes/shader-demo.scene.json`（8 预设 + 1 个 `enabled:false` 对照材质），并加入 GitHub Pages 静态演示版精选场景（9 → 10 个）；
  - 新增验证 `tools/verify/verify-shader.mjs`（49 项断言：Studio 视口 `ShaderMaterial` / 面板交互 / 非法源码与代码模式拒绝 / 服务端 API 正负例 / Runtime 着色器就绪、uniform 还原、`uTime` 递增、停用回退 PBR、零 console 错误），全量回归 27 → 28 套；
  - 缺陷修复：编辑态重建某个着色器材质会 `dispose(false, true)` 旧材质及其纹理，若多个材质共享 1×1 白色占位贴图会把其它着色器的 `uAlbedo` 一并释放导致画面消失 → 占位贴图改为每材质独立创建，并在 `verify-shader` 加回归断言；
- **GitHub Pages 在线演示**：新增 `pages.yml` 工作流，把 Runtime 静态站点发布到 <https://yywfyb.github.io/OpenDigitalTwinStudio/>（离线演示数据，打开即有动画）；
- **Studio 静态演示版（纯前端，无后端服务）**：新增 <https://yywfyb.github.io/OpenDigitalTwinStudio/studio/>
  - `vite.demo.config.js` + `npm --prefix studio run build:demo`（`base: './'`、编译期常量 `__DT_DEMO__`，普通构建/dev 行为不变），部署在站点子路径 `/studio/`；
  - 浏览器内演示后端 `studio/src/demo/demoBackend.js`：拦截 `/api/*`，自动演示管理员登录、内置 10 个精选示例场景（含 `shader-demo`） / 45 个公开模型 / 5 张公共纹理、场景读写 `localStorage`（`odts-demo:scene:<file>`）、`/api/play-draft` 草稿；治理 / 分析 / 仿真 / 发布 / AI / 上传 / 孪生体等返回明确中文提示；
  - 资源路径适配子路径：编辑器内部模型/纹理改写为 `../models/`、`../assets/`（保存与导出时转回规范 `/models/`、`/assets/`）；Runtime `loadScene.js` 新增 `demo-local:<file>` 本地场景读取（并在校验后深度相对化资产 URL，同时修复页面部署在子路径时材质纹理 404）；
  - Play 模式与「打开 Runtime 预览」在演示版指向同源站点根 Runtime（`?demo=1&scene=demo-local:...`）；
  - 新增验证 `tools/verify/verify-pages-studio-demo.mjs`（模拟 Pages 子路径的纯静态服务器 + 无头 Chrome，24 项断言，零真实 `/api` 请求）；
- **缺陷修复**：
  - Studio 校验把材质 `textures` 里的数值参数（`uScale` / `vScale` / `scale`）当成纹理路径报「纹理路径不合法」→ 仅校验字符串项；
  - 公开示例模型 `plant-floor-f1..f6.glb` 的 `scenes[0].nodes` 引用了越界节点索引（Babylon 加载报 `Failed to find index` 并回退占位体）→ 修正 GLB 场景节点列表；
- **Runtime 首屏加载优化**：`vite` 构建合并 vendor chunk（JS 产物 1454 → 664，首屏请求 789 → 26）；新增加载遮罩与 WebGL 不可用 / 加载失败的明确提示；
- **测试稳健性**：`verify-simulation` 推演对比断言改为按基线/场景驱动是否相同判定（温度强降温相位驱动被钳制为 0 时两线重合属正确行为）；
- 进行中：视觉轨 ⑤ 移动端（Android / iOS）打包、CESIUM-TREASURE-BOX 整合方案落地。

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
