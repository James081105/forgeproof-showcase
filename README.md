# ForgeProof 验真进化场

> 页面会进化，证据也会跟着长出来。

ForgeProof 的产品目标是面向青少年 AI Builder 提供无人值守前端交付：用户只提交一张不超过 100 字的需求卡和一句风格描述，目标系统自动写、画、验、修，并把每轮代码、素材、截图、缺陷、修复、回归和长跑日志编译成与版本绑定、可追溯、可复验的同一份交付。当前实现与真实验收证据分层如下，产品目标不等于已完成事实。

## 一句话融合逻辑

**EvoForge 负责把产品做对，Build Passport Pro 负责把“为什么它对”编译成评委能检查和重跑的同一份交付；构建过程本身就是护照证据，不存在第二次手工填表。**

## 目标赛道

- 阶跃星辰：全自动“开发 -> 验证 -> 迭代”前端闭环。
- 智能少年：“不做第一，做唯一”，由一名 17 岁高中生 Builder 从自己的真实开发和交付困难出发构建。

两条赛道共享同一用户、同一需求卡、同一 `run_id`、同一成品和同一结果页。ForgeProof 不增加课程、积分榜或第二套产品旅程来迎合赛道。

## 产品主流程

```mermaid
flowchart LR
  A["需求卡 + 风格"] --> B["EvoForge 写 / 画 / 验 / 修"]
  B --> C["12 状态控制器"]
  C --> D["每轮真实产物与修复轨迹"]
  D --> E["ForgeProof Proof Projector"]
  E --> F["BPP Contract / Build / TestRun / Claim"]
  F --> G["统一结果页与外部复验"]
```

## 事实边界

本仓库是一份实施级融合规范。事实按四层陈述，禁止跨层升级。

### `IMPLEMENTED`：仓库实现事实

- Phase A 的 `OFFLINE_FIXTURE` 路径已覆盖 Manifest、Validator、BPP Projector、持久 journal/outbox、统一 Shell、Demo reset 和 Runtime E2E。
- recorded bundle 的不可变导入、source 选择、BPP 投影与离线恢复机制已有测试。测试使用的 bundle 仍是 `TEST_FIXTURE`；运行时字段出现 `RECORDED_ACTUAL_RUN` 不会把它变成真实 Run。
- 已提交一段 hash/duration 绑定的 105 秒连续 `OFFLINE_FIXTURE` 录屏。它永久标记为 `NON_COMPETITION`，只证明 Demo 结构和录制机制。

### 可复算证据：只证明上述实现

- 所有机器索引证据必须是仓库内文件，并同时提供相对路径与完整 SHA-256。运行 `node scripts/validate-evidence-index.mjs` 会在缺路径、缺 hash、hash 不匹配、引用悬空或 fixture 被提升为真实证据时失败。
- 浏览器截图属于 UI 回归材料。截图前后发生变化本身不证明素材经过模型重画，也不证明真实代码修复。
- “500 Agent”只表示编排上限。当前可复算压测是 500 个逻辑任务、单进程实测峰值 12、0 Provider 请求、0 模型调用；真实模型并发仍为 `NOT_RUN`。

### `BLOCKED`：真实运行与比赛证据

- EvoForge 开发基线为 `a47168bf074e48964b9cf95065661c1385c4d5b4`；观察候选为 `f7f0259d5385dfd62cb8ddf21acbc9e5ad5a6902`。候选仍是 `CANDIDATE_8_OF_12`，`SOURCE_LOCK.json` 的 `completionRevision` 为 `null`，因此不是完成 SHA。
- 真实三轮、`ACCEPT`、独立 `ESCALATE`、素材重画、完整代码修复、60 分钟无恢复长跑与真实离线回放均未附可复算证据。候选摘要、fixture、截图变化、声明时长、拼接日志或改写时间戳都不能解除阻断。
- BPP 冻结基线为 `8e83fa9dda72b5a509b39457155eac45da4cebcb`；其 Playwright runner 是占位实现，不据此声明浏览器执行能力。
- 上游为私有仓库时，精确 checkout Gate 依赖只读 `UPSTREAM_REPO_TOKEN`。仓库 secret scan 通过不证明外部凭据已经轮换。

