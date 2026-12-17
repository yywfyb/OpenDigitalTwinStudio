# Digital Twin MCP Server v1

把数字孪生平台的**场景、孪生体、设备遥测、AI 与运行状态**通过 MCP（Model Context Protocol）暴露给外部 Agent（Claude Desktop / Qoder / Cursor 等）。

- 传输：**stdio**（不监听端口，不暴露 HTTP）
- 实现：Node.js ESM + 官方 `@modelcontextprotocol/sdk`
- 代码目录：`mcp/`
- 上游：Studio `127.0.0.1:5190`（场景 / 孪生体 / AI / TB 代理），viewer `127.0.0.1:5180`（运行时），ThingsBoard `localhost:8080`
- 当前工具：**19 个**；资源：**3 类**

```
MCP Client (Claude/Qoder/Cursor)
        │  stdio (JSON-RPC)
        ▼
mcp/server.mjs  ──HTTP──▶  Studio 5190  ──REST──▶  ThingsBoard 8080
        │                      │
        │                      └──场景文件 / 孪生体 / AI 配置
        └──审计日志 data/mcp/audit.log
```

---

## 1. 快速开始

前置：Studio、viewer、ThingsBoard 已按平台常规方式启动（`services.ps1 status` 全绿），`mcp` 依赖已安装。

```bash
cd D:\digital-twin-mvp

# 安装 MCP 本地依赖（已安装过可跳过；无需管理员权限）
npm run mcp:install

# 前台启动 MCP Server（stdio，一般由 MCP 客户端拉起，不手工常驻）
npm run mcp
```

`npm run mcp` 适合排查启动错误；正常使用时由 Claude/Qoder/Cursor 按下方配置自动拉起进程，不需要单独开机自启。

### 1.1 配置写 token

默认 `mcp/config.json` 的 `token` 为空，此时**写工具全部拒绝**，读取/查询/AI 生成可用。启用写入：

```bash
# 生成一个随机 token（Git Bash / PowerShell 均可执行 node）
node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"
```

把同一个 token 写入两处：

1. `mcp/config.json` 的 `"token"`，或 MCP 客户端环境变量 `DT_MCP_TOKEN`（优先级更高）；
2. 调用写工具时的 `token` 参数（`scene.create` / `scene.update` / `scene.publish` / `twin.bindInstance`）。

> 写工具不会从对话里“自动读取” token。Agent 需要用户显式提供，或由上层客户端在调用参数中注入。token 不进入审计日志。

### 1.2 配置项

`mcp/config.json`（完整示例见 `mcp/config.example.json`）：

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `studioBaseUrl` | `http://127.0.0.1:5190` | Studio 服务根地址，只允许 origin |
| `tbBaseUrl` | `http://localhost:8080` | ThingsBoard 根地址，用于可达性探测 |
| `viewerBaseUrl` | `http://127.0.0.1:5180` | viewer 根地址，用于可达性探测 |
| `token` | `""` | 写 token；空 = 只读模式；非空至少 8 位 |
| `apiToken` | `""` | 访问 Studio 的 Bearer 令牌；空则自动读取 `data/auth/mcp-service.key`（default 租户 editor） |
| `requestTimeoutMs` | `15000` | 普通 HTTP 超时 |
| `aiTimeoutMs` | `130000` | AI 生成超时（本地大模型可能较慢） |
| `auditLog` | `data/mcp/audit.log` | 审计日志路径，必须在 `allowedRoots` 内 |
| `allowedRoots` | `["D:/digital-twin-mvp"]` | 允许的项目根目录；只接受项目目录内的子路径 |

环境变量覆盖（值优先于 JSON；修改配置/环境变量后需重启 MCP 进程，Studio AI 配置除外）：

