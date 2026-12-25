# 自研编辑器面板字段清单（P1 编辑器 v0 + P2-M1 2D 画布 + P2-M2 glTF/3D 辅助 + P2-M3 脚本 + P3-M1 孪生体 + P3-AI 助手 + P2.5-M1 2D↔3D 联动 + P2.6-M1 同屏编辑/资源库 + P4-M1 材质/特效编辑器 + P4-M2 动画时间线 + P4-M3 Unity-like UX + P4-M4 组件化 Inspector/Prefab + P4-M5 事件编排/会话变量）

> 目标：在「底座不动，旁挂 Studio 编辑态 + Runtime 运行态」方案下，定义 Studio 编辑器 v0 的界面分区、
> 每个面板的字段、对应 `scene.schema.json` 路径与 Runtime 模块。编辑器 v0 输出/读取同一份 `scene.json`，
> Runtime 不做任何编辑器专用逻辑。
>
> 基准：`viewer/public/schemas/scene.schema.json`（**v1.9**，向后兼容 v1/v1.1/v1.2/v1.3/v1.4/v1.5/v1.6/v1.7/v1.8）、示例 `viewer/public/scenes/factory.scene.json`、
> P2-M2 综合示例 `viewer/public/scenes/aux-3d-demo.scene.json`、P2-M3 脚本示例 `viewer/public/scenes/script-demo.scene.json`、
> P2.5-M1 联动示例 `viewer/public/scenes/linkage-demo.scene.json`、P4-M1 材质/特效示例 `viewer/public/scenes/matfx-demo.scene.json`、
> P4-M2 动画示例 `viewer/public/scenes/animation-demo.scene.json`（含 `models/pulse.gltf`）。

## 1. 编辑器整体布局

```
┌──────────────────────────────────────────────────────────────────────┐
│ 工具栏：新建 / 打开 / 导入模型 / 校验 / 保存 / 导出 / 预览(debug)      │
├──────────────┬───────────────────────────────────────┬───────────────┤
│ 场景树        │                                       │ 属性检查器     │
│ (Scene Tree) │         3D 画布（Babylon）             │ (Inspector)   │
│              │         选中/变换 gizmo                │               │
│              ├───────────────────────────────────────┤  — 节点属性    │
│ 资源/节点库   │  底部抽屉：绑定 / 事件 / UI Overlay /   │  — 变换        │
│ (Palette)    │  环境 / 校验结果（Tab 切换）            │  — 材质        │
│              │                                       │  — params     │
└──────────────┴───────────────────────────────────────┴───────────────┘
```

P1 编辑器 v0 只做「单场景、单文件、本地保存/导出」，不做账号、多人协作（后续阶段接 SeaweedFS / Keycloak）。
P2.6-M1 起默认「同屏编辑」：3D canvas 上叠加 Runtime 同源 2D overlay，左栏同时提供场景树与 2D 资源库
（见第 19 节）；上传图片存本机 `viewer/public|dist/assets/library/uploads`，元数据存 `data/library/manifest.json`。

## 2. 工具栏（Toolbar）

| 控件 | 行为 | 对应数据/模块 |
| --- | --- | --- |
| 新建场景 | 生成最小合法骨架（version/id/nodes/bindings） | `scene.schema.json` required 字段 |
| 打开场景 | 选择本地 `.scene.json` 或输入 URL | `loadScene.js` 的同款校验流程 |
| 导入模型 | P2-M2：左侧「模型库」上传 .glb/.gltf（≤20MB）后「+ 引用」建节点 | 节点 `kind:"gltf"` + `gltf.url/unitScale` |
| 校验 | 运行 Ajv 校验 + 引用完整性检查 | `npm run validate:scene` 同等逻辑 |
| 保存 / 另存为 | 下载 JSON 或写入浏览器存储 | 输出必须通过 schema |
| 导出 | 导出 `scene.json` + 依赖资源清单 | 资源清单 P2 才有内容 |
| 预览 | 以 `?scene=<url>&debug=1` 打开 Runtime | `main.js` 的 `?scene=` / `?debug=1` |

## 3. 场景树（Scene Tree）

数据源：`scene.nodes[]`。树按 `parent` 字段组装；未指定 `parent` 的节点挂根。

| 字段 | 控件 | schema 路径 | 说明 |
| --- | --- | --- | --- |
| 节点 id | 只读文本（重命名需同步引用） | `nodes[].id` | 全局唯一，引用锚点（binding/event/ui.anchor） |
| 显示名 | 文本输入 | `nodes[].name` | 仅展示用 |
| 类型 kind | 下拉（固定枚举；gltf 由模型库「+ 引用」创建） | `nodes[].kind` | group/ground/grid/gltf/procedural.motor/pump/tank/pipe/crate |
| 父节点 | 下拉选择其他 group | `nodes[].parent` | 只允许挂 `group`（v0 约束，schema 暂不强制） |
| 可见性 | 眼睛图标 | `nodes[].visible` | 运行时 buildScene 直接生效 |
| 实体绑定 | 文本/下拉（设备列表） | `nodes[].entityRef` | 遥测匹配、批量绑定 `{root}`、点击选中 |
| 拖拽排序 | 树内拖拽 | 数组顺序 | 仅影响列表展示，不影响渲染层级 |

树节点右键菜单（v0）：复制 id、删除节点（同时提示清理引用）、定位到画布、折叠子树。

## 4. 属性检查器（Inspector：节点）

> P4-M4 起右侧改为 Unity 风格组件列表（固定 Transform + 可选组件），字段与门控见第 23 节；以下为 P1 v0 字段历史。

### 4.1 变换 Transform

| 字段 | 控件 | schema 路径 | 备注 |
| --- | --- | --- | --- |
| 位置 | 三轴数字输入 + gizmo 拖拽 | `nodes[].transform.position` `[x,y,z]` | 世界坐标（父节点为 group 时为局部坐标） |
| 旋转 | 三轴数字输入（弧度）+ 旋转 gizmo | `nodes[].transform.rotation` | Babylon 弧度制 |
| 缩放 | 三轴数字输入 + 缩放 gizmo | `nodes[].transform.scaling` | 默认 `[1,1,1]` |

gizmo 拖拽结束才写回 JSON（提交式），拖动中只改运行时 TransformNode，避免每帧改文档。

### 4.2 材质 Material（覆盖主网格）

| 字段 | 控件 | schema 路径 | 备注 |
| --- | --- | --- | --- |
| 基础色 | 颜色选择器 | `nodes[].material.baseColor` | `#rrggbb` |
| 自发光色 | 颜色选择器 | `nodes[].material.emissiveColor` | 告警闪烁目标常用 |
| 高光色 | 颜色选择器 | `nodes[].material.specularColor` | |
| 透明度 | 滑杆 0~1 | `nodes[].material.alpha` | |

说明：material 只覆盖 builder 生成的主网格；`heat/color/blink` 绑定会在运行时克隆材质，两者不冲突。

### 4.3 参数 Params（按 kind 动态表单）

| kind | 字段 | schema 路径 | 默认/说明 |
| --- | --- | --- | --- |
| ground | width / height | `nodes[].params.width/height` | 60 / 40 |
| grid | width / depth / step / color / alpha | 同名 | 56 / 36 / 2 / `#1a425c` / 0.5 |
| procedural.pipe | radius / points | `nodes[].params.radius/points` | 折点数组 `[[x,y,z],...]`，P1 用可编辑列表 |
| procedural.crate | size | `nodes[].params.size` | 1.0 |
| motor / pump / tank | 暂无暴露参数 | — | 尺寸固定，P2 再参数化 |

### 4.4 元数据 Metadata

| 字段 | 控件 | schema 路径 | 备注 |
| --- | --- | --- | --- |
| 自定义键值 | 键值对编辑器 | `nodes[].metadata` | 透传，Runtime 不消费；留给资产库/标注 |

## 5. 数据绑定面板（Bindings）

分两个 Tab：**直接规则**（`bindings.rules`）与**批量规则**（`bindings.batchRules`）。

### 5.1 直接规则 Binding Rule

| 字段 | 控件 | schema 路径 |
| --- | --- | --- |
| 规则 id | 自动生成，可改 | `bindings.rules[].id` |
| 启用 | 开关 | `bindings.rules[].enabled` |
| 设备（entity） | 下拉（场景内 entityRef 去重） | `bindings.rules[].source.entity` |
| 测点（key） | 下拉（rpm/temperature/alarm/level/自定义） | `bindings.rules[].source.key` |
| 目标节点 | 下拉（场景树节点，含子网格路径 `root.shaft`） | `bindings.rules[].target.node` |
| 属性路径 | 文本（property 规则用） | `bindings.rules[].target.path` |
| 规则类型 | 下拉 spin/heat/blink/level/property/color | `bindings.rules[].type` |
| 参数 | 按类型动态表单 | `bindings.rules[].params` |

类型参数表单：

| type | params 字段 | 控件 |
| --- | --- | --- |
| spin | `factor` / `axis` | 数字 / x-y-z 下拉 |
| heat | `min` / `max` / `cold` / `hot` | 数字×2 / 颜色×2 |
| blink | `color` | 颜色 |
| level | `height` / `baseY` | 数字×2 |
| property | `path` / `min` / `max` / `from` / `to` | 文本 + 数字×4（测点区间线性映射到属性区间） |
| color | `min` / `max` / `stops` / `channel` | 数字×2 / 色标列表 / 通道名 |

### 5.2 批量规则 Batch Rule

| 字段 | 控件 | schema 路径 |
| --- | --- | --- |
| 规则 id | 自动生成 | `bindings.batchRules[].id` |
| 启用 | 开关 | `bindings.batchRules[].enabled` |
| 设备通配 | 文本，支持 `*`（如 `Motor-*`、`*`） | `bindings.batchRules[].match.entityPattern` |
| 测点 | 文本/下拉 | `bindings.batchRules[].match.key` |
| 目标模板 | 文本，占位符 `{root}` `{entity}` | `bindings.batchRules[].target.nodeTemplate` |
| 规则类型/参数 | 同直接规则 | `type` / `params` |

编辑器需实时展示「该批量规则当前命中哪些节点」（用运行时同款 glob + entityRoots 逻辑计算），避免空绑定。

## 6. 事件面板（Events）

| 字段 | 控件 | schema 路径 |
| --- | --- | --- |
| 规则 id | 自动生成 | `events[].id` |
| 启用 | 开关 | `events[].enabled` |
| 触发类型 | 下拉 click / telemetry | `events[].trigger.type` |
| 匹配：设备通配 | 文本 | `events[].trigger.match.entityPattern` |
| 匹配：节点通配 | 文本 | `events[].trigger.match.nodePattern` |
| 匹配：测点 | 文本 | `events[].trigger.match.key` |
| 条件 when | 下拉 truthy/falsy/gt/gte/lt/lte/eq/neq | `events[].trigger.when` |
| 阈值 value | 数字/布尔/文本 | `events[].trigger.value` |
| 动作列表 | 可增删排序 | `events[].actions[]` |
| 动作：类型 | 下拉 select / clearSelection / toast / highlight / jump / **script** | `events[].actions[].type` |
| 动作：面板 | 文本（select 用） | `events[].actions[].panel` |
| 动作：级别 | info/warning/error（toast 用） | `events[].actions[].level` |
| 动作：文案 | 文本模板 `{entity}{key}{value}{label}`（toast 用） | `events[].actions[].message` |
| 动作：持续时间 | 数字 ms（toast/highlight 用） | `events[].actions[].ttlMs` |
| 动作：高亮颜色 | 颜色（highlight 用，默认 `#ffcc00`） | `events[].actions[].color` |
| 动作：跳转地址 | 文本 URL（jump 用） | `events[].actions[].url` |
| 动作：跳转目标 | 下拉 `_blank` / `_self`（jump 用） | `events[].actions[].target` |

telemetry 触发是**上升沿**语义（Runtime `events.js` 内部记住上次结果），编辑器表单提示文案需注明。
`highlight` 在 Runtime 中对事件关联节点做 TTL 闪烁高亮（`main.js` 的 `eventHighlight` HighlightLayer）；
`jump` 通过 `window.open(url, target)` 跳转并清空 `opener`（防 tabnabbing）。

## 7. UI Overlay 面板（2D / 3D 占位）

数据源：`ui.overlays[]`。

| 字段 | 控件 | schema 路径 | P1 状态 |
| --- | --- | --- | --- |
| overlay id | 自动生成 | `ui.overlays[].id` | |
| 类型 | 下拉 label / metric / panel | `ui.overlays[].type` | label 已实现；metric/panel 为 P2 占位 |
| 3D 锚点 | 下拉场景节点 | `ui.overlays[].anchor` | label 必填 |
| 标题 | 文本 | `ui.overlays[].title` | |
| 显示测点 | 多选 | `ui.overlays[].keys` | 标签第二行按 key 依次展示 |
| 3D 偏移 | 三轴数字 | `ui.overlays[].offset` | 相对锚点 |
| 标签宽度 | 数字（世界单位） | `ui.overlays[].width` | 默认 4.6 |
| 2D 布局 | 拖动/缩放在 2D 画布完成 | `ui.overlays[].layout` `{x,y,w,h}` | 0~1 归一化，P2 接入 moveable+selecto |

另：`ui.selection.enabled`（是否允许点选高亮）、`ui.selection.panel`（选中详情面板 id，内置 `entity-detail`）。

## 8. 环境与相机面板（Environment / Camera）

| 字段 | 控件 | schema 路径 |
| --- | --- | --- |
| 背景色 | 颜色 | `environment.clearColor`（天空盒 `skybox.type=none` 时生效） |
| 雾模式 | 下拉 none/exp/exp2/linear | `environment.fog.mode` |
| 雾密度/起止/颜色 | 数字/颜色（按模式显隐） | `environment.fog.density/start/end/color` |
| 半球光方向/强度/色/地色 | 方向向量 + 数字 + 颜色 | `environment.hemisphericLight.*` |
| 平行光方向/强度/色 | 同上 | `environment.directionalLight.*` |
| 点光位置/强度/色 | 同上 | `environment.pointLight.*` |
| 辉光开关/强度 | 开关+滑杆 | `environment.glow.enabled/intensity` |
| 相机 alpha/beta/radius | 滑杆（或画布拖拽后回写） | `camera.alpha/beta/radius` |
| 相机 target | 三轴 | `camera.target` |
| 缩放/俯仰限制 | 数字 | `camera.lowerRadiusLimit/upperRadiusLimit/upperBetaLimit` |
| 滚轮灵敏度/平移灵敏度 | 数字 | `camera.wheelDeltaPercentage/panningSensibility` |

相机字段提供「从当前视角捕获」按钮：读 Runtime 相机实时值写回表单。

## 9. 校验面板（Validation）

| 检查项 | 依据 | 级别 |
| --- | --- | --- |
| JSON Schema 校验 | `scene.schema.json`（Ajv 2020-12） | error |
| 节点 id 重复 | `nodes[].id` | error |
| `parent` / `anchor` / `target.node` 引用不存在 | 引用完整性 | error |
| `entityRef` 未出现在任何 binding | 提示 | warning |
| 批量规则命中 0 个节点 | glob 计算结果 | warning |
| label overlay 缺 `anchor` | 语义检查 | warning |
| `version` 不在 `[1, 1.1, 1.2]` | schema enum | error |

保存/导出前必须 0 error；warning 允许导出但显示角标。

## 10. 与 Runtime 模块的对应关系

| 编辑器面板 | 输出路径 | Runtime 消费模块 |
| --- | --- | --- |
| 场景树 / 属性 | `nodes[]` | `runtime/buildScene.js`（BUILDERS 注册表） |
| 节点可见性/变换/材质 | `nodes[].visible/transform/material` | `buildScene.js` 构建后应用 |
| 数据绑定 | `bindings.rules[]` / `bindings.batchRules[]` | `runtime/bindings.js`（`resolveBindingRules` + `BindingEngine`） |
| 事件 | `events[]` | `runtime/events.js`（`EventEngine`） |
| Overlay | `ui.overlays[]` | `runtime/labels.js`（label）；metric/panel P2 |
| **2D 画布 / 组件（P2-M1）** | `ui.canvas` / `ui.components[]` | `runtime/ui2d.js`（`UiLayer` + `UiDataStore` + `createComponentView`） |
| 环境 / 相机 | `environment` / `camera` | `main.js`（`applyEnvironment` / `createCamera`） |
| **glTF 模型节点（P2-M2）** | `nodes[].kind="gltf"` + `nodes[].gltf` | `runtime/gltf.js`（容器缓存/多实例/失败兜底）+ `buildScene.js` |
| **剖切 / 标注 / 漫游 / 特效（P2-M2）** | `clipping` / `annotations[]` / `tour` / `effects[]` | `runtime/aux3d.js`（ClipEngine / AnnotationLayer / TourPlayer / EffectsEngine） |
| 校验 | 整体 | `runtime/loadScene.js`（Ajv）+ `scripts/validate-scene.mjs`（CI 同款） |

## 11. P1 编辑器 v0 范围与后续

P1 v0 只做：本地打开/保存、场景树、节点变换/材质/可见性、绑定与事件表单、label overlay、环境/相机、校验、`?debug=1` 预览。
P2-M1 已增加：2D 自由画布（moveable+selecto）、7 类 2D 组件、多测点数据绑定、overlay / screen 双模式（见第 12 节）。
P2-M2 已增加：glTF/GLB 模型库与 `kind:"gltf"` 节点、3D 辅助（剖切/标注/漫游/粒子特效，见第 13、14 节）。
P2 后续：Monaco 脚本动作（events 自定义脚本 + 沙箱）、2D 对齐吸附与快捷键、组件级动画。
P3 增加：LogicFlow 逻辑编排、SeaweedFS 资源库、多场景/发布流。

## 12. 2D 自由画布（P2-M1，schema v1.1）

### 12.1 画布面板（Canvas）

| 字段 | 控件 | schema 路径 | 默认/说明 |
| --- | --- | --- | --- |
| 画布宽 / 高 | 数字输入 | `ui.canvas.width` / `ui.canvas.height` | 1920 × 1080（设计像素） |
| 模式 | 下拉 overlay / screen | `ui.canvas.mode` | overlay：3D 上叠加；screen：纯 2D 大屏（隐藏 3D） |
| 背景色 | 颜色 | `ui.canvas.background` | `#05080f` |
| 背景透明度 | 数字 0~1 | `ui.canvas.backgroundAlpha` | overlay 默认 0（透明） |
| 适配方式 | 下拉 contain / cover | `ui.canvas.fit` | contain 等比完整显示；cover 填满裁切 |

Runtime 按容器尺寸对设计画布做 `transform: translate(-50%,-50%) scale(s)` 等比适配，`ResizeObserver` 自适应。
Studio 中打开「画布」面板不会创建 `ui` 字段，修改任一字段才写入并升级 `version=1.1`。

### 12.2 组件库（Library）

左侧「2D 资源 → 组件库」。每项 `draggable`，`dataTransfer` 写入 `application/x-dt-component = <type>`；
拖入画布以落点为组件中心创建并自动夹取到画布内；点击卡片按默认位置添加。

| type | 标签 | 默认 w×h | Runtime 渲染 |
| --- | --- | --- | --- |
| `echarts.line` | 折线 | 520×260 | ECharts Line（多序列/平滑/面积/图例，环形历史 maxPoints） |
| `echarts.bar` | 柱状 | 420×260 | ECharts Bar（多序列） |
| `echarts.gauge` | 仪表盘 | 260×260 | ECharts Gauge（min/max/单位） |
| `text` | 文本 | 320×64 | 模板 `{value}{unit}{entity}{key}`，字号/颜色/对齐 |
| `image` | 图片 | 320×200 | `src`/`object-fit`/透明度 |
| `progress` | 进度条 | 360×96 | 首条绑定 / `config.max` |
| `metric` | 指标 | 240×120 | 首条绑定 + 前缀/单位/精度 |

### 12.3 画布交互（moveable + selecto）

| 操作 | 实现 | 写回字段 |
| --- | --- | --- |
| 单击选中 | 视口 click（5px 位移阈值；同组自动整组选中；Shift/Ctrl 追加/移除） | — |
| 拖拽移动 | moveable `drag`/`dragGroup`（多选时整组位移） | `x` / `y`（设计像素，四舍五入） |
| 角点缩放 | moveable `resize`（单选框；`e.drag.beforeTranslate` 同步 x/y） | `x`/`y`/`w`/`h`（最小 8px） |
| 旋转 | moveable `rotate`（顶部圆点，绝对角度） | `rotation`（deg，0.1 精度） |
| 框选 | selecto（空白处起拖，`selectFromInside:false`；Shift 累加） | — |
| 成组/解组 | 多选后「成组 / 解组」按钮 | `groupId` |
| 图层顺序 | 上移/下移/置顶/置底（按 zIndex 排序后重排 1..N） | `zIndex` |
| 锁定 | 组件/锁定按钮（锁定的组件不进入 moveable target，不可拖动） | `locked` |
| 复制 / 删除 | 按钮或 Delete/Backspace（输入控件内不拦截） | 新增/删除组件 |

注意：页面用 CSS scale 缩放，moveable 的 `beforeTranslate`/`e.width` 已是设计像素，不能再次除以页面缩放
（曾因此出现「拖动距离翻倍」）；拖拽手势期间及结束后 300ms 内忽略 selecto 的 `selectEnd`，避免控制框内起拖被误判为框选。

### 12.4 组件属性面板（Component Inspector）

| 分组 | 字段 | schema 路径 |
| --- | --- | --- |
| 基本 | type 切换、名称、id（只读展示） | `ui.components[].type/name/id` |
| 几何 | X/Y、W/H、旋转、zIndex | `x/y/w/h/rotation/zIndex` |
| 状态 | 可见、锁定、groupId（+解组） | `visible/locked/groupId` |
| 卡片样式 | 背景（+透明）、边框色/宽、圆角、内边距 | `style.background/borderColor/borderWidth/borderRadius/padding` |
| 类型配置 | 见 12.5 | `config.*` |
| 数据绑定 | 多行：entity/key/label/unit/precision/color，+绑定/-删除；**v1.5** 每行「跟随选中」勾选框（`entity` 写为 `$selection`，输入框禁用并回退到具体实体名） | `bindings[]`（`entity:"$selection"`） |
| 组件事件 | **v1.5** 「+ 点击事件 / + 悬停事件」+ 事件卡片（id/触发类型/删除/动作列表），详见第 18 节 | `events[]` |

