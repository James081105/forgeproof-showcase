# 数据契约与 Proof 设计

## 1. 双层文件

ForgeProof 不直接把任意日志交给 BPP，而是生成两层机器可读文件：

1. `run-manifest.v1.json`：对真实 Run 的规范化陈述，仍包含事件和 artifact 引用。
2. `forgeproof-proof.v1.json`：Validator 从 Manifest 和实际文件确定性计算的结果。

前端只展示 Proof，不允许提交或修改 Proof 指标。

## 2. Manifest 核心结构

正式 JSON Schema 位于 [`../schemas/run-manifest.v1.schema.json`](../schemas/run-manifest.v1.schema.json)。逻辑结构如下：

```json
{
  "schemaVersion": "forgeproof.run-manifest.v1",
  "runId": "run_01",
  "mode": "LIVE",
  "input": {
    "requirementCard": "不超过100字",
    "styleReference": "一句风格",
    "requirementHash": "64-hex"
  },
  "source": {
    "evoforgeRevision": "40-char SHA or explicit frozen seed",
    "forgeproofRevision": "40-char SHA",
    "bppRevision": "8e83fa9..."
  },
  "stateCoverage": {
    "implemented": ["12 states"],
    "visited": ["successful path"],
    "terminal": "ACCEPT"
  },
  "rounds": [],
  "longRun": {},
  "eventChain": {}
}
```

## 3. Artifact 约束

每个 artifact 必须包含：

```text
artifactId, kind, relativePath, mediaType, byteSize,
sha256, createdAt, producer, round, sourceEventId
```

要求：

- `sha256` 是实际文件内容的 SHA-256。
- `relativePath` 在 Run 根目录内解析，禁止越界。
- 一个 artifact hash 不得在声称已改变内容时保持不变。
- 生图替换必须通过 `replacesArtifactId` 指向旧素材。
- 代码修复同时记录 patch/diff artifact 与修复后 build artifact。
- 截图与 Verify 报告绑定；Verify 不能只引用页面 URL。

## 4. 修复因果图

每个可公开的修复 Claim 必须闭合以下关系：

```mermaid
flowchart LR
  F["Finding"] --> D["Repair Decision"]
  D --> O["Old Artifact Hash"]
  D --> N["New Artifact Hash"]
  N --> R["Rerender"]
  R --> G["Regression"]
  G --> V["Verdict"]
```

校验规则：

- `Finding.evidenceRefs` 至少引用截图、素材或 Playwright trace 之一。
- `Repair.decision` 只能是 `PATCH_CODE`、`REGENERATE_ASSET` 或 `BOTH`。
- old/new hash 必须不同。
- regression 的 subject 必须是 new hash 对应的 build/render。
- 找不到任何一条边时 Claim 为 `INCOMPLETE`。
- 模型输出“已经修复”不是回归证据。

## 5. 哈希与规范化

- 文件使用原始字节计算 SHA-256。
- JSON 进入事件哈希前使用固定 canonical JSON 算法；实现时优先复用两个仓库已有 canonicalizer。
- 每个事件的 preimage 包含 `run_id`、序号、状态、artifact hash、actor、时间和前一事件 hash。
- Validator 同时验证链内部连续性、外部保存的 chain head 和预期长度，避免尾部截断。
- `requirementHash` 在 Run 创建时冻结；每个 checkpoint 重新核对，防止目标漂移。

## 6. Proof 指标

Proof Schema 位于 [`../schemas/forgeproof-proof.v1.schema.json`](../schemas/forgeproof-proof.v1.schema.json)。核心指标：

| 指标 | 计算方法 |
|---|---|
| `implementedStateCount` | 状态表去重后与规范 12 状态求交 |
| `successfulPathStateCount` | 成功 Run 的 visited 状态去重计数 |
| `escalateNegativeCovered` | 独立负例 Manifest 是否终止于 ESCALATE |
| `autonomousRounds` | 有 RENDER/VERIFY/checkpoint 的完整轮次数 |
| `humanEventsBetweenRounds` | Run 区间内 HUMAN actor 事件计数 |
| `assetRegenerationCount` | 闭合的 REGENERATE_ASSET/BOTH 因果链数 |
| `codeRepairCount` | 闭合的 PATCH_CODE/BOTH 因果链数 |
| `unattendedMinutes` | 原始首末事件 wall-clock 差值 |
| `finalGatePassed` | 终态 ACCEPT 且必需 Gate 全部满足 |

曲线必须保留原始数据点，不以手工平滑曲线替代。推荐字段：

- requirement satisfaction。
- asset relevance。
- style consistency。
- interaction pass ratio。
- open findings。
- accepted checks。
- cumulative tokens/image calls/cost。

## 7. 四个核心 Claim

### Autonomous Loop

通过条件：同一 `run_id` 至少三轮，轮间人工事件为零，状态转换合法。

### Multimodal Asset Repair

通过条件：独立 Verify 的多模态报告发现素材问题，系统路由到重画，新旧素材 hash 不同，重新渲染后的 Verify/Regression 对该问题通过。

### Interaction Code Repair

通过条件：Playwright trace 发现交互失败，系统路由到代码修复，存在 diff、新 build hash 和对同一交互路径的回归通过。

### Long-run Stability

通过条件：真实 wall-clock 不少于 60 分钟、没有轮间人工事件、包含 checkpoint/heartbeat、成本摘要和至少两个长程机制的证据。

状态覆盖可作为第五个展示 Claim，但必须分别写成功路径 11 状态和负例 ESCALATE，不能把互斥终态拼成单次 12 状态轨迹。

## 8. 隐私与公开投影

公开 Snapshot 只允许：

- 脱敏需求和风格。
- artifact 类型、用途、hash 和可公开预览。
- finding 类别、修复摘要和 verdict。
- 模型标识、调用次数、耗时和成本摘要。
- chain head、source revision 和 TestRun ID。

不公开：

- API key、endpoint 密钥、TEAM token。
- 原始系统 Prompt、私有模型内部元数据。
- 本机绝对路径、学校班级、联系方式和未授权用户信息。
- 用户未同意公开的反馈原文或素材。

## 9. Fixture 边界

`examples/` 只用于验证 Schema 和离线 UI，固定设置 `mode=OFFLINE_FIXTURE`。Fixture 可以证明解析器、Projector 和页面降级路径，但不能证明真实模型、多模态、生图、三轮或 60 分钟比赛硬门。