| 环境变量 | 对应字段 |
| --- | --- |
| `DT_MCP_CONFIG` | 配置文件路径（必须在项目目录内） |
| `DT_MCP_STUDIO_BASE_URL` | `studioBaseUrl` |
| `DT_MCP_TB_BASE_URL` | `tbBaseUrl` |
| `DT_MCP_VIEWER_BASE_URL` | `viewerBaseUrl` |
| `DT_MCP_TOKEN` | `token` |
| `DT_MCP_API_TOKEN` | `apiToken`（优先级高于 config 与服务密钥） |
| `DT_MCP_REQUEST_TIMEOUT_MS` | `requestTimeoutMs` |
| `DT_MCP_AI_TIMEOUT_MS` | `aiTimeoutMs` |
| `DT_MCP_AUDIT_LOG` | `auditLog`（相对项目根或绝对路径） |
| `DT_MCP_ALLOWED_ROOTS` | `allowedRoots`（`;` 或 `,` 分隔） |

> `tbBaseUrl` / `viewerBaseUrl` 只用于 `runtime.status` 可达性探测；设备与遥测实际走 Studio 的 ThingsBoard 连接
> （Studio 默认 `TB_URL=http://localhost:8080`）。若改了 TB 地址，请同时确认 Studio 的连接配置。

启动成功时 stderr 会打印（`identity=` 为 Studio 解析出的 Bearer 身份；Studio 未启动时会显示解析失败原因，MCP 仍可启动）：

```text
[mcp] digital-twin-mcp v1.0.0 已启动（stdio）
[mcp] identity=mcp-service@service role=editor tenant=default kind=service token来源=service-key
[mcp] studio=http://127.0.0.1:5190 viewer=http://127.0.0.1:5180 tb=http://localhost:8080
[mcp] token=已配置（写工具启用） audit=D:\digital-twin-mvp\data\mcp\audit.log
[mcp] tools=19 resources=3 config=D:\digital-twin-mvp\mcp\config.json
```

### 1.3 Studio 鉴权与身份（P5 起）

Studio 5190 已启用账号鉴权（RBAC + 多租户），MCP 的 HTTP 调用全部携带 Bearer 身份：

- **默认零配置**：自动读取 Studio 首启生成的 `data/auth/mcp-service.key`（`mcp_` 前缀，default 租户 editor），
  无需在 `mcp/config.json` 里写任何密钥。
- **指定租户/角色**：在 Studio「管理 → API 令牌」创建令牌（`at_` 前缀，角色 viewer/editor，绑定租户），
  写入 `mcp/config.json` 的 `apiToken` 或环境变量 `DT_MCP_API_TOKEN`。
- **权限校验在 Studio 服务端**：读操作需 viewer+，写操作需 editor+，AI 配置需 admin；不足时返回
  `401 AUTH_REQUIRED`（令牌缺失/失效）或 `403 FORBIDDEN`（角色不足），MCP 会把提示透传给 Agent。
- **审计身份**：审计条目带 `tenantId/actor/role`；非 default 租户的审计写入 `data/mcp/tenants/<id>/audit.log`。
- 旧的写 token（第 1.1 节）与 Bearer 身份**相互独立、叠加生效**：token 决定“写工具是否启用”，Bearer 决定“Studio 是否放行”。

---

## 2. MCP 客户端配置

三种客户端都使用同一份 stdio 启动配置。Windows 路径在 JSON 中写成 `D:\\digital-twin-mvp\\mcp\\server.mjs`（正斜杠也可以）。

> 环境变量 `DT_MCP_TOKEN` 只让 **Server 端**启用写工具；真正调用 `scene.create/update/publish` 或 `twin.bindInstance` 时，仍需在工具参数里提供同一个 token。只读使用可删除该 env。

### 2.1 Claude Desktop

配置文件：`%APPDATA%\Claude\claude_desktop_config.json`

```json
{
  "mcpServers": {
    "digital-twin": {
      "command": "node",
      "args": ["D:\\digital-twin-mvp\\mcp\\server.mjs"],
      "env": {
        "DT_MCP_TOKEN": "替换为与 mcp/config.json 一致的 token"
      }
    }
  }
}
```

