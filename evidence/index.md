# 双赛道验收与证据索引

> 基线：`07e3bc5`（发布分支工作基线）
>
> 分支：`codex/showcase-release`
>
> 机器索引：[`index.json`](index.json)

## 结论

## 真实运行证据

`run-1785010723454-a0d32d` 已完成并纳入本仓库：3 轮无人值守生成/截图验收/修复/回归，轮间人工事件为 0，Controller `ACCEPT` 且 Gate `15/15 PASS`；长跑 `3,600,006 ms`，独立审计 `6/6 PASS`，facade 投影 `ACCEPTED`。完整原始证据位于 `evidence/live-runs/run-1785010723454-a0d32d/`，审计摘要为 `long-run/audit-live-run.json`。首条 health 记录是观察器早于 checkpoint 创建的真实 bootstrap ENOENT，后续 238 条样本和最终报告均健康；审计明确只放行该首条形状，不删除或重写原始日志。

| 层级 | 当前结论 | 边界 |
|---|---|---|
| 仓库实现 | `IMPLEMENTED` | Manifest/Proof 校验、recorded bundle 导入、source 选择、BPP 投影、离线恢复和 105 秒离线 Demo 均有 hash 绑定测试 |
| 真实运行 Run | `REAL_EVIDENCE` | `run-1785010723454-a0d32d` 的三轮、`ACCEPT`、独立审计与 60 分钟长跑证据已纳入；赛事资格仍按官方规则核验 |
| 阶跃星辰 | `FAIL/BLOCKED/UNPROVEN` | fixture、recorded 测试 bundle、离线视频和截图不提升赛道状态 |
| 智能少年 | `BLOCKED/UNPROVEN` | 创作者核验、dogfooding、同龄反馈和 10 后材料尚未附真实文件 |
| 赛事规则 | `待官方确认` | 双赛道、赛前代码、仓库接入和提交时点等待书面答复 |

本仓库已纳入一条 `REAL_RUN` 运行证据；素材重画、创作者反馈和官方提交资格仍只在对应真实材料存在时更新。EvoForge 完成 SHA 已锁定为 `6ee39f9863b5268a154c4a88e8646fe636a356a6`，开发基线仍保留 `a47168bf074e48964b9cf95065661c1385c4d5b4`。

## 已实现但非真实证据

| ID | 实现状态 | 证据分类 | 说明 |
|---|---|---|---|
| `IMPL-EVIDENCE-INDEX-GATE` | `IMPLEMENTED` | `SOURCE_FACT` | 路径、SHA-256、分类、引用与 Source Lock 提升规则失败关闭 |
| `IMPL-MANIFEST-VALIDATION` | `IMPLEMENTED` | `OFFLINE_FIXTURE` | 从磁盘重算 artifact hash，并校验事件链与 Proof 语义 |
| `IMPL-RECORDED-IMPORT` | `IMPLEMENTED` | `TEST_FIXTURE` | recorded bundle 不可变导入机制 |
| `IMPL-RUNTIME-SOURCE-GATE` | `IMPLEMENTED` | `TEST_FIXTURE` | 缺失或无效 bundle 失败关闭 |
| `IMPL-RECORDED-BPP-PROJECTION` | `IMPLEMENTED` | `TEST_FIXTURE` | recorded bundle 到 BPP 的确定性投影 |
| `IMPL-RECORDED-OFFLINE-RESILIENCE` | `IMPLEMENTED` | `TEST_FIXTURE` | 离线重载与 reset 机制 |
| `IMPL-105-DEMO` | `IMPLEMENTED` | `NON_COMPETITION` | 105 秒连续录屏的 hash 与时长绑定 |

`RECORDED_ACTUAL_RUN` 是 runtime 接受的一种模式值。测试 bundle 明确分类为 `TEST_FIXTURE`，因此该模式值本身不是“真实 Run”证明。

## 阶跃星辰台账

| 状态组合 | 条目 |
|---|---|
| `IMPLEMENTED / FIXTURE_ONLY / UNPROVEN` | `TRACK-STEP-01`、`TRACK-STEP-12` |
| `IMPLEMENTED / FIXTURE_ONLY / BLOCKED` | `TRACK-STEP-07` |
| `IMPLEMENTED / FIXTURE_ONLY / FAIL` | `TRACK-STEP-16`；现有视频永久标记为 `NON_COMPETITION` |
| `PARTIAL / BLOCKED / BLOCKED` | `TRACK-STEP-02`–`06`、`08`–`10`、`14`–`15` |
| `IMPLEMENTED / BLOCKED / BLOCKED` | `TRACK-STEP-13`；只实现证据结构，真实轨迹缺失 |
| `PARTIAL / MISSING / UNPROVEN` | `TRACK-STEP-11` |

素材重画必须同时具有原始模型调用、old/new 素材文件、replacement edge 和回归 verdict。截图变化不满足这些类型。60 分钟长跑必须具有连续原始事件链、checkpoint、存在恢复时的 recovery event 和原始成本序列；声明时长、拼接日志或改写时间戳不满足 Gate。

## 智能少年台账

| ID | 实现状态 | 真实证据 | 验收 |
|---|---|---|---|
| `TRACK-YOUTH-01` | `EXTERNAL_INPUT_REQUIRED` | `MISSING` | `UNPROVEN` |
| `TRACK-YOUTH-02` | `EXTERNAL_INPUT_REQUIRED` | `MISSING` | `UNPROVEN` |
| `TRACK-YOUTH-03` | `EXTERNAL_INPUT_REQUIRED` | `MISSING` | `UNPROVEN` |
| `TRACK-YOUTH-04` | `PARTIAL` | `BLOCKED` | `BLOCKED` |
| `TRACK-YOUTH-05` | `EXTERNAL_INPUT_REQUIRED` | `MISSING` | `UNPROVEN` |

## Fail-Closed 校验

```powershell
node scripts/validate-evidence-index.mjs
node --import tsx --test tests/evidence-index.test.ts
```

校验器要求：

- 每个 evidence ref 指向仓库内普通文件，禁止绝对路径、目录和 `..` 逃逸。
- 每个 evidence artifact 必须有 64 位小写 SHA-256 和显式 `hashMode`。二进制按 `RAW_BYTES`，跨平台文本按 `UTF8_LF` 归一化行尾后计算。
- `REAL_EVIDENCE` 只能来自 `REAL_RUN`、`HUMAN_ATTESTATION` 或 `OFFICIAL_RECORD`。
- `OFFLINE_FIXTURE`、`TEST_FIXTURE`、`NON_COMPETITION` 和 `SOURCE_FACT` 不得提升为 `REAL_EVIDENCE`。
- 真实素材重画、三轮与长跑声明必须具备其全部 `requiredEvidenceTypes`。
- `completionRevision = null` 时，依赖完成 SHA 的条目保持 `BLOCKED`。
- `BLOCKED` 必须列出 `blockedBy`；待确认条目保持 `待官方确认`。

索引自身也有 SHA-256：删除 `integrity.indexSha256` 后按 `JSON.stringify(value, null, 2) + "\n"` 计算。任何手工改状态但未重算完整性 hash 的提交都会失败。

## 待官方确认

`OFFICIAL-01`–`05` 分别覆盖双赛道资格、多赛道提交方式、赛前代码、既有仓库接入和最终提交时点。未取得书面材料前不推导为已合规。
