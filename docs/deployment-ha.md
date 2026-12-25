# 部署与高可用 / 横向扩展（可选叠加；默认仍单机自托管）

> **定位（诚实说明）**：平台默认部署形态仍是**单机自托管**（`127.0.0.1`，端口 8080 / 1883 / 5180 / 5190 不变）。
> 本文档提供**可选的高可用与横向扩展叠加层**：网关（健康检查 + 故障转移 + 轮询）、Viewer 无状态副本池、
> 优雅停机与匿名健康端点。**未做的事**：不提供分布式会话存储、不提供多写 Studio 副本（共享 `data/` 会写冲突）、
> 不做 ThingsBoard 集群与数据库复制、不做自动扩缩容与跨机调度。数据目录 `data/`、`tb-node/` 仍是本机单盘，需自行做快照备份。

## 1. 拓扑

```
                          ┌──────────────────────────────┐
  浏览器 / TB Widget ───▶ │   HA 网关（可选）             │
                          │   scripts/ha-gateway.mjs      │  :8088（可改 443 + TLS）
                          │   或 deploy/ha/nginx.conf     │
                          └───────┬──────────────┬───────┘
                         /api/*   │              │  其余路径（静态运行面）
                                  ▼              ▼
                    ┌──────────────────┐   ┌───────────────────────────────┐
                    │ Studio 单写实例   │   │ Viewer 无状态副本池（轮询 + 故障转移）│
                    │ 127.0.0.1:5190    │   │ viewer-a:5180  viewer-b:5181 … │
                    │ 会话/CSRF 进程内存│   │ 仅托管 viewer/dist 静态文件     │
                    └──────────────────┘   └───────────────────────────────┘
                                  │
                    ThingsBoard 8080 / MQTT 1883（单机，独立 compose 管理）
```

- **可横向扩展的只有 Viewer**（纯静态、无状态、无会话）：副本数 N ≥ 1，挂到网关上游池即可；
- **Studio API 是单写实例**：会话 Cookie 与 CSRF token 存在进程内存（`studio/server/auth.mjs`），`data/`（场景、孪生体类型、治理/分析/仿真配置、发布包、审计）为本机目录，**不要起多个 Studio 副本**共享同一 `data/`；如需编辑，请直连 5190 或经网关 `/api/` 转发到唯一上游；
- ThingsBoard（8080 / 1883）不在本叠加层内，仍由根 `docker-compose.yml` 单机管理。

## 2. 内置 HA 网关（零依赖，推荐用于本机/单机多进程）

[`scripts/ha-gateway.mjs`](../scripts/ha-gateway.mjs) 是纯 Node 反向代理，无第三方依赖：

```bash
# 终端 1/2：Viewer 副本（默认 5180 之外再起一个 5181 副本）
VIEWER_PORT=5181 DT_INSTANCE_ID=viewer-b node scripts/serve-viewer.mjs
# 终端 3：网关（Viewer 池 + Studio 单写上游）
GW_PORT=8088 \
GW_VIEWER_UPSTREAMS=http://127.0.0.1:5180,http://127.0.0.1:5181 \
GW_STUDIO_UPSTREAM=http://127.0.0.1:5190 \
node scripts/ha-gateway.mjs
# 或 npm run ha:gateway（读同名环境变量；默认值见下表）
```

| 环境变量 | 默认 | 说明 |
| --- | --- | --- |
| `GW_HOST` / `GW_PORT` | `127.0.0.1` / `8088` | 网关监听地址 / 端口（不改动既有 8080/1883/5180/5190） |
| `GW_VIEWER_UPSTREAMS` | `http://127.0.0.1:5180` | 逗号分隔的 Viewer 副本上游（轮询池）；非 http/https 或空列表启动失败（退出码 2） |
| `GW_STUDIO_UPSTREAM` | `http://127.0.0.1:5190` | Studio API 唯一上游（单写） |
| `GW_API_PREFIXES` | `/api/` | 路由到 Studio 的路径前缀（逗号分隔） |
| `GW_HEALTH_PATH` | 按角色默认：Viewer `/healthz`、Studio `/api/health` | 统一覆盖健康探测路径（可留空） |
| `GW_HEALTH_INTERVAL_MS` / `GW_HEALTH_TIMEOUT_MS` | `5000` / `1500` | 主动探测间隔 / 超时 |
| `GW_FAIL_THRESHOLD` / `GW_RECOVER_OK` | `2` / `1` | 连续失败 N 次标记不可用 / 连续成功 N 次恢复 |
| `GW_UPSTREAM_TIMEOUT_MS` / `GW_VIEWER_TIMEOUT_MS` | `30000` / `10000` | 代理读超时 |
| `GW_INSTANCE_ID` | `ha-gateway-1` | 实例名（写入响应头 `X-DT-Gateway` 与健康 JSON） |
| `VIEWER_HOST` / `VIEWER_PORT` / `DT_INSTANCE_ID` | `127.0.0.1` / `5180` / `viewer-1` | Viewer 副本（`scripts/serve-viewer.mjs`）；响应头带 `X-DT-Instance` / `X-DT-Role` |