改完完全退出 Claude Desktop 再启动。若 GUI 启动时找不到 `node`，把 `command` 改成绝对路径，例如 `C:\\Program Files\\nodejs\\node.exe`。

### 2.2 Qoder

在 **设置 → MCP Servers → 新建/编辑 JSON** 中粘贴：

```json
{
  "mcpServers": {
    "digital-twin": {
      "command": "node",
      "args": ["D:\\digital-twin-mvp\\mcp\\server.mjs"],
      "env": {
        "DT_MCP_TOKEN": "替换为与 mcp/config.json 一致的 token"
      }
    }
  }
}
```

保存后确认 `digital-twin` 显示 19 个工具；新开对话即可使用。

### 2.3 Cursor

项目级：`D:\digital-twin-mvp\.cursor\mcp.json`；或全局 `%USERPROFILE%\.cursor\mcp.json`。内容与上面相同。保存后在 Cursor 的 MCP 面板点刷新。

> 不建议把真实 token 提交到 Git。项目级配置可只保留只读版本，写操作时再临时通过环境变量/工具参数提供。

---

## 3. 工具清单（v1，19 个）

### 场景

| 工具 | 读写 | 关键参数 | 说明 |
| --- | --- | --- | --- |
| `scene.list` | 读 | — | 列出 `viewer/public/scenes/*.json` |
| `scene.get` | 读 | `file` 或 `id` | 按文件名或场景 id 读取完整 JSON |
| `scene.validate` | 读 | `scene` 或 `file` | schema + 脚本 + 语义校验，返回 `valid/errors/warnings/stats` |
| `scene.create` | 写 | `file`、`scene`、`token` | 校验后写入 public + dist；文件已存在则拒绝 |
| `scene.update` | 写 | `file`、`scene`、`dryRun?`、`token` | `dryRun=true` 只校验不写盘 |
| `scene.publish` | 写 | `file`、`token` | 校验并把 public 场景发布到 `viewer/dist/scenes` |

### 孪生体

| 工具 | 读写 | 关键参数 | 说明 |
| --- | --- | --- | --- |
| `twin.listTypes` | 读 | — | 列出类型定义 |
| `twin.get` | 读 | `kind`（type/instance）、`id` | 读取单个类型/实例 |
| `twin.listInstances` | 读 | — | 列出实例（含 deviceName / sceneNode） |
| `twin.bindInstance` | 写 | `instanceId`、`deviceName?`、`sceneNode?`、`token` | 绑定 TB 设备/场景节点，重建 twins bundle |

### 数据

| 工具 | 读写 | 关键参数 | 说明 |
| --- | --- | --- | --- |
| `device.list` | 读 | — | TB 设备列表（Studio 服务端登录代理） |
| `telemetry.query` | 读 | `device` 或 `deviceId`、`keys[]`、`startTs?`、`endTs?`、`limit?` | 时序遥测；默认最近 1 小时、200 点 |
| `analysis.query` | 读 | `kind`（`alarms` \| `trends` \| `events` \| `notifications`）+ 可选 `status?`、`level?`、`device?`、`ruleId?`、`key?`、`watchId?`、`type?`、`limit?` | M4 分析结果只读查询：告警（含活跃/已恢复/持续中 pending）、趋势统计（均值/最值/斜率/变化率/z-score/突变/线性外推）、告警事件与通知。数据属于 default 租户，非默认租户身份只返回空集 + `restricted:true`；不提供规则/钩子写入或触发执行的工具（写操作走 Studio 面板/API） |

### AI（不落盘）

| 工具 | 关键参数 | 说明 |
| --- | --- | --- |
| `ai.generateScene` | `instruction`、`sceneFile?` / `scene?` | 生成场景 patch + 候选 scene + validation；默认以 `factory.scene.json` 为上下文 |
| `ai.generateBoard` | `instruction`、`sceneFile?` / `scene?` | 生成 2D 大屏 `ui`（canvas + components） |
| `ai.generateScript` | `instruction`、`sceneFile?` / `scene?`、`context?`、`currentCode?`、`selection?` | 生成/改写事件脚本源码 + 语法校验 |
| `ai.diagnose` | `diagnostics` | 错误/控制台/场景上下文 → 原因与修复建议 |