多选时只显示批量操作（成组/解组/锁定/复制/置顶/置底/删除），几何与绑定提示单选后再编辑。

### 12.5 按类型的 config 字段

| type | config 字段 |
| --- | --- |
| echarts.line | `title` `smooth` `area` `showLegend` `maxPoints` `yMin` `yMax` |
| echarts.bar | `title` `showLegend` `maxPoints` `yMin` `yMax` |
| echarts.gauge | `title` `min` `max` `unit` |
| text | `text`（模板）`fontSize` `color` `align` `bold` |
| image | `src` `fit` `opacity` |
| progress | `title` `max` `height` `color` |
| metric | `title` `unit` `precision` `fontSize` `color` `prefix` |

绑定语义：折线/柱状每个 binding 是一条序列；指标卡单条显示大数字、多条自动切换为多行列表（每行 label+值）；
仪表盘/进度条取首条 binding 的最新值；文本组件模板取首条值。

### 12.6 校验补充（2D）

| 检查项 | 级别 |
| --- | --- |
| 组件 id 重复 | error |
| 图片组件缺 `config.src` | warning |
| 绑定缺 entity/key | warning |
| 组件尺寸 < 8px | warning |
| `ui.canvas` 宽高缺失 | warning |

### 12.7 Runtime 行为（ui2d.js）

- `UiLayer(host, sceneJson)`：创建 `.dt-ui-page`（设计尺寸 + 背景），逐组件 `createComponentView`；
  `layout()` 按容器等比缩放，窗口 resize / 容器变化自动重算。
- `UiDataStore`：key=`componentId|entity|key`，`push(entity, values, ts)` 更新 latest 与环形历史；
  `entriesFor(comp)` 供视图刷新。
- 数据入口复用 `BindingEngine.ingest → onEntityData → uiLayer.push`：TB Widget `postMessage` 与 `?demo=1` 同路径。
- `mode=screen`：`body.ui-screen`（隐藏 3D canvas 与 3D HUD）；`mode=overlay`：2D 根层 `pointer-events:none`，
  组件矩形 `pointer-events:auto`（v1.5 起支持 click/hover），组件覆盖区域会拦截其下 3D 拾取，空白处仍可点选 3D。

## 13. glTF 模型库与导入（P2-M2，schema v1.2）

### 13.1 模型库面板（ModelLibrary，左侧栏顶部）

| 字段/操作 | 控件 | API / 存储 | 说明 |
| --- | --- | --- | --- |
| 上传模型 | 文件选择（accept `.glb,.gltf`） | `POST /api/models?file=<name>` | ≤20MB；GLB 校验 `glTF` 魔数，glTF JSON 校验 `asset.version`；同名覆盖；写 `viewer/public/models/` + `viewer/dist/models/` |
| 模型列表 | 列表行（名称 / 大小） | `GET /api/models` | 读 `viewer/public/models/` 目录 |
| + 引用 | 按钮 | `addGltfNode(url, name)` | 新增 `kind:"gltf"` 节点（默认位置 `[-7,0,6]`）、切到节点面板、预加载并重建场景 |

静态托管：Studio 中间件 `GET /models/*` → `viewer/public/models`；Viewer（5180）同目录静态服务，两端口模型一致。

### 13.2 gltf 节点字段（NodeInspector → 「glTF 模型」分组）

| 字段 | 控件 | schema 路径 | 默认/说明 |
| --- | --- | --- | --- |
| 模型 URL | 文本（非空才写回） | `nodes[].gltf.url` | 必填；约定 `/models/<file>.glb`，不在该目录时校验仅给 warning |
| unitScale | 数字 >0 | `nodes[].gltf.unitScale` | 默认 1；glTF 建模单位=米=场景单位，倍率乘在实例根节点缩放上 |
| 位置/旋转/缩放 | gizmo + 数字 | `nodes[].transform.*` | 与其他节点一致 |
| 材质覆盖 | 颜色/透明度 | `nodes[].material.*` | 对实例内全部子网格克隆材质后逐个应用 |
| 可见性/entityRef | 同普通节点 | `nodes[].visible` / `entityRef` | 绑定/批量规则可直接指向模型节点 |

Runtime 行为（`runtime/gltf.js`）：`LoadAssetContainerAsync(url, scene)` 按 URL 缓存 AssetContainer，
`instantiateModelsToScene(nameGen, false)` 实例化（多节点引用复用缓存）；**失败兜底**：404/解析错误时创建
占位线框（子网格 `<id>.fallback`）并置 `root.metadata.gltfFallback=true`，同时 toast 告警。
注意 Babylon 9.x 的 `InstantiatedEntries` 无 `meshes` 字段，子网格需从 `rootNodes[].getChildMeshes()` 收集。

## 14. 3D 辅助面板（P2-M2，schema v1.2，右侧「3D 辅助」Tab）

4 个子页签：剖切 / 标注 / 漫游 / 特效，全部直接读写 `state.scene`（deep watcher 自动标脏，保存走同一 scene API）。

### 14.1 剖切（Clipping）

| 字段 | 控件 | schema 路径 | 默认/说明 |
| --- | --- | --- | --- |
| 启用 | 开关 | `clipping.enabled` | 关闭 = `enabled:false`（对象保留）；开启时按默认值补全缺省字段 |
| 轴向 | 下拉 x/y/z | `clipping.axis` | 平面法线轴向 |
| 位置 | 滑杆 -15~15m（0.1 步进） | `clipping.position` | 沿轴向位置（场景单位=米） |
| 翻转 | 开关 | `clipping.flip` | 翻转保留侧 |
| 作用范围 | 下拉 global / 节点 id | `clipping.scope` | global 用 `scene.clipPlane`；局部按该节点子网格克隆材质设 `Material.clipPlane` |

Studio 视口与 Runtime 都通过 `ClipEngine`（`runtime/aux3d.js`）应用，所见即所得。

### 14.2 标注（Annotations）

添加方式：先在场景树选中节点，再点「+ 添加标注」（`addAnnotation()` 默认锚定选中节点，未选中时禁用按钮）。

| 字段 | 控件 | schema 路径 | 默认/说明 |
| --- | --- | --- | --- |
| 文本 | 文本输入 | `annotations[].text` | 可为空（仅显示图标） |
| 图标 | 下拉 dot / warn / info | `annotations[].icon` | 默认 dot |
| 锚点 | 下拉场景节点 | `annotations[].anchor` | 必填；不存在时校验 warning |
| 颜色 | 颜色选择器 | `annotations[].color` | 默认 `#ffb454` |
| 偏移 xyz | 三轴数字（米） | `annotations[].offset` | 相对锚点世界位置 |
| 可见 | 开关 | `annotations[].visible` | Runtime 生效 |
| 删除 | 按钮 | — | `removeAnnotation(id)` |

Runtime：`AnnotationLayer` 用 `Vector3.Project` 把锚点世界坐标投影到屏幕，HTML 标记绝对定位跟随；相机背后
（`p.z<0||p.z>1`）自动隐藏。标记为固定屏幕尺寸，不做遮挡深度测试。

### 14.3 漫游（Tour）

| 字段 | 控件 | schema 路径 | 默认/说明 |
| --- | --- | --- | --- |
| 启用 | 开关 | `tour.enabled` | 默认 true；`enabled:false` 时 Runtime 不显示漫游按钮 |
| 段时长 | 数字 ≥0.5s | `tour.segmentSeconds` | 相邻快照点插值时长，默认 4 |
| 循环 | 开关 | `tour.loop` | 默认 false |
| 捕获视角 | 「📷 捕获当前视角」按钮 | `tour.points[]` | 从编辑器相机读 `{alpha,beta,radius,target}`，生成 `{id,name}`；可改名（直接改字段触发标脏）/删除 |
| 预览 / 停止 | ▶ / ■ 按钮 | — | Studio 视口内播放/停止（与 Runtime 同一 TourPlayer） |

Runtime：`tour.enabled!==false` 且 `points.length>=2` 时右下角显示「▶ 漫游 (n)」；播放按 smoothstep 逐段插值，
到达末点后停止（`loop` 时回绕）。`ArcRotateCamera` 必须先 `setTarget` 再赋 α/β/r，否则旧位置会覆盖新角度。
仅 1 个点时校验给 warning（不显示按钮）。

### 14.4 粒子特效（Effects）

> v1.6 起特效面板迁移到独立的「特效」页签，新增蒸汽/火花模板、NPE 自定义粒子与后处理（见第 20 节）。

| 字段 | 控件 | schema 路径 | 默认/说明 |
| --- | --- | --- | --- |
| 模板 | 「烟 / 火 / 雨 / 蒸汽 / 火花 / 自定义 NPE」按钮 | `effects[].type` | smoke / fire / rain / steam / spark / custom（v1.6）；新增时可切换类型 |
| 挂载节点 | 下拉（含「世界坐标」空选项） | `effects[].node` | 选中节点时添加自动挂载；缺省用 `offset` 世界坐标 |
| 强度 | 滑杆 0.1~2（0.05 步进） | `effects[].intensity` | 影响发射率与粒子尺寸 |
| 偏移 xyz | 三轴数字（米） | `effects[].offset` | 相对锚点 |
| 启用 | （schema 字段，Studio 复用） | `effects[].enabled` | 默认 true |
| 删除 | 按钮 | — | `removeEffect(id)` |
| 自定义粒子 | 「转为自定义（NPE）」/「NPE 高级编辑…」 | `effects[].nodeParticleSystemSet` | v1.6：NodeParticleSystemSet 序列化 JSON，Runtime 用 Parse + buildAsync 还原 |
| 代码模式 | 「代码模式 JSON…」 | 整个 `effects[i]` | id 不可变；custom 必须含 nodeParticleSystemSet；挂载节点必须存在 |

模板参数（写死在 `runtime/aux3d.js` 注册表）：烟=灰白 STANDARD 粒子、上升膨胀；火=ADD 加法混合橙白焰心；
雨=竖条纹理、顶部 14×2×14 区域持续落雨、重力 -26。新增模板需同步 schema `effect.type` 枚举与 Studio 按钮。

### 14.5 校验补充（P2-M2，均为 warning）

| 检查项 | 级别 |
| --- | --- |
| glTF 节点缺 `gltf.url` / url 不在 `/models/` 目录 | warning |
| 剖切 `scope` 指向不存在的节点 | warning |
| 标注 `anchor` 不存在 | warning |
| 漫游开启但只有 1 个快照点 | warning |
| 特效 `node` 挂载节点不存在 | warning |

## 15. 脚本动作 + Monaco 编辑器（P2-M3，schema v1.3）

事件页签中，「+ 脚本」新增 `type:"script"` 动作；scripts 复用表位于页签底部。脚本在 Runtime 中由 Web Worker
沙箱执行（`viewer/src/runtime/scriptSandbox.js`），Studio 与 Runtime 共用同一套语法检查与执行实现。

### 15.1 脚本动作字段（动作卡片）

| 字段 | 控件 | schema 路径 |
| --- | --- | --- |
| 来源 | 下拉：内联脚本 / 引用 scripts 表 | 切换 `script` ↔ `scriptId`（二选一） |
| 脚本文本 | 「编辑脚本…」打开 Monaco 弹窗；卡片显示前 3 行预览 | `events[].actions[].script` |
| scriptId | 下拉选择复用脚本（引用模式） | `events[].actions[].scriptId` |
| 超时 ms | 数字 100~5000（默认 2000） | `events[].actions[].timeoutMs` |

说明行固定提示：Web Worker 沙箱 · ctx API（选中/高亮/提示/读测点/改属性） · 超时强制终止。
新增脚本动作时 `ensureV13` 会把 `scene.version` 升到 `1.3`。

### 15.2 scripts 复用表（事件页签底部「复用脚本 scripts」）

| 字段 | 控件 | schema 路径 |
| --- | --- | --- |
| 脚本 id | 行内输入框（失焦提交；非法或重名回退） | `scripts` 的 key（`^[A-Za-z_][A-Za-z0-9_.-]*$`） |
| 代码 | 「编辑」打开 Monaco；预览前 3 行 | `scripts[id]`（1~20000 字符） |
| 新建 / 删除 | 「+ 新建脚本」（自动 `script-1..n`） / 行内 × | — |

重命名会自动改写所有引用方 `scriptId`；删除会清空引用方的 `scriptId`（引用模式变回「缺代码」状态，
校验报错提示补全）。`setScriptSource(action,'ref')` 在表为空时自动新建第一条。

### 15.3 Monaco 弹窗（脚本编辑器 + 调试面板）

| 区域 | 内容 |
| --- | --- |
| 头部 | 标题（脚本动作 · 事件 id / 复用脚本 · id）、`ctx.` 补全提示、关闭 × |
| 编辑器 | Monaco（vs-dark、13px、自动换行、无 minimap）；`addExtraLib` 注入 `SCRIPT_DTS`（ctx 接口/事件/快照/属性路径类型） |
| 调试 - 事件 | type（manual/click/telemetry）、entity、key、value、node 五个输入 |
| 调试 - 快照 | 模拟遥测快照 JSON 文本域（默认含 Motor-01 rpm=1600 / Tank-01 level=58.7） |
| 调试 - 运行 | 「▶ 手动运行」：真实 Worker 沙箱（timeoutMs=2000），不改场景 |
| 调试 - 日志 | `log` 行（ctx.log）、`完成 Nms · 动作 n 个：…` 汇总行、`错误 …`（红色，含超时已强制终止） |
| 底部 | 取消 / 应用代码（写回动作或 scripts 表 → `validateNow()`） |

调试与 Runtime 使用同一 `ScriptSandbox.run(code,{event,entities,nodes,timeoutMs})`；`logs` 上限 200 条、
动作登记上限 50 条。弹窗打开时暴露 `window.__DT_SCRIPT_EDITOR__`（getValue/setValue/run/logs/apply/close）
与 `body.dataset.scriptEditorOpen/scriptEditorReady`，供无头验证。

### 15.4 校验补充（P2-M3，均为 error）

| 检查项 | 级别 |
| --- | --- |
| scripts 表 id 不符合 `^[A-Za-z_][A-Za-z0-9_.-]*$` | error |
| 脚本长度 > 20000 字符 / 空脚本 | error |
| 语法错误（`checkScriptSyntax`：`new Function` 解析，不执行） | error |
| 脚本动作既无 `script` 也无 `scriptId`（或 scriptId 不存在） | error |

保存路径双端执行同一检查：Studio `validateNow()`（不通过则本地拒绝保存）与服务端 `/api/scene` POST
（400 `{ok:false,error:'脚本校验失败',errors:[{path,message}]}`），服务端校验在 Ajv schema 之后、写盘之前。

### 15.5 Runtime 行为（events.js + scriptSandbox.js）

- 触发：click / telemetry 上升沿的 `_runActions` 中遇到 `script` 动作即异步执行；同一事件其他动作不受阻塞。
- 沙箱：每次执行新建 Worker（内联 Blob 源码），全局逃逸面以严格模式函数参数遮蔽；`ctx` 只读；
  动作登记后由主线程白名单应用（select/selectNode/clearSelection/highlight/toast/setNodeProperty）；
  **v1.5** `ctx.setSelection` 也登记为受控 `selectNode` 动作；完成/超时/异常立即 terminate。
- `setNodeProperty` 路径白名单：`visible`、`position|rotation|scaling.[xyz]`、`material.(alpha|baseColor|emissiveColor)`；
  仅运行时生效，不写回 scene.json。
- 回显：失败 toast「脚本执行失败：…」；`body.dataset` 发布 `scriptRuns/scriptErrors/scriptActions/scriptTable/
  scriptLastActions/scriptLast`，供无头断言与外部监控读取。
- 安全定位：防御纵深（隔离 + 遮蔽 + 白名单 + 超时），非对抗恶意代码；同源 Worker 内 Function 构造器仍可能
  触达真实全局，脚本应视为**操作者信任域内**片段（类似电子表格宏）。

## 16. 孪生体面板（P3-M1，schema v1.4 + twin 模型）

右侧 Tab「孪生体」（3D / 2D 模式均显示），数据源 `/api/twins`（Studio dev server），存储于
`data/twins/types|instances/<id>.json`，保存后服务端重建 `viewer/public|dist/twins/twins.json`。

### 16.1 类型列表 / 实例树

| 区域 | 控件 | 说明 |
| --- | --- | --- |
| 顶部 | 「刷新」「导入 JSON…」+ 隐藏 file input | 导入自动识别类型（含 `attributes`）或实例（含 `typeId/deviceName`），经 API 校验后落盘 |
| 子标签 | 类型 / 实例（带数量角标） | `data-twin-tab="type|instance"` |
| 类型列表 | 行按钮（名称、id、属性数） | `[data-testid="twin-type-row"][data-id]` |
| 实例树 | 按类型分组；行显示实例名 + TB 设备 chip + 停用标记 | `[data-testid="twin-instance-row"][data-id]`；类型缺失的实例归入「类型缺失」组 |

### 16.2 类型编辑器

> 类型可配置可选 `kinematics`（运动学求解，JSON 编辑区 `twin-type-kinematics`，详见第 31 节）与 `behaviors`（行为）。

| 字段 | 控件 | schema 路径 |
| --- | --- | --- |
| 类型 id | 文本（`^[a-z][a-z0-9-]{2,64}$`） | `id` |
| 名称 / 描述 | 文本 | `name` / `description` |
| 常数属性 | 每行 key/名称/dataType/值/单位；值按 dataType 数字/文本/布尔控件 | `attributes.constant[]`（`value` 必填） |
| 感知属性 | 每行 key/名称/dataType/遥测 key/单位；遥测 key 留空=同名 | `attributes.sensed[]`（`telemetryKey?`） |
| 业务属性 | 每行 key/名称/dataType/表达式/单位；表达式等宽输入 | `attributes.business[]`（`expr` 1~2000，支持白名单函数） |
| 事件 | 卡片：id/名称/属性(下拉)/op(下拉 gt/gte/lt/lte/eq/ne)/阈值/level/消息模板 | `events[]`（`attr` 必须是已有属性；`{value}/{threshold}/{name}/{device}/{type}/{attr}` 占位） |
| 行为 | 卡片：id/名称/type(control/notify/script)/说明/params JSON 文本域（实时解析，非法 JSON 阻断保存） | `behaviors[]`（`params` 为对象） |
| 操作 | 保存类型 / 导出 JSON / 删除类型 | `POST /api/twin` / `DELETE /api/twin`（被实例引用时 409） |

保存前执行本地 `validateTwinType`（含表达式编译、未知变量、依赖环）；服务端再执行 Ajv + 同一语义校验，
400 返回 `errors:[{path,message}]` 并显示在面板底部「校验错误」列表。

### 16.3 实例编辑器

| 字段 | 控件 | schema 路径 |
| --- | --- | --- |
| 实例 id | 文本（字母/数字开头，可含 `._-`，≤64） | `id` |
| 名称 | 文本 | `name` |
| 类型 | 下拉（来自类型列表） | `typeId` |
| TB 设备 | 文本 + datalist + 「从 TB 拉取」 | `deviceName`（设备名，Runtime 不区分大小写匹配） |
| 场景节点 | 下拉（当前场景节点 id + entityRef） | `sceneNode?` |
| 启用 | checkbox | `enabled`（false 时 Runtime 跳过） |
| 常数覆盖 | 按类型常数属性逐行输入，空=默认值 | `constantOverrides`（key 必须存在于类型，类型需匹配） |
| 操作 | 保存实例 / 导出 JSON / 删除实例 | `POST /api/twin` / `DELETE /api/twin` |

### 16.4 绑定面板集成（scene v1.4）

- 规则 `source` 为 `{twin,attr}` 时，绑定卡片显示「孪生体实例 / 属性 attr」两行 + `twin://<id>/<attr>` 预览，
  可一键「改为设备寻址」；普通规则可「改为孪生体寻址」（实例列表为空时禁用）。
- 普通规则的 `entity` 直接填 `twin://<实例>` 也可被 Runtime 识别；校验器会提示实例是否存在（warning）。
- 2D 组件绑定的 `entity` 同样支持 `twin://<实例>`；绑定业务属性通常直接用设备名（派生值已合并进实体遥测）。

### 16.5 调试 / 无头钩子

- `twin-type-kinematics`（类型面板 kinematics JSON 文本域）、`twin-type-kinematics-apply`（应用按钮）、`twin-type-kinematics-error`（校验错误提示）。

| 钩子 | 内容 |
| --- | --- |
| `window.__DT_TWINS__` | `state`（types/instances/typeDraft/instanceDraft/errors/tbDevices…）、`loadTwins/selectType/selectInstance/newType/newInstance/saveType/saveInstance/deleteType/deleteInstance/fetchTbDevices/exportTwin/importTwinText/importTwinFile/validateDraft/previewExpression/getTwin` |
| `body.dataset.twinTypes/twinInstances` | 已加载数量 |
| `body.dataset.twinDraftType/twinDraftInstance` | 是否处于编辑草稿（1/0） |
| `body.dataset.twinTbDevices` | 已拉取的 TB 设备数 |
| 面板 testid | `twin-panel/twin-type-row/twin-instance-row/twin-type-id/twin-inst-name/twin-inst-type/twin-inst-device/twin-inst-node/twin-save-type/twin-save-instance/twin-fetch-devices/twin-import-input/twin-errors/twin-message` 等 |
| 元素属性 | `[data-attr-group="constant|sensed|business"]`、`[data-attr="key"]`、`[data-constant-value="key"]`、`[data-expr="key"]`、`[data-override="key"]`、`[data-twin-event]`、`[data-twin-behavior]` |

### 16.6 校验与限制

