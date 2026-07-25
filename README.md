# ForgeProof 验真进化场

> 页面会进化，证据也会跟着长出来。

ForgeProof 是面向青少年 AI Builder 的无人值守前端交付系统：用户只提交一张不超过 100 字的需求卡和一句风格描述，系统自动写、画、验、修，并把每轮代码、素材、截图、缺陷、修复、回归和长跑日志编译成与版本绑定、可追溯、可复验的同一份交付。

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

本仓库是一份实施级融合规范，不把规划写成已完成事实。

- EvoForge 开发基线仍为 `a47168bf074e48964b9cf95065661c1385c4d5b4`；2026-07-25 最新观察到的候选提交为 `f7f0259d5385dfd62cb8ddf21acbc9e5ad5a6902`。该提交自己的 README 仍标记 `Candidate`，只实现 8/12 状态，`ACCEPT` 不可表示且 11 个浏览器 Gate 为 `UNAVAILABLE`，因此不是完成 SHA。
- 候选提交增加了一次真实 `step-explore` 录屏关键帧验证摘要，但原始 `evidence/` 被排除且当前 checkout 中不存在，无法由 ForgeProof 重算。真实三轮、ACCEPT、素材重画、完整代码修复和 60 分钟长跑继续保持 `UNPROVEN`。
- ForgeProof Phase A 已实现：使用永久标记的 `OFFLINE_FIXTURE` 打通 Manifest、Validator、BPP Projector、持久 journal/outbox、统一 Shell、Demo reset 和正式 Runtime Playwright E2E。这些证据只证明融合基础可运行，不代表真实比赛 Run。
- EvoForge 状态链完成并固定真实 SHA 后进入 Phase B：只新增 `LiveEvoRunSource` 和真实事件映射，不重写 Phase A 模块。
- BPP 冻结基线为 `8e83fa9dda72b5a509b39457155eac45da4cebcb`；其 Playwright runner 是占位实现，融合方案只复用可靠的 `http_json_metric_v1`，不虚构 BPP 浏览器执行能力。
- EvoForge 与 BPP 是私有上游时，ForgeProof Actions 的精确 checkout Gate 需要仓库 secret `UPSTREAM_REPO_TOKEN`；该 fine-grained PAT 只需对两个上游授予只读 Contents。缺失时 CI 明确失败，不降级为跳过。
- “500 Agent”只表示编排上限。当前可复算压测是 500 个逻辑任务、单进程实测峰值 12、0 Provider 请求、0 模型调用；真实模型并发仍为 `NOT_RUN`。
- 团队经历、青少年真实使用、反馈原话和官方双赛道资格必须来自真实材料，不能由模型生成。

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

浏览器证据位于 [`tests/e2e/evidence/non-competition/`](tests/e2e/evidence/non-competition/)，机器可读验收状态位于 [`evidence/index.json`](evidence/index.json)。两者都固定为 Phase A `OFFLINE_FIXTURE`，不作为真实三轮、长跑或赛道通过证据。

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
