# 接口融合方案

## 1. API 原则

- 浏览器只访问 ForgeProof Facade，不持有 BPP TEAM token。
- EvoForge 事件和文件是事实源，Facade 不接受前端提交的通过状态。
- 所有写操作携带 `run_id` 和幂等键。
- BPP 失败不阻止 EvoForge 保存真实 Run，但阻止 `PUBLISHED/VERIFIED` 展示。
- 公开接口使用统一错误信封，内部错误不泄露路径、token 或 Prompt。

统一错误格式：

```json
{
  "error": {
    "code": "MANIFEST_INVALID",
    "message": "Evidence validation failed",
    "retryable": false,
    "runId": "run_01"
  }
}
```

## 2. ForgeProof Facade

### `POST /api/forgeproof/runs`

唯一创建入口。

请求：

```json
{
  "requirementText": "做一个支持城市筛选和收藏的青年活动页",
  "styleText": "明亮克制，像会长期使用的创造工具"
}
```

规则：

- `requirementText` 必填且不超过 100 个 Unicode 字符。
- `styleText` 必填，只允许一句参考风格；P0 上限 200 字符。
- 客户端不能提交轮次、预算、模型、测试项或修复提示。
- 服务端生成 `run_id`，冻结 requirement hash，并将赛道策略注入 EvoForge。

响应：

```json
{
  "data": {
    "runId": "run_01",
    "status": "PREFLIGHT",
    "mode": "LIVE",
    "eventsUrl": "/api/forgeproof/runs/run_01/events",
    "resultUrl": "/runs/run_01/result"
  }
}
```

错误：`400 INPUT_INVALID`、`409 RUN_ALREADY_ACTIVE`、`503 EVO_UNAVAILABLE`。

### `GET /api/forgeproof/runs/:runId`

返回当前状态、轮次、时长、成本摘要和当前可公开 finding。任何 Proof 状态都来自服务端。

### `GET /api/forgeproof/runs/:runId/events`

SSE 只读事件流。浏览器断线后使用 `Last-Event-ID` 恢复；事件 ID 与原始事件序号绑定，不重写历史。

### `GET /api/forgeproof/runs/:runId/result`

返回统一 Result ViewModel：

```json
{
  "data": {
    "run": {},
    "finalArtifact": {},
    "rounds": [],
    "repairs": [],
    "longRun": {},
    "proof": {},
    "passport": null
  }
}
```

`passport=null` 表示尚未同步或发布，不得在前端替换成模拟对象。

### `POST /api/forgeproof/runs/:runId/reverify`

调用 EvoForge 已有 Verify/Playwright 回归链对冻结 final artifact 创建一次新的验证尝试：

```json
{
  "scope": "FINAL_REGRESSION",
  "reason": "JUDGE_REPLAY"
}
```

返回新 `verificationAttemptId`。该尝试追加不可变事件，不修改旧 TestRun 或旧 Snapshot。BPP 只记录它生成的新 EvidenceEvent/ClaimEdge；不宣称由 BPP Playwright runner 执行。

### `POST /api/forgeproof/runs/:runId/sync`

服务端或管理员调用，将合法 Proof 写入 outbox。重复请求返回同一个 projection 状态。

### `POST /api/forgeproof/runs/:runId/finalize`

仅在 Run 终止、ProofRun 完成后可调用。它执行一次 Run 级 sign-off，并驱动 BPP Claim decision/compile/Snapshot；不提供逐轮手工改证据功能。若 Claim 为 `INCOMPLETE/FAIL`，finalize 必须失败关闭。

### `GET /api/forgeproof/proof/:runId/metrics`

供 BPP `http_json_metric_v1` 读取。响应只来自 Validator 的已哈希 Proof。Gateway 必须先读取当前 Manifest，对其 canonical JSON bytes 重算 SHA-256，并与 `proof.manifestHash` 完全一致；旧 Manifest 的 Proof 或其他 Manifest 的 Proof 一律返回 `422 MANIFEST_INVALID`：