- `kinematics` 校验路径：`/kinematics`、`/kinematics/{enabled,syncNode,damping,maxSpeed}`、`/kinematics/initial/{position,velocity,yaw,yawRate}`、`/kinematics/accel/{attr,axis,scale,offset}`（`attr` 须为已声明属性；`axis` 不可为零向量）、`/kinematics/yawRate/{attr,scale}`、`/kinematics/bounds/{min,max}`（`max[i] > min[i]`）；

- 类型：id/key 正则、key 全局唯一、常数 value 类型、业务表达式可编译且变量必须为已有属性、业务依赖无环、
  事件 attr 存在且 op/level 合法、行为 type 合法。
- 实例：id/name/deviceName 必填，typeId 必须存在，override key 必须存在于类型且值类型匹配。
- 行为 `params` 以 JSON 文本编辑，仅接受对象；非法 JSON 在面板内提示并阻止保存（服务端仍做 Ajv 校验）；行为执行留待 P3-M2 LogicFlow。
- 业务属性本地计算，不回写 TB 服务端属性；感知属性未到达时相关派生跳过本轮。
- 类型 id 重命名：仍有实例引用旧 id 时保存会被阻止（提示先迁移/删除实例），避免新旧类型文件并存。
- 实例 id 重命名不检查场景引用；改名后需同步修改 scene 中 `twin://<id>` / `{twin,attr}` 的实例 id。

## 17. AI 辅助开发侧栏（P3-AI）

右侧抽屉（Teleport 到 body，z-index 1300，覆盖 Monaco 弹窗 1200），入口：顶部 `AI 助手`、2D 画布设置、
事件脚本 Monaco 弹窗、校验面板。配置与生成均经 Studio 服务端 `/api/ai/*`；Key 不进入生成请求。

### 17.1 侧栏结构

| 区域 | 内容 |
| --- | --- |
| 头部 | 标题「AI 辅助开发」、副标题「OpenAI 兼容 · 服务端代理」、配置状态徽标（已配置/未配置）、关闭按钮 |
| Tab | 场景 / 大屏 / 脚本 / 诊断 / 设置；`data-ai-mode` 标记当前模式 |
| 未配置引导 | `[data-testid="ai-config-guide"]`，说明填写 baseURL/apiKey/model，可打开设置；不显示错误堆栈 |
| 结果区 | 校验状态、摘要、meta（model/耗时）、diff 预览/脚本代码/诊断卡片、错误/提示条 |
| 操作区 | 场景/大屏「应用到场景草稿」；脚本「应用到编辑器 / 复制」；诊断无自动应用 |

### 17.2 设置（AI 设置）

| 字段 | 控件 | 说明 |
| --- | --- | --- |
| `enabled` | checkbox | 停用后所有生成接口 409 `AI_DISABLED` |
| `baseUrl` | 文本 | OpenAI 兼容根地址（如 `https://api.deepseek.com/v1`）；服务端自动补 `/chat/completions`；仅 http/https、禁止内嵌账号密码 |
| `apiKey` | password 输入 | 已保存时不回显；留空=保持不变；勾选「清除已保存的 API Key」则清空；GET 只返回尾号掩码 |
| `model` | 文本 | 例如 deepseek-chat / qwen-plus / 自建网关模型名 |
| `temperature` | 数字 0~2 | 越界自动夹取 |
| `maxTokens` | 数字 256~16384 | 越界自动夹取 |
| 环境变量覆盖 | 只读提示 | `DT_AI_ENABLED/BASE_URL/API_KEY/MODEL/TEMPERATURE/MAX_TOKENS`；优先级高于 `data/ai/config.json` |
| 操作 | 保存设置 / 重新读取 / 返回场景 | 保存写 `data/ai/config.json`，Key 不回显 |

> 首次打开设置会先读取本机配置，读取完成前不渲染表单（避免异步回填覆盖用户输入）；需要刷新外部改动时点「重新读取」。

### 17.3 场景生成/修改

- 输入：指令文本 + 当前完整 `scene.json`（服务端附加 schema 摘要）。
- 契约：`{type:"scene",summary,patch?|scene?}`；优先 patch（RFC6902 子集：add/remove/replace/test/copy/move，
  ≤200 操作，禁止 `__proto__`/`prototype`/`constructor`）。
- 服务端：应用 patch 得 `candidate` → Ajv(2020-12) scene schema → 语义校验（节点/组件 id 重复、parent、
  绑定 target、跳转目标、script 动作、scripts 语法、组件类型/几何、overlay/annotation 锚点、
  motor/pump/tank `params.platform` 必须为 `[width,depth]` 数组、pipe `points` 至少 2 个 `[x,y,z]`）。
- 前端：`aiDiff` 语义 diff（数组按 id 匹配）→ 用户点「应用到场景草稿」→ `applyScene(candidate, dirty:true)`；
  若 3D 构建器抛错，自动回滚到生成前草稿并提示，不会显示假成功。
- 结果只写入内存草稿，需再点 Studio「保存」才落盘。

### 17.4 大屏生成

- 输入：指令 + 当前场景实体/画布摘要。
- 契约：`{type:"ui",summary,ui:{canvas,components}}`。
- 服务端强制 canvas `1920×1080 / mode:"screen" / fit:"contain"`；组件类型限
  `echarts.line|bar|gauge、text、image、progress、metric`；id 唯一；坐标/宽高/层级数字归一化并夹取范围。
- 应用时合并 `scene.ui`，保留 nodes/bindings/events；自动切到 2D 画布并提示尚未保存。

### 17.5 脚本生成

- 入口：事件面板动作 `type:"script"` → Monaco 弹窗「AI 生成…」；自动带入事件 id/trigger/动作序号/节点与实体模式、
  当前完整脚本和选中片段。
- 系统提示仅暴露 ctx 白名单：`ctx.event/snapshot/get/getNodes/log/select/clearSelection/highlight/toast/setNodeProperty`，
  **v1.5** 另有 `selection/getSelection/setSelection`；禁止 DOM/网络/eval/定时器。
- 服务端剥离 Markdown 代码块并 `checkScriptSyntax`；前端插入 Monaco：
  - 有选区：替换选区 → 校验合并后的完整脚本；失败恢复原代码并提示。
  - 无选区：替换编辑器全文，避免原代码残留导致重复声明。
- 应用后写回事件动作仍需在事件弹窗点「应用代码」并保存场景。

### 17.6 诊断助手

- 素材：当前页 console.error/`window.onerror`/`unhandledrejection`（保留最近 30，UI 可清空）、编辑器
  validation errors/warnings、Monaco 调试日志（最近 30）、事件定义摘要、场景统计；若同页存在
  `window.__DT_EVENT_LOG__` 也附带最近 20 条。
- 契约：`{type:"diagnosis",summary,severity:"info|warning|error",causes[],suggestions[],refs[]}`。
- 仅展示建议，不提供自动修改按钮；Runtime 跨窗口日志尚未接入。

### 17.7 校验与限制（P3-AI）

- 所有能力单轮调用，无对话历史；指令 ≤6000 字；请求体 ≤8MB；上游响应 ≤6MB；超时 120s。
- 场景/大屏结果必须 `validation.valid=true` 才允许应用；脚本必须通过语法检查才允许插入。
- 大屏不生成图片资源/不新增组件类型；绑定实体建议已存在。
- Key 本地明文保存、接口只回掩码；生成请求不含 Key；服务端不记录请求头/体。
- 上游错误不回显响应体；baseURL 非法/未配置/停用均有明确 409 引导。
- 诊断只覆盖 Studio 页面；真实运行现场（viewer iframe / 另一窗口）错误需后续接入。

### 17.8 调试 / 无头钩子

| 钩子 | 内容 |
| --- | --- |
| `window.__DT_AI__` | `state`（mode/open/busy/result/diff/config/scriptContext/consoleErrors…）、`openAssistant/closeAssistant/setAiMode/loadAiConfig/saveAiConfig/generateWithAi/applyAiResult/insertAiScript/collectDiagnostics/clearConsoleDiagnostics/resetAiResult` |
| `body.dataset.aiResultType/aiResultValid/aiApplied` | 最近结果类型/是否通过校验/是否已应用 |
| 侧栏 testid | `ai-open/ai-drawer/ai-close/ai-config-*/ai-instruction/ai-generate/ai-result/ai-diff/ai-apply/ai-script-code/ai-insert-script/ai-copy-script/ai-diagnosis/ai-diag-context` |
| 快捷入口 testid | `ai-screen-open`（画布设置）、`ai-diagnose-open`（校验面板）、`script-ai`（Monaco 弹窗） |
| Mock | `tools/mock-openai/server.mjs`；`GET /health`、`GET /debug/stats`、`POST /debug/reset`、`POST /v1/chat/completions` |

## 18. 2D↔3D 联动：跟随选中 + 组件事件（P2.5-M1，schema v1.5）

在组件属性面板内完成两类配置，均写入同一份 `scene.json`（`version` 升到 1.5）；Runtime 用统一选中总线把
2D 点击、3D 拾取与脚本串起来。示例场景 `linkage-demo.scene.json`。

### 18.1 选中总线（Runtime 行为，非面板字段）

| 项 | 说明 |
| --- | --- |
| 选中态 | `{nodeId, entity, dataEntity, twinId}`（单选）；`dataEntity` 为实际取数实体（孪生体取其 `deviceName`） |
| 来源 | `3d`（场景拾取）/ `event`（click、telemetry、组件动作、脚本 `setSelection`）/ `api`（程序调用） |
| 广播 | `window` CustomEvent `dt-selection`（`detail={selection,version,source,ts}`）；`body.dataset.selectionVersion/selectionNode/selectionEntity/selectionTwin/selectionDataEntity/selectionSource/lastSelectionEvent` |
| 解析 | 节点 id / 实体名（不区分大小写）/ `twin://<实例id>[/attr]`；无命中返回 `null` |
| 生命周期 | 仅会话内存，不写回 scene.json，刷新页面清空 |

### 18.2 数据绑定「跟随选中」

| 字段 | 控件 | schema 路径 |
| --- | --- | --- |
| 实体 | 文本 + datalist（实体名或 `$selection`）；勾选跟随后禁用 | `ui.components[].bindings[].entity` |
| 跟随选中 | checkbox（每行一个，`data-testid="comp-follow"` + `data-binding-index`） | 勾选写 `"$selection"`；取消回退到 `Motor-01`（key 为空时补 `rpm`） |

- 绑定行仍可编辑 key/label/unit/precision/color；跟随状态下实体输入框禁用。
- 跟随卡在选中变化时立即刷新；折线/柱状用全局历史按 `dataEntity` 回放最近 `maxPoints` 点，切换后不空白。
- 文本组件模板中的 `{entity}` 显示当前选中实体名。

### 18.3 组件事件区（属性面板，单选组件时显示）

| 字段/操作 | 控件 | schema 路径 |
| --- | --- | --- |
| 添加 | 「+ 点击事件」（`data-testid="comp-event-add"`）/「+ 悬停事件」（`comp-event-add-hover`） | `events[]`（自动 id `click-1` / `hover-1`，避开重复） |
| 事件卡片 | `[data-comp-event="<id>"]`，显示 id 输入、触发下拉、删除 | `events[].id` / `events[].trigger.type` / 删除整条 |
| 事件 id | 文本（失焦提交；空或重名回退并提示） | `events[].id` |
| 触发 | 下拉 `click` / `hover` | `events[].trigger.type` |
| 动作列表 | 复用场景事件的 `ActionEditorList`（动作类型下拉、参数表单、+动作/-删除）；脚本动作会打开共享 Monaco 弹窗 | `events[].actions[]` |
| AI 生成 | 动作卡片「AI 生成…」，上下文 `kind:"component-event"` + componentId/type/eventId/triggerType | 结果插入动作内联脚本 |

动作编辑器对组件事件的支持与场景事件一致（node/entity 目标 datalist `dt-action-targets` 等）；新增
`selectNode / highlightNode / flyTo` 时目标可填节点 id、实体名、`$binding` 或 `$selection`。

### 18.4 联动动作字段

| 字段 | 控件 | schema 路径 | 说明 |
| --- | --- | --- | --- |
| 类型 | 下拉 | `actions[].type` | 新增 `selectNode`（仅选中）、`highlightNode`（仅高亮）、`flyTo`（相机聚焦）；原 `select/clearSelection/toast/highlight/jump/script` 可用 |
| 目标 | 文本 + datalist | `actions[].node` / `actions[].entity` | `$binding`：当前点击序列对应的绑定实体（无序列时首条）；`$selection`：当前选中 |
| 颜色 | 颜色 | `actions[].color` | `highlightNode` 高亮色 |
| 时长 | 数字 100~10000 | `actions[].durationMs` | `flyTo` 动画时长，默认 900ms |
| 距离系数 | 数字 0.2~5 | `actions[].radiusFactor` | `flyTo` 相机距离 = 包围球半径 × 系数，默认 1.8 |
| 提示 | 文本模板 | `actions[].message` | `toast`；支持 `{entity}/{key}/{value}/{label}/{nodeId}/{component}` |

图表序列点击自动携带 `bindingIndex`，`$binding` 据此解析到对应实体；组件级 click 与序列 click 在 Runtime
以 350ms 窗口去重，避免一次点击触发两遍。

### 18.5 校验补充（P2.5-M1）

| 检查项 | 级别 |
| --- | --- |
| 组件事件 id 为空或同一组件内重复 | error |
| `trigger.type` 不是 click / hover | error |
| 事件 `actions` 为空（schema `minItems:1`） | error |
| 字面量目标（非 `$binding/$selection`）不是场景节点/实体 | warning |
| `$binding` 目标但组件没有任何数据绑定 | warning |
| `jump` 动作缺少 url | warning |
| 组件事件内脚本语法错误 / `scriptId` 不存在 | error（与 P2-M3 同一检查） |

保存仍由 Studio `validateNow()` + 服务端 Ajv/语义校验双重把关。

### 18.6 Runtime 行为与无头钩子

| 钩子 | 内容 |
| --- | --- |
| `body.dataset.selection*` | `selectionVersion/selectionNode/selectionEntity/selectionTwin/selectionDataEntity/selectionSource` |
| `body.dataset.lastSelectionEvent` | JSON：最近一次 `{version,source,nodeId,entity,twinId,dataEntity,ts}` |
| `body.dataset.componentEventRuns/lastComponentEvent` | 组件事件执行次数；最近一次 `{componentId,trigger,bindingIndex,entity,ts}` |
| `body.dataset.flyCount/flyTarget/flyTargetFinal/flyRadius/flying` | flyTo 次数、目标节点、动画是否完成、取景半径 |
| `window.__DT_STUDIO__` | `setComponentBindingFollow/addComponentEvent/removeComponentEvent/addComponentEventAction/removeComponentEventAction/changeComponentEventActionType`（无头测试用） |
| `window.__DT_RUNTIME__.uiLayer.setSelection(sel)` | 运行时切换跟随组件数据源（内部由选中总线触发） |

`flyTo` 使用目标节点（含子网格）世界包围盒，ArcRotateCamera 以 CubicEase 平滑过渡；动画期间再次触发会重新取景。

### 18.7 脚本 ctx 扩展（v1.5）

| API | 说明 |
| --- | --- |
| `ctx.selection` / `ctx.getSelection()` | 执行瞬间的选中快照 `{nodeId,entity,dataEntity,twinId}` 或 `null`（只读） |
| `ctx.setSelection(target)` | 登记受控 `selectNode` 动作（实体名/节点 id）；未命中不改变；清除用 `ctx.clearSelection()` |
| `ctx.event.component / componentTrigger / bindingIndex` | 组件事件触发时附带（hover 时 `componentTrigger="hover"`） |

沙箱边界不变：Worker 隔离、只读快照、动作白名单、超时终止。

### 18.8 限制

- 单选选中，无多选联动；不持久化选中态。
- `selectNode/highlightNode/flyTo` 目标必须能解析到场景节点；仅遥测存在的实体可跟随取数，但无 3D 动作（warning）。
- `flyTo` 仅适配 ArcRotateCamera；自动漫游开启时可能与其相机动画竞争。
- 组件事件仅 click / hover；图表 350ms 去重窗口会合并极快连点。
- 2D overlay 的组件矩形会拦截指针事件（支持 click/hover），其覆盖区域的 3D 设备不能直接点选；组件外空白区域可拾取 3D。

## 19. 同屏编辑 + 2D 资源库（P2.6-M1）

### 19.1 视图模式与选择

| 状态/操作 | 字段或入口 | 行为 |
| --- | --- | --- |
| `state.viewMode` | 顶部「同屏编辑 / 3D 场景 / 2D 画布」 | 默认 `unified`；`3d` 隐藏 overlay；`2d` 进入旧画布（聚焦 2D）；AI 大屏仍切 `2d` |
| `state.show2dLayer` | 画布工具栏、场景树 2D 段眼睛、`set2dLayerVisible()` | 隐藏时 `.scene-overlay.is-hidden`（opacity 0 + pointer-events none），可穿透点选 3D；同时清空 2D 选择 |
| `state.show3dLayer` | 画布工具栏、场景树 3D 段眼睛、`set3dLayerVisible()` | `editor.setContentVisible(false)` 禁用所有 3D 根节点，2D 照常编辑；恢复后按当前选择重建 gizmo |
| 3D 点选 | 画布真实指针 / 场景树 3D 项 | `selectNode(id)`：清空 `selectedComponentIds`、`editor.select(id)`、gizmo + 高亮、右侧 Tab=`node` |
| 2D 点选 | overlay 组件矩形 / 场景树 2D 项 | `selectComponent(id)`：清空 `selectedId` 与 3D 高亮/gizmo、moveable 附着、右侧 Tab=`component` |
| 多选 2D | 仅聚焦 2D 旧画布 | 同屏视图中 moveable 只做单选缩放/旋转与成组拖拽；`selectComponents(ids)` 供旧画布/测试使用 |
| 统一场景树 | `<SceneTree :include-components="true" />` | 3D 节点树 + 2D 组件（zIndex 倒序）；搜索同时过滤；2D 项按钮切换组件 `visible` |
| overlay 几何 | `SceneOverlayEditor.vue` | 复用 Runtime `createComponentView`；页面 `translate(-50%,-50%) scale(min/max(rect/canvas))`，`fit=contain/cover` |

2D 拖拽/缩放/旋转在 `dragEnd/resizeEnd/rotateEnd` 通过 `syncComponentGeometry` 写回草稿；双击切换 `locked`，
`Delete/Backspace` 删除、`Esc` 清选。3D 变换继续由 gizmo → `syncNodeTransform` 或右侧数值面板写入。

### 19.2 2D 资源库

| 分类 | 数量 | 内容 | 创建结果 |
| --- | --- | --- | --- |
| `base` | 7 | 折线、柱状、仪表盘、文本、图片、进度条、指标卡 | 对应 `type` 的默认组件 |
| `chart` | 3 | 产线转速折线（双序列）、三点位温度柱状、0–120°C 仪表盘 | 合并 `config` + 克隆 `bindings` |
| `icon` | 12 | 泵/阀/储罐/电机/风机/管道/传感器/传送带/机械臂/压力表/过滤器/空压机 | `image` + `<img src="data:image/svg+xml...">`，96×96 |
| `background` | 4 | 网格背景、电路装饰、科技边框、标题分隔线 | `image` 组件 |
| `upload` | 动态 | `/api/assets` 返回的上传图片 | `image` + `/assets/library/uploads/...`，宽高取 manifest |

- 拖拽载荷：`application/x-dt-asset=<assetId>`；组件类资源另带 `application/x-dt-component=<type>`。
  释放点换算为画布坐标并夹取在 `ui.canvas` 内；点击卡片则在画布中心创建。内置资源 `builtin:true` 只读。
- search 对名称、id、tags、type 做小写包含匹配；分类与搜索可叠加。
- 每个上传资源字段：`id(up-*) / name / originalName / format(png|jpeg|webp|svg) / size / w / h / file / url / createdAt`。

| API | 方法 | 说明 |
| --- | --- | --- |
| `/api/assets` | GET | `{ok, assets[]}`，按 createdAt 倒序，过滤磁盘上已丢失的文件 |
| `/api/assets?name=...` | POST | body=二进制；≤5MB；按 magic 识别 PNG/JPEG/WebP/SVG；SVG 消毒；public+dist 双写；更新 manifest |
| `/api/assets?id=up-...` | DELETE | 仅允许上传资源；删除 public+dist 文件与 manifest 项；内置资源不在 manifest |
| `/assets/library/uploads/<file>` | GET/HEAD | 仅白名单扩展名；`nosniff`；SVG 加 CSP `default-src 'none'; style-src 'unsafe-inline'` |

### 19.3 无头验证钩子

| 钩子 | 内容 |
| --- | --- |
| `window.__DT_STUDIO__` | `viewMode/show2dLayer/show3dLayer`、`addAssetComponent/selectComponent/selectedComponents`、`set2dLayerVisible/set3dLayerVisible/toggle2dLayer/toggle3dLayer`、`setTransformAxis`、`getOverlay()` |
| `editor.screenPosition(id)` | 节点最大网格中心的页面投影 `{x,y,z,visible,nodeId,canvas}`（真实点击测试用，不写场景） |
| `body.dataset.*` | 既有 `studioReady/sceneVersion/gltfNodes/clipping/annotations/tourPoints/effects` 等保持不变 |

### 19.4 限制

- overlay 组件仍按 Runtime 语义拦截指针；被遮 3D 用「隐藏 2D 层」点选，无穿透优先级菜单。
- 同屏视图不支持 2D 框选/多选缩放旋转；批量排版请「聚焦 2D」。
- 资源库仅位图/SVG，≤5MB；无去重、文件夹、标签管理；上传 API 无鉴权（仅本机开发工具 5190）。
- 保存 schema 仍为 v1.5，本里程碑不改 schema/Runtime 数据格式。

## 20. 3D 材质/特效编辑器 v1（P4-M1，schema v1.6）

scene JSON `version` 升到 **1.6**（向后兼容 v1~v1.5）：新增顶层 `materials[]`、`nodes[].materialRef`、
`effects[].nodeParticleSystemSet`、顶层 `postProcessing`。旧 `nodes[].material` 与 `effects[]` 烟/火/雨保持兼容。

### 20.1 材质库（materials[]）

