# 500 Agent 并发编排方案

## 1. 定义与边界

本方案支持最多 500 个具有独立 `task_id`、输入、输出、租约和审计记录的逻辑 Agent 节点。它不等同于已经验证 500 个物理进程或 500 个同时活跃模型请求。

实际活跃并发由以下最小值决定：

```text
min(global limit, provider rate limit, process limit,
    worktree capacity, cost budget, merge capacity)
```

在完成 50、100、250、500 的阶梯压测前，对外只能表述“控制面支持 500 个逻辑 Agent”。实际并发宣传使用压测得到的峰值。

该编排层主要用于五小时开发、测试、反例和材料审查，不作为产品强行增加的第三套用户功能。

## 2. Provider

### Codex Provider

- 所有 Codex Worker 按项目负责人要求记录为 `gpt-5.6-sol`。
- 一个 Codex 会话最多创建 3 个直接子智能体。
- 通过递归任务树扩大总任务数，但全局调度器控制总租约和深度。
- 父节点负责拆分、验收和汇总，不能只转发相同 Prompt。

### Claude CLI Provider

- 通过本地 Claude CLI 分发任务。
- 路由到用户提供的 `step-explore` 私有预览模型。
- 实际模型必须通过 CLI 元数据或服务端遥测验证；不能仅根据配置字符串声明。
- 私有 endpoint、token、系统 Prompt 和未公开元数据不进入仓库。
- 启动前执行版本、认证、模型、JSON 输出和超时 Smoke Test。
- Provider 不可用时退出调度池，不阻断 ForgeProof 核心 Demo。

Provider 抽象：

```ts
interface AgentProvider {
  probe(): Promise<CapabilityReport>;
  submit(task: AgentTask, signal: AbortSignal): Promise<AgentResult>;
  stream(taskId: string): AsyncIterable<AgentEvent>;
  cancel(taskId: string): Promise<void>;
  estimateCost(task: AgentTask): Promise<CostEstimate>;
}
```

## 3. Codex 三叉递归树

理论容量：

```text
Depth 0:   1
Depth 1:   3
Depth 2:   9
Depth 3:  27
Depth 4:  81
Depth 5: 243
累计:    364
Depth 6: 只发放剩余 136 个租约
总计:    500
```

每个节点只能通过调度器领取 child lease。达到全局 500 后，任何节点都不得继续递归创建。父子关系必须无环，每个非根任务只有一个父任务。

## 4. Task Envelope

机器可读 Schema 位于 [`../schemas/task-envelope.v1.schema.json`](../schemas/task-envelope.v1.schema.json)。关键字段：

```json
{
  "schemaVersion": "forgeproof.task-envelope.v1",
  "taskId": "A5-E2E-017",
  "parentTaskId": "A5-E2E",
  "depth": 4,
  "provider": "CODEX",
  "model": "gpt-5.6-sol",
  "kind": "TEST",
  "baseSha": "40-char-sha",
  "readSet": ["integration/forgeproof/**"],
  "writeScope": [],
  "acceptance": ["three-round-run-is-verifiable"],
  "deadlineAt": "ISO-8601"
}
```

每个 AgentResult 必须包含状态、摘要、读取/修改文件、命令、测试结果、证据路径、风险、child IDs、用量、时间和输出 hash。

## 5. 500 节点分配

| 队列 | 节点数 | 职责 |
|---|---:|---|
| 控制面与架构审查 | 12 | DAG、租约、预算、边界决策 |
| Schema 与 BPP 集成 | 72 | Schema、映射、API 反例 |
| 测试与证据验证 | 160 | Unit、Integration、E2E、Fixture 审核 |
| Red Team 与故障注入 | 96 | 篡改、乱序、断网、竞态、泄密 |
| UI、Demo 与可访问性 | 80 | 多视口、连续旅程、录屏复核 |
| 双赛道合规与文档 | 40 | 每项规则到证据映射 |
| Retry/Reserve | 40 | 失败重试与交叉复核 |
| **合计** | **500** | |