**行为**

- 路由：`/api/*` → Studio；其余 → Viewer 健康副本**轮询**（`least_conn` 的简化轮询实现），连接被拒/超时等未写出响应头的错误自动故障转移到下一个副本（幂等 GET/HEAD 安全；带 body 的非幂等请求在已消费 body 后不重试）；
- 健康：后台定时主动探测（Viewer `/healthz`、Studio `/api/health`），同时根据真实代理错误/成功做被动计数；全部副本被标 down 时 **fail-open**（按轮询顺序全量尝试，避免误判导致整体不可用）；
- `GET /healthz`（网关自身）：返回 `ok / status(ok|degraded|down) / studio{...} / viewer{up,total,replicas[]}`，**至少一个 Viewer 副本可用时返回 200**，全部不可用返回 503；Studio 不可用但 Viewer 可用时 `status=degraded`（仍 200，运行面可服务）；匿名只读、不含凭据；
- Studio 上游不可用时 `/api/*` 返回 `502 { ok:false, code:'UPSTREAM_UNAVAILABLE' }`（不重试写请求）；
- 请求头：追加 `X-Forwarded-For / X-Forwarded-Proto / X-Forwarded-Host / X-Request-Id / X-DT-Gateway`；响应头：`X-DT-Upstream`（命中的上游 origin）、`X-DT-Instance`（网关实例）、`X-Request-Id`；
- 优雅停机：`SIGINT/SIGTERM` 停止接收新连接，关闭后退出（3 秒兜底）；
- 不代理 WebSocket / Vite HMR（Studio 开发态请直连 5190；编辑功能不走网关热更新）。

**健康端点**

| 服务 | 路径 | 鉴权 | 返回 |
| --- | --- | --- | --- |
| Viewer（`serve-viewer.mjs`） | `GET /healthz` | 匿名 | `{ ok, status:'ok', role:'viewer', instance, pid, uptimeSec, stateless:true }`，HTTP 200；响应头 `X-DT-Instance` / `X-DT-Role: viewer` |
| Studio（`vite.config.js` 中间件） | `GET /api/health` | 匿名（位于统一鉴权之前） | `{ ok, status:'ok', role:'studio', mode:'single-writer', instance, pid, uptimeSec, tbUrl }`，HTTP 200；响应头 `X-DT-Instance` / `X-DT-Role: studio` |
| HA 网关（`ha-gateway.mjs`） | `GET /healthz` | 匿名 | 见上（`viewer.replicas[]` 含每个副本的 `healthy / lastStatus / lastLatencyMs / failCount / requests / errors`） |

> 健康端点只返回进程/实例/模式/上游状态，不含任何令牌、密码或数据内容。

## 3. Nginx + Docker Compose 参考部署（`deploy/ha/`）

适合希望用成熟反向代理做 TLS 终止与长连接复用的场景：

| 文件 | 作用 |
| --- | --- |
| [`deploy/ha/nginx.conf`](../deploy/ha/nginx.conf) | 网关参考配置：`upstream dt_viewer`（`least_conn` + `max_fails=2 fail_timeout=5s` 被动健康检查 + `keepalive`；追加 `server` 行即扩容）、`upstream dt_studio`（单写上游）、`/api/` 与 `/` 分流、`proxy_next_upstream` 故障转移（Viewer 最多 3 次/5s；Studio 写请求不重试）、`/healthz`、gzip、TLS 示例（注释） |
| [`deploy/ha/docker-compose.ha.yml`](../deploy/ha/docker-compose.ha.yml) | 可选叠加栈：`viewer-a` / `viewer-b`（`nginx:1.27-alpine` 只读挂载 `viewer/dist`）+ `ha-gateway`（挂载 `nginx.conf`，仅暴露 `127.0.0.1:8088`，经 `host.docker.internal` 访问宿主 Studio 5190）；各服务带 `healthcheck`、`restart: unless-stopped`、日志轮转；不触碰 ThingsBoard 数据卷 |
| [`deploy/ha/viewer-site.conf`](../deploy/ha/viewer-site.conf) | Viewer 副本容器内站点配置：`/healthz`、`/assets/` 长缓存（immutable）、SPA 回退 `/index.html`（no-cache） |

