# 范围与实施假设

## 1. 本仓库解决什么

本仓库定义如何把一个仍在开发状态链的 EvoForge 和一个冻结的 Build Passport Pro 融合为一个参赛产品：

- EvoForge 将成为运行事实源，负责写、画、验、修以及 12 状态控制；当前完成度不能支撑真实比赛 Claim。
- Build Passport Pro 是 Proof Compiler，负责冻结需求、绑定版本、执行结构化 ProofRun、编译 Claim 和发布可核查 Snapshot。
- ForgeProof 新增的只有统一入口、Manifest、Projector、服务端同步、统一结果页、测试与启动层。

不在融合阶段重写 Agent、浏览器运行器、Claim Compiler、数据库领域层或两个项目的核心目标。

## 2. 当前事实与两阶段实施

当前事实：

1. EvoForge 状态链仍在开发。
2. 开发基线为 `a47168bf074e48964b9cf95065661c1385c4d5b4`；最新观察候选为 `f7f0259d5385dfd62cb8ddf21acbc9e5ad5a6902`，仍是 `CANDIDATE_8_OF_12`，不是完成 SHA。
3. 真实 12 状态闭环、三轮、ACCEPT、素材重画、代码修复和 60 分钟长跑尚未由 ForgeProof 验证。
4. BPP 按完成和冻结状态使用，但其 Playwright runner 是占位能力。

Phase A 现在执行，完全不依赖完成状态链：

- `FixtureRunSource`、Manifest/Proof Schema 和语义 Validator。
- BPP Projector、幂等 journal、outbox 和失败关闭。
- 统一 Shell、Result ViewModel、Demo reset 和离线 E2E。
- Agent 任务树、worktree 隔离、测试和提交材料框架。

Phase B 在状态链完成后执行：

- 固定真实 EvoForge 完成 SHA。
- 实现 `LiveEvoRunSource` 和最终事件映射。
- 导入真实三轮、ACCEPT/ESCALATE、修复和长跑证据。
- 将数据模式从 `OFFLINE_FIXTURE` 切换到 `LIVE` 或 `RECORDED_ACTUAL_RUN`。

Phase A 的 Fixture 可以证明融合代码工作，但不能证明阶跃星辰硬门。缺真实证据时停止发布，而不是在 UI 补写通过数据。

## 3. 能力与状态不是一回事

对外只讲四种能力：

- 写：需求分解与前端代码生成。
- 画：原创素材生成或合规搜索。
- 验：截图多模态理解与浏览器真实交互。
- 修：自主决定改代码、重画素材或同时执行。

目标控制器内部使用 12 状态：

```text
PREFLIGHT -> INGEST -> DECOMPOSE -> BUILD -> RENDER -> VERIFY
-> TRIAGE -> REPAIR -> REGRESSION -> CHECKPOINT -> ACCEPT | ESCALATE
```

`ACCEPT` 与 `ESCALATE` 互斥，因此未来成功 Run 应访问 11 个状态，第 12 个终态由独立负例 Run 覆盖。当前只能写目标口径，不能声称已经达到：

> 发布目标：12/12 状态已实现；成功路径覆盖 11 个状态；ESCALATE 由真实负例覆盖。

## 4. 可编码、需运行、需真人三类交付

### 可编码并自动测试

- 输入长度限制、角色隔离、Manifest、哈希链和 Projector。
- BPP 幂等同步、outbox、统一页面、一键启动和 Demo reset。
- 断点续跑、目标哈希守卫和成本账本的数据契约与测试替身；真实能力由 Phase B 验证。
- Codex/Claude CLI 任务树、worktree 隔离和合并队列。

### 必须真实运行后取得

- 三轮真实轨迹、素材真实重画和代码真实修复。
- 多模态调用、Playwright trace、回归结果和最终可操作网页。
- 60 分钟以上 wall-clock 日志、原始曲线、checkpoint、成本和翻车记录。
- 500 并发压力测试结果；配置支持本身不是压测证据。

### 必须由真人提供

- 17 岁高中生创作者的真实经历与具体困难。
- 本人自用复盘，以及可选的同龄人外部试用原话。
- 涉及未成年人时的公开边界和必要授权。
- 官方对双赛道、既有代码和仓库处理方式的书面裁定。

## 5. 不做什么

- 不建立第二个首页或第二条用户旅程。
- 不让 BPP 变成第二个 Verify Agent。
- 不让用户在每轮结束后手工填护照。
- 不增加课程、积分、家长后台、聊天机器人或无关 Agent。
- 不把 Lint、单测或生成模型自评当作 Self-Verify。
- 不把离线 Fixture、加速动画或结构样例当作真实运行。
- 不让未公开模型成为唯一不可替代的评委运行路径；Provider Adapter 必须支持可替换模型，同时如实记录实际比赛 Run 使用的模型。