AI 工具走 Studio 现有 `/api/ai/*`，密钥只存在 Studio 服务端。**AI 生成的候选场景/组件/脚本不会自动保存**，需 Agent 再调用 `scene.update`（建议先 `dryRun`）。

### 运行状态 / 模型

| 工具 | 说明 |
| --- | --- |
| `runtime.status` | 检查 Studio `/api/scenes`、viewer 5180、TB 8080 可达性与延迟 |
| `model.list` | 列出 `viewer/public/models` 下的 glb 模型 |

---

## 4. 资源

| URI | 内容 |
| --- | --- |
| `scene://list` | 所有场景的 `file / id / title / version`（列表读取时实时扫描） |
| `scene://<id>` 或 `scene://<file>` | 完整 scene JSON；例如 `scene://factory-mvp`、`scene://factory.scene.json` |
| `schema://scene` | `viewer/public/schemas/scene.schema.json`（当前 v1.6，兼容 v1.0–v1.5） |

Agent 推荐阅读顺序：`scene://list` → `schema://scene` → `scene://<id>`。

---

## 5. 安全边界

- **只跑 stdio**：MCP Server 不监听任何端口；没有 HTTP/SSE 入口。
- **写 token**：4 个写工具必须提供与 `mcp/config.json` / `DT_MCP_TOKEN` 一致的 token（常量时间比较）。缺少/错误/审计不可写一律拒绝。
- **审计先行**：每次写调用先写 `start`（时间、工具、参数摘要），失败也会写 `finish`；审计不可写时直接拒绝执行。
  - 默认 `data/mcp/audit.log`，JSON Lines，追加写入；
  - 只记录场景摘要（id/title/version/节点数/组件数/事件数），不记录脚本源码、完整 UI、token、AI 指令全文。
- **路径白名单**：配置、审计、schema 读取都被限制在 `allowedRoots`（默认项目根）内；场景文件名只允许 `[A-Za-z0-9._-]` 且以 `.json` 结尾，拒绝 `..`/路径分隔符。
- **URL 白名单**：MCP 只访问配置的 Studio/TB/viewer origin；没有“任意 URL 代理”“任意文件读取”“命令执行”工具。
- **不直接改文件**：MCP 通过 Studio API 保存场景/孪生体；唯一本地写入是审计日志。
- **TB 凭据不下发**：设备/遥测查询复用 Studio 服务端的 TB 登录与内存 token；MCP 不接收 TB 账号密码。
- **Studio 鉴权（P5 起）**：所有 MCP → Studio 请求携带 Bearer 身份（默认 `data/auth/mcp-service.key`，可换租户 API 令牌），
  Studio 服务端按角色/租户强制校验（401/403）；写审计条目含 `tenantId/actor/role`，非 default 租户单独落盘。

需要注意：Studio 5190 已启用本地账号鉴权并带 RBAC/多租户，但仍是**本机开发服务**（仅 127.0.0.1）；不要把 5190 暴露到局域网/公网。
MCP 的写 token 保护的是 MCP 写工具本身，Studio 侧的准入由 Bearer 身份与角色校验负责，两者独立叠加。

---

## 6. 示例对话

以下示例假设客户端已配置 `DT_MCP_TOKEN`，用户把同一个 token 交给 Agent 用于写操作（示例写作 `<MCP_TOKEN>`）。

### 6.1 AI 加设备 → dryRun → 写入 → 发布

