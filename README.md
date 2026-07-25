# ForgeProof

## 界面预览

### ForgeProof 主前端（EvoForge Q4）

![ForgeProof 主前端](screenshots/forgeproof-dashboard.png)

<p align="center">
  <img src="screenshots/forgeproof-dashboard-mobile.png" width="360" alt="ForgeProof 主前端移动版" />
</p>

### ForgeProof 运行证据

![ForgeProof 运行证据页](screenshots/forgeproof-v4-demo.png)

### 通感生成前端

![通感生成前端桌面版](screenshots/generated-frontend-desktop.png)

<p align="center">
  <img src="screenshots/generated-frontend-mobile.png" width="360" alt="通感生成前端移动版" />
</p>

## 项目介绍

ForgeProof 是一个证据驱动的自主前端交付系统。用户提交需求卡与视觉风格后，系统将生成、渲染、验证、修复、回归和交付组织为同一个 `run_id`，并把运行事件、产物哈希、验证结果、恢复记录与 Build Passport 投影汇总到统一结果页。

主前端源码位于 `apps/evoforge-q4-frontend/`，提供 Overview、Status、Log、Runs、Run Detail、State Machine、Gate、Canary 与 About 视图。前端使用统一数据适配层，全部后端契约集中在 `src/api/endpoints.ts`。

仓库内包含一套可直接运行的生成前端「通感」，提供画笔与声音的双向映射、颜色音色映射、多声部播放、音频分析与往返重建交互。

## 12 状态机制

ForgeProof 使用显式状态机管理一次自主交付：

```text
PREFLIGHT -> INGEST -> DECOMPOSE -> BUILD -> RENDER -> VERIFY
-> TRIAGE -> REPAIR -> REGRESSION -> CHECKPOINT -> ACCEPT | ESCALATE
```

| 状态 | 职责 |
|---|---|
| `PREFLIGHT` | 校验输入、运行环境和来源锁 |
| `INGEST` | 固化需求卡、风格描述与 run_id |
| `DECOMPOSE` | 将需求拆成可执行构建与验证任务 |
| `BUILD` | 生成页面代码和素材 |
| `RENDER` | 启动构建并生成浏览器渲染证据 |
| `VERIFY` | 独立验证视觉、交互和验收标准 |
| `TRIAGE` | 将 Finding 分类为代码、素材或组合修复 |
| `REPAIR` | 执行修复并记录新旧产物关系 |
| `REGRESSION` | 使用同一交互路径重新验证 |
| `CHECKPOINT` | 持久化状态、成本、事件链和恢复点 |
| `ACCEPT` | 汇总通过的交付结果 |
| `ESCALATE` | 保存结构化失败原因和完整上下文 |

成功路径访问前 11 个状态并进入 `ACCEPT`；独立失败路径进入 `ESCALATE`，两条路径共同覆盖完整状态集合。

## 证据链路

```mermaid
flowchart LR
  A[需求卡与风格] --> B[EvoRunSource]
  B --> C[12 状态控制器]
  C --> D[事件与产物]
  D --> E[Manifest Validator]
  E --> F[Proof Metrics]
  F --> G[BPP Projector]
  G --> H[Journal / Outbox]
  H --> I[统一结果页]
  I --> J[公开验证与原始日志]
```

- **Manifest**：绑定需求、轮次、状态、事件链和产物 SHA-256。
- **Validator**：从磁盘重新计算文件哈希、事件顺序和因果关系。
- **Proof Metrics API**：从已验证 Manifest 计算可展示指标。
- **BPP Projector**：按 Project、Contract、TestSpec、Build、TestRun、Claim、Snapshot 顺序投影。
- **Journal / Outbox**：提供幂等写入、失败重试、断点恢复和重复投影保护。
- **Recorded Evidence API**：以只读接口提供 summary、events、metrics、recovery 和 launch logs。
- **统一结果页**：展示运行事实、曲线、日志尾部、哈希与下载入口。

## 项目结构

```text
apps/
  evoforge-q4-frontend/   Vue 3 主前端与 HTTP adapter
  forgeproof-shell/       ForgeProof runtime 集成界面
  synesthesia/            通感生成前端
packages/
  contracts/              Manifest、Proof 与任务契约
  evo-adapter/            EvoForge 数据源与 recorded bundle 适配
  bpp-adapter/            Build Passport Pro 投影适配
services/
  gateway/                HTTP API、结果聚合与公开验证
  runtime/                运行时组合、持久化和启动入口
scripts/                  安装、构建、验证、审计与启动脚本
tests/                    Unit、Integration、E2E 与对抗测试
```

## 技术栈

- Vue 3、Vite 8、TypeScript、Pinia、vue-router 与 SCSS
- TypeScript 5.9、Node.js 24 与原生 ES Modules
- 通感生成前端使用原生 HTML、CSS、JavaScript、Canvas 与 Web Audio API
- Playwright Chromium 桌面与移动端 E2E
- AJV JSON Schema、Canonical JSON、SHA-256 事件链
- Node HTTP Runtime、持久化 Journal、Outbox 与 SSE
- GitHub Actions、npm audit、secret scan 与 clean-clone 验证

## 快速开始

环境要求：Node.js 24+、pnpm、npm。

启动 ForgeProof 主前端：

```powershell
cd apps/evoforge-q4-frontend
pnpm install --frozen-lockfile
pnpm dev
```

主前端默认地址：`http://127.0.0.1:5173`

生产构建：

```powershell
pnpm build
```

主前端默认使用内置数据运行。连接 HTTP adapter 时，在 `.env` 中设置 `VITE_USE_MOCK=false` 与 `VITE_API_BASE=http://localhost:8787`，然后另行运行 `pnpm serve`。

启动 ForgeProof runtime、证据链与验证服务：

```powershell
npm run forgeproof:install
npm run forgeproof:verify
npm run forgeproof:dev
```

ForgeProof runtime 默认地址：`http://127.0.0.1:4174`

启动生成前端：

```powershell
npm run generated:dev
```

生成前端地址：`http://127.0.0.1:4181`

## 常用命令

```powershell
npm test
npm run typecheck
npm run test:e2e
npm run forgeproof:verify
npm run forgeproof:reset
npm run forgeproof:demo
```

## API

主前端的唯一接口注册表是 `apps/evoforge-q4-frontend/src/api/endpoints.ts`，统一声明 `/runs`、`/runs/:runId`、事件流、产物、状态机、Gate、Canary、Status 与结构化日志接口。修改服务地址或路由时只需调整该注册表和环境变量。

ForgeProof runtime API：

| 路径 | 用途 |
|---|---|
| `POST /api/forgeproof/runs` | 创建唯一运行 |
| `GET /api/forgeproof/runs/:runId` | 获取运行状态 |
| `GET /api/forgeproof/runs/:runId/result` | 获取统一结果 |
| `GET /api/forgeproof/runs/:runId/metrics` | 获取 Proof Metrics |
| `GET /api/forgeproof/public/:slug` | 获取公开只读验证视图 |
| `POST /api/forgeproof/demo/reset` | 重置 Demo 状态 |
| `GET /api/forgeproof/recorded-run/summary` | 获取长跑摘要 |
| `GET /api/forgeproof/recorded-run/events` | 获取原始事件流 |
| `GET /api/forgeproof/recorded-run/metrics` | 获取原始指标流 |
| `GET /api/forgeproof/recorded-run/recovery` | 获取恢复记录 |

## 验证

`npm run forgeproof:verify` 按顺序执行类型检查、规格校验、单元与集成测试、依赖审计、密钥扫描、来源锁校验、确定性构建、运行时命令烟测和桌面/移动端 Playwright E2E。
