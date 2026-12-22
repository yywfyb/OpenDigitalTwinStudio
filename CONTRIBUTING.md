# 贡献指南（Contributing）

感谢你愿意为 **OpenDigitalTwinStudio** 出力！这是一个以「可自托管、可二开」为目标的数字孪生低代码平台，
任何有助于「让数字孪生更容易落地」的改进我们都欢迎。

## 开始之前

- 提 Issue 前请先搜索是否已有同类问题；
- 认领大功能（路线图里的条目）请先开 Issue 讨论方案，避免重复造轮子；
- 涉及产品行为的改动请同步更新 [`docs/development-log.md`](docs/development-log.md) 对应章节。

## 开发环境

| 依赖 | 版本 |
| --- | --- |
| Node.js | ≥ 20（开发使用 v24） |
| Docker Desktop | 4.x（ThingsBoard CE 3.9.1 + PostgreSQL 16） |
| Chrome | 任意近期版本（端到端验证用，可用 `CHROME_PATH` 指定路径） |

```bash
npm install && npm --prefix studio install && npm --prefix viewer install
npm --prefix mcp install && npm --prefix simulator install && npm --prefix simulator/plc install
npm --prefix tools/verify install

docker compose up -d
node scripts/provision.mjs
npm run governance:provision && npm run analysis:provision && npm run simulation:provision

node simulator/simulate.js &
npm --prefix studio run studio &     # 5190
npm --prefix viewer run build && node scripts/serve-viewer.mjs &   # 5180
```

## 分支与提交

- 从 `main` 切分支：`feat/xxx`、`fix/xxx`、`docs/xxx`、`chore/xxx`；
- 一次提交聚焦一件事，提交信息用中文写清「做了什么 / 为什么」；
- 不要提交运行期数据：`logs/`、`data/`（除示例）、`simulator/devices.json`、`mcp/config.json`、
  `deploy/gateway/config/tb_gateway.yaml`、`.env` —— 这些已在 `.gitignore` 中；
- 引用内部资产前请用 [`tools/sanitize-glb.mjs`](tools/sanitize-glb.mjs) 与
  [`tools/sanitize-scene.mjs`](tools/sanitize-scene.mjs) 脱敏，并跑
  `node tools/check-public-assets.mjs` 自检。

## 验证要求（必读）

**改动产品代码必须配套验证脚本**，并保证全量回归全绿：

```bash
node tools/verify/verify-<新功能>.mjs     # 新增/修改功能的单套件 E2E
bash tools/regression/run-regression.sh     # 全量 29 套
```

回归会真实起服务、真实点页面（无头 Chrome + CDP），因此：

- 断言要**具体**（给数值与上下文），失败时输出能定位问题的 detail；
- 不要为了让用例通过而修改产品逻辑——除非是**真实的 bug**，此时请在 PR 描述里写清根因与修复；
- 断言不要依赖 toast 文案、描述文本等易变字符串，优先用结构化字段。

## 提交前自检清单

- [ ] `npm run validate:scene` 通过（新增场景必须过 schema 校验）
- [ ] `npm --prefix viewer run build` 与 `npm --prefix studio run build` 通过
- [ ] `node tools/check-public-assets.mjs` 通过（公开资产无内部标识）
- [ ] 全量回归 29 项全绿
- [ ] 文档同步：README / `docs/development-log.md` / `CHANGELOG.md`

## 代码风格

- 遵循既有文件风格：2 空格缩进、`const` 优先、单引号、分号结尾；
- 中文注释解释「为什么」，不复述代码；
- 服务端模块保持**零依赖**（Node 内置模块优先），不要为了小功能引入重型依赖；
- 新增依赖请在 PR 里说明理由、体积与许可证。

## 行为准则

参与即表示同意 [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md)。

## 许可

提交的代码以 **Apache-2.0** 发布；示例资产同样以 Apache-2.0 随仓库分发（见 [`docs/assets-license.md`](docs/assets-license.md)）。