```bash
npm --prefix viewer run build                                  # 先构建 viewer/dist
# 宿主保持 Studio 单写实例运行在 127.0.0.1:5190
docker compose -f deploy/ha/docker-compose.ha.yml up -d
curl http://127.0.0.1:8088/healthz
docker compose -f deploy/ha/docker-compose.ha.yml down
```

扩容 Viewer：复制 `viewer-b` 服务改名（如 `viewer-c`）并在 `deploy/ha/nginx.conf` 的 `dt_viewer` 中追加 `server viewer-c:80 max_fails=2 fail_timeout=5s;`，重载网关即可。

## 4. 备份与升级

- 需备份的本机目录：`data/`（含 `data/auth`、`data/governance`、`data/analysis`、`data/simulation`、`data/twins`、发布包等；其中凭据/密钥文件切勿外发包）、`tb-node/`、`deploy/gateway/config/`；ThingsBoard 数据在 Docker 卷 `tb39-postgres-data`；
- 滚动升级：先起新 Viewer 副本加入上游池 → 网关探活通过后移除旧副本；Studio 单写实例升级有短暂中断（重启 5190），建议在维护窗口执行；
- 回滚：Viewer 为纯静态产物，直接切回旧 `viewer/dist`；Studio 数据目录按时间点快照恢复。

## 5. 验证

`node tools/verify/verify-ha.mjs`（回归 36 套之一）：

- 静态：网关/健康/配置项（`deploy/ha/nginx.conf` 上游池、被动健康检查、`/healthz`、`proxy_next_upstream`；`docker-compose.ha.yml` 服务/healthcheck/仅暴露 8088/不占 8080·1883·5180·5190；`ha-gateway.mjs` `--check` 配置校验与非法上游拒绝退出码 2）；
- 运行时（真实子进程）：起 2 个 `serve-viewer.mjs` 副本 + 1 个哑 Studio + `ha-gateway.mjs`：`/healthz` 报告 2/2 副本健康；`/` 轮询落到两个副本（`X-DT-Instance` 同时出现 `viewer-a` 与 `viewer-b`）；杀掉 `viewer-a` 后请求全部 200 且落到 `viewer-b`、`/healthz` 显示副本 down；`/api/*` 路由到 Studio 且透传 body 与 `X-Forwarded-*`；Studio 宕机后 `/api/*` 返回 502 `UPSTREAM_UNAVAILABLE`；Viewer 全部宕机时网关 `/healthz` 返回 503；
- 若本机 Docker 可用，额外执行 `docker compose -f deploy/ha/docker-compose.ha.yml config -q` 校验 compose 语法（不可用时标注 SKIP，不视为失败）。

## 6. 限制（诚实说明）

- **不是集群**：没有分布式锁、共享会话、共识或 leader 选举；Studio 单写、TB 单机、`data/` 单盘；
- HA 仅覆盖**网关层与 Viewer 运行面**：网关本身仍是单进程（可前置 Keepalived / 云 LB / 多实例 + 共享 VIP，但仓库未提供 HA 网关互备编排）；网关健康状态在进程内存，重启后从"全部健康"开始重新探测；
- 轮询不感知后端负载差异（无加权 / 最少连接 / 会话粘性）；不代理 WebSocket 与 HTTP/2 推送；
- ThingsBoard 的 MQTT/TLS/CoAP 端口未纳入网关；其高可用需使用 ThingsBoard 官方集群/微服务方案（本仓库不含）；
- 无自动扩缩容、无 Kubernetes 清单、无跨机部署脚本；Nginx compose 栈需宿主已装 Docker 且 `viewer/dist` 已构建；
- 匿名健康端点会暴露实例名、pid、上游地址与版本级状态（不含凭据）；如需收敛，可在网关/防火墙层限制来源。
