# 系统架构

## 1. 架构目标

ForgeProof 必须同时满足四个条件：

1. 不改写 EvoForge 和 BPP 的核心职责。
2. 同一 `run_id` 贯穿运行、证据和公开结果。
3. 缺证据时失败关闭，不用 UI 或模型总结补齐事实。
4. 允许在五小时内实现、测试和回滚。

## 2. 组件边界

```mermaid
flowchart LR
  UI["ForgeProof Shell"]
  GW["ForgeProof Gateway"]
  EVO["EvoForge\n写 / 画 / 验 / 修"]
  STORE["Run Artifact Store"]
  AGG["Manifest Projector"]
  VAL["Integrity Validator"]
  PROOF["Proof Metrics API"]
  SYNC["BPP Sync Worker"]
  BPP["Build Passport Pro"]
  ORCH["Agent Orchestrator"]
  OBS["Logs / Metrics / Audit"]

  UI --> GW --> EVO --> STORE
  STORE --> AGG --> VAL
  VAL --> PROOF --> UI
  VAL --> SYNC --> BPP --> UI
  ORCH --> AGG
  ORCH --> SYNC
  ORCH --> OBS
  GW --> OBS
  SYNC --> OBS
```

| 组件 | 唯一职责 | 明确不做 |
|---|---|---|
| ForgeProof Shell | 唯一入口、Run 进度、成品、轨迹和护照 | 不生成验证结论 |
| EvoForge Adapter | 创建 Run、读取事件和产物 | 不改变状态机 |
| Manifest Projector | 确定性投影原始事件 | 不补造缺失事件 |
| Integrity Validator | 校验 Schema、哈希、顺序和因果链 | 不将无效 Run 标成通过 |
| Proof Metrics API | 从 Manifest 重新计算断言 | 不接受浏览器提交的通过值 |
| BPP Sync Worker | 映射 BPP 对象、幂等同步与恢复 | 不成为第二个 Verify |
| Agent Orchestrator | 分解任务、租约、限流、审查和合并 | 不允许共享目录无序写入 |

## 3. 运行时数据流

当前先实现相同接口下的两种 Run Source：

```ts
interface EvoRunSource {
  startRun(input: RequirementInput): Promise<RunHandle>;
  events(runId: string): AsyncIterable<EvoEvent>;
  manifest(runId: string): Promise<RunManifest>;
}

class FixtureRunSource implements EvoRunSource {}
class LiveEvoRunSource implements EvoRunSource {}
```

- Phase A 只启用 `FixtureRunSource`，所有页面永久显示 `OFFLINE_FIXTURE`。
- Phase B 在 EvoForge 完成后启用 `LiveEvoRunSource`。
- 两种 Source 经过同一 Validator、Projector、BPP Sync 和 Result ViewModel，防止状态链完成后重写融合层。

以下时序图是 Phase B 的发布目标，不表示当前已可运行：

```mermaid
sequenceDiagram
  participant U as Builder
  participant F as ForgeProof
  participant E as EvoForge
  participant V as Validator
  participant S as BPP Sync
  participant B as BPP

  U->>F: ≤100 字需求 + 一句风格
  F->>E: start(run_id, requirement, style)
  E->>E: 写、画、验、修，至少三轮
  E-->>F: events + artifacts + terminal
  F->>V: run-manifest.v1
  alt Manifest valid
    V-->>F: proof.v1
    F->>S: enqueue(proof)
    S->>B: Project -> Contract -> TestRun -> Claim
    B-->>F: Snapshot
  else Manifest invalid
    V-->>F: validation errors
    F-->>U: INVALID / INCOMPLETE
  end
  F-->>U: final app + trace + proof
```

所有跨系统关联都使用显式 ID，不以文件名、时间接近或项目标题模糊匹配。

## 4. 运行状态与展示状态

EvoForge 终态：

- `ACCEPT`：确定性 Gate 满足。
- `ESCALATE`：预算、能力、供应商或证据条件不满足。

ForgeProof Proof 状态：

- `VALID`：Manifest、文件和因果链完整。
- `INVALID`：篡改、缺失、乱序或不合法状态转换。
- `INCOMPLETE`：运行真实但不足以支持某个 Claim。
- `PROOF_SYNC_PENDING`：本地 Proof 有效，BPP 尚未确认。
- `PUBLISHED`：BPP Snapshot 已生成。