左侧「材质」页签。12 个内置预设（`studio/src/editor/materialCatalog.js`）：
拉丝钢 / 抛光钢 / 喷涂钢 / 紫铜 / 铝材 / 工业塑料 / 橡胶 / 玻璃 / 混凝土 / 木材 / 发光青（PBR）+ 警示橙（Standard 对照）；
另有「NodeMaterial」新建按钮（`NodeMaterialCreateDefault` 生成默认图后进入 NME）。

| 字段 | 控件 | schema 路径 | 说明 |
| --- | --- | --- | --- |
| 预设/新建 | 预设按钮（勾选「创建后引用到选中节点」）；NME 新建 | `materials[]` `{id,name,type,params,textures}` | id `mat-*` 自动去重；创建后立即写入 scene 并标脏 |
| 类型 | 下拉 pbr / standard / node（node 禁止改类型） | `materials[].type` | pbr=PBRMaterial；standard=StandardMaterial；node=NodeMaterial |
| 基础色 / 金属度 / 粗糙度 | 颜色 / 滑杆 / 滑杆 | `params.baseColor` `params.metallic` `params.roughness` | 实时预览到编辑器视口 |
| 自发光 / 自发光强度 / 透明度 | 颜色 / 滑杆 / 滑杆 | `params.emissiveColor` `params.emissiveIntensity` `params.alpha` | alpha<1 自动开启透明 |
| 高光色 | 颜色（仅 Standard 显示） | `params.specularColor` | PBR 忽略 |
| 纹理 | 每个角色：下拉已有纹理 + 上传按钮 + 清除 | `textures.albedo` `textures.normal` `textures.emissive` | 地址限 `/assets/textures/<文件>`；Runtime 加载 | 
| 复制 / 重命名 / 删除 | 按钮 / 文本 / 按钮 | `materials[]` | 被节点引用时禁止删除（面板显示引用节点列表） |
| 节点引用 | 「引用当前材质 / 解除」 | `nodes[].materialRef` | 优先于旧 `nodes[].material`；应用到节点下全部网格 |

纹理库 API（Studio 5190，仅本机开发工具）：

| API | 方法 | 说明 |
| --- | --- | --- |
| `/api/textures` | GET | `{ok, textures[]}`，按 createdAt 倒序 |
| `/api/textures?name=...` | POST | body=二进制；≤10MB；按 magic 识别 PNG/JPG/WebP（拒收 SVG）；写 `viewer/public/assets/textures/` 与 `viewer/dist/assets/textures/`，元数据存 `data/textures/manifest.json` |
| `/api/textures?id=tex-...` | DELETE | 删除 public+dist 文件与 manifest 项 |
| `/assets/textures/<file>` | GET/HEAD | 静态白名单（png/jpg/jpeg/webp），`nosniff` |

### 20.2 高级编辑：Inspector + NME

- **Inspector**：`ShowInspector(scene, { containerElement, layoutMode:'overlay', autoResizeEngine:false })`，
  材质页签/后处理面板的「Inspector…」在弹窗内挂载官方调试面板（场景树/材质/纹理/管线）。
  仅用于调试预览——在 Inspector 内改的参数**不会写回 scene JSON**（低代码面板/NME/代码模式才是持久化入口）。
- **NME**：材质面板「NME 高级编辑…」（仅 `type:'node'`）。`NodeEditor.Show({ nodeMaterial, hostElement, customSave })`；
  「应用」时 `material.serialize()` 写回 `materials[].nodeMaterial`。编辑器来自 UMD 懒加载 chunk，
  打开时动态 `import`，Runtime 不加载。仅支持官方 block 集（`Materials/Node/Blocks/allBlocks.js` 全量注册），
  不自定义 block 注册 UI；NME 内纹理引用请用 `/assets/textures/` 下的路径。
- 适配层：`studio/src/editor/babylonEditors.js` 统一封装 Inspector/NME/NPE 的 Show/序列化/保存，
  业务组件（`AdvancedEditorModal.vue` 等）不直接依赖 Babylon 编辑器 API；Babylon 锁 `9.39.0`。

### 20.3 高级编辑：NPE（自定义粒子）

特效面板对 5 个内置模板提供「转为自定义（NPE）」，或「添加 → 自定义 NPE」；
`convertEffectToCustom` 用 `NodeParticleSystemSet.CreateDefault` 生成默认图（烟）并保存序列化数据，随后：

- 「NPE 高级编辑…」：`NodeParticleEditor.Show({ nodeParticleSet, hostScene, hostElement, customSave, disposeOnClose:false })`；
  「应用」时 `serialize()` 写回 `effects[].nodeParticleSystemSet`，Runtime 用 `NodeParticleSystemSet.Parse` + `buildAsync` 播放。
- 挂载节点/强度/偏移/启用字段照常生效；粒子块注册由 `@babylonjs/core/Particles/Node/index.js` 提供。
- Babylon 9.39 的 `setToDefault` 只登记 `_systemBlocks` 不填 `attachedBlocks`，直接 `serialize()` 会得到空 blocks；
  Studio 在序列化前对 `systemBlocks` 逐个 `_initializeBlock` 修复（`store.js` / `babylonEditors.js` 均有注释）。

### 20.4 后处理（postProcessing，顶层字段）

为保证 v1.5 的 `effects` 数组结构不变，后处理放在**顶层** `scene.postProcessing`（不是 `effects.postProcessing`）。

| 字段 | 控件 | schema 路径 | 说明 |
| --- | --- | --- | --- |
| 启用 | 开关 | `postProcessing.enabled` | false 时 Runtime 不创建管线 |
| Bloom | 开关 + 强度/阈值/权重滑杆 | `postProcessing.bloom.*` | `DefaultRenderingPipeline.bloomEnabled/bloomScale/bloomThreshold/bloomWeight` |
| 暗角 | 开关 + 颜色 + 权重 | `postProcessing.vignette.*` | `imageProcessing.vignetteEnabled/vignetteColor/vignetteWeight` |
| 色调映射 | 开关 + ACES/Standard/KHR Neutral + 曝光 | `postProcessing.toneMapping.*` | `imageProcessing.toneMappingType`（0=Standard、1=ACES、2=KHR Neutral）；另设 `exposure` |

效果需配合自发光材质（如「发光青」）观察 Bloom；Studio 视口与 Runtime 使用同一 `postFx.js` 建管线。

### 20.5 代码模式（Monaco JSON）

材质面板 / 特效卡片 / 后处理面板均有「代码模式 JSON…」，弹窗（`JsonCodeModal.vue` + `monaco.js`）：
JSON 语法高亮 + 「应用」校验失败时保留弹窗并在下方列出错误。

| 入口 | 编辑对象 | 校验 |
| --- | --- | --- |
| 材质代码模式 | 单个 `materials[i]` 完整对象 | JSON.parse → `materialLibraryItem` Ajv（含 node 必填 nodeMaterial）→ id 不可变 → 纹理 URL 存在性 → 应用后重应用视口材质 |
| 特效代码模式 | 单个 `effects[i]` 完整对象 | JSON.parse → `effect` Ajv → id 不可变 → `node` 挂载节点存在 → custom 必含 nodeParticleSystemSet |
| 后处理代码模式 | 整个 `postProcessing` | JSON.parse → `postProcessing` Ajv → 应用并重建管线 |

服务端保存（`/api/scene` POST）同样执行 Ajv + 语义检查：材质 id 重复、纹理路径非法/文件不存在、
`materialRef` 指向不存在的材质、custom 特效缺 `nodeParticleSystemSet` 均为 error。
特效 `node` 挂载节点不存在在 v1.6 起由 warning 升级为 error（Studio 客户端代码模式/保存与服务端保存均拦截）。

### 20.6 无头验证钩子与限制

| 钩子 | 内容 |
| --- | --- |
| `window.__DT_ADV_EDITOR__` | `{ mode, apply(), serialize(), close() }`，NME/NPE/Inspector 弹窗测试用 |
| `window.__DT_JSON_EDITOR__` | `{ getValue(), setValue(), apply(), errors(), close() }` |
| `body.dataset.*` | `studioReady/sceneVersion/advEditorReady/jsonCodeReady/materials/materialRefs/effects/postFx` |
| Runtime `window.__DT_RUNTIME__` | `sceneJson`、`aux.postFx.pipeline`、`aux.effects.active[]`；E2E 用 `scene.isReady()` 判就绪 |

限制与已知问题：

- Inspector 内的修改不持久化；NME/NPE 需点「应用」才写回 scene。
- 编辑器 chunk 懒加载：NME ≈1.9MB、NPE ≈1.8MB、Inspector 所在 lib ≈1.6MB；仅在打开弹窗时加载，Runtime 首屏资源不含它们。
- NodeMaterial/NodeParticleSystemSet 序列化直接内嵌 scene JSON（每个 4~10KB 量级），未拆 `data/materials/<id>.json`。
- Babylon 9.39 两个已知 bug 已绕过：① NPE 默认图序列化为空 blocks（`_initializeBlock` 补登记）；
  ② 生产分包下 NodeMaterial `InputBlock._deserialize` 取不到 `GetClass('BABYLON.Color4')`，值丢失导致整帧渲染异常；
  Runtime `materials.js` 在 `NodeMaterial.Parse` 后按序列化数据回填输入值（`restoreNodeMaterialInputValues`）。
- NME 仅官方 block；不支持自定义 block 脚本/插件注册。NPE 同理仅官方块。
- 纹理仅 PNG/JPG/WebP ≤10MB；无压缩、mipmap 策略、法线贴图切线空间自动生成，复杂模型需自带切线。

## 21. 动画时间线（P4-M2，schema v1.7）

scene JSON `version` 升到 **1.7**（向后兼容 v1~v1.6）：新增顶层 `animations[]`；事件动作与脚本动作新增
`playAnimation`。Studio 右侧「动画」页签（3D / 统一模式下显示，位于「特效」之后）编辑，Runtime
`viewer/src/runtime/timeline.js`（`TimelineEngine`）播放，Studio 预览复用同一引擎（所见即所得）。

### 21.1 动画列表与基础字段

| 字段 | 控件 | schema 路径 | 说明 |
| --- | --- | --- | --- |
| 动画选择 | 下拉（显示 id） | `animations[].id` | `^[A-Za-z0-9_.-]{1,64}$`，全局唯一，代码模式下不可改 |
| 新建 / 复制 / 删除 | 按钮 | — | 新建 `anim-<n>` 自动去重；删除被事件/脚本引用的动画会被校验报错提示 |
| 名称 | 文本 | `animations[].name` | 仅展示 |
| 时长（秒） | 数字 0.1~3600 | `animations[].duration` | 轨道关键帧 t 超过时长给 warning |
| 循环 | checkbox | `animations[].loop` | 勾选 loop；否则播放一次到末帧停住 |
| 触发器 | 下拉 `manual` / `load` / `click` / `select` / `script` | `animations[].trigger.type` | load=Runtime 就绪后自动；click/select 需要匹配模式 |
| 匹配模式 | 文本 wildcard | `animations[].trigger.match` | 仅 click/select 显示；`*` 或节点 id/实体名通配（如 `Motor-*`） |

### 21.2 时间轴轨道（tracks[]）

每条轨道 = 一个目标 × 一个通道，关键帧按 `t` 升序：

| 轨道 kind | 目标字段 | channel 枚举 | 值类型 |
| --- | --- | --- | --- |
| `node` | 下拉场景节点（`target`） | `position` / `rotation` / `scaling` | `[x,y,z]` 数字数组 |
| `material` | 下拉 `materials[].id`（`target`） | `color` / `alpha` | `#RRGGBB` / 0~1 数字 |
| `camera` | 无（作用于场景相机） | `alpha` / `beta` / `radius` / `target` | 数字 / `[x,y,z]` |
| `gltf` | 下拉 glTF 节点（`target`）+ 组名（`group`） | 整组动画（无 channel 插值） | 无关键帧，按 `t/duration` 驱动 AnimationGroup |

- 轨道 id 自动生成（`trk-<n>`），节点/gltf 目标必须是存在的节点（gltf 目标必须是 `kind:"gltf"`），否则报 error。
- glTF 轨道：Runtime 从 `root.metadata.animationGroups` 按组名查找（精确 → `节点名.组名` → 包含匹配），
  `start(false,1) → pause() → goToFrame(from+(to-from)*pct)`，停止时 `goToFrame(from); stop(true)` 还原。
  组名留空时取第一个组，校验给出 warning。
- 播放前 `TimelineEngine` 捕获节点变换/材质（颜色、透明度、backFaceCulling）/相机（alpha、beta、radius、target）
  基线，停止/end 后整体还原，不写回 scene.json。

### 21.3 关键帧（keyframes[]）

| 字段 | 控件 | schema 路径 |
| --- | --- | --- |
| 时间 t（秒） | 数字（0~duration；「+ 捕获」用当前拖动位置） | `keyframes[].t` |
| 值 v | 按通道：vec3 三输入 / 颜色选择器+hex / 数字 | `keyframes[].v` |
| 缓动 easing | 下拉 `linear` / `easeIn` / `easeOut` / `easeInOut` / `step` | `keyframes[].easing` |

缓动作用于**进入**该帧的区间（前→本帧）；`step` 保持前值到本帧。插值：数字与 vec3 线性 lerp，
颜色按 RGB 分量 lerp（输出回 `#RRGGBB`）。「+ 捕获当前值」按钮读取当前视口实时状态（拖动时间轴后 =
该动画在 t 处的采样值，含缓动影响）写入新帧；重复 t 的帧直接覆盖。删除单帧后该轨道若为空，
校验报 error（gltf 轨道除外）。

### 21.4 预览与时间轴操作（Studio）

| 操作/字段 | 控件 | 行为 |
| --- | --- | --- |
| 拖动时间轴 | range 0~duration（0.01s 步进） | `seek(id, t)` 应用该时刻全部轨道；状态 `seek` |
| 播放 / 暂停 / 恢复 | 按钮 | `play(id,{restart:true})` / `pause(id)` / `resume(id)`；同一时刻只保留一个播放中的预览动画 |
| 停止 | 按钮 | `stop(id)`：还原全部基线，状态 `stopped` |
| 状态徽标 | 文本 | `idle/playing/paused/seek/stopped/finished`，同时发布 `body.dataset.animationPreview` JSON |
| 实时时间 | 文本 `t / duration` | 120ms 轮询 `getTimeline().states.get(id).time` 刷新 |
| 代码模式 | 「代码模式 JSON…」 | Monaco 编辑单个 `animations[i]` 完整对象；id 不可改、Ajv `$defs.animation` + 语义检查（目标节点/材质/组、值类型、帧序），失败保留弹窗列错误 |

结构性修改（增删动画/轨道/关键帧）经 `syncAnimations()` → `editor.refreshTimeline(snapshot())` 重建预览引擎并
`validateNow()`；纯字段（名称/时长/循环/缓动/值）直接写草稿，时长变化在下次刷新或保存后生效。

### 21.5 触发与 Runtime 行为

| 触发 | 入口 | 行为 |
| --- | --- | --- |
| `load` | `main.js` 场景就绪后 `timeline.playLoadTriggers()` | 所有 `trigger.type=load` 的动画播放 |
| `click` | 3D 拾取（`timeline.handleClick(meta)`） | 节点 id / 实体名 / kind 与 `trigger.match` wildcard 匹配，匹配即 `play(id,{restart:true})` |
| `select` | 选中总线 `selectionBus.subscribe` → `timeline.handleSelect(sel)` | 按选中节点/实体/`twin://` 匹配 |
| `script` | 事件动作 `playAnimation` / 脚本登记动作 `playAnimation` | `EventEngine.onPlayAnimation` → `timeline.playByAction(id,{restart})`；脚本 `ctx.playAnimation(id,{restart})` 经 Worker 白名单转发 |

Runtime 每帧 `timeline.update(engine.getDeltaTime())`（dt 上限 250ms 防切后台跳帧）；统计发布
`body.dataset.animations/animationRuns/animationFinishes/animationTriggerRuns/animationLast/animationState`；
`window.__DT_RUNTIME__.timeline`（states/lastError/debug）供无头断言。Runtime 不加载任何编辑器 chunk。

### 21.6 校验补充（P4-M2）

| 检查项 | 级别 |
| --- | --- |
| 动画 id 重复/为空；轨道 id 重复/为空 | error |
| `node`/`gltf` 轨道目标节点不存在；`gltf` 目标非 `kind:"gltf"` | error |
| `material` 轨道目标材质不存在 | error |
| 非 gltf 轨道无关键帧；关键帧值类型与通道不符（vec3/颜色/数字） | error |
| 关键帧 t 未升序、t > duration | warning |
| gltf 轨道组名留空（取第一个组） | warning |
| 事件/脚本 `playAnimation` 缺 animation 或引用不存在 | error |

保存路径与 P4-M1 相同：Studio `validateNow()` + `/api/scene` POST 服务端 Ajv + 语义校验双重拦截。

### 21.7 无头验证钩子与限制

| 钩子 | 内容 |
| --- | --- |
| `window.__DT_STUDIO__` | `addAnimation/duplicateAnimation/removeAnimation/selectAnimation/setAnimationField/addAnimationTrack/removeAnimationTrack/setAnimationTrackField/addAnimationKeyframe/setAnimationKeyframeField/removeAnimationKeyframe/playAnimationPreview/pauseAnimationPreview/resumeAnimationPreview/stopAnimationPreview/seekAnimationPreview/applyAnimationJson` |
| `body.dataset.animations/animationTracks/animationKeyframes/animationId` | Studio 当前草稿动画数量/轨道数/关键帧数/选中 id |
| `body.dataset.animationPreview` | JSON：`{id,state,time,duration,ts}`（预览包装器同步写入） |
| `window.__DT_RUNTIME__.timeline` | `{states, lastError, play/pause/stop/seek/handleClick/handleSelect/debug}` |
| `body.dataset.animationRuns/animationFinishes/animationTriggerRuns/animationLast/animationState` | Runtime 运行统计 |

限制（v1 边界）：

- 插值仅 `linear/easeIn/easeOut/easeInOut/step` 内置缓动，无贝塞尔/曲线编辑器；无动画混合与状态机。
- 节点 rotation 轨道按欧拉角三轴独立插值，无四元数最短路径；大角度跨越可能绕行。
- glTF 轨道整组映射（含 transform 组动画），不做逐骨骼/子轨挑选；混合器时间轴与场景时间轴不混排。
- 相机轨道仅适配 ArcRotateCamera（alpha/beta/radius/target），与漫游/flyTo 同时运行可能竞争。
- 一个动画同一目标同一通道只允许一条轨道，无叠加加权。

## 22. Unity-like 编辑器 UX v1（P4-M3，schema v1.7 不变）

本批只改 Studio 编辑体验（5190）：工具栏/快捷键、多选与整体变换、中央命令栈 Undo/Redo、基础 Play、
底部 Console。**scene schema 保持 v1.7，Runtime 数据格式未变**；Play 也不写 scene.json。

### 22.1 工具栏与快捷键

顶部工具栏从左到右：工具（选择/移动/旋转/缩放）、坐标系（World/Local）、吸附开关、撤销/重做（悬停显示
命令标签）、Play/暂停/继续/Stop、保存。工具栏左侧提示当前选中（如「已选: motor01」或「已选: 2 个节点」）。

| 快捷键 | 行为 |
| --- | --- |
| `Q` / `W` / `E` / `R` | 选择 / 移动、旋转、缩放工具（选择工具隐藏 gizmo） |
| `F` | 聚焦当前选中（单选飞向节点，多选飞向包围盒中心） |
| `Delete` / `Backspace` | 删除选中（支持多选，子节点级联；可 Ctrl+Z 撤销） |
| `Ctrl+Z` / `Ctrl+Shift+Z` / `Ctrl+Y` | 撤销 / 重做 |
| `Ctrl+D` | 复制选中（3D 节点或 2D 组件，自动偏移并选中副本） |
| `Ctrl+S` | 保存场景（校验通过才写回 `/api/scene`） |
| `Esc` | 有选中时取消选中；否则退出当前工具（回到选择工具） |

输入框/文本域/contenteditable/Monaco 内不触发上述编辑快捷键（Ctrl+S 除外）。Play 激活时编辑快捷键全部禁用。

### 22.2 多选与整体变换

| 操作 | 行为 |
| --- | --- |
| Shift / Ctrl / Cmd + 点击（视口或场景树） | 3D 节点加选/减选；最后点击的节点为主选中（Inspector 显示它） |
| Shift + 空白处拖拽（3D 视口） | 框选：画半透明矩形，松开后选中矩形内节点；加选合并 |
| 多选 gizmo | World/Local + 吸附沿用单对象设置；平移为共享 gizmo，旋转/缩放围绕平均枢轴（父子不同根节点按世界坐标计算） |
| 场景树 | 多选高亮同步；支持显/隐与锁定（锁定节点不可选中，数据集 `lockedNodes`） |
| 2D 同屏 | 画布支持单选与 Shift 框选/多选；「聚焦 2D」按钮保留原有 2D 多选行为 |

3D 多选通过 `selectedIds` 单一来源驱动 Inspector/场景树/状态栏（`body.dataset.selectionCount`）。

### 22.3 Undo / Redo（中央命令栈）

- 快照式命令栈：`state.scene` 深度监听 + 280ms 防抖提交一帧，最多 60 步（可满足 ≥50 要求）；`markUndoLabel`
  在变更前写入标签，如「移动 motor01」「变换 2 个对象」「修改变换 motor01」「复制节点 motor01」「删除节点 motor01」
  「新建材质 …」「修改动画 …」等。
- 覆盖：3D 变换（gizmo/属性输入/代码钩子）、节点增删复制、场景树显隐/锁定、材质/特效/动画/事件/绑定参数、
  2D 组件拖拽与属性、资源拖入创建、帧内多次修改合并为一步。
- 撤销/重做会重建场景（保留相机）并恢复当时的选中集；Inspector、场景树、视口、Console 命令日志同步。
- 保存**不清空**命令栈；重新打开/切换场景才重置为「初始状态」。Console 的「命令」级日志逐条记录撤销/重做。
- 快捷键与工具栏按钮共用 `undo()` / `redo()`；状态栏显示 `撤销 index/max`，按钮 `title` 显示可撤销命令标签。