## 6. 写入 Lane 与 worktree

500 个 Agent 不能直接争写同一工作区。最多 8 个 Lane 具有代码写权限：

| Lane | 唯一写入范围 |
|---|---|
| A0 Integration Owner | 根配置、Schema 入口、主路由、最终合并 |
| A1 Manifest | Schema、Validator、哈希链 |
| A2 Evo Adapter | EvoForge 导出适配 |
| A3 BPP Sync | Client、Projector、outbox |
| A4 Unified Shell | 首页、Run 页、Result 页、分享页 |
| A5 Test | Unit、Integration、E2E、Fixture |
| A6 Reliability | 启动、部署、reset、恢复 |
| A7 Demo/Docs | README、Demo、提交材料 |

约束：

- 一个 Writer 任务对应独立 branch + worktree。
- 同一时刻一个路径只有一个 Owner。
- 只读 Agent 的输出写入任务存储，不进入源码目录。
- 根锁文件、共享 Schema 和主路由只由 A0 修改。
- Claude CLI 和 Codex 可以交叉审查同一问题，但只有一个 Writer。
- 冲突不能自动任选一边，必须返回 Boundary Owner。

## 7. 调度状态机

```text
QUEUED -> LEASED -> RUNNING -> OUTPUT_VALIDATION
-> TESTING -> READY_TO_MERGE -> MERGED

RUNNING -> RETRYABLE -> QUEUED
RUNNING -> BLOCKED
TESTING -> REJECTED
任意非终态 -> CANCELLED
```

租约包含 TTL 和 heartbeat。断线或进程退出后调度器回收租约，但已有 patch 和日志保留；新的替代 Agent 只能在旧租约失效后获得同一路径写权限。

## 8. Merge Queue

```text
Patch submitted
-> ownership check
-> secret scan
-> diff size check
-> replay on latest integration SHA
-> lane tests
-> integration smoke
-> owner review
-> non-squash merge
-> post-merge smoke
```

- 不允许 Agent 直接 push `main`。
- 非机械 patch 超过 400 行应拆分。
- 修改未授权路径自动拒绝。
- 每个 patch 保存 base SHA、diff hash、测试命令和回滚说明。
- 保留真实作者、模型、分支来源和时间，不通过历史重写规避规则。

## 9. 压测证据

### 逻辑 Fan-out

通过条件：

- 500 个唯一 task ID。
- 每个节点直接 children 不超过 3。
- 无环、无孤儿、无重复终态。
- Retry 不产生重复 patch 或 BPP 对象。
- 每项输出具有输入/输出 hash。

### 真实模型并发

每个 Worker 执行不同的真实只读任务。记录：

```text
provider_request_id, worker_id, accepted_at,
first_token_at, last_token_at, finished_at,
provider, reported_model, task_hash, output_hash, exit_code
```

使用 `[first_token_at, last_token_at]` 的最大区间重叠计算真实并发，不使用进程存活时间。只有峰值为 500、至少 95% 有效结果、Provider 与本地日志可对账且没有密钥泄漏时，才表述“实测 500 并发”。否则表述为“500 逻辑任务，实测峰值 N”。

## 10. 成本与稳定性

- DAG 去重，相同 task hash 复用已验证结果。
- 依赖未完成前不创建下游 Agent。
- Writer 数量恒定受限，大规模节点主要做只读反例。
- Provider 设独立 token、请求、时间和费用预算。
- 连续相同错误触发 circuit breaker。
- 到达总预算后取消未开始任务，不杀死正在写原子产物的任务。
- Phase B 执行并发压测时使用独立 Runner，不抢占 EvoForge 60 分钟 Run 和现场 Demo 资源；Phase A 不预留或伪装尚不存在的 Live Run。

## 11. 答辩边界

500 Agent 是实现效率与工程控制的证据，不是 ForgeProof 的核心用户价值。评委面前先展示“独立 Verify 驱动真实修复，并自动形成版本证据”，只有被问到开发效率、长跑或团队能力时再展示 Agent DAG 和实测报告。