### `待官方确认`：外部规则与真人材料

- 双赛道资格、赛前代码、仓库接入方式及提交时点等待官方书面确认。
- 创作者经历、青少年真实使用、反馈原话和监护相关材料必须由真实人员提供，仓库不生成代填内容。

## 文档导航

1. [范围与假设](docs/00-scope-and-assumptions.md)
2. [统一 PRD](docs/01-unified-prd.md)
3. [系统架构](docs/02-system-architecture.md)
4. [数据契约与 Proof](docs/03-data-contract-and-proof.md)
5. [接口融合](docs/04-api-integration.md)
6. [500 Agent 编排](docs/05-agent-orchestration.md)
7. [页面、Demo 与答辩](docs/06-ui-demo-and-pitch.md)
8. [5 小时实施 Runbook](docs/07-five-hour-runbook.md)
9. [测试与验收](docs/08-testing-and-acceptance.md)
10. [双赛道合规矩阵](docs/09-track-compliance.md)
11. [风险、降级与回滚](docs/10-risk-and-rollback.md)
12. [来源与版本锁](docs/11-sources-and-source-lock.md)

## 机器可读契约

- [`run-manifest.v1.schema.json`](schemas/run-manifest.v1.schema.json)：EvoForge 的真实运行事实。
- [`forgeproof-proof.v1.schema.json`](schemas/forgeproof-proof.v1.schema.json)：由 Manifest 确定性计算的 Proof 投影。
- [`task-envelope.v1.schema.json`](schemas/task-envelope.v1.schema.json)：Codex/Claude CLI 任务树的任务信封。
- [`examples/`](examples/)：明确标注为 `OFFLINE_FIXTURE` 的结构样例，不作为比赛证据。

一键命令：

```powershell
npm run forgeproof:install
npm run forgeproof:verify
npm run forgeproof:reset
npm run forgeproof:dev
npm run forgeproof:demo
```

Phase A 独立验证：

```powershell
npm test
npm run test:e2e
npm run ci:clean-clone
```

CI 在 Linux 与 Windows 的含空格 clean-clone 路径中分别执行锁定安装、`npm test`、
typecheck、build、依赖审计、secret scan、运行时命令烟测和融合 E2E。`forgeproof:dev`
与 `forgeproof:demo` 的烟测会启动 loopback HTTP 服务、请求首页并正常关闭。

浏览器回归材料位于 [`tests/e2e/evidence/`](tests/e2e/evidence/)，机器可读双赛道台账位于 [`evidence/index.json`](evidence/index.json)。`non-competition/` 与 `test-fixture/` 下的内容都固定为 Phase A `OFFLINE_FIXTURE`，不作为真实三轮、素材重画、长跑或赛道通过证据。索引校验命令：

```powershell
node scripts/validate-evidence-index.mjs
node --import tsx --test tests/evidence-index.test.ts
```

## 推荐仓库策略

`AdventureX-Ciallo/forgeproof` 是现在和最终提交使用的统一主仓库，不再把 EvoForge 仓库改造成主仓库。开发期间三个仓库保持相邻 checkout：

```text
documents/
├── forgeproof/        # 唯一融合主仓库
├── evoforge-q4/       # 状态链上游，仍在开发
└── build-passport-pro/ # BPP 冻结上游 worktree（detached 8e83fa9...）
```

ForgeProof 通过 `EVOFORGE_DIR`、`BPP_DIR` 和 Adapter/API 边界连接上游；多 Agent 的 branch/worktree 仍属于 ForgeProof，不创建第三个产品仓库。最终是否把上游以 subtree、submodule 或独立服务打包，等待官方书面规则确认，但不会改变 ForgeProof 的主仓库地位，也不会重写或伪造原始历史。

机器可读的来源状态见 [`SOURCE_LOCK.json`](SOURCE_LOCK.json)。`developmentRevision` 保留最初开发基线，`observedReferenceRevision` 记录最新审计候选，二者均不等于完成声明；`completionRevision: null` 会阻止发布态 Claim。状态链完成后必须把通过全部上游 Gate 的提交另行写入 `completionRevision`，切换 Live Source 并重新运行全部 Gate，不能覆盖或重命名开发基线来冒充完成提交。
