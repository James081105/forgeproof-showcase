# ForgeProof

ForgeProof 是一个证据驱动的自主前端交付系统。用户从唯一主前端输入需求，live facade 为请求分配一个 `run_id`，相邻 checkout 中的 EvoForge 使用 `step-explore` 执行多轮生成、Chromium 渲染、独立截图验收、修复和回归。界面持续读取同一条持久化事件链，并展示状态、产物、Gate、日志与最终结果。

![ForgeProof 主前端](screenshots/forgeproof-dashboard.png)

<p align="center">
  <img src="screenshots/forgeproof-dashboard-mobile.png" width="360" alt="ForgeProof 主前端移动版" />
</p>

## 运行链路

```text
需求输入
  -> ForgeProof live facade
  -> EvoForge durable runner
  -> step-explore BUILDER / 独立 VERIFY
  -> Chromium + Playwright 截图与交互检查
  -> hash-chained events + immutable artifacts
  -> deterministic completion gate
  -> ACCEPT | ESCALATE
  -> ForgeProof 统一结果页
```

控制器使用 12 个状态：

```text
PREFLIGHT -> INGEST -> DECOMPOSE -> BUILD -> RENDER -> VERIFY
-> TRIAGE -> REPAIR -> REGRESSION -> CHECKPOINT -> ACCEPT | ESCALATE
```

成功 Run 经过前 10 个过程状态并进入 `ACCEPT`；独立失败 Run 进入 `ESCALATE`。facade 不重写上游事件，不为未提交的 Controller 结果补造终态。Controller 已退出但没有持久化 TerminalRecord 时，前端显示 `FAILED_UNCOMMITTED` 和原始失败原因。

## 已验证的真实 Run

个人仓库已纳入一条可重算的真实运行证据：`run-1785010723454-a0d32d`（音乐可视化现场盲测闭环）。该 Run 使用 `step-explore` 完成 3 轮生成、截图多模态验证、自动修复与回归，轮间 `human_events_between_rounds = 0`，Controller Gate 为 `15/15 PASS`，独立审计为 `6/6 PASS`，长跑为 `3,600,006 ms`（要求 `3,600,000 ms`），最终投影为 `ACCEPTED`。完整原始目录位于 `evidence/live-runs/run-1785010723454-a0d32d/`，索引和审计摘要位于 [`evidence/index.json`](evidence/index.json)。

## 仓库结构

```text
apps/evoforge-q4-frontend/          Vue 3 唯一主前端
services/live-facade/               REST/SSE facade 与持久化运行投影
workloads/music-visualization/      仓库内音乐可视化初始 HTML 与需求卡
apps/synesthesia/                   可独立查看的通感前端实现
packages/                           Manifest、Evo/BPP adapter 与证明逻辑
services/runtime/                   Phase A runtime、journal 与 outbox
evidence/                           受哈希约束的证据索引
```

EvoForge 和 Build Passport Pro 保持相邻 checkout，通过 Adapter/API 接入，不复制或改写其 Git 历史。BPP 基线固定为 `8e83fa9dda72b5a509b39457155eac45da4cebcb`。

## 技术栈

- Vue 3、Vite 8、TypeScript、Pinia、Vue Router、SCSS
- Node.js ESM、REST、SSE、append-only JSONL
- Playwright、Chromium、截图多模态验收
- AJV、canonical JSON、SHA-256 事件链和产物哈希
- StepFun Messages API，模型锁定为 `step-explore`
- BPP Projector、幂等 journal、outbox 和断点恢复

## Live 启动

环境要求：Node.js 24+、npm、pnpm、Google Chrome，以及相邻的 EvoForge checkout。密钥只放在 shell 或被 Git 忽略的根 `.env` 中。

```powershell
Copy-Item .env.example .env
# 编辑 .env：设置 STEPFUN_API_KEY、EVOFORGE_DIR 和真实 provider canary 目录

npm run live:install
npm run live:verify
npm run live:dev
```

默认入口：

- 主前端：`http://127.0.0.1:5173`
- live facade：`http://127.0.0.1:8787`

也可以分两个终端启动：

```powershell
npm run live:backend
npm run live:frontend
```

`npm run live:verify` 会运行 facade 测试、对提交的真实 Run 执行独立审计、前端类型检查与生产构建、EvoForge 类型检查，并验证服务端密钥及 provider canary。仅检查代码与仓内 workload 时使用：

```powershell
npm run live:verify -- --static
```

音乐可视化固定输入位于：

- `workloads/music-visualization/requirement-card.zh-CN.txt`
- `workloads/music-visualization/initial.html`

前端仍接受现场输入；固定文件用于重复验收和回归，不替代用户提交的真实需求卡。

## Live API

| 方法 | 路径 | 用途 |
|---|---|---|
| `GET` | `/` | facade 健康、模式与真实路由 |
| `POST` | `/runs` | 创建持久化 live Run |
| `GET` | `/runs` | 运行列表 |
| `GET` | `/runs/:id` | 当前状态、产物和执行元数据 |
| `GET` | `/runs/:id/stream` | 持久化事件链 SSE |
| `GET` | `/runs/:id/artifacts/:ref` | 哈希校验后的产物 |
| `GET` | `/runs/:id/gate` | Gate 与 TerminalRecord |
| `GET` | `/logs` | 结构化日志 |
| `GET` | `/logs/stream` | 日志 SSE |
| `GET` | `/state-machine` | 状态和转移 |
| `GET` | `/canary` | provider preflight 与 canary 投影 |

## 证据边界

- `STEPFUN_API_KEY` 仅进入后端进程环境，不写入请求产物、日志、截图或前端 bundle。
- 运行事实由 EvoForge 的 durable event/artifact 目录产生；ForgeProof 只校验并投影。
- `ACCEPT` 只在 Controller 提交类型一致的 TerminalRecord 且全部 Gate 通过后展示。
- provider canary 是真实运行前置证据，存放在被忽略的 `var/provider-canary/`，仓库不附带伪造 canary。
- `FORGEPROOF_LONGRUN_MINUTES` 的 live 默认值为 60，不能用加速计时替代 wall-clock 证据。
- `FORGEPROOF_MAX_LOGICAL_AGENTS=500` 是逻辑任务上限，不代表 500 个真实并发模型请求。

当前仓库包含 live facade、主前端适配和仓内音乐 workload。最终三轮 `ACCEPT`、独立 `ESCALATE`、60 分钟运行及 BPP Snapshot 是否成立，以 `evidence/` 中最终纳入且可重算的真实运行证据为准；未写入证据索引的运行不构成提交结论。

## 现有界面

![ForgeProof 运行证据页](screenshots/forgeproof-v4-demo.png)

![音乐可视化前端](screenshots/generated-frontend-desktop.png)

<p align="center">
  <img src="screenshots/generated-frontend-mobile.png" width="360" alt="音乐可视化前端移动版" />
</p>

## Phase A 命令

原有 Fixture/Recorded runtime 仍用于结构回归，并与 live 证据严格区分：

```powershell
npm run forgeproof:install
npm run forgeproof:verify
npm run forgeproof:reset
npm run forgeproof:dev
npm run forgeproof:demo
```