### 22.4 Play 模式（基础，Studio 内）

| 阶段 | 行为 |
| --- | --- |
| Play | 先 `validateNow()`；不通过则拒绝。通过后 POST `/api/play-draft`（Ajv + 脚本 + 语义校验）写临时
`viewer/public/scenes/__play-draft.json`（dist 存在时同步），中心视口 iframe 加载
`http://127.0.0.1:5180/?demo=1&embed=1&scene=/scenes/__play-draft.json`，复用 Runtime 引擎 |
| 运行 | Runtime 通过 `dt-play-stats` 回报 `{sceneId,version,animationRuns,animationFinishes,paused,ready}`；
动画、数据绑定、事件、材质、特效全部走 Runtime 正式链路 |
| Pause / 继续 | postMessage `dt-play-pause` → Runtime `engine.stopRenderLoop()`（时间线冻结）/`dt-play-resume` 重启循环 |
| Stop | 移除 iframe、DELETE 草稿、回到编辑态；编辑数据（`state.scene`）与 Play 前完全一致，不写 scene.json |
| 锁定 | `.studio-shell.is-playing` 禁用左右面板/画布工具条交互，编辑快捷键全部 no-op |

草稿文件以 `__` 前缀命名，`/api/scenes` 列表过滤此类文件，避免出现在场景下拉与校验清单中。

### 22.5 Console（底部面板）

- 来源：`console.error/warn`、`window.onerror`、`unhandledrejection`、Studio 自身错误/警告、事件日志（event）、
  命令日志（cmd，含 Undo/Redo 与 Play 生命周期）。
- 功能：级别过滤（全部/错误/警告/信息/事件/命令）、关键字搜索、清空、错误数量角标（`console-error-badge`）；
  带 `nodeId/componentId` 的日志可点击定位（选中节点/组件并切换到对应页签）。
- 与 toast 独立：toast 仍用于即时提示，Console 保留历史；上限 500 条滚动淘汰。
- 数据集：`body.dataset.consoleTotal/consoleErrors/consoleWarns/consoleOpen`。

### 22.6 无头验证钩子与限制

| 钩子 | 内容 |
| --- | --- |
| `window.__DT_STUDIO__.setTool/setTransformSpace/toggleSnap/focusSelection` | 工具/坐标系/吸附/聚焦 |
| `window.__DT_STUDIO__.undo/redo/historyInfo/duplicateSelection/deleteSelection/translateSelection/selectFromBox` | 命令栈与多选操作 |
| `window.__DT_STUDIO__.play.{start,pause,resume,stop,state,active}` | Play 生命周期 |
| `window.__DT_STUDIO__.logConsole/clearConsole` | Console 写入/清空 |
| `body.dataset.tool/transformSpace/snap/selectionCount/selectedId/selectedIds` | 编辑器状态 |
| `body.dataset.undoDepth/undoIndex/undoLabel/undoCanUndo/undoCanRedo/historyDepth/historyLabel` | 命令栈状态 |
| `body.dataset.playState/playing/playStats` | Play 状态与 Runtime 统计 JSON（`dt-play-stats`） |
| `body.dataset.consoleTotal/consoleErrors/consoleWarns/consoleOpen` | Console 统计 |

限制（v1 边界）：

- 命令栈为整场景快照（内存随节点/动画规模增长），无按对象粒度 diff；超过 60 步最旧一帧淘汰。
- 旋转/缩放多选按平均枢轴整体变换，不做单对象独立枢轴；框选只按屏幕矩形中心点判定，无穿透/遮挡过滤。
- Play 复用 Runtime `?demo=1`（含演示数据流），尚未接入 ThingsBoard 实时数据/事件回放；Pause 为停止渲染循环，
  页面内 DOM/网络事件不暂停。
- Play 使用固定端口 5180 的 Runtime 源，跨端口 postMessage 白名单固定为 `http://127.0.0.1:5180`。
- Console 捕获浏览器 console 文本，不解析结构化对象；点击定位只对显式带 nodeId/componentId 的日志生效。

## 23. 组件化 Inspector + Prefab/模板 v1（P4-M4，schema v1.8）

本批把右侧 Inspector 改为 Unity 风格组件列表，并新增可复用的 Prefab/模板库。数据仍落在既有字段
（`materialRef/material`、`effects[]`、`events[]`、`bindings.rules[]`、`ui.overlays[]`、`animations[].tracks[]`），
只新增可选的 `nodes[].componentState` 记录显式禁用；旧场景（v1–v1.7）不加字段、行为不变。

### 23.1 组件模型与 Inspector

每个节点固定显示「节点信息 + Transform」，Transform 提供重置按钮。可选组件只在该节点实际存在关联数据时出现；
未挂载的组件在底部「未挂载组件」折叠区列出（保留旧测试 id，并可一键添加）。组件顺序固定：

| key | 标题 | 关联数据（存在即视为已挂载） | 添加时的默认数据 |
| --- | --- | --- | --- |
| `material` | Material 材质 | `node.materialRef` 或内联 `node.material` | 默认灰色内联材质 |
| `fx` | Effects 粒子特效 | `effects[].node` 等于节点或其后代（`id.` 前缀） | 该节点火粒子（offset `[0,1,0]`，强度 1） |
| `animation` | Animation 动画 | 任一 `animations[].tracks[].node` 指向节点/后代 | 新动画 + 一条 position 轨道 |
| `events` | Events 事件 | `events[].trigger.match.nodePattern` 精确/前缀/尾部 `*` 命中（`*` 全局事件计入） | click → 选中实体详情 |
| `bindings` | Bindings 数据绑定 | `bindings.rules[].target.node` 指向节点/后代 | property 规则（rpm → `rotation.y`） |
| `label` | Label 3D 标签 | `ui.overlays[].anchor === 节点` | 标题 = 节点名，offset `[0,2,0]`，宽 4.6 |

组件头部：折叠/展开、启用复选框、重置、删除（删除前 `window.confirm`）。删除与启用/禁用均走中央命令栈，
可 Ctrl+Z；重置 Material/Transform/Effects/Label 恢复默认参数，重置 Animation/Events/Bindings 只恢复启用状态，
保留编排内容。删除 Events 只删除该节点的专用事件，不会误删全局 `*` 事件（仅有全局事件时提示去事件面板编辑）。

「添加组件」下拉只列出尚未挂载的组件，点击「添加」调用 `addNodeComponent`；删除 `removeNodeComponent`；
重置 `resetNodeComponent`；启用状态 `setNodeComponentEnabled`。材料槽与纹理槽支持拖拽：
材质库行拖入 Material 槽（`application/x-dt-material`）赋值 `materialRef`；资源库图片拖入纹理槽
（`application/x-dt-texture`）按 Albedo/Emissive/法线等角色写入材质纹理。

#### componentState（schema v1.8）

```json
{
  "nodes": [{
    "id": "pump01",
    "componentState": {
      "material": { "enabled": false },
      "fx": { "enabled": false }
    }
  }]
}
```

- 允许键：`material / fx / animation / events / bindings / label`，每项对象仅含可选 `enabled`；
  `additionalProperties:false`。
- 仅显式 `enabled:false` 表示禁用；键缺失、空对象或旧场景一律视为启用。启用时删除该键，空对象自动清理，
  因此正常场景不会写入默认值。
- 禁用不删除数据：再次启用后原有材质/粒子/轨道/事件/规则/标签立即恢复；保存与 Runtime 都携带该状态。

#### Runtime 门控（viewer/src/runtime/componentGate.js）

| 组件 | Runtime 行为 |
| --- | --- |
| material | `buildScene` 不应用 `materialRef`/`material`，程序化节点回落 builder 默认材质；glTF 节点不替换材质 |
| fx | `EffectsEngine.apply` 跳过禁用节点上的特效（含批量/自定义 NPE），不构建 ParticleSystem |
| animation | `TimelineEngine` 的轨道更新/seek 跳过该节点轨道（含子网格目标） |
| events | 点击/遥测事件命中禁用节点时不执行动作；实体事件只要仍有启用节点即生效 |
| bindings | 直接/批量规则解析时跳过目标为禁用节点的规则（批量按实体根节点判定） |
| label | `ui.overlays[].anchor` 指向禁用节点时不创建/显示标签 |

目标字符串既可为节点 id，也可为子网格名（如 `motor01.shaft`），按最长节点前缀匹配；匹配不到节点时保持旧行为（不门控）。

#### 多选 Inspector

多选（2 个及以上）时右侧显示 `multi-select-inspector` 聚合面板：对象列表、显示/隐藏、锁定/解锁、
组件选择 + 批量启用/禁用（只作用于实际挂载该组件的节点）、删除选中（确认 + 一条历史）。
Transform 多选保持只读提示；位置/旋转/缩放使用视口共享 gizmo 操作。

### 23.2 Prefab / 模板 v1（复制式）

存储：`data/prefabs/<id>.json` + `data/prefabs/manifest.json`，缩略图同目录 `<id>.thumb.<ext>`；
record 顶层 `schema:"dt-prefab@1"`、`id/name/kind(node|ui)/builtin/description/createdAt/updatedAt/data`。

| API | 行为 |
| --- | --- |
| `GET /api/prefabs` | 列表（内置优先），含 `kind/builtin/counts/thumbnail` |
| `GET /api/prefabs?id=` | 完整 record（`data` 为模板内容） |
| `GET /api/prefabs/thumb?id=` | 缩略图；缺失返回占位 SVG |
| `POST /api/prefabs` | 新建/覆盖（`kind/data/name/id?/thumbnail?`，≤2MB；内置拒绝 403） |
| `PATCH /api/prefabs?id=` | 重命名（内置 403） |
| `DELETE /api/prefabs?id=` | 删除文件+缩略图（内置 403） |

3D 模板保存选中节点及其子树（含组/glTF/程序化节点），同时收集子树相关的 `effects/events/animations/rules/overlays/scripts`；
使用当前视口 `captureViewportThumbnail()` 生成缩略图。实例化时：

1. 分配新节点 id：`<原 id>-p<seq>`（seq 取当前场景最小未占用后缀），名称加「（模板）」。
2. 两遍映射修正 `parent`；`mapRef` 覆盖精确 id 与 `id.` 子网格前缀（材质/绑定/标签/事件/动画/特效等）。
3. 规则/标签/事件 id 加 `-p<seq>` 唯一化；动画 id 冲突重排；脚本内容相同则复用，不同则分配新 scriptId；
   `playAnimation` 动作同步改写。
4. 拖入点 X/Z 对齐落点，Y 保留模板原始离地高度（避免泵组沉入地面）；无落点时偏移 `[3,0,0]`。
5. 写入当前 scene（普通节点/规则/事件，无 Prefab 运行时标记）；一次 `markUndo`，实例化可撤销。
6. 立即保存后刷新仍存在；模板修改不会回写已实例化副本，需手动重新实例化（复制式，无 live link/override）。

2D 模板保存选中的一个/多个 `ui.components`（保留绑定、样式、事件、分组字段），实例化生成新 id
（`<type>-<timestamp>`）、名称加「（模板）」，以首个组件为锚点按画布落点平移；同样走 history，
Undo/Redo、保存/刷新持久。内置模板：储罐组与循环泵组（`data/prefabs/pf-builtin-tank|pump.json`，只读）；
生成脚本 `tools/gen-builtin-prefabs.mjs`。

入口：左侧统一视图第三页签「模板」/ 2D「模板」页签；3D 左侧「Prefab 模板」；SceneTree 工具栏与右键
「另存为 Prefab」。模板卡片显示缩略图、内置徽标、节点/规则/事件/动画/标签数量，支持搜索、刷新、放入场景、
重命名、删除；拖拽 MIME 为 `application/x-dt-prefab`，3D 画布与 2D 画布均接收。

### 23.3 无头验证钩子与测试 id

| 钩子 / testid | 内容 |
| --- | --- |
| `__DT_STUDIO__.nodeComponentPresence/nodeComponentEnabled/addNodeComponent/removeNodeComponent/resetNodeComponent/setNodeComponentEnabled/setNodesComponentEnabled` | 组件 CRUD / 启用状态 |
| `__DT_STUDIO__.selectNodes/setNodesVisible/setNodesLocked/deleteSelection` | 多选批量操作 |
| `__DT_STUDIO__.prefabState/refreshPrefabs/saveSelectionAsPrefab/instantiatePrefab/renamePrefabItem/deletePrefabItem` | 模板库客户端 |
| `__DT_STUDIO__.captureViewportThumbnail/pickViewportPoint/state.tab/leftTab` | 模板缩略图/落点/页签 |
| `body.dataset.componentStateNodes/prefabs/prefabsReady` | Inspector 与模板数据统计 |
| `comp-enabled-<key>` / `comp-reset-<key>` / `comp-remove-<key>` | 组件头部开关/重置/删除 |
| `add-component-select` / `add-component-btn` / `add-missing-<key>` | 添加组件菜单与占位行 |
| `multi-select-inspector` / `multi-show` / `multi-lock` / `multi-comp-enable` / `multi-comp-disable` / `multi-delete` | 多选批量 |
| `prefab-search` / `prefab-refresh` / `save-prefab` / `save-prefab-tree` / `prefab-list` / `prefab-place-<id>` | 模板库与保存入口 |
| `window.__DT_RUNTIME__.aux.effects.list/apply`、`events.handleClick`、`bindingEngine.ingest/update`、`timeline.play/seek` | Runtime 门控验证 |

### 23.4 限制（v1）

- Prefab 为复制式：无嵌套 Prefab、无 override/diff、无 live link；模板更新不影响已实例化副本。
- 保存模板按当前选中节点及子树收集关联数据；跨子树的共享规则/事件仅按目标归属收集，不追踪引用它的其他对象。
- 实例化 id 采用 `-p<seq>` 后缀；若场景手工存在同后缀 id，会递增 seq，但删除模板实例不会自动重排其他 id。
- 2D 模板按组件整体复制，组件间事件/绑定中的跨组件 id 引用不做重写（当前 2D 动作使用 `$binding/$selection`，无 id 引用）。
- 组件启用状态只作用于节点粒度；同一实体多节点时，事件/绑定按「仍有启用节点」放行。
- 删除 Events 组件不删除全局 `*` 事件；删除库模板不可 Undo（服务端文件操作），实例化可 Undo。

## 24. 事件编排 v2 + 会话变量（P4-M5，schema v1.9）

P4-M5 在既有事件/组件事件之上增加编排层：Studio「编排」页签可用低代码配置「触发 → 动作树」，
也可用 Monaco 代码模式直接编辑同一份 JSON；Runtime 异步执行，支持条件、分支、延时、序列、变量与自定义事件。
schema v1.9 只新增可选顶层字段 `variables[]`、`orchestrations[]`、`orchestrationConfig`，兼容 v1–v1.8；
旧场景无这三个字段时 Runtime 不创建任何编排，行为不变。

### 24.1 数据模型

| 字段 | 说明 |
| --- | --- |
| `variables[]` | 会话变量：`id`（稳定 id）、`name`（表达式名，场景内唯一）、`type`（number/string/boolean/json）、`initial`（缺省 number=0 / string='' / boolean=false / json={}）、`description?` |
| `orchestrations[]` | 编排规则：`id`、`name?`、`enabled`（默认 true）、`trigger`、`condition?`（可选前置安全表达式）、`actions[]`（至少 1 个） |
| `orchestrationConfig` | 编排安全配置：`deviceRpc.enabled`（默认 false）、`deviceRpc.allow[]`（`{devicePattern,methodPattern}`，通配 `*`/`?`） |

变量只在 Runtime 会话内存中存活：页面加载时写入 `initial`，刷新/重新加载场景即重置；不写回 scene、不跨标签页同步。
Studio 语义校验拒绝：变量重名、编排 id 重复、动作引用不存在的变量/脚本/动画、`deviceRpc` 未开启或不在白名单、
`emitEvent` 形成环路、表达式语法错误/引用未知根、`delay` 超 60s、`interval` 小于 100ms、动作缺少必填字段。

```jsonc
"variables": [{ "id": "var-count", "name": "count", "type": "number", "initial": 0 }],
"orchestrations": [{
  "id": "orch-pump-click", "name": "点击泵 → 高温提示", "enabled": true,
  "trigger": { "type": "click", "match": { "nodePattern": "pump01" } },
  "condition": "telemetry['Pump-01'].temperature > 30",
  "actions": [
    { "type": "highlight", "node": "$selection", "color": "#ff5d5d", "ttlMs": 1500 },
    { "type": "toast", "level": "warning", "message": "{label} 高温", "ttlMs": 3000 },
    { "type": "delay", "ms": 200 },
    { "type": "clearSelection" }
  ]
}],
"orchestrationConfig": { "deviceRpc": { "enabled": true,
  "allow": [{ "devicePattern": "Pump-*", "methodPattern": "toggle" }] } }
```

### 24.2 触发器

| type | 关键字段 | 说明 |
| --- | --- | --- |
| `load` | — | 场景加载完成后触发一次 |
| `click` | `match.nodePattern` / `entityPattern` / `component` | 3D 节点或 2D 组件点击；pattern 支持 `*`/`?`，留空表示任意 |
| `hover` | 同上 | 指针进入 3D 节点/2D 组件时触发（无 hoverEnd 触发） |
| `selection` | `mode`: `any`/`selected`/`cleared` | 选中总线变化；默认 any |
| `telemetry` | `match.entityPattern`（必填）+ `match.key` + `when` + `value` + `edge` | 遥测到达且满足条件；`when` ∈ truthy/falsy/gt/gte/lt/lte/eq/neq |
| `variable` | `name` + `when` + `value` + `edge` | 会话变量变化；`edge` 默认 `rising`（假→真），`change` 值变化，`each` 每次写入 |
| `interval` | `ms` | 周期触发，最小 100ms（Runtime 硬限制），schema 上限 3600000 |
| `custom` | `name` | `emitEvent` 动作或 Runtime `emitCustom` 发出的自定义事件 |

编排级 `condition` 为可选前置条件：触发器命中后先求值，假则本次记 `skipped`（日志可见，不执行动作）。
`match` 只允许上述固定键；`click/hover` 同时匹配 3D 与 2D，`component` 填 2D 组件 id 通配。

### 24.3 动作

19 种动作均可出现在顶层、`if.then/else` 与 `sequence.actions` 中，嵌套深度 ≤16。

| type | 关键字段 | 说明 |
| --- | --- | --- |
| `select` | `node`/`entity` | 选中目标；空目标且事件带上下文时按上下文选择，否则清空 |
| `selectNode` | `node`/`entity` | 同上，但解析失败只告警不清空（v1.5 兼容） |
| `clearSelection` | — | 清空选中总线 |
| `highlight` | `node`/`entity`、`color`、`ttlMs` | 高亮闪烁；缺省用事件上下文 |
| `highlightNode` | 同上 | 同 highlight，目标显式 |
| `flyTo` | `node`/`entity`、`durationMs`、`radiusFactor`、`color`、`ttlMs` | 相机飞行聚焦 |
| `toast` | `level`（info/warning/error）、`message`、`ttlMs` | 消息支持 `{entity}/{key}/{value}/{label}/{nodeId}/{component}` 占位 |
| `jump` | `url`、`target` | 新窗口跳转（`noopener`） |
| `script` | `script` 内联或 `scriptId`、`timeoutMs`（100–5000） | Web Worker 沙箱执行，动作白名单与事件脚本一致 |
| `playAnimation` | `animation`、`restart`（默认 true） | 播放动画时间线 |
| `setVariable` | `variable`、`value` 或 `valueExpr` | 写会话变量；变化会触发 variable 编排（异步、防递归） |
| `setNodeVisible` | `node`/`entity`、`visible` | 节点显隐 |
| `setNodeProperty` | `node`/`entity`、`path`、`value`/`valueExpr` | 白名单属性路径（transform/material/visible 等） |
| `setComponentProp` | `component`、`path` ∈ `visible`/`text`/`style.color`/`style.background`/`style.borderColor`/`style.opacity`、`value`/`valueExpr` | 写 2D 组件；visible 转 CSS display，text 走 manualText |
| `deviceRpc` | `device`、`method`、`params`、`assign?` | TB RPC；未开启/不在白名单直接报错并记日志；返回可写入变量 |
| `emitEvent` | `event`、`detail` | 自定义事件；深度 ≤4，防止环路 |
| `delay` | `ms` | 0–60000；超过 clamp 到 60000 |
| `if` | `condition`、`then[]`、`else[]` | 安全表达式条件分支，then/else 顺序执行 |
| `sequence` | `actions[]` | 顺序子动作（无并行/循环结构） |

目标解析顺序：显式 `node`/`entity` → `$selection`/`$binding` → 事件上下文；`$selection` 解析当前选中节点/实体，
`select/clearSelection/highlight/...` 旧动作字段与 v1.5 事件动作完全同构，可直接迁移。

### 24.4 安全表达式（TwinExpr）

条件/`valueExpr` 使用白名单表达式求值器，可用根：`telemetry`（实体→测点快照）、`variables`（变量快照）、
`selection`（`{nodeId,entity,twinId}`）、`event`（触发上下文：`entity/key/value/node/component/detail` 等）。
支持字面量、`+ - * / %`、比较、`&& || !`、三元、可选链 `?.` 与空值合并 `??`；**不支持函数调用、赋值、
`window`/`document` 等全局对象**；成员访问拒绝 `__proto__`/`constructor`/`prototype`。示例：

```text
telemetry['Pump-01'].temperature > 30 && variables.alarmOn
selection.entity === 'Pump-01'
event.detail?.level ?? 0
```

Studio 保存前做静态检查（未知根、危险成员、变量未定义、长度 ≤2000），Runtime 求值异常按动作错误记录，
不中断同一次编排的其余分支（`if` 求值失败按 false 处理并记错误）。

### 24.5 执行保护与限制