```text
用户：在工厂场景里加一台冷却塔，用回水管连到储罐，确认没问题后保存并发布。

Agent：
1) scene.get { "file": "factory.scene.json" }
2) ai.generateScene {
     "instruction": "增加一台冷却塔，并用回水管连接到储罐",
     "sceneFile": "factory.scene.json"
   }
   → 返回 patch（冷却塔 + 管道）与候选 scene
3) scene.update {
     "file": "factory.scene.json",
     "scene": <候选 scene>,
     "dryRun": true,
     "token": "<MCP_TOKEN>"
   }
   → valid=true, warnings=[]
4) scene.update {
     "file": "factory.scene.json",
     "scene": <候选 scene>,
     "token": "<MCP_TOKEN>"
   }
5) scene.publish { "file": "factory.scene.json", "token": "<MCP_TOKEN>" }
6) 告诉用户：发布完成，访问 http://127.0.0.1:5180/?demo=1&scene=/scenes/factory.scene.json
```

### 6.2 查询遥测并生成大屏

```text
用户：看下 Motor-01 最近一小时转速和温度，然后做一张冷却系统大屏。

Agent：
1) device.list
2) telemetry.query {
     "device": "Motor-01",
     "keys": ["rpm", "temperature"],
     "limit": 200
   }
   → counts / telemetry
3) ai.generateBoard {
     "instruction": "1920×1080 工业冷却系统监控大屏，包含 Motor-01 转速/温度、储罐液位和趋势线",
     "sceneFile": "factory.scene.json"
   }
   → ui.components
4) scene.update {
     "file": "factory-board.scene.json",
     "scene": <把 ui 合并进当前 scene>,
     "dryRun": true,
     "token": "<MCP_TOKEN>"
   }
5) 用户确认后正式 update + publish。
```

### 6.3 诊断

```text
用户：脚本运行后提示 rpm undefined，帮我查一下。

Agent：
1) scene.get { "id": "script-demo" }
2) ai.diagnose {
     "diagnostics": {
       "errors": [{ "path": "/nodes/0/events/0/actions/0/script", "message": "rpm undefined" }],
       "consoleErrors": [{ "message": "ctx.get returned undefined" }],
       "scene": { "id": "script-demo" }
     }
   }
3) 按 suggestions 检查 ctx.get 判空、节点 id 与遥测 key，再 scene.update dryRun。
```

---

## 7. 验证

```bash
cd D:\digital-twin-mvp
npm run verify:mcp
```

- 使用官方 SDK `Client` + `StdioClientTransport` 拉起 MCP Server；
- 覆盖：19 个工具列举、3 类资源、场景读写/校验/dryRun/发布、token 缺失/错误、路径穿越、孪生体绑定、设备列表、遥测（名称 + UUID）、分析结果只读查询（trends/alarms/events/notifications + 过滤 + 非法 kind 拒绝）、4 类 AI mock、AI 无配置错误路径、运行状态、模型列表、审计日志（含 `tenantId/actor/role` 身份断言）、Bearer 服务密钥身份横幅、错误后存活；
- 当前结果：**74 项断言**（其中设备/遥测/TB 可达性 5 项依赖 ThingsBoard 8080 在线）；
- 验证会临时把 `data/ai/config.json` 指向 `tools/mock-openai`，并在结束/异常时恢复；使用独立的 `logs/mcp-verify-audit.log` 和临时场景，不污染 `data/mcp/audit.log` 与场景库。
- 现有平台回归：

```bash
node tools/verify/verify-linkage.mjs
node tools/verify/verify-script.mjs
node tools/verify/verify-studio-2d.mjs
node tools/verify/verify-twin.mjs
node tools/verify/verify-ai.mjs
npm run verify:auth   # 鉴权/角色/租户隔离/UI 门禁
# 其余：verify-dashboard / verify-runtime / verify-studio / verify-studio-3d
```

---

## 8. 错误码与排查