`ACCEPT` 不自动等于 `PUBLISHED`；BPP 中断时仍应诚实显示同步等待。

## 5. 数据所有权

| 数据 | 事实源 | 另一侧如何使用 |
|---|---|---|
| 状态、轮次和事件哈希 | EvoForge Run 目录 | Projector 只读 |
| 代码、素材、截图和 trace | EvoForge Artifact Store | BPP 保存引用、摘要和 hash |
| Verify、Finding、Repair、Regression | EvoForge | BPP Event/TestRun/ClaimEdge |
| Project、Contract、TestSpec | BPP | Manifest 引用 ID/hash |
| Build、TestRun、Claim、Snapshot | BPP | ForgeProof 结果页读取 |
| 跨系统 ID | ForgeProof projection journal | 两边都不反向猜测 |

## 6. 仓库与部署选择

### 推荐提交结构

`AdventureX-Ciallo/forgeproof` 是统一开发和最终提交主仓库。当前结构：

```text
forgeproof/
├── apps/forgeproof-shell/             # 唯一用户入口
├── services/proof-api/                # Validator 与 Proof metrics
├── services/bpp-sync/                 # Projector、journal、outbox
├── packages/contracts/                # Manifest/Proof/Task 类型
├── packages/evo-adapter/              # Fixture 与 Live RunSource
├── packages/agent-orchestrator/       # 500 逻辑任务控制面
├── integration/tests/                 # 融合与故障 E2E
├── fixtures/offline/                  # 只允许 OFFLINE_FIXTURE
├── scripts/                           # install/dev/reset/demo/verify
└── docs/
```

开发期间 EvoForge 与 BPP 保持相邻 checkout，分别通过 `EVOFORGE_DIR=../evoforge-q4` 和 `BPP_DIR=../build-passport-pro` 接入。`build-passport-pro` 是 detached 到 `8e83fa9dda72b5a509b39457155eac45da4cebcb` 的冻结 worktree；这样状态链可以独立推进，BPP 继续冻结，ForgeProof 不复制或污染上游历史。

最终打包采用 subtree、submodule 或独立服务需等待官方书面规则，但任何选择都不会把主仓库重新切回 EvoForge，也不会 rebase、squash、force-push 或伪造赛期 Commit。

### 最低风险部署

```text
ForgeProof Shell :4173
ForgeProof API   :4174
EvoForge Worker  :4310
BPP API          :1101
BPP Web          :4175 (仅调试，不进入主旅程)
SQLite + Run Artifact Volume
```

现场优先在同一台机器本地运行，避免云服务成为唯一依赖。线上部署可使用单实例 API、持久卷和独立 Evo worker，但不是五小时版的阻断项。

## 7. 安全边界

- `BPP_TEAM_TOKEN`、`STEPFUN_API_KEY` 和私有模型配置只进入服务端进程。
- 公共页面只读取白名单字段，不输出原始 Prompt、绝对路径、未脱敏日志或用户隐私。
- Artifact 引用必须是 Run 根目录内的相对路径；拒绝绝对路径、`..` 和符号链接越界。
- Projector 在读取文件时重新计算 SHA-256，不信任 Manifest 自报的 hash。
- TEAM token 不允许进入 Vite/React 环境变量、浏览器 bundle 或截图。
- 私有预览模型的 endpoint、token、系统 Prompt 和内部元数据不提交 Git。

## 8. 可观测性

所有服务统一记录：

```text
run_id, event_id, projection_key, agent_task_id,
provider, reported_model, state, round, duration_ms,
input_tokens, output_tokens, image_calls, estimated_cost,
retry_count, checkpoint_id, result_hash
```

核心告警：

- outbox 最老等待时间。
- Manifest 校验失败率。
- BPP 5xx/timeout。
- Verify 到 Repair 的孤立 Finding。
- 多轮 Contract hash 漂移。
- Agent 租约超时与双 Writer 尝试。
- 单 Run 成本超限和连续相同错误。

## 9. 回滚能力

四层回滚点：

1. 两个源仓库的固定 SHA 和本地 annotated tag。
2. ForgeProof 融合前、首个 ProofRun、Demo Freeze 三个 tag。
3. BPP 数据库、projection journal 和 Run 目录快照。
4. `FORGEPROOF_INTEGRATION_ENABLED=false` 功能开关。

关闭融合层后，两个原系统仍可按原命令运行；回滚不删除原始 Run 或重写 BPP 不可变对象。