| 项 | 上限 |
| --- | --- |
| `delay` | 60s（超出 clamp）；`interval` 最小 100ms |
| 单次编排步数 | 300；动作嵌套深度 16；单动作错误数最多记录 40 条 trace |
| 自定义事件深度 | 4（超过丢弃并记错误） |
| 并发运行 | 24；触发速率 120 次/秒（超过丢弃，疑似循环） |
| 表达式缓存 | 300 条；日志保留最近 100 次 |
| 脚本沙箱 | 2s 超时（动作可配 100–5000ms）、API 白名单、无 DOM/网络 |

### 24.6 Studio 低代码面板

页签「编排」出现在 3D / 2D / 统一三种布局（`state.tab === 'orchestration'`）：

- 编排列表：启用复选框、名称/id、触发类型标签；复制（复制品默认 disabled）、删除（确认）；全部入中央 Undo/Redo。
- 触发器编辑：类型下拉 + 按类型展示匹配字段；telemetry 提供实体/测点/比较/值/边沿，
  variable 提供变量 datalist，interval 提供毫秒输入，custom 提供事件名；`condition` 输入使用等宽字体。
- 动作树（`OrchActionTree`）：每行类型下拉 + 参数；`if` 显示条件与 then/else 两个分支，可继续嵌套；
  底部「添加动作」按类型插入；拖拽行首手柄可同级重排；删除/复制即时生效。
- 变量表：名称/类型/初始值/描述，新增/删除入历史；类型切换自动转换初始值。
- RPC 安全：`deviceRpc.enabled` 开关 + 白名单行（设备/方法通配）增删；任一修改触发重新校验。
- 校验提示：面板底部过滤显示 `/variables`、`/orchestrations`、`/orchestrationConfig` 相关错误；
  保存时仍由 Ajv + 语义校验统一把关，错误不清空编辑内容。
- Play 调试（需 Play 运行中）：`触发当前编排`、`模拟自定义事件`、`刷新日志`；跨域 postMessage
  走 `dt-play-orch-trigger/custom/logs` → `dt-play-orch-result`，返回日志与变量快照。

### 24.7 代码模式与双向同步

面板「代码」按钮打开 Monaco，编辑对象为 `{ variables, orchestrations, orchestrationConfig }` 的 JSON 片段；
应用时先 Ajv 再语义校验，成功后一次性替换三块数据（一条历史，可 Undo），失败弹窗关闭后自动带原文重开并提示首条错误路径，
不丢失输入。面板表单与代码模式读写同一 store 状态，任意一侧修改后另一侧立即同步。

### 24.8 Runtime 执行与日志

- `OrchestrationEngine` 异步执行动作树；`delay`/`await` 不阻塞渲染；错误按动作捕获，记入日志并继续后续动作。
- 触发接入：`load`（初始化后）、`click`/`hover`（3D 拾取与 2D 组件事件）、`selection`（选中总线）、
  `telemetry`（遥测 ingest，含边沿）、`variable`（变量写入，异步）、`interval`（按帧检查）、`custom`（emit）。
- 变量为会话内存（`VariableStore`），提供 `snapshot()`；刷新即重置为 `initial`。
- 日志字段：`orchestration`（id/name）、`trigger`、`ts`、`ok`、`skipped`、`durationMs`、`steps`、
  `error`/`errors[]`、`actions[]`（最多 40 条动作 trace）。
- `?orchdebug=1` 显示右下角 `#orchDebug` 面板：变量快照、运行/错误计数、最近 40 条日志（条件跳过为黄色）。
- 页面 `body.dataset` 发布 `orchestrationRuns/orchestrationErrors/variables`；Play 调试通道返回最近日志与变量。

### 24.9 无头钩子与测试 id

| 钩子 / testid | 内容 |
| --- | --- |
| `__DT_STUDIO__.variables/orchestrations/addVariable/removeVariable/addOrchestration/duplicateOrchestration/removeOrchestration` | 变量与编排 CRUD |
| `__DT_STUDIO__.addOrchAction/removeOrchAction/moveOrchAction/orchestrationCodeValue/applyOrchestrationJson` | 动作树与代码模式 |
| `__DT_STUDIO__.setDeviceRpcEnabled/addDeviceRpcAllow/removeDeviceRpcAllow` | RPC 安全配置 |
| `__DT_STUDIO__.play.triggerOrch/emitOrch/orchLogs` | Studio Play 跨域调试 |
| `body.dataset.orchestrations/variables/orchRpc` | 面板数据统计（`orchRpc=on/off`） |
| `orchestration-panel` / `orch-list` / `orch-editor` / `orch-trigger-type` | 面板与触发器 |
| `orch-action-<depth>-<index>` / `orch-if-condition` / `orch-add-action` | 动作树行/条件/添加 |
| `var-table` / `var-add` / `rpc-enable` / `rpc-add` | 变量与 RPC 配置 |
| `orch-debug-trigger` / `orch-debug-custom` | Play 调试触发/模拟事件 |
| `__DT_RUNTIME__.orchestration/variables`、`triggerById/emitCustomAndWait/getSnapshot/logs` | Runtime 编排验证 |

### 24.10 限制（v1）

- 变量仅会话内存，无持久化/历史/表达式插值到任意文本；刷新恢复 `initial`，Play 与页面共享同一会话。
- 控制流仅 `if/else`、`sequence`、`delay`；无 while/for、并行分支、等待条件、重试与补偿。
- `telemetry` 条件只针对当前快照值，无时间窗口/聚合/持续时长；`interval` 按帧检查，长时间后台标签页会节流。
- 脚本动作运行在既有沙箱中，不能直接读写变量/触发编排；需要时用 `setVariable`/`emitEvent` 动作串接。
- `deviceRpc` 依赖宿主注入传输实现（Runtime 默认 mock/演示），未注入或白名单拒绝时记错误但不影响其余编排。
- Studio 语义校验阻止保存环状 emit 与未授权 RPC；直接改文件绕过 Studio 时，Runtime 仍按深度/速率/白名单兜底。
- 2D `setComponentProp` 只覆盖 visible/text/四个样式字段；组件内部 config/bindings 结构不开放给编排修改。

### 24.11 验证与截图（P4-M5）

- `node tools/verify/verify-orchestration.mjs`（无头 Chrome + CDP）**30/30 PASS**：面板/变量/编排 CRUD 与 Undo/Redo、
  语义拒绝（危险成员/未定义变量/emit 环/RPC 白名单）、代码模式开关与失败重开、保存回读 v1.9、
  Studio Play 触发/事件/日志、Runtime 点击→条件分支→高亮+toast→delay→清空、else 分支、interval 文本跟随、
  selection 显隐、variable 上升沿、脚本、sequence、RPC mock、RPC 拒绝、emit 链、环路保护、页面存活。
- 截图：`logs\p4m5-orchestration-panel.png`、`p4m5-variables.png`、`p4m5-code-mode.png`、`p4m5-runtime-logs.png`。

## 25. 发布中心 + Web 静态导出 v1（P4-M6）

本批实现「Web 端一键发布」：Studio 新增「发布」页签 → 后台固定脚本构建 viewer 生产包 → 收集场景引用资源 →
注入 `runtime-config.json` → 打包 zip 下载；EXE / Android / iOS 为占位目标（「后续接入」），
不改变 scene schema（v1.9 不变），不影响既有 Studio / Runtime / ThingsBoard 链路。

### 25.1 发布面板（Studio「发布」页签）

| 字段 | testid | 说明 |
| --- | --- | --- |
| 目标 | `release-target-web/exe/android/ios` | 仅 Web 可点；其余 3 个 `disabled` 并标注「后续接入」 |
| 场景 | `release-scene` | 取自 `public/scenes/*.scene.json`，默认跟随当前编辑场景 |
| 版本 | `release-version` | 必填；`^[0-9A-Za-z][0-9A-Za-z._-]{0,31}$` |
| 名称 | `release-name` | ≤80 字符，写入 `config.title` 与 `document.title` |
| TB REST | `release-tb-rest` | 可空；http(s) |
| TB WS | `release-tb-ws` | 可空；http(s)/ws(s) |
| MQTT WS | `release-mqtt` | 可空；http(s)/ws(s) |
| Studio 地址 / AI 地址 | `release-studio-base` / `release-ai-base` | 可空；http(s) |
| 演示数据模式 | `release-demo` | 默认关；发布后 Runtime 自动 `startDemo()` |
| 包含资源包 | `release-include-assets` | 默认开；整包携带 `assets/library`、`assets/textures` |
| 构建按钮 / 消息 | `release-build` / `release-message` | 前端就地校验，非法输入不创建任务 |

面板每 1.5s 轮询任务列表；选中任务运行中时同步拉取日志。任务状态同步到
`document.body.dataset.releases / releaseStatus / releaseId` 供无头验证使用。

### 25.2 构建任务与实时日志

- 任务状态机：`pending → running → success | failed`；队列并发 1，进程内调度。
- 日志：服务端逐行写入 `dist/releases/<id>.log`（上限 1MB），面板轮询
  `GET /api/releases/log?id=` 显示；超 300KB 时保留「开头 30KB + 最近 270KB」，中间标注省略。
- 日志内容包含：参数快照、场景校验结果、资源检查统计、`[build]` 前缀的 viewer 构建输出、
  打包与最终大小/耗时；失败时追加 `构建失败：…` 与缺失文件清单。
- 持久化：`data/releases/jobs.json`（最多 50 条）；服务重启后残留的 `running/pending` 标记为 failed
  （错误信息说明中断原因），避免僵尸任务。
- 超时：构建 10 分钟强杀（Windows `taskkill /pid <pid> /T /F`），任务置 failed。

### 25.3 构建历史与产物

- 历史列表 testid `release-jobs` / `release-job`（带 `data-id`、`data-status`），显示时间、场景、版本、
  状态、包大小、文件数与下载/删除按钮（`release-download` / `release-delete`）。
- 产物路径：
  - `dist/releases/<id>.zip`：最终下载包；
  - `dist/releases/<id>/`：打包前的 stage 目录（便于排查，删除任务时一并清理）；
  - `dist/releases/<id>.log`：构建日志。
- zip 下载文件名：`dt-<sceneStem>-<version>.zip`（`Content-Disposition: attachment`）。
- 删除：成功/失败记录均可删；`running` 拒绝（409），`pending` 会先出队。zip、log、stage 一并删除。

### 25.4 API（`/api/releases*`，仅本机回环）

| 方法/路径 | 说明 |
| --- | --- |
| `GET /api/releases` | `{ ok, jobs[], running, queued, releasesDir }` |
| `POST /api/releases` | 创建任务（JSON ≤64KB）；成功 202 返回 `job`；校验失败 400 不建任务 |
| `GET /api/releases/status?id=` | 单任务完整状态（含 `config / errorDetails / warnings / stats`） |
| `GET /api/releases/log?id=` | 日志文本（>300KB 头尾截断） |
| `GET /api/releases/download?id=` | zip 流式下载 |
| `DELETE /api/releases?id=` | 删除任务与全部产物；运行中 409 |

安全边界：

- 仅接受回环地址（127.0.0.1 / ::1 / ::ffff:127.0.0.1），其他来源 403；写接口不经过 MCP token，
  也不与 MCP 混用。
- 构建命令固定为 viewer 目录内 `npm run build`，不接受任意命令/参数。
- 场景名：basename + 白名单正则 + 必须存在于 `public/scenes`；版本号白名单正则；
  服务地址仅 http(s)/ws(s)；资源相对路径限定在 `models/assets/twins/scenes` 顶层，禁止 `..` 与绝对路径。
- `sendJson` 与路由约定（`handle()` 始终返回 true、POST 分支显式 return）双重兜底，避免二次写响应拖垮 dev server。

### 25.5 发布前校验与失败路径

1. **场景校验**：`scene.schema.json`（Ajv2020）+ 全部脚本语法（`scene.scripts`、事件动作、UI 组件事件动作）。
2. **资源检查**：深度遍历场景字符串，收集 `/models`、`/assets`、`/twins`、`/scenes` 本地引用；
   `.gltf` 额外展开 `buffers[].uri` / `images[].uri` sidecar；外部 http(s) 资源仅记 warning（需联网）。
3. 缺失资源 → 任务直接 failed，`errorDetails[] = { path, message }`，UI `release-error` /
   `release-error-details` 列出缺失文件，日志同步输出。
4. 版本非法 / 场景不存在 / 目标不支持 / 地址非法 → 400，不产生任务（UI 就地报错）。

### 25.6 发布包结构

```
<id>.zip
├─ index.html                 # viewer 构建产物入口（base './'）
├─ assets/                    # 构建产物 js/css + 可选 library/、textures/ 整包资源
├─ scenes/<scene>.scene.json  # 所选场景（从 public 源读取，保证与 Studio 保存一致）
├─ models/…                   # 场景引用的 glTF/GLB + sidecar（.bin/贴图）
├─ schemas/                   # scene.schema.json（Runtime 启动校验用）
├─ twins/twins.json           # 存在则携带孪生体 bundle
├─ runtime-config.json        # 本次发布的注入配置
└─ manifest.json              # dt-release-manifest@1
```

manifest 字段：`releaseId / target / name / version / scene / demo / includeAssets / buildTime /
createdAt / fileCount / uncompressedSize / config / externalResources / git / generatedBy / files[]`。
项目不是 git 仓库时 `git: null`（可选字段）。

### 25.7 runtime-config 与读取优先级

`runtime-config.json`（`dt-runtime-config@1`）字段：`title / releaseId / version / buildTime /
defaultScene / demo / tbRest / tbWs / mqttWs / studioBase / aiBase / target`。

Runtime 读取顺序（后者覆盖前者）：

1. 内置默认值（`tbRest: http://localhost:8080`、`defaultScene: scenes/factory.scene.json`）；
2. 包根 `runtime-config.json`（相对 `index.html` 拉取，`cache: no-store`）；
3. `window.__DT_CONFIG__`（宿主页面注入，便于不改包改配置）。

解析结果写入 `window.__DT_CONFIG_RESOLVED__`，`title` 同步 `document.title`。
开发态（无配置文件）自动回退 localhost，行为与之前一致。
URL 参数：`?scene=scenes/xxx.scene.json` 覆盖默认场景；`?demo=1` 强制开、`?demo=0` 强制关，
否则跟随 `config.demo`。地址字段留空则写空串（保持未配置状态，不自动指向 localhost）。

### 25.8 部署（静态托管 / Nginx）

解压 zip 到任意静态目录即可运行（纯静态，无需 Node）：

```nginx
server {
  listen 80;
  server_name dt.example.com;
  root /var/www/dt-release;      # 解压后的发布包目录
  index index.html;

  location / { try_files $uri $uri/ /index.html; }

  # 配置/场景/json 不缓存，便于发布后立即生效
  location ~* \.(json|glb|gltf|bin)$ {
    add_header Cache-Control "no-cache";
  }
}
```

改服务地址（无需重新构建）：

- 直接编辑包内 `runtime-config.json` 的 `tbRest / tbWs / mqttWs / studioBase / aiBase` 后刷新；
- 或由宿主页面在加载 viewer 前注入 `window.__DT_CONFIG__ = { tbRest: '…', tbWs: '…' }`。

注意：v1 场景内资源引用是绝对路径（`/models/…`、`/assets/…`），因此必须部署在**站点根路径**；
子路径部署（如 `/dt/`）暂不支持，需用独立域名或端口。

### 25.9 限制（v1）

- 仅 Web 目标；EXE / Android / iOS 仅占位。
- 无取消/重试按钮（删除重建即可）；队列并发固定 1，构建期间再次提交会排队。
- 构建执行 `npm run build` 会重建 `viewer/dist`，正在用 5180 预览的页面会短暂刷新。
- 包体较大（整包资源约 27MB 解压 / 7MB zip）；includeAssets=false 时只复制场景实际引用文件。
- 构建日志中 rolldown 的 `MODULE_LEVEL_DIRECTIVE` 警告较多（约 951 条），日志上限 1MB 并做头尾截断。
- 外部资源（如 Babylon CDN flare）仅警告不打包，离线环境下相关特效不可用。
- 回环限制意味着只能在本机浏览器操作发布；不提供远程发布入口。

### 25.10 验证与截图（P4-M6）

- `node tools/verify/verify-release.mjs`（无头 Chrome + CDP）**25/25 PASS**：API 5 项非法输入校验、
  面板渲染（4 目标 / EXE·Android·iOS 禁用）、非法版本 UI 就地报错、任务入队、构建成功与实时日志、
  配置注入、缺资源失败与 errorDetails、历史渲染、删除清理、zip 下载与包结构/manifest/runtime-config、
  静态托管直跑（默认场景自动加载 / demo / glTF / 画布 / 无 4xx/5xx）。
- 截图：`logs\p4m6-release-panel.png`、`p4m6-build-log.png`、`p4m6-history.png`、`p4m6-static-runtime.png`。

## 26. 自定义片段着色器（视觉轨 ④，schema v2.0 兼容扩展 `materials[].shader`）

在既有 `materials[]` 材质库上做**向后兼容扩展**：可选的 `shader` 字段启用后，Runtime 与 Studio 视口用
Babylon `ShaderMaterial`（内置顶点模板 + 用户片段源码）**覆盖**该材质的默认 PBR / Standard / NodeMaterial 渲染；
未启用（无 `shader` 或 `enabled:false`）时完全回退原材质路径。校验 / 预设 / 源码拼接集中在纯函数模块
`viewer/src/runtime/shaderSource.js`（不依赖 Babylon），由 Runtime `viewer/src/runtime/customShader.js`、
Studio `studio/src/editor/store.js` 与服务端 `studio/vite.config.js`（`/api/scene/validate` 与保存前语义校验）**三处同源共用**。

### 26.1 `materials[].shader` 字段结构

schema 定义在 `viewer/public/schemas/scene.schema.json` 的 `$defs.materialShader` / `$defs.shaderUniform`（`additionalProperties:false`）。

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `shader.enabled` | boolean | 否 | 默认 `true`；`false` 时保留源码但不生效，回退默认材质（示例场景用「停用对照」演示） |
| `shader.preset` | string ≤40 | 否 | 来源预设 key（`scanline/hologram/pulse/hazard/fresnel/dissolve/grid/plasma`）；手改源码后自动置 `custom`，仅作展示/下拉回显 |
| `shader.fragment` | string 1~6000 | **是** | 内联 GLSL 片段源码（WebGL1 / GLSL ES 1.0 写法：`texture2D`、`gl_FragColor`）；必须包含 `void main()` 并写入 `gl_FragColor` |
| `shader.uniforms` | object ≤16 项 | 否 | `{ [name]: { type, value } }`；`type ∈ float/vec2/vec3/vec4`，`value` 为数字或对应长度的数字数组（schema 用 `if/then` 校验长度） |

**内置 uniform**（Runtime 自动注入，用户片段可直接使用，**不能重复声明**）：

| 名称 | 类型 | 值 |
| --- | --- | --- |
| `uTime` | float | 场景运行秒数（逐帧递增，单帧 dt 上限 0.1s） |
| `uBaseColor` / `uEmissiveColor` | vec3 | 材质 `params.baseColor` / `params.emissiveColor × emissiveIntensity` |
| `uAlpha` / `uMetallic` / `uRoughness` | float | 材质 `params.alpha` / `params.metallic` / `params.roughness` |
| `uCameraPos` | vec3 | 当前相机世界坐标 |
| `uAlbedo` | sampler2D | 材质 `textures.albedo`（未设置时每材质独立创建 1×1 白色占位贴图） |
| `uHasAlbedo` | float | 1=存在 albedo 纹理，0=无 |

**内置 varying**：`vUV`（vec2）、`vNormalW` / `vPositionW` / `vPositionL` / `vNormalL`（vec3），由内置顶点模板输出；片段中不能再声明 `varying` / `attribute` / `gl_Position`。
**内置辅助函数**：`dtHash21(vec2)`、`dtNoise21(vec2)`（前缀 `dt` 避免与用户函数冲突）。

### 26.2 内置 8 预设（`SHADER_PRESETS`）

| key | 名称 | 说明 | 预设 uniform（alpha 为材质 params.alpha） |
| --- | --- | --- | --- |
| `scanline` | 扫描线 | 水平扫描线 + 能量带，适合全息面板 / 机柜 | `uColor` `uDensity` `uSpeed` `uStrength` |
| `hologram` | 全息投影 | 菲涅尔边缘光 + 扫描 + 闪烁，半透明投影 | `uColor` `uFresnelPower` `uFlicker`（alpha 0.86，双面渲染） |
| `pulse` | 能量脉冲 | 沿物体高度方向传播的脉冲波 | `uColor` `uSpeed` `uFrequency` `uSharpness` |
| `hazard` | 警戒条纹 | 斜向黄黑警戒条纹（缓慢流动） | `uColorA` `uColorB` `uStripeScale` `uSpeed` |
| `fresnel` | 边缘光 | 视角相关菲涅尔边缘光 | `uColor` `uPower` `uIntensity` `uRimOnly` |
| `dissolve` | 溶解 | 噪声溶解（`uProgress` 控制保留比例，用 `discard`）+ 发光边缘 | `uEdgeColor` `uProgress` `uScale` |
| `grid` | 数据网格 | 流动网格线叠加 | `uColor` `uCells` `uLineWidth` `uSpeed` `uGlow` |
| `plasma` | 等离子流动 | 多层正弦叠加的彩色等离子流动 | `uScale` `uSpeed` `uIntensity` |

`SHADER_TEMPLATE` 为新建自定义源码的最小模板。默认 `params` 为 `{baseColor:'#2a3442', metallic:0.3, roughness:0.5, emissiveColor:'#000000', emissiveIntensity:1, alpha:预设 alpha ?? 1}`。

### 26.3 材质面板「自定义着色器 Shader」区（右侧「材质」页签）

位于纹理区之后、节点引用之前。预设按钮始终显示（8 个 `mat-shader-new-<key>`，点击=新建 `mat-shader-<key>[-n]` 材质并引用到选中节点）；选中材质带 `shader` 时显示编辑器：