```json
{
  "run_id": "run_01",
  "manifest_hash": "64-hex",
  "source_mode": "LIVE",
  "proof_valid": 1,
  "autonomous_rounds": 3,
  "human_events_between_rounds": 0,
  "asset_regeneration_count": 1,
  "code_repair_count": 1,
  "unattended_minutes": 63,
  "final_gate_passed": 1,
  "autonomous_loop_claim_pass": 1,
  "multimodal_asset_repair_claim_pass": 1,
  "interaction_code_repair_claim_pass": 1,
  "long_run_stability_claim_pass": 1
}
```

该响应由 Proof API 的单一序列化器生成，不在 Gateway 重复实现 Claim 规则。`OFFLINE_FIXTURE` 的 `final_gate_passed` 和全部 `*_claim_pass` 永久为 `0`；LIVE/录制真实 Run 也只有在 `proof_valid=1` 且对应 Claim 为 `PASS` 时才输出 `1`。

### `POST /api/forgeproof/demo/reset`

只在 Demo 环境启用。重建演示数据库、projection journal 和缓存选择，但不修改冻结真实 Run 文件。调用需要本地管理员 token，响应包含 reset ID 和健康检查结果。

## 3. 内部 Manifest ingest

### `POST /internal/forgeproof/runs/:runId/ingest`

请求：

```json
{
  "manifestPath": "runs/run_01/run-manifest.v1.json",
  "expectedChainHead": "64-hex",
  "expectedEventCount": 42
}
```

处理顺序：

1. 解析并验证 JSON Schema。
2. 验证路径没有越界。
3. 重新计算所有 artifact hash。
4. 验证事件序号、prev hash、chain head 和长度。
5. 验证状态转换与终态。
6. 验证 Finding/Repair/Rerender/Regression 因果链。
7. 对完整 Manifest 的 canonical JSON bytes 计算 `manifest_hash`，生成 `forgeproof-proof.v1.json`。
8. Gateway 再次绑定当前 Manifest 与该 hash 后，原子更新 projection journal。

任一步失败时不进行 BPP 写入。

## 4. BPP 现有 API 映射

冻结基线：`8e83fa9dda72b5a509b39457155eac45da4cebcb`。

| 顺序 | BPP 接口 | ForgeProof 输入 | 幂等策略 |
|---:|---|---|---|
| 1 | `POST /api/projects` | 一个统一 ForgeProof 项目 | 本地保存 project ID |
| 2 | `POST /api/contracts` | 冻结需求和可计算 criteria | `run_id + requirement_hash` |
| 3 | `POST /api/test-specs` | 四个核心 Claim 的 metric 断言 | criterion + rule version |
| 4 | `POST /api/contracts/:id/freeze` | 空 body | BPP 自带幂等 |
| 5 | `POST /api/builds/import` | final build/deployment | repo+SHA 或 FROZEN_SEED |
| 6 | `POST /api/events` | 脱敏的轮次与因果事件 | `clientRequestId=event_hash` |
| 7 | `POST /api/tests/:specId/run` | final build ID | spec/build 对唯一 |
| 8 | `GET /api/test-runs/:id` | 轮询结果 | 只读 |
| 9 | `POST /api/claims/draft` | criterion + final build | 本地保存 claim ID |
| 10 | `POST /api/claim-edges` | Event/TestRun 支撑关系 | edge logical key |
| 11 | `POST /api/claims/:id/decision` | Run 结束后一次 sign-off | 只提交一次 |
| 12 | `POST /api/claims/:id/compile` | 空 body | BPP input digest 幂等 |
| 13 | `POST /api/snapshots` | Project/Contract/Build | 发布后保存 slug |
| 14 | `GET /p/:slug` | 公开快照 | 只读 |

关键约束：TestSpec 必须在 Contract freeze 前创建；相同 spec/build 的 BPP TestRun 不会重新联网执行，因此现场重验创建 EvoForge 新验证尝试，而不是修改旧 TestRun。

