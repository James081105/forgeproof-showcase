# 五小时实施 Runbook

## 1. 完成定义

五小时结束时必须有：

- 一个 ForgeProof 名称、入口、CTA、用户旅程和结果页。
- 同一 `run_id` 贯穿 EvoForge、Manifest、BPP 和公开结果。
- 三轮零人工干预、一次素材重画、一次代码修复及回归。
- 成功 Run `ACCEPT` 和独立负例 `ESCALATE`。
- 60 分钟真实无人 Run、曲线、checkpoint、成本和原始日志。
- BPP Project、Contract、TestRun、Claim 和 Snapshot。
- 一键启动、reset、断网真实回放、主备视频和回滚点。

不在这五小时内重写两个核心系统。

## 2. 时间线

| 时间 | 工作 | 阶段出口 |
|---|---|---|
| 0:00–0:20 | 固定两仓 SHA、tag、端口、`.env`、Schema；立即启动新 60 分钟 Run | 基线和接口冻结 |
| 0:20–1:10 | Evo 导出、Schema Validator、哈希链、Proof 聚合 | 真实 Run 可生成 Proof JSON |
| 0:20–1:20 | BPP Client、映射、幂等、outbox | Fixture 可投影 BPP |
| 0:20–1:30 | 首页、Run 页、Result 页骨架 | 单一路径可打开 |
| 1:10–2:00 | 联调 Project -> Contract -> TestSpec -> Freeze -> Build -> TestRun | 首个真实 ProofRun |
| 2:00–2:45 | Claim、Snapshot、三轮轨迹、前后素材、diff、曲线和成本 | Result 页完整 |
| 2:45–3:25 | 幂等、篡改、缺事件、乱序、断网、重启、密钥检查 | 失败关闭通过 |
| 3:25–4:00 | 两仓回归、融合 E2E、冷启动、三次 reset | Release Candidate |
| 4:00–4:30 | 105 秒 Demo、两次彩排、主备录屏 | Demo 冻结 |
| 4:30–5:00 | README、证据索引、双赛道材料、最后启动、tag、push | 可提交版本 |

硬时间门：

- `T+20`：Schema 冻结。
- `T+90`：Manifest 生成 Proof。
- `T+120`：真实 BPP ProofRun。
- `T+165`：统一 Result 有真实三轮。
- `T+210`：P0 故障测试通过。
- `T+240`：功能冻结。
- `T+285`：最后一次干净启动。
- `T+300`：远端提交完成。

## 3. 并行 Lane

| Lane | 工作 | 验收 |
|---|---|---|
| A0 Integration Owner | 接口、Schema、根配置、合并 | 无边界冲突 |
| A1 Manifest | 导出、Validator、Proof | 篡改/缺失失败关闭 |
| A2 Evo Adapter | Run 启动与事件读取 | 同一 run ID |
| A3 BPP Sync | API、幂等、outbox | 首次与重复同步通过 |
| A4 Shell | 首页、Run、Result、公开页 | 无第二入口 |
| A5 QA | Unit、E2E、故障和隐私 | P0 Gate 全绿 |
| A6 Reliability | install/dev/reset/health/recovery | 三次冷 reset |
| A7 Demo/Docs | 真实证据、视频、提交材料 | 105 秒冻结脚本 |

最多 8 个 Lane 写代码。500 逻辑 Agent 主要用于只读审查、反例、复现和交叉验证。

## 4. 第一小时具体顺序

1. 读取权威 Evo 完成 SHA 与 BPP 冻结 SHA。
2. 创建 `pre-fusion-evo-*`、`pre-fusion-bpp-*` 和 integration branch。
3. 锁定 `run-manifest.v1` 与 `proof.v1`。
4. 确定一个真实三轮 Run 和一个 ESCALATE 负例。
5. 启动新的 60 分钟 Run，和融合开发并行。
6. A1 用真实 Run 做 golden manifest。
7. A3 只接 BPP 现有 API，不改 BPP runner/compiler。
8. A4 先做 Result 首屏，所有值都来自 ViewModel。
9. A5 立即写篡改、重复投影和 token 泄漏反例。
10. A0 在 20 分钟冻结接口，之后变更必须走 ADR。

## 5. 实施命令目标

最终主仓库应提供：

```powershell
pnpm forgeproof:install
pnpm forgeproof:verify
pnpm forgeproof:reset
pnpm forgeproof:dev
pnpm forgeproof:demo
```

一键启动顺序：校验 Node/pnpm -> 固定 SHA -> 环境变量 -> 安装依赖 -> 数据库 -> 服务 -> healthcheck -> 输出唯一 URL。现场不执行依赖升级。

## 6. 500 Agent 使用方式

### 开发期间

- 先创建任务 DAG，再分配 Agent，不用相同 Prompt 广播 500 次。
- 每个 Codex 会话最多 3 个直接子 Agent；递归层由全局 lease 限制。
- Codex 节点记录 `gpt-5.6-sol`。
- Claude CLI 节点使用经探测的私有 `step-explore` Profile。
- 所有 Writer 在独立 branch/worktree，只有 Integration Owner 合并。
- Claude 与 Codex 可交叉审查，但同一路径只能有一个 Writer。

### 优先投放任务

- 160 个测试与 Fixture 审查。
- 96 个篡改、断网、乱序、竞态和泄密反例。
- 80 个多视口、UI 重叠、Demo 和文案核查。
- 72 个 Schema/BPP API 映射反例。
- 40 个双赛道证据逐项检查。
- 剩余节点用于控制面和失败重试。

### 500 并发不是 P0 阻断项

如果 Provider 配额或机器限制导致实测峰值低于 500，核心 ForgeProof 仍可提交，但材料必须写“500 个逻辑任务，实测峰值 N”。不得让压测抢占 60 分钟 Run 或 Demo 资源。

## 7. Go/No-Go

### Go

- 权威 SHA 可追溯。
- 干净环境一条命令启动。
- 真实 Run 可从 Manifest 投影到 Snapshot。
- 三轮、重画、代码修复、回归和 ACCEPT 证据齐全。
- 负例覆盖 ESCALATE。
- 60 分钟原始日志和曲线可重新计算。
- BPP 同步幂等并有 outbox。
- 统一页面无第二入口。
- 三次 reset 和断网降级通过。
- 私钥、TEAM token、私有 endpoint 不在仓库或前端。

### No-Go

- 长跑日志由拼接或修改时间戳构造。
- UI 指标硬编码或无法反查事件。
- 人工在三轮之间修改代码、Prompt 或素材。
- BPP 失败仍显示 VERIFIED。
- Fixture 冒充真实模型 Run。
- 两个旧首页或两个主 CTA 仍可见。
- 提交仓库缺运行代码、证据索引或一键启动。

500 压测失败只阻断“实测 500 并发”宣传，不阻断产品核心提交。

## 8. 超时裁剪

依次删除：动画、高级筛选、语音、并发控制台高级可视化、多主题分享、多项目列表和公开页非核心细节。

绝不删除：唯一入口、三轮、素材重画、代码修复、真实长跑、ProofRun、统一结果页、失败关闭、断网真实回放、reset 和一键启动。

若 `T+120` 未打通 BPP，停止所有视觉优化，只保留 proof metrics、outbox、四个 Claim 和 Result。若 `T+210` 失败关闭仍不通过，不发布 Snapshot，改为诚实演示本地 Proof 与待同步状态。
