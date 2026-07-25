# 来源与版本锁

## 1. 原始仓库

| 来源 | URL | 本方案使用方式 |
|---|---|---|
| ForgeProof | https://github.com/AdventureX-Ciallo/forgeproof | 统一开发与最终提交主仓库 |
| EvoForge | https://github.com/AdventureX-Ciallo/evoforge-q4 | 开发基线为 `a47168bf074e48964b9cf95065661c1385c4d5b4`；最新审计候选为 `f7f0259d5385dfd62cb8ddf21acbc9e5ad5a6902` |
| Build Passport Pro | https://github.com/AdventureX-Ciallo/build-passport-pro | 冻结基线 `8e83fa9dda72b5a509b39457155eac45da4cebcb` |

当前本地 checkout 已快进到 `f7f0259d5385dfd62cb8ddf21acbc9e5ad5a6902`。该提交自己的 README 明确写明 Candidate、8/12 状态、INGEST/DECOMPOSE 未实现、`ACCEPT` 不可表示、11 个 Gate 为 `UNAVAILABLE`；主链仍是单轮。仓库中的真实模型验证只保留脱敏摘要，原始 `evidence/` 不在 checkout 中，因此不能作为 ForgeProof 可重算证据。本规范将其记录为 `observedReferenceRevision`，保留原 `developmentRevision`，并继续令 `completionRevision` 为 `null`。Phase A 使用 Fixture 实现稳定融合边界；Phase B 才固定真实完成 SHA。

开发期间三个仓库保持相邻 checkout，通过目录和 API 边界连接。最终打包形式等待官方确认，但 ForgeProof 始终是统一主仓库。

## 2. 官方资料入口

- AdventureX 2026 赛道表：https://adventurex.feishu.cn/share/base/view/shrcnDtHB7f5NTUAwMeiIJhNnNd
- AdventureX 2026 终极指南：https://adventurex.feishu.cn/docx/FOhLdr0Y3okbATxWvBQcoFx0nEd
- AdventureX 官网：https://adventure-x.org/zh
- 历史项目：https://gallery.adventure-x.org/
- 历史获奖项目：https://gallery.adventure-x.org/winners

本方案的双赛道 Gate 以项目负责人在任务中提供的阶跃星辰和智能少年赛道原文为产品输入。总规则中的多赛道、既有代码和仓库合并条款仍需在提交前以最新官方书面材料复核。

## 3. 模型与执行器

- `step-explore`：项目负责人提供的阶跃私有预览模型，通过 Claude CLI Provider 使用。仓库不记录私有 endpoint、token 或未公开内部元数据。
- `gpt-5.6-sol`：项目负责人指定的 Codex 子智能体模型。每个实际任务仍需记录执行器返回的模型和时间元数据。

配置名称不是运行证据。只有 Provider 返回值、服务端遥测和任务日志能够证明实际使用模型。

## 4. 版本锁流程

发布前执行：

1. 保留 `developmentRevision` 作为原始开发基线，并用 `observedReferenceRevision` 固定每次审计的最新候选；候选不得自动升级为完成态。
2. 发布前仅在 12 状态、真实多轮、ACCEPT/ESCALATE 和全部上游 Gate 可复验后，将 `completionRevision: null` 替换为对应 40 位 SHA。
3. 校验对应 commit 可从远端读取。
4. 运行两仓原测试。
5. 用真实 Run 生成 Manifest 和 Proof。
6. 保存最终 ForgeProof SHA、BPP SHA 和 EvoForge SHA 到提交材料。
7. 对照官方规则披露赛前代码和融合 Commit，不隐藏历史。

## 5. 引用口径

- “已实现”必须有固定源码、测试或真实 Run。
- “支持”必须有可运行路径或机器可读契约。
- “实测”必须有原始测量记录。
- “计划”不得在 README、Demo 或答辩中改写成完成事实。
