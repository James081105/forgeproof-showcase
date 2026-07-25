# 风险、降级与回滚

## 1. 风险矩阵

| 风险 | 概率 | 影响 | 预警信号 | 预防 | 应急 |
|---|---|---|---|---|---|
| EvoForge 状态链仍未完成 | 高 | 极高 | `completionRevision` 为 `null`；无可复验 Live Run | Phase A 只做 Fixture-backed 融合；提前冻结 RunSource 契约 | 保持 `OFFLINE_FIXTURE`，不发布完成 Claim；截止前仍未完成则比赛发布 No-Go |
| 官方不允许双赛道/仓库合并 | 中 | 极高 | 无书面回复 | 提前保存询问记录 | 保持 API 独立服务并如实披露 |
| 两项目拼接感 | 中 | 高 | 出现两个首页/导航 | 单一 Shell、单 run | 隐藏全部旧导航 |
| BPP API 顺序错误 | 中 | 高 | freeze 后无法建 spec | 固定调用顺序测试 | reset 空 DB 重投影 |
| BPP runner 能力被夸大 | 中 | 高 | 口播称 BPP 跑 Playwright | 区分 ProofRun/Reverify | 改用 Evo trace 并纠正文案 |
| Manifest 语义冲突 | 中 | 高 | event type 强制 cast | 白名单映射和版本化 | UNMAPPED_EVENT 失败关闭 |
| Projector 重复写入 | 中 | 高 | 重启后对象翻倍 | projection key/journal | 停写、查询远端、修复映射 |
| API/网络不稳定 | 高 | 中 | outbox 增长 | 本地缓存、退避 | Phase A 使用 Fixture 回放；Phase B 有合格真实 Run 后使用真实回放 + 待同步状态 |
| Demo 超时 | 中 | 高 | 彩排超过 120 秒 | 105 秒冻结脚本 | 播放对应真实片段 |
| Phase B 长跑证据不满 60 分钟 | 高 | 极高 | 状态链未完成或真实时间跨度不足 | 状态链和 Live Source 通过冒烟后立即安排主 Run 与独立备份 Run | 仅使用此前同一完成 SHA 产生的合格真实 Run；没有则发布 No-Go |
| 素材重画或代码修复案例不完整 | 中 | 极高 | 缺 old/new/trace | 提前选真实 Run | 不声称对应 Gate 通过 |
| UI 指标硬编码 | 中 | 极高 | 找不到源事件 | 单一 Proof ViewModel | INVALID/INCOMPLETE |
| 私有模型现场不可用 | 中 | 高 | capability probe 失败 | 预热、Provider Adapter | 退出调度池，保留核心 Demo |
| 500 并发达不到 | 高 | 低 | Provider 限流 | 阶梯压测和预算 | 披露实测峰值 N |
| 500 Agent 写冲突 | 中 | 高 | 同路径多 patch | 8 Lane + lease | 暂停 Lane、Owner 合并 |
| Token/私有 endpoint 泄漏 | 低/中 | 极高 | bundle/log 命中 | 服务端隔离、secret scan | 撤销凭据、清史需如实说明 |
| 青少年隐私泄漏 | 低/中 | 极高 | 学校/联系方式出现 | 白名单公开字段 | 撤销 Snapshot、重新脱敏 |
| 创作者自用被说成外部调研 | 中 | 中 | 文案出现“用户们” | 固定 dogfooding 口径 | 现场纠正并展示原始记录 |
| 原功能被融合叙事削弱 | 低 | 中 | 只讲证据不讲闭环 | Demo 先写画验修 | Proof 只占最后 15 秒 |

## 2. 失败关闭原则

- 缺事件、乱序、hash 不符、路径越界：`INVALID`。
- 有真实 Run 但缺 Claim 闭环：`INCOMPLETE`。
- BPP 不可用：`PROOF_SYNC_PENDING`。
- 模型/生图/浏览器失败且不能恢复：`ESCALATE`。
- 任何情况下都不使用默认绿色、模拟 TestRun 或模型自评覆盖失败。

## 3. 故障降级

| 故障 | 系统行为 | Demo 行为 | 禁止 |
|---|---|---|---|
| 多模态 API 超时 | 有限重试、checkpoint | 真实 Run 回放 | 跳过 Verify 后 ACCEPT |
| 生图 API 失败 | 保留旧素材并重试 | 展示既有真实重画 | placeholder 显示通过 |
| Playwright 崩溃 | 重启一次，从 checkpoint 恢复 | 展示真实 trace | 用 Lint 替代 |
| BPP API 失败 | outbox + 重试 | 显示待同步 | 显示 VERIFIED |
| Manifest 损坏 | Validator 中止 | 切完整备份 Run | 猜测/补写事件 |
| 网络断开 | 本地真实缓存 | 标记 Recorded | 冒充现场推理 |
| Claude CLI 失败 | 移出 Provider 池 | 不影响核心 Demo | 虚构 step-explore 调用 |
| Codex 配额不足 | 排队/Claude 交叉审查 | 停止非 P0 任务 | 声称 500 实测并发 |
| GitHub 暂时不可用 | 本地 tag/bundle | 本地运行 | 未 push 却称已提交 |

## 4. 回滚点

### Git

```text
source-evo-dev-a47168b
source-bpp-frozen-8e83fa9
forgeproof-phase-a-foundation
forgeproof-phase-b-first-live-proofrun
forgeproof-phase-b-demo-freeze
```

不执行 `reset --hard`、历史重写或 force push 处理未知改动。BPP 原远端保持冻结；融合改动只在 ForgeProof 永久主仓库中追加。EvoForge 和 BPP 保持相邻 checkout，通过 Adapter/API 接入，不把任一上游历史复制成伪造的新起点。

### 数据

- Demo 前复制 BPP SQLite、projection journal 和 Run artifact index。
- Snapshot 不可原地编辑；错误发布使用 revoke 并创建新版本。
- outbox 恢复前先校验 manifest hash 与远端已确认 ID。

### 功能

降级顺序：

```text
关闭实时 BPP Sync
-> 保留 outbox 与本地 Proof
-> 切到真实 Run 回放
-> 关闭 500 Agent 扩展编排
-> 保留 EvoForge 单 Run + 统一本地结果页
```

## 5. 超时控制

Phase A 超时依次删除：视觉动画、筛选、语音、并发大盘、多主题分享、多项目管理和公开页非核心细节；保留 RunSource、Manifest、Validator、Projector、outbox、Fixture 标识、统一结果骨架、失败关闭和 reset。

Phase B 的三轮、素材重画、代码修复、60 分钟证据、ProofRun、统一结果页、失败标识、一键启动和 reset 是发布 Gate，不能为了赶时间删除；缺任一硬门就保持 `UNPROVEN` 并执行发布 No-Go。

最后 30 分钟禁止升级依赖、改 Schema、改 BPP 核心、增加页面或 Agent 类型、重做数据库迁移。

## 6. 放弃首选的证据

出现以下任一事实，应停止把 ForgeProof 作为已完成融合提交，先修复或切到诚实降级：

1. 截止发布时 EvoForge 状态链仍未完成，或仍没有可固定的真实完成 SHA。
2. 完成 SHA 无法提供真实多模态、三轮、修复或长跑证据。
3. Manifest 无法从真实 Run 生成，只能手工编写。
4. BPP 无法在不修改冻结核心的情况下接收关键 Proof。
5. 官方书面确认明确禁止当前双赛道或仓库融合方式。
6. 统一 Result 仍需跳转两个首页才能完成 Demo。
7. 真人身份、反馈或未成年人数据无法在合规边界内公开。