| 错误码 | 含义 / 处理 |
| --- | --- |
| `WRITE_DISABLED` | 服务端 token 为空，写工具关闭；配置 token 后重启 MCP Server |
| `WRITE_TOKEN_REQUIRED` | 写工具未带 `token` 参数 |
| `WRITE_TOKEN_INVALID` | token 与配置不一致 |
| `AUDIT_UNAVAILABLE` | 审计日志不可写，写操作被拒绝；检查目录权限/磁盘 |
| `SCENE_INVALID` | schema/脚本/语义校验失败；先 `scene.validate` 看 errors |
| `SCENE_EXISTS` | `scene.create` 目标文件已存在，改用 `scene.update` |
| `NOT_FOUND` | 场景/孪生体/TB 资源不存在 |
| `INVALID_FILE` | 文件名不合规（路径/后缀） |
| `AI_NOT_CONFIGURED` | Studio AI 未配置 baseUrl；在 Studio 右侧 AI 面板或 `DT_AI_*` 配置 |
| `AI_DISABLED` | Studio AI 被禁用 |
| `UPSTREAM_UNREACHABLE` | Studio/TB 不可达；先 `services.ps1 status` |
| `UPSTREAM_HTTP_ERROR` | 上游返回非 2xx 且没有更具体错误码；看工具文本中的详细信息 |

启动失败常见原因：`mcp/config.json` JSON 写坏、`token` 少于 8 位、`allowedRoots` 指向项目外、`auditLog` 指向 `allowedRoots` 外。MCP 日志全部在 stderr（客户端日志面板可见），stdout 只用于协议。

---

## 9. 限制（v1）

- 仅 stdio，不支持 HTTP/SSE 或远程多租户；一台机器一个 MCP 进程。
- 工具面是最小闭环：没有孪生体类型/实例的创建删除、没有场景删除、没有模型上传、没有脚本单独保存工具；这些通过 Studio UI 或后续版本补充。
- `telemetry.query` 只做只读查询；不支持告警/属性写入。
- `analysis.query` 只读（对应 `GET /api/analysis/*`），不提供告警规则/关注测点/钩子配置写入，也不提供“触发一轮分析”（`POST /api/analysis/run`）——这些写操作走 Studio 面板或 HTTP API（需 editor+ 与租户校验）。
- AI 工具只返回候选，不自动合并/保存；Agent 需要自行把 `ui`/`patch` 应用到 scene。
- 审计日志只覆盖 MCP 写工具；在 Studio 编辑器里直接保存/发布不会写入 `data/mcp/audit.log`。
- 审计日志追加写入，未做自动轮转；长期高频使用需外部轮转/归档。
- 写 token 目前通过工具参数传递，会出现在 MCP 客户端调用记录中；审计日志会脱敏，但客户端侧日志需自行保护。生产化建议改为客户端侧注入/短期凭据。
- token 在 `mcp/config.json` 中为明文（环境变量方式不落盘）；请限制项目目录访问权限，勿提交公开仓库。
- Studio 5190 已启用本地账号鉴权（RBAC + 多租户，见 README「P5」章节）：MCP 的 Bearer 身份默认用 `data/auth/mcp-service.key`
  （default 租户 editor），可用租户 API 令牌替换；仍仅监听 127.0.0.1，不要暴露到局域网/公网。
- Windows 路径示例按本机 `D:\digital-twin-mvp` 编写；迁移目录时同步改 `config.json`、客户端 args 与快捷方式。

---

## 10. 文件清单

```text
mcp/
  config.json               # 本机配置（token 默认空）
  config.example.json       # 配置模板
  package.json
  server.mjs                # stdio MCP Server 入口
  lib/
    config.mjs              # 配置 + DT_MCP_* + 路径白名单
    http.mjs                # Studio/TB 固定 origin HTTP 客户端
    audit.mjs               # 写审计（start/finish、脱敏、摘要）
    tools.mjs               # 19 个工具
    resources.mjs           # scene://list / scene://<id> / schema://scene
  scripts/
    verify-mcp.mjs          # 官方 SDK 客户端验证（74 项）
README-mcp.md               # 本文档
```

Studio 侧为 MCP 增补的端点（端口不变）：

- `POST /api/scene/validate`：纯校验，不写盘
- `POST /api/scene/publish`：public → dist 发布
- `GET /api/tb/telemetry`：TB 遥测查询（复用 Studio 登录）
- `POST /api/scene` 增加语义校验（重复节点/组件 id、事件触发器、绑定引用等）