| 控件 | testid | 说明 |
| --- | --- | --- |
| 启用着色器 | `mat-shader-enabled` | checkbox ↔ `shader.enabled`；取消勾选立即回退默认材质并重建视口 |
| 移除着色器 | `mat-shader-clear` | 删除 `material.shader` 字段（保留其它材质参数） |
| 当前预设 | `mat-shader-preset-badge` | 显示 `shader.preset`（`custom` 表示手写） |
| 切换预设 | `mat-shader-preset-select` | 下拉；选中预设会重置 `fragment` 与 `uniforms`（`preset` 保留 `custom` 选项仅作回显） |
| 片段源码 | `mat-shader-fragment` | textarea（等宽字体），绑定本地草稿 `shaderDraft`，不直接改 state |
| 应用源码 | `mat-shader-apply` | 校验通过才写入 `shader.fragment` 并重建视口材质；失败时在下方列出错误、草稿保留 |
| 草稿状态 | `mat-shader-dirty` | 「与已应用源码一致」/「有未应用的修改」 |
| 错误 / 警告 | `mat-shader-errors` / `mat-shader-warnings` | 应用失败错误列表（`errors[]`）/ 通过后的 warnings（如 uniform 未配置按 0 处理） |
| 参数区 | `mat-shader-uniforms`（行 `data-shader-uniform="<name>"`） | float → `mat-shader-uniform-<name>`（number）；vec2/3/4 → 各分量 `mat-shader-uniform-<name>-<idx>`（number），且 `vec3` 且名称含 `color`（不区分大小写）额外显示色板 `mat-shader-uniform-<name>-color`（`#rrggbb` 与 0~1 分量互转） |

应用源码时的 uniform 同步规则（`applyMaterialShaderFragment`）：按源码 `uniform <type> <name>;` 声明重建 `uniforms`——同名同类型保留旧值，新声明取 `defaultUniformValue`；`preset` 若与所选预设源码不一致则置 `custom`。
创建/切换/修改 uniform 后都会 `applyMaterialToEditor` 重建视口材质并 `validateNow()`，同时标脏等待保存（`记得保存 scene.json`）。`beforeunload` 等情况由既有保存流程处理。
无 `shader` 字段时显示提示 `mat-shader-empty`。

### 26.4 运行时（`customShader.js` + `materials.js`）

- 入口：`createMaterialFromDef` 在构造默认材质前判断 `isShaderActive(def)`（`shader` 为对象、`fragment` 非空、`enabled !== false`），
  调用 `createCustomShaderMaterial(scene, def, matName, { params, textureUrl: textures.albedo || '' })`；返回 `null`（校验不通过/构建异常）时 `console.warn` 并**回退默认材质**（不产生 `console.error`）。
- 校验未通过时 `console.warn('[runtime] 自定义 shader 校验未通过，回退默认材质: …')`；构建抛错时 `console.warn('[runtime] 自定义 shader 构建失败，回退默认材质: …')`。
- `ShaderMaterial` 配置：`attributes:['position','normal','uv']`、uniforms=`worldViewProjection/world`+9 个内置+`resolveShaderUniforms(shader)` 解析出的自定义 uniform、`samplers:['uAlbedo']`、`needAlphaBlending:false`、`needAlphaTesting:false`；`mat.alpha = params.alpha`（<1 时自动 alpha blending），`backFaceCulling = alpha >= 1`。
- 逐帧更新：每个 `scene` 只注册一个 `onBeforeRenderObservable` 观察者，遍历 `scene.__dtShaderMats` 列表推进 `mat.__dtTime` 并 `setFloat('uTime')` / `setVector3('uCameraPos')`；已 `isDisposed()` 的材质自动移出。
- 诊断元数据：`mat.metadata = { dtShader:true, dtShaderPreset }`、`mat.__dtUniforms`（`{name:{type,value}}` 快照）、`mat.__dtTime`，供 E2E 断言。
- **1×1 白色占位贴图每材质独立创建**（不共享缓存）：编辑态重建某材质时 `old.dispose(false, true)` 会连带释放旧材质纹理，若共享占位贴图会把其它着色器材质的 `uAlbedo` 一起 dispose 掉（已在 `verify-shader` 中加入回归断言）。

### 26.5 校验规则（`validateCustomShader`，三处同源）

| 级别 | 规则 / 消息要点 | path（相对 `material.shader`） |
| --- | --- | --- |
| error | `shader` 必须是对象；`enabled` 必须布尔；`uniforms` 必须是对象 | `` / `/enabled` / `/uniforms` |
| error | 自定义 uniform 数量 > 16 | `/uniforms` |
| error | 片段源码为空 / 超过 6000 字符 | `/fragment` |
| error | 不支持预处理指令（`#version/#extension/#define/#include` 等） | `/fragment` |
| error | 花括号 `{}` / 圆括号 `()` 不匹配（先去注释再计数） | `/fragment` |
| error | 缺少入口 `void main()` | `/fragment` |
| error | 必须写入 `gl_FragColor`（如 `gl_FragColor = vec4(col, uAlpha);`） | `/fragment` |
| error | 不能声明 `varying` / `attribute` / 写 `gl_Position` | `/fragment` |
| error | 内置 uniform 不能重复声明；内置 varying 不能声明为 uniform；自定义 uniform 仅支持 float/vec2/vec3/vec4；不支持数组 `uX[]` | `/fragment` |
| error | `uniform uX 类型不一致：源码为 float，参数为 vec2`；参数值不合法 | `/uniforms/uX` |
| error | 内置 uniform 不能被覆盖；`uniforms.X 未在源码声明` 仅在配置非法时才是 error | `/uniforms/<name>` |
| warning | `uniform uX 未配置参数，运行时按 0 处理`（源码声明了但 `uniforms` 缺失） | `/uniforms/uX` |
| warning | `uniforms.uX 未在片段源码中声明，运行时忽略` | `/uniforms/uX` |

接入点：
- **Studio 面板**：应用源码前 `validateCustomShader` 拦截；`applyMaterialJson`（代码模式）对 `def.shader` 追加同源校验，失败时 path 前缀 `/shader`。
- **Studio `validateNow()`**：材质循环末尾对 `mat.shader` 校验，错误 path `/materials/<id>/shader<path>`，警告同类。
- **服务端**（`/api/scene/validate`、保存 `/api/scene` POST 的 `validateSceneSemantics`）：同样追加 `mat.shader` 校验，返回 `errors[{path:'/materials/<id>/shader...', message}]`、`warnings`。
- **Ajv schema**：`materialShader` / `shaderUniform` 负责结构与类型（缺 `fragment`、类型枚举、vec 长度等）。

### 26.6 代码模式与服务端校验

- 材质「代码模式 JSON…」编辑单个 `materials[i]`：在既有 Ajv → id 不可变 → 纹理 URL 存在性之后追加 `validateCustomShader(def.shader)`，失败保留弹窗并列出错误（不会写入 scene）。
- 服务端保存（`/api/scene` POST）：Ajv + 语义校验（含 shader）任一 error 都会拒绝保存（400）；warning 随响应返回不阻止保存。

### 26.7 示例场景与静态演示版

- `viewer/public/scenes/shader-demo.scene.json`（version 2，10 节点）：9 个材质 = 8 个预设各一 + `mat-shader-disabled`（`enabled:false` 回退 PBR 对照），9 个箱体/储罐（`procedural.crate` ×8、`procedural.tank` 等离子储罐）+ `ground`；事件 `shader-demo-hint` toast。
- 预览：`http://127.0.0.1:5180/?demo=1&scene=/scenes/shader-demo.scene.json`（改 viewer 代码/场景后需 `npm --prefix viewer run build` 才会被 5180 静态服务看到）；
  Studio：`http://127.0.0.1:5190/?scene=shader-demo.scene.json`。
- 静态演示版（`studio/src/demo/demoBackend.js` `RAW_SCENES` 白名单）收录 `shader-demo.scene.json`（9→10 个内置示例场景），GitHub Pages 在线演示 `/studio/` 场景下拉可选。

### 26.8 无头验证（`tools/verify/verify-shader.mjs`，49 项）与限制

- 覆盖：Studio 加载与 schema 校验（0 error 0 warning）、9 材质/8 启用、视口 8 个 ShaderMaterial 预设元数据 + 停用回退 PBR；材质面板预设按钮/回显/源码/参数/色板/错误提示；新建预设材质去重与引用；切换预设；自定义源码应用与 uniform 重建；非法源码拒绝（预处理指令）；uniform 值修改（数值、分量、色板）与视口 `__dtUniforms` 同步；**编辑重建后其余 7 个着色器材质仍就绪且占位贴图未被 dispose（回归断言）**；停用/启用/移除着色器；代码模式读取/3 类非法 JSON 拒绝/合法应用；服务端 `/api/scene/validate` 正例、缺 `gl_FragColor`、uniform 类型不一致、未声明 uniform warning；Runtime 8 预设节点 ShaderMaterial（`dtShader` + 预设 + `isReady`）、`scene.__dtShaderMats` 计数、停用回退 PBR、`uDensity/uProgress/uAlpha` 取值、800ms 后 `__dtTime` 递增、截图亮度、零 `console.error`/未捕获异常。
- 截图：`logs\verify-shader-studio-panel.png`、`verify-shader-studio-custom.png`、`verify-shader-code-mode.png`、`verify-shader-runtime.png`。
- 已加入 `tools/regression/run-regression.sh`（27→28 套）。

限制：

- 仅自定义**片段阶段** GLSL；顶点着色器固定为内置模板（不能自定义位移/顶点动画、不能新增 attribute）。
- 自定义 uniform 仅 `float/vec2/vec3/vec4`，不支持数组与自定义 sampler（字体/噪声等外部贴图只能通过 `uAlbedo` 的 albedo 纹理）。
- uniform 为**静态参数**：暂未接入遥测 / 孪生体属性绑定 / 事件动作驱动（仅 `uTime`、`uCameraPos` 运行时自动更新）。
- 源码为内联字符串（≤6000 字符），不做 GLSL 完整编译期校验；语法错误由 WebGL 编译失败时回退默认材质并 `console.warn`。
- 无 `#include` / 预处理器、无 uniform 块；辅助函数仅 `dtHash21` / `dtNoise21`。
- 着色器材质不参与 PBR 光照/阴影/IBL（自发光式着色）；透明度仅由 `params.alpha`（自动 blending）与 `discard` 控制，无独立 `needAlphaTesting` 配置。

## 27. LogicFlow 可视化逻辑编排画布（P3-M2，schema v1.9 扩展 `orchestrations[].layout`）

在既有的 v1.9 事件编排（`variables[]` + `orchestrations[]`）之上做**向后兼容扩展**：Studio「事件编排」页签顶部
新增 LogicFlow 节点画布（`@logicflow/core@2.2.5`，MIT），把当前场景的全部编排渲染为「触发 → 动作」有向图。
Runtime 不读取 `layout`，不改变任何执行语义；旧场景（无 `layout`）完全兼容。

### 27.1 `orchestrations[].layout` 字段结构

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `layout` | `object`（可选） | 节点 key → `{ x, y }`（画布**图坐标**，节点中心；`additionalProperties:false`，`x`/`y` 必填 number）。仅编辑器布局持久化，Runtime 忽略 |

- **节点 key 规则**（纯函数 `studio/src/editor/orchFlow.js` → `buildOrchGraph`）：
  - `trigger`：触发器节点；
  - `0`、`1`…：编排顶层 `actions[i]`；
  - `0.then.1` / `0.else.1`：第 0 个 `if` 动作的 then / else 分支第 1 个动作；
  - `0.seq.2`：第 0 个 `sequence` 动作的 `actions[2]`（可嵌套，如 `0.seq.1.then.0`）。
- 画布**节点 id** 为 `<编排 id>::<节点 key>`（例 `orch-rpm-flow::0.seq.1`），用于 LogicFlow 内部引用与 E2E 定位。
- 未在 `layout` 中出现的节点一律走自动分层布局（允许只拖部分节点）。

### 27.2 图模型与自动分层布局（`studio/src/editor/orchFlow.js`）

- 顶层动作顺序串联：`trigger → action0 → action1 → …`；
- `if` 节点分出 `then` / `else` 两条带标签的边；空分支以带标签的直连边落到下一动作；分支最后一个节点出口汇合到父列表的下一动作；
- `sequence` 节点以 `sequence` 边进入子列表，执行完汇合到父列表的下一动作；
- 分层自动布局 `autoLayoutOrch`：深度 = 从触发器出发的最长路径列号（`trigger` 为第 0 列）；同行取前驱行最大值，同列冲突顺延；每个编排占一个纵向区块（`ORCH_FLOW = { nodeW:190, nodeH:56, colGap:46, rowGap:14, orchGap:34, marginX:26, marginY:22 }`）；
- 节点副标题摘要：`triggerSummary(trigger)`（如 `Pump-01 · temperature > 70 (rising)`、`variables.alarmOn (rising)`、`事件 fx-burst`）与 `actionSummary(action)`（如 `fx-flow · intensity`、`延时 300 ms`、`告警中`），超过 32 字符截断并以 title 提示全文。

### 27.3 画布组件（`studio/src/components/OrchFlowCanvas.vue`）

- 自定义 HTML 节点 `orch-node`（继承 `HtmlNode` / `HtmlNodeModel`，重写 `setHtml` 每次清空重建 DOM）；节点按类型着色：`kind-trigger` 绿、`kind-action` 蓝、`kind-if` 黄（菱形点）、`kind-seq` 紫；`enabled:false` 的编排节点加 `.disabled` 半透明；当前选中编排的全部节点加 `.current` 蓝色高亮框；
- 只读结构：禁止连线增删（`guards.beforeDelete` 返回 false、禁用 adjustEdge/锚点），结构编辑（增删动作、改条件/参数）仍在下方动作树与代码模式完成；
- 交互：
  - **点击节点或连线** → 选中该节点所属编排（与编排列表、右侧编辑区联动，`.orch-row.active` 同步）；
  - **拖动节点** → 松手后 `node:drop` → `setOrchFlowPosition(orchId, key, x, y)` 写入 `orchestrations[].layout[key]`（取整、非有限数拒绝、与旧值相同不写、记入 Undo「编排画布拖动 <orchId>」）；
  - 重渲染时（编排数据变化、撤销/重做）尝试还原视口 transform（`getTransform()` → `graphModel.transformModel` 四字段）；内容签名（`JSON.stringify(buildOrchFlowData(...))`）未变则跳过重绘，避免拖动后抖动。

### 27.4 工具栏与模板按钮（`OrchestrationPanel.vue` 顶部卡片 `orch-flow-card`）

| 控件 | `data-testid` | 行为 |
| --- | --- | --- |
| 模板按钮 ×3 | `orch-flow-tpl-overheat` / `-click-sequence` / `-alarm-branch` | 调 `addOrchestrationFromTemplate(key)` 新建并自动选中；标题（title）为模板说明 |
| 画布容器 | `orch-flow-canvas` | LogicFlow 实例挂载点（高 300px，深色点阵网格）；全屏时铺满视口 |
| 统计 | `orch-flow-stats` | `N 编排 · M 节点 · K 连线` |
| 适应 | `orch-flow-fit` | `lf.fitView(16,16)` 把全部节点缩放进可视范围 |
| 自动重排 | `orch-flow-auto` | `clearOrchestrationLayout()` 删除全部编排的 `layout`（一个 Undo 步「编排画布自动重排」）后立即按自动布局重绘并适配 |
| 缩小 / 放大 | `orch-flow-zoom-out` / `orch-flow-zoom-in` | `lf.zoom(当前缩放 × 0.85 / × 1.18)`，钳制 `[0.2, 2.2]` |
| 放大（全屏） / 还原 | `orch-flow-expand` | 切换 `.orch-flow-wrap.expanded` 固定浮层（`z-index:400`），双 rAF 后 `lf.resize` + `fitView` |
| 节点 | `orch-flow-node`（带 `data-orch-id` / `data-orch-key` / `data-kind` / `data-action-type`） | 节点 DOM（`.orch-flow-node-head` `.orch-flow-dot` `.orch-flow-title` + `.orch-flow-detail`） |
| 空态 | `orch-flow-empty` | 无编排时提示「暂无编排：点下方「+ 编排」或模板新建…」 |

内置模板（`studio/src/editor/defaults.js` → `ORCH_FLOW_TEMPLATES`）：

| key | 文案 | 新建内容 |
| --- | --- | --- |
| `overheat` | 遥测超温 → 高亮 + 告警 | 名称「遥测超温告警」；`telemetry` `temperature > 70` rising → `highlightNode`(`$selection` 红，3s) → `toast` warning `{label} 超温（{value}）` |
| `click-sequence` | 点击 → 延时序列 | 名称「点击延时序列」；`click` 任意节点 → `sequence`[`delay` 300ms → `highlightNode` 橙 → `toast` info `已选中 {label}`] |
| `alarm-branch` | 变量告警 → if/else 分支 | 名称「变量告警分支」；自动补建变量 `alarmOn`（boolean，`initial:false`，按 name 去重）；`variable` `alarmOn` rising → `if variables.alarmOn == true` then `toast 告警中` else `toast 已恢复` |

### 27.5 Store 动作（`studio/src/editor/store.js`）

- `addOrchestrationFromTemplate(key)`：取模板 → `defaultOrchestration(state.scene)` 后用 `tpl.build(state.scene)` 覆盖 `trigger` / `actions` / `condition` → `orch.name = tpl.name` → 模板 `variables[]` 按 name 去重补建 → push → `markUndoLabel('按模板新建编排 …')` → `validateNow()`；
- `setOrchFlowPosition(orchId, key, x, y)`：写 `orch.layout[key] = {x,y}` → `markUndoLabel('编排画布拖动 ' + orchId)` → `validateNow()`（返回是否写入）；
- `clearOrchestrationLayout()`：删除全部编排的 `layout` 对象 → `markUndoLabel('编排画布自动重排')` → `validateNow()`（返回清除数量，0 时不记撤销）；
- 三者均通过 `window.__DT_STUDIO__` 暴露给 E2E。

### 27.6 校验与兼容

- `viewer/public/schemas/scene.schema.json` 的 `$defs.orchestration.properties` 新增可选 `layout`（不改变 version；Studio 客户端 Ajv 与服务端 `studio/vite.config.js` 保存前 Ajv 同源读取该文件，**修改 schema 后需重启 Studio 开发服务器**才会在服务端生效）；
- `validate:scene` 对含 `layout` 的 `effects-demo.scene.json` 与保存后的场景均通过；服务端 `POST /api/scene/validate` 返回 `valid:true`；
- Runtime 的 `loadScene` / `orchestration.js` 不读取 `layout`，无行为变化。

### 27.7 无头验证（`tools/verify/verify-orch-flow.mjs`，27 项）与限制

- 覆盖：测试场景（if/else + 汇合、sequence、禁用编排，共 3 编排 / 12 节点 / 10 连线）画布渲染（节点/连线/统计/类型/置灰/分支标签 `then` `else` `sequence`/节点全部落在画布内/透明背景）、自动分层几何（if 列在 trigger 右、then 在 else 上方、汇合列在分支右、sequence 逐列展开）；点击节点选中编排（列表 active + 当前节点高亮 + 编辑区联动）；拖拽 `orch-if::0` → `layout['0']={x,y}` 写入 + 撤销标签 + 松手不回弹；Undo 移除 layout / Redo 恢复；自动重排清空 layout（一个撤销步）+ Undo 恢复；缩放＋/－；全屏放大（>1200×600）与还原（385×300）；适应按钮；3 个模板新建（节点 +3 / +5 / +4、变量 `alarmOn` 自动补建且重复新建不重复、校验 0 error 且编排/变量路径无 warning）；模板后再次拖拽 `orch-seq::0` → 保存 `scene.json` 回读 layout 保留（7 编排 / 28 节点 / 22 连线）、服务端 `/api/scene/validate` valid、重载后 layout 仍在且画布按持久化坐标渲染；全程零控制台错误。
- 截图：`logs/p3m2-orch-flow-canvas.png`、`logs/p3m2-orch-flow-dragged.png`、`logs/p3m2-orch-flow-expanded.png`、`logs/p3m2-orch-flow-all-templates.png`。
- 已加入 `tools/regression/run-regression.sh`（28→29 套）。

限制：

- 画布**不支持连线增删 / 结构拖拽编辑**（无节点面板）；增删动作、改条件/参数、改触发器类型仍在下方动作树与代码模式完成，画布负责总览、选中联动、坐标布局；
- 仅持久化节点坐标，不持久化视口缩放/平移与全屏状态（重开场景自动 `fitView`）；
- 拖动单个节点后，同编排其它仍走自动布局的节点不会自动避让，可能出现重叠（「自动重排」一键恢复）；
- 每个节点仅 1 行标题 + 1 行摘要（32 字符截断），不展示动作全部参数；
- 节点总数与连线数受 LogicFlow DOM 性能约束，适用于数十个编排以内的场景（百节点级别未做虚拟化）。

## 28. 特效视口拖拽定位（发射点标记 + 位移 gizmo，schema 不变）

> 选中一个特效即可在 3D 视口直接拖动它的发射点（像拖物体一样），松手写回 `effects[].offset`（可撤销）。
> 只改编辑器行为，不改 schema：`offset` 语义不变（挂节点时相对锚点，无节点时即世界坐标）。

### 28.1 面板与选中

| 入口 | 行为 |
| --- | --- |
| 特效卡片「定位/拖动」按钮（`data-testid="fx-locate"`） | 选中该特效（再点一次取消）；选中后卡片 `.selected` 高亮、按钮变 `✓ 拖动中`（`title="取消视口定位（Esc）"`） |
| `selectEffect(id)`（`window.__DT_STUDIO__` 暴露） | 清空 `selectedIds / selectedId / selectedComponentIds`，`state.tab = 'fx'`，工具切到 `move`，标记显示并挂位移 gizmo |
| 选 3D 节点 / 选 2D 组件 / 新建或删除其它对象 | 互斥：退出特效定位，标记隐藏、gizmo 卸载 |
| `Esc`（未在其他输入控件内） | 取消特效定位（标记隐藏、gizmo 卸载、卡片按钮复位、右侧仍停留在特效页签） |
| 面板删除按钮（`data-testid="fx-remove"`） | 若删的是正在定位的特效，选中 / 标记 / gizmo 一并清理 |