## 5. BPP 对象字段映射

### Project

```json
{
  "title": "ForgeProof 验真进化场",
  "problem": "AI 前端生成后的验收、修复与外部信任",
  "affectedUser": "青少年 AI Builder",
  "clientAlias": "Builder",
  "repositoryUrl": "FORGEPROOF_REPOSITORY_URL",
  "deploymentUrl": "FORGEPROOF_DEPLOYMENT_URL",
  "dataMode": "SYNTHETIC"
}
```

涉及真实用户数据时只有配置了合规 consent record 才使用 `CONSENTED`；Fixture 和匿名 Run 不冒充真实 consent。

### Contract Criteria

四个 BPP criteria 读取 Proof API 已判定的单一 Claim metric：

```text
autonomous_loop_claim_pass == 1
multimodal_asset_repair_claim_pass == 1
interaction_code_repair_claim_pass == 1
long_run_stability_claim_pass == 1
```

权威规则如下：

- Autonomous Loop：`autonomous_rounds >= 3` 且 `human_events_between_rounds == 0`。
- Multimodal Asset Repair：至少一个素材修复具有新旧不同的 artifact hash，并由指向新 artifact 的 `PASS` regression 闭环。
- Interaction Code Repair：至少一个代码修复已由 `PASS` regression 闭环，并且整个 Run 的 `final_gate_passed == 1`；final gate 未通过时不得提前 `PASS`。
- Long Run Stability：`unattended_minutes >= 60` 且 `human_events_between_rounds == 0`，同时至少保存一个 checkpoint 和一个原始 metric-series sample。分钟数由首尾原始事件时间重算，声明值、拼接日志或改写时间戳不构成证据；checkpoint 的 requirement hash 必须保持一致，存在 recovery event 时还必须可追溯到既有 checkpoint。

以上 Claim metric 还同时受 `proof_valid == 1` 和非 Fixture 数据模式约束。BPP 只消费结果，不在另一处复制或放宽判定逻辑。

### Build

- 有真实 Git 40 位 SHA：`source=GITHUB`，使用真实 repository URL 和 commit。
- 只有本地冻结产物：`source=FROZEN_SEED`，明确显示不是 GitHub 验证 Build。
- 不将 64 位 artifact hash 截断或伪装成 Git commit。

### Event

EvoForge 的细粒度事件映射到 BPP 支持的 EventType；原始 event type 放在脱敏 metadata 中。未知类型进入 `UNMAPPED_EVENT` 错误，不做强制类型转换。

## 6. Projection Journal 与 outbox

投影键：

```text
sha256(run_id + manifest_hash + target_type + logical_key)
```

状态：

```text
PENDING -> SENDING -> ACKNOWLEDGED
                  -> RETRYABLE -> PENDING
                  -> DEAD_LETTER
```

规则：

- 发送前落盘 `PENDING`，确认远端 ID 后原子写 `ACKNOWLEDGED`。
- 请求超时后先查询 BPP state，再判断是否重试。
- 指数退避加 jitter，并设置最大尝试次数。
- 同一 projection key 不得产生两个远端逻辑对象。
- 进程重启从 journal 恢复，不扫描页面状态猜测进度。
- dead letter 在 Result 页显示，不得静默忽略。

## 7. 错误与降级

| 错误 | HTTP | 行为 |
|---|---:|---|
| 输入超长 | 400 | 不创建 Run |
| Manifest 不合法 | 422 | Proof INVALID，不同步 |
| Artifact hash 不符 | 422 | 中止并标记篡改/损坏 |
| BPP 超时/5xx | 202 | outbox 等待，Proof 不显示已发布 |
| 重复同步 | 200 | 返回已有 projection |
| 未完成 Claim finalize | 409 | 不生成 Snapshot |
| Evo provider 不可用 | 503 | checkpoint/ESCALATE，保留真实失败 |
| Replay 超时 | 504 | 新尝试 ERROR，不改旧历史 |
