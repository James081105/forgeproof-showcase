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

- 设计基线按项目负责人提供的前提处理：权威 EvoForge 完成分支已具备 12 状态、至少三轮、真实多模态 Verify、素材重画、代码修复、浏览器回归和 60 分钟长跑。
- 接入前必须把 `EVO_COMPLETED_SHA` 替换成权威完成分支 SHA，并用真实 Run 通过本仓库定义的 Gate。
- 当前公开可读的 EvoForge `a47168bf074e48964b9cf95065661c1385c4d5b4` 自述为 Candidate，不能代替权威完成分支的证据。此差异不改变融合架构，但会阻止未经验证的发布。
- BPP 冻结基线为 `8e83fa9dda72b5a509b39457155eac45da4cebcb`；其 Playwright runner 是占位实现，融合方案只复用可靠的 `http_json_metric_v1`，不虚构 BPP 浏览器执行能力。
- “最多 500 个逻辑 Agent”是编排上限。只有完成压力测试并保留报告后，才能宣称实际达到 500 并发。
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

验证规范文件：

```powershell
npm install
npm test
```

## 推荐仓库策略

最终参赛主仓库以 EvoForge 权威完成分支为基础，将 BPP 冻结提交以不 squash 的 `git subtree` 接入 `services/build-passport-pro/`，融合层只新增 `integration/forgeproof/` 与 `apps/forgeproof-shell/`。若官方书面规则不允许合并既有历史，则维持 BPP 独立服务并固定 SHA。两种形式都不得重写或伪造 Commit 历史。

机器可读的来源状态见 [`SOURCE_LOCK.json`](SOURCE_LOCK.json)。其中 `EVO_COMPLETED_SHA` 是发布阻断占位符，必须替换为实际完成分支提交。