- `state.selectedFxId` 与 `body.dataset.selectedFxId` 同步；工具栏显示「已选特效 fx-flow（flow · 挂载 pump01）」，状态栏 `data-testid="status-selection"` 计入「已选: 1」。
- 选中互斥清理点：`selectNode / selectComponent / selectComponents / clearMaterial / rebuildScene / historyGoto` 等选择入口都会先 `clearEffectSelection()`；
  Undo / Redo、重建场景、清空材质引用后若原特效仍存在会按 id 重新选回并重建标记 / gizmo。

### 28.2 视口标记与 gizmo

- 标记球 `ed.fxMarker`（名 `__dt_fx_marker`，`metadata.dtFxMarker = true`，`renderingGroupId = 1` 叠加渲染，始终可拾取）：随 `_refreshFxMarker()` 定位到发射点世界坐标，未选中时 `setEnabled(false)`；不进入 `ed.roots` / 不写入 scene.json。
- 位置公式与 Runtime `EffectsEngine.emitterPoint` 一致（`EditorScene._fxWorldPos`）：
  - 挂节点：`anchor.getAbsolutePosition() + offset`（锚点 `computeWorldMatrix(true)`）；
  - 无节点：`offset` 本身。
- `_syncFxMarkerFrame()` 在渲染循环每帧调用：未拖动且有锚点时标记跟随锚点世界位置（锚点被动画 / 遥测 / 时间线移动时不错位）；拖动中调用 `_applyFxDragPreview()`。
- 选中特效时 `_applyGizmoMode()` 只启用位移 gizmo 并将其 `attachToNode(fxMarker)`：`positionGizmoEnabled=true`、`rotationGizmoEnabled=false`、`scaleGizmoEnabled=false`；store 的 `setGizmoMode` 在选中特效时把非 `none/move` 钳制为 `move`；切到 `select` 工具时 `gizmoMode='none'` 仅隐藏 gizmo（标记与选中保留），切回 `move` 恢复。

### 28.3 拖动预览与写回

- `_onGizmoDragStart`（fx 分支）：记录 `this._fxDrag = { id, anchorRoot, start, offset }`，不写任何 JSON。
- 拖动中（每帧 `_applyFxDragPreview`）：由标记球当前位置反算（有锚点减去锚点世界坐标，四舍五入 4 位小数）得到 `offset`，同步 `rec.offset`（`EffectsEngine.records`）与发射点——自定义 NPE 记录写 `rec.ps.emitterNode`，内置模板写 `rec.ps.emitter`，画面粒子实时跟随；场景 JSON 保持原 `offset` 不变（`dirty` 不变）。
- `_onGizmoDragEnd`（fx 分支）：`callbacks.onEffectMove(id, offset)` → store `syncEffectOffset(id, offset)`：
  1. `markUndoLabel('移动特效 <id>')`；`fx.offset = [x,y,z]`（4 位小数、去 `-0`）；
  2. `applyAuxToEditor()`（重建粒子并把新 offset 落到引擎记录）→ `validateNow()`；
  3. 与当前值相差 < 0.00005 视为未移动，不写文档、不记撤销。
- 一次拖动 = 一个撤销步；Undo / Redo 后标记与 gizmo 仍挂在选中特效上并随 offset 移动。
- 面板改 `offset`、改挂载节点下拉、代码模式改 JSON 时，`applyAux → _refreshFxMarker()` 自动把标记移到新位置。

### 28.4 指针与键盘守卫

- `POINTERPICK`（`PointerEventTypes.POINTERPICK = 0x10`）监听里：`pickedMesh.metadata.dtFxMarker` 为真时直接 return（点标记球不算点空白、不触发 `onPick`，特效选中保持）；点中其它网格照常 `onPick(root.metadata.nodeId)` → `selectNode` 退出特效定位。
- `pickPoint` / `focusSelection`：拾取射线排除标记球；选中特效时「定位到画布」（`F`）飞到标记位置。
- `SceneOverlayEditor.vue` / `Canvas2DEditor.vue` 的 window `keydown` 仅在 `state.selectedComponentIds.length > 0` 时才响应 `Esc` 清空 2D 选中，避免抢走视口特效定位的 `Esc` 并把右侧页签切到「画布」。

### 28.5 无头验证（`tools/verify/verify-fx-gizmo.mjs`，46 项）

- 覆盖：基线（5 特效 / 标记隐藏 / 无 gizmo）；面板 5 张卡片均有「定位/拖动」按钮；点击 `fx-locate` 选中（store / editor / dataset 三处一致）、卡片高亮与按钮文案、标记位于 `pump01 + [0,2.6,0]`、仅位移 gizmo 挂 `__dt_fx_marker`、工具栏/状态栏提示；选 3D 节点退出特效定位、再选特效清空节点选择；钳制旋转工具为 `move`、切「选择」工具隐藏 gizmo 再恢复；挂节点拖拽 `+[1.5,0.75,0]`（预览 offset `[1.5,3.35,0]` 且世界发射点 `[1.5,3.85,0.0094]`、JSON 未写脏；松手写回 + 标签「移动特效 fx-flow」+ 校验通过；Undo / Redo / Undo）；面板改 offset 与挂载节点（`tank01`）后标记跟随并还原；新建无节点特效 `fire` 默认 `[0,1,0]` → 拖动预览/写回世界坐标 `[-2.25,1,1.5]` → Undo；`POINTERPICK` 点标记球保持选中、点 `motor01` 退出特效定位并改挂节点 gizmo；`Esc` 取消（右侧仍为特效页签）；删除按钮删掉正在定位的 `fire`（选中/标记/gizmo 清理、校验通过）→ 撤销恢复；保存副本到服务端（`/api/scene` 200）→ 回读 `offset [1.25,2.1,0]` 与 `/api/scene/validate` valid → 重载场景后标记/发射点一致；全程零页面异常。
- 截图：`logs/fx-gizmo-studio.png`、`logs/fx-gizmo-dragged.png`、`logs/fx-gizmo-world.png`、`logs/fx-gizmo-reloaded.png`；摘要 `logs/verify-fx-gizmo-summary.txt`。
- 已加入 `tools/regression/run-regression.sh`（29→30 套）；测试场景副本写入 `viewer/public/scenes` 后于 `finally` 清理。

限制：

- 只做**平移定位**（`offset` 三轴）；不能拖旋转 / 缩放粒子系统；
- 标记球是固定外观球体（不随粒子尺寸变化），仅用于指示发射点；
- 一次只定位一个特效（不做特效多选）；
- 拖动固定沿世界坐标轴（`updateGizmoRotationToMatchAttachedMesh = false`，不随 World/Local 切换）；网格吸附沿用全局吸附开关（开时位置步进 0.5 m）；
- 无「自动创建锚点 group」：挂节点特效改的是相对 offset，想让特效独立于节点运动可先把「挂载节点」设为「世界坐标」再拖。

## 29. Unity 风格停靠布局（可拖拽分隔条 / 页签浮动 / 停靠左栏与底栏 / 重排 / 持久化，schema 不变）

> 仅改 Studio 编辑器布局与交互，**不改 scene.json schema**：场景文件与 Runtime 均不受影响。
> 布局状态保存在浏览器 `localStorage`（key `odts-studio-dock-v2`），每个浏览器/每台机器独立记忆。

### 29.1 布局状态（`studio/src/editor/dockStore.js`）

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `leftW` | 278 | 左栏宽度（px），范围 190–560 |
| `rightW` | 432 | 右栏宽度（px），范围 300–760 |
| `consoleH` | 240 | 底部 Console 高度（px），范围 96–640 |
| `right / left / bottom` | 18 个面板全在 `right` | 各停靠区的页签顺序（`node, component, canvas2d, env, materials, fx, animation, aux3d, bindings, events, orchestration, twins, validation, json, governance, analysis, simulation, release`） |
| `rightActive` | `node` | 右栏当前激活页签 |
| `bottomActive` | `console` | 底栏当前激活页（`'console'` 或停靠在底栏的面板 id） |
| `floating` | `[]` | 浮动窗 `{ panel, x, y, w, h, z }`（x/y 视口坐标，最小 280×180） |
| `zTop` | 100 | 浮动窗置顶游标（运行时，不持久化） |

- 保存：`watch(dockState, {deep:true})` 150ms 防抖 → `localStorage['odts-studio-dock-v2'] = { v:2, leftW, rightW, consoleH, right, left, bottom, rightActive, bottomActive, floating(去 z) }`。
- 载入净化：数值非有限或越界 → 钳制/回默认；面板 id 未知或重复 → 丢弃；缺失面板按默认顺序补回右侧末尾；`rightActive` / `bottomActive` 非法 → 回默认；浮动窗 `x/y/w/h` 钳制在视口内，`z` 重新编号为 101+。
- 默认布局与旧版完全兼容：18 个页签全在右栏、无左栏停靠页签、无底栏页签条、无浮动窗，Console 240 为覆盖层不压缩画布；`body.dataset.dockCustom` 默认 `'0'`。

### 29.2 交互

| 操作 | 行为 |
| --- | --- |
| 拖动左分隔条（`[data-testid="split-left"]`） | 调整左栏宽 `clamp(start+dx, 190, min(560, 主区宽 − 右栏宽 − 10 − 320))`，实时写 `--left-w` 并 rAF 节流调 `engine.resize()` + 2D overlay 重排；双击复位 278 |
| 拖动右分隔条（`split-right`） | 调整右栏宽 `clamp(start−dx, 300, min(760, 主区宽 − 左栏宽 − 10 − 320))`；双击复位 432 |
| 拖动底栏上沿（`split-console`，`.dock-resizer-h`） | 调整 Console 高度 `clamp(start−dy, 96, max(140, 中栏高 × 0.72))`；双击复位 240 |
| 按住页签拖动 ≥5px | 进入拖拽：显示 ghost 标签 + 落点竖线（页签条内按按钮中点算插入位置） |
| 松手落在页签条 / 停靠区空白处 | 停靠到该区（`hitTestDock` 判定）；同容器内可重排；落在右侧使 `rightActive`=该面板、底栏使 `bottomActive`=该面板 |
| 松手落在其它区域 | 以松手位置为基准弹出浮动窗（左上角偏移 −70/−16，宽 `clamp(视口宽×0.3, 280, 460)`、高 `clamp(视口高×0.52, 180, 520)`）；若已是浮动窗则仅置顶 |
| 拖动浮动窗标题栏（`float-head`） | 移动（x 允许 `−w+120 .. vw−120`、y `0 .. vh−36`，防止标题栏拖出无法找回）；经过停靠区时该区高亮（`body[data-dock-drop]`），松手即停靠 |
| 拖动浮动窗右下角（`float-resize`） | 缩放（宽高钳制在视口 −16 内，最小 280×180） |
| 双击浮动窗标题栏 / 点 ⇥（`float-redock`） | 停靠回右侧末尾并激活 |
| 点击浮动窗 | 置顶并聚焦 |
| 左栏内置页签（场景树 / 图层 / 模型 等，`data-dock-builtin="1"`） | 切回左栏内置视图，并把右侧激活页签回写 `state.tab`；停靠页签追加在内置按钮之后 |
| 底部内置「Console」页签（`bottom-tab-console`） | 切回 Console（并展开 `consoleState.open=true`）；停靠在底栏的面板与 Console 互切 |
| 工具条「重置布局」（`dock-reset`） | 调用 `resetDockLayout()`：尺寸、页签顺序、浮动窗全部恢复默认（自定义时按钮高亮） |

- 激活态双向同步：`state.tab` 变化 → `syncDockActiveFor(id)`（在 right 则更新 `rightActive`，在 bottom 则更新 `bottomActive`，在 floating 则置顶）；停靠页签点击 / `activatePanel(id)` → 回写 `state.tab`；`release` 面板受 `can('canPublish')` 限制，无权限时不渲染面板（右栏显示空态提示）。
- 拖动结束 200ms 内的 `click` 被抑制，避免拖动页签后误切页签。

### 29.3 无头钩子

- `window.__DT_STUDIO__.dock = { state, reset, dockPanelTo, floatPanel, activatePanel, isCustom }`；
- `document.body.dataset`：`dockFloating`（浮动窗数量）、`dockRight` / `dockLeft` / `dockBottom`（各停靠区页签，逗号分隔）、`dockBottomActive`、`dockSizes`（`leftW,rightW,consoleH`）、`dockCustom`（`'1'` / `'0'`）。

### 29.4 无头验证（`tools/verify/verify-dock.mjs`，42 项）

- 真实 CDP 指针事件（`Input.dispatchMouseEvent`）覆盖：默认布局与真实点击页签；左/右分隔条拖动、上下限与双击复位（含引擎 `renderWidth` 联动）；Console 高度拖动/下限/复位；拖出「特效」为浮动窗（尺寸/位置/右栏移除/`state.tab`/dataset）；浮动窗标题栏移动与右下角缩放；⇥ 停靠回右侧；拖到底栏停靠并在 Console 与特效页签间互切；右栏页签重排；拖到左栏停靠与内置「场景树」/停靠页签互切；localStorage 内容断言；`Page.reload` 后布局完整保留；工具条「重置布局」恢复默认并同步 localStorage；全程零页面异常。
- 截图：`logs/dock-default.png`、`logs/dock-float.png`、`logs/dock-bottom.png`、`logs/dock-reorder.png`、`logs/dock-left.png`、`logs/dock-reloaded.png`、`logs/dock-reset.png`；摘要 `logs/verify-dock-summary.txt`。
- 已加入 `tools/regression/run-regression.sh`（30→31 套）。

限制：

- 仅支持左 / 右 / 底三个停靠区，不做停靠网格嵌套再拆分、不做跨浏览器窗口撕出、不支持多选页签同时拖动；
- 布局只存本机浏览器 `localStorage`（不随 scene.json 保存/分享，换浏览器或清缓存后回默认）；
- 左栏 3D 视图默认不渲染页签条（保持旧 DOM），需先把页签拖入左栏后才出现页签条；
- 底栏为覆盖层（与旧版 Console 一致，不压缩画布），可拖动 Console 高度让出下方画布；
- 3D 场景中右栏宽度与左栏宽度互相约束（保证中间画布 ≥ 320px），极窄窗口下拖动会被钳制。

### 渲染扩展字段（environment，均可选，向后兼容）

| 字段 | 控件 data-testid | 说明 |
| --- | --- | --- |
| `environment.renderQuality` | `render-quality`（select）+ `render-quality-persist`（复选框） | auto / low / medium / high，默认 high；复选框决定保存时是否写回 scene.json（默认不写） |
| `environment.ibl.source` / `environment.ibl.url` | `ibl-source` / `ibl-url` | procedural（内置程序化全景）或 file（.hdr → HDRCubeTexture，图片 → 等距全景）；file 时禁用 preset/rotationY |
| `environment.shadows.cascades` | `shadows-cascades` | 0/1 单张 shadow map；2/3/4 级联阴影（CascadedShadowGenerator，blurred/closeExponential 退化为 none） |
| `environment.shadows.cascadeLambda` | `shadows-cascade-lambda` | 级联划分系数 0–1，默认 0.5，仅 cascades ≥ 2 生效 |
| `environment.shadows.pointEnabled` | `shadows-point` | 为点光源启用全向 cube shadow map（dataset.pointShadows） |

## 30. 仿真模型扩展（secondOrder / fopdt / pid，配置字段扩展，无 schema 变更）

> 沿用 `data/simulation/models/*.json` 与 `POST /api/simulation/run`，新增 `model` 取值与参数键；未知模型仍回退一阶（向后兼容）。

### 30.1 模型与公式

| model | 公式（离散半隐式欧拉，固定子步） | 专有参数 | 默认值 |
| --- | --- | --- | --- |
| `thermal` / `speed` / `pressure` | `τ·y' + (y − target) = 0`（一阶惯性，既有） | `tau` | 见 `MODEL_DEFAULTS` |
| `secondOrder` | `τ²y'' + 2ζτy' + (y − target) = 0`，8 子步；触界清零同向速度 | `zeta`（阻尼比） | `tau 30, zeta 0.4, gain 1, bias 0, min 0, max 100` |
| `fopdt` | `delayMs` 内保持初值 `y0`，滞后结束后一阶响应；边界步分数混合 | `delayMs`（毫秒） | `tau 30, delayMs 10000, gain 1, bias 0, min 0, max 100` |
| `pid` | 设定值 `sp = bias + gain·drive`；误差按 gain 归一并取百分比；`u = kp·e + ki·∫e + kd·de/dt` 夹到 [0,100]，积分限幅 ±500 且抗饱和回退；执行器为 τ 一阶惯性 | `kp` / `ki` / `kd` | `tau 10, kp 1.5, ki 0.1, kd 0.2, gain 1, bias 0, min 0, max 100` |

通用参数：`tau / gain / bias / min / max / unit / initial / steps / durationMs / drive`（见第 12 节仿真字段）。
场景覆盖（`scenarios[].overrides`）可改 `gain / bias / tau / zeta / delayMs / kp / ki / kd` 等，全部经 `PARAM_BOUNDS` 校验：

| 参数 | 范围 | 说明 |
| --- | --- | --- |
| `zeta` | [0.05, 5] | 阻尼比：<1 欠阻尼（超调衰减振荡），≥1 过阻尼 / 临界（无超调） |
| `delayMs` | [0, 600000] | 纯滞后毫秒；0 时与一阶惯性等价 |
| `kp` / `ki` / `kd` | [0, 50] / [0, 10] / [0, 10] | PID 比例 / 积分 / 微分增益（仅比例时存在稳态静差，有积分项时跟踪设定值） |

### 30.2 限制（诚实说明）

- 仍是**演示与试算级**轻量模型：线性定常、无目标间耦合、无随机噪声 / 非线性 / 回差 / 死区；
- `pid` 设定值来自 `bias + gain·drive`（由场景驱动值产生阶跃 / 斜坡），不读取实时遥测做闭环；
- 不替代专业仿真（CFD / 机电动力学 / 多体仿真），产物只写 `data/simulation/`。

## 31. 孪生体运动学求解（twin-type.kinematics，schema 向后兼容扩展）

> 文件：`data/twins/types/<type>.json` → `kinematics`（可选；`enabled:false` 或缺省 = 不求解）。
> 校验：`viewer/src/runtime/twins.js` 的 `validateTwinType`（Studio 类型面板与 `POST /api/twin/type` 共用）。

### 31.1 字段

| 字段 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `enabled` | boolean | true | 是否启用运动学求解 |
| `syncNode` | boolean | true | 是否把位姿写回实例 `sceneNode` 对应场景节点（位置 + 绕 Y 偏航） |
| `initial.position` | [x,y,z] | 取场景节点当前位置（`adoptNodePositions`），否则 [0,0,0] | 初始位置（米） |
| `initial.velocity` | [vx,vy,vz] | [0,0,0] | 初始速度（m/s） |
| `initial.yaw` | number | 0 | 初始偏航角（度） |
| `initial.yawRate` | number | 0 | 初始偏航角速度（度/秒）；仅当 `yawRate.attr` 未配置或取不到值时使用 |
| `accel.attr` | string | — | 驱动加速度的属性 key（须为该类型已声明的业务属性） |
| `accel.axis` | [x,y,z] | [0,0,0] | 加速度方向（非零向量，通常为单位向量） |
| `accel.scale` | number | 0 | 加速度比例（m/s² / 属性单位） |
| `accel.offset` | number | 0 | 驱动偏置：`mag = (drive + offset) · scale` |
| `yawRate.attr` | string | — | 驱动偏航角速度的属性 key（已声明属性） |
| `yawRate.scale` | number | 1 | 偏航角速度比例（度/秒 / 属性单位） |
| `damping` | number ≥ 0 | 0.2 | 线性阻尼（1/s），加速度含 `−damping·v` 项 |
| `maxSpeed` | number ≥ 0 | 50 | 速度上限（m/s），超限按比例缩放速度向量 |
| `bounds.min` / `bounds.max` | [x,y,z] | — | 位置边界（米），须 `max[i] > min[i]`；触界时位置夹紧并清零该轴同向速度 |

### 31.2 积分与派生值

- 半隐式欧拉，`dt` 取 ingest 的 `meta.dtSec` 或距上次步进的秒数（夹在 [0, 2] 秒）；首帧 `dt = 0`；
- 每步派生 11 个键（`TWIN_KINEMATICS_KEYS`）：`posX/posY/posZ、velX/velY/velZ、speed、yaw、accelX/accelY/accelZ`（6 位小数），写入设备实体增强值、`twin:` / `twin://` 伪实体与 `rec.values`，可被绑定与表达式引用；
- `yaw` 每步 wrap 到 [-180, 180]；Runtime 写回节点时为弧度（`rotation.y = yaw·π/180`）；
- **门控**：仅对场景引用的实例（`activeIds`）求解，且仅已求解（`kin.stepped`）的实例同步节点，避免影响未启用运动学的既有场景（如 `factory`）。

### 31.3 Studio 与示例

- 类型面板「运动学 kinematics」卡片：文本域 `twin-type-kinematics`（JSON，留空 = 清除）、按钮 `twin-type-kinematics-apply`、错误提示 `twin-type-kinematics-error`（JSON 解析失败或 `/kinematics` 路径校验失败时阻断应用）；
- 示例：`data/twins/types/centrifugal-pump.json` 启用（`loadPercent` 驱动 `+X` 加速 `scale 0.02, offset −1.5`、`yawRate 0.02·loadPercent`、`damping 0.5`、`maxSpeed 2`、`bounds ±1.2 / y∈[-1,2]`）；`twin-demo` 的 `pump01` 约 1 秒内加速至 1.2 m 边界，`speed` 归零、`accelX > 0`、`yaw` 缓增。

### 31.4 限制（诚实说明）

- 运动学为**单刚体平移 + 绕 Y 偏航**的简化积分：无旋转（俯仰/滚转）、无碰撞 / 接触检测、无多体约束 / 关节、无重力 / 力矩模型；
- 不做逆向运动学与轨迹规划；驱动属性为 0 且 `offset` 为 0 时仅靠阻尼减速；
- builder/Studio 侧只提供 JSON 编辑与校验，不提供可视化拖拽式运动学表单。
