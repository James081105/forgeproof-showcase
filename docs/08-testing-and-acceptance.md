# 测试与验收

> **当前状态（2026-07-25）**：Phase A 的 Schema、Fixture、Validator、Projector、journal/outbox、持久 Runtime、统一 ViewModel、recorded bundle 接入机制和桌面/移动 Playwright E2E 属于 `IMPLEMENTED`。这只表示 hash 绑定的实现测试存在。Live EvoForge、真实三轮、`ACCEPT`/`ESCALATE`、素材重画、代码修复、60 分钟无恢复运行、真实回放和隐藏卡仍是 `BLOCKED` 或 `UNPROVEN`。

验收台账同时记录三个字段：`implementationStatus`、`evidenceStatus`、`acceptanceStatus`。`IMPLEMENTED` 不等于 `REAL_EVIDENCE`；`OFFLINE_FIXTURE`、`TEST_FIXTURE`、`NON_COMPETITION` 和截图回归只能支撑实现层。缺少证据文件路径或 SHA-256 时，机器校验直接失败。

## 1. 测试层级

### Unit

- JSON Schema、canonical JSON、hash 和路径约束。
- 状态转换、轮次计数、人工事件计数。
- Finding/Repair/Regression 因果链。
- Proof 指标重算和 Claim 规则。
- projection key、重试分类和 outbox 状态机。

### Integration

- Phase A：Fixture Run -> Manifest -> Proof；Phase B：Live Evo Run -> Manifest -> Proof。
- Proof -> BPP Project/Contract/TestSpec/Build/TestRun/Claim/Snapshot。
- BPP 部分成功后的恢复。
- Result ViewModel 与公开 Snapshot。
- Codex/Claude task envelope、lease 和 merge queue。

### E2E

- Phase A：合法需求到 Run、Result、公开投影和三次 reset 的正式 Runtime 连续路径。
- Phase A：桌面与移动视口的超长输入拒绝、横向溢出、重叠、空白和错误路由检查。
- Phase B：合法需求到真实 `ACCEPT` 或 `ESCALATE` 的连续路径。
- 真实素材重画和交互修复案例。
- 成功 ACCEPT 与失败 ESCALATE。
- 60 分钟 Run 导入和曲线反查。
- `/demo/reset`、断网回放和公开验证。

### Adversarial

- 事件删除、乱序、重放、分叉和尾部截断。
- Artifact 被替换、路径越界和符号链接逃逸。
- Proof API 伪造前端值。
- BPP 超时、重复响应、部分成功和 5xx。
- token 进入 bundle、日志、截图或公开 Snapshot。
- 两个 Agent 同时领取同一路径写租约。

## 2. 数据契约测试矩阵

| 用例 | 期望 |
|---|---|
| 合法 Manifest | Schema 与语义 Gate 通过 |
| 未知 Schema 版本 | 拒绝 |
| requirement 超过 100 字 | 创建 Run 前拒绝 |
| implemented 状态缺一项 | 状态覆盖 Claim 失败 |
| ACCEPT 和 ESCALATE 同时出现 | 拒绝 |
| 成功 Run 声称 12 visited states | 拒绝或降为无效口径 |
| rounds 少于 3 | Autonomous Loop 失败 |
| human event 位于两轮之间 | Autonomous Loop 失败 |
| old/new artifact hash 相同 | Repair Claim 失败 |
| finding 没有截图/trace | Claim INCOMPLETE |
| regression 指向旧 Build | Claim INCOMPLETE |
| 文件 hash 与 Manifest 不同 | INVALID |
| 事件 prev hash 错误 | INVALID |
| chain head 正确但长度不符 | INVALID |
| 路径包含 `..` | 拒绝 |
| mode 为 Fixture | UI 永久显示 Fixture |

## 3. BPP 投影测试

- TestSpec 在 Contract freeze 前创建。
- Contract freeze 后禁止改 criteria。
- `run_id + manifest_hash + logical_key` 重放不重复创建。
- 同一 spec/build 不被错误宣称重新联网运行。
- GITHUB Build 使用真实 40 位 SHA；FROZEN_SEED 明确标记。
- BPP 5xx 后 outbox 可恢复。
- 请求超时但远端已成功时不重复创建。
- TestRun FAIL/ERROR 时 Claim 不变绿。
- Claim decision 只发生在 Run 结束后。
- Snapshot 发布后旧 Snapshot 不被修改；撤销使用 BPP revoke。

## 4. Agent 编排测试

- 全局逻辑节点不超过 500。
- 每个 Codex 节点直接子节点不超过 3。
- DAG 无环且每个非根节点只有一个父节点。
- 租约超时后回收，旧 Writer 不能继续提交。
- 同一路径同时只有一个 Writer。
- Claude CLI capability probe 失败时移出调度池。
- Provider 报告模型与配置不一致时任务失败关闭。
- 任务结果不符合 Schema 时不能进入 Merge Queue。
- 达到成本预算后停止创建下游任务。
- 压测实际峰值用 first/last token 重叠计算。

## 5. Given/When/Then 验收标准

第 1–3、15–24、28、30–36 条可由 Phase A 的 Fixture/替身验证实现结构和失败行为，统一标记为 `[IMPLEMENTED]`；第 4–14、25–27、29 条必须在 Phase B 用真实完成 SHA 与真实 Run 重跑。Fixture 通过不提升对应真实能力状态。

1. **[IMPLEMENTED] Given** 首次访问首页，**When** 页面加载，**Then** 只显示 ForgeProof、两个输入字段和一个主 CTA。
2. **[IMPLEMENTED] Given** 需求超过 100 字，**When** 提交，**Then** 前端和服务端均拒绝创建 Run。
3. **[IMPLEMENTED] Given** 合法需求和风格，**When** 开始进化，**Then** 全流程只创建一个 `run_id`。
4. **[BLOCKED] Given** Run 已开始，**When** 三轮执行，**Then** 轮间人工事件计数保持为零。
5. **[BLOCKED] Given** 独立 Verify 检查首轮截图，**When** 发现素材跑题，**Then** 产生带截图和素材引用的结构化 Finding。
6. **[BLOCKED] Given** 素材 Finding，**When** TRIAGE，**Then** 系统自主选择 `REGENERATE_ASSET` 或 `BOTH`。
7. **[BLOCKED] Given** 重画完成，**When** 下一轮渲染，**Then** 新旧素材 hash 不同且 replacement edge 完整。
8. **[BLOCKED] Given** Playwright 点击按钮失败，**When** 生成 Finding，**Then** 保存 trace、失败步骤和当前 build hash。
9. **[BLOCKED] Given** 交互 Finding，**When** REPAIR，**Then** 产生代码 diff 和新的 build hash。
10. **[BLOCKED] Given** 代码修复完成，**When** REGRESSION，**Then** 对同一交互路径重新执行并保存 verdict。
11. **[BLOCKED] Given** 所有 Gate 通过，**When** Controller 终止，**Then** 成功 Run 到达 `ACCEPT`。
12. **[BLOCKED] Given** Provider、预算或证据 Gate 失败，**When** Controller 终止，**Then** 负例到达 `ESCALATE` 并保存真实原因。
13. **[BLOCKED] Given** 成功 Run，**When** 查看状态，**Then** 显示 11 个实际路径状态而非虚构 12 状态单路径。
14. **[BLOCKED] Given** 两个互斥终态的独立 Run，**When** 查看覆盖，**Then** 显示 12/12 状态实现覆盖。
15. **[IMPLEMENTED] Given** Manifest 引用 artifact，**When** Validator 运行，**Then** 从磁盘重新计算 hash。
16. **[IMPLEMENTED] Given** 事件被删除、乱序或篡改，**When** Validator 运行，**Then** Proof 为 INVALID 且不执行 BPP 同步。
17. **[IMPLEMENTED] Given** finding 缺 repair 或 regression，**When** 编译 Claim，**Then** Claim 为 INCOMPLETE。
18. **[IMPLEMENTED] Given** 合法 Proof，**When** Projector 首次运行，**Then** 按正确顺序创建 BPP 对象。
19. **[IMPLEMENTED] Given** 同一 Run 已同步，**When** Projector 再运行，**Then** 不产生重复对象。
20. **[IMPLEMENTED] Given** BPP 在同步中断，**When** 本地 Run 完成，**Then** 记录 outbox 并显示 `PROOF_SYNC_PENDING`。
21. **[IMPLEMENTED] Given** BPP 恢复，**When** outbox 重试，**Then** 从最后确认对象继续且最终一致。
22. **[IMPLEMENTED] Given** ProofRun FAIL/ERROR，**When** 读取结果，**Then** 页面不显示 VERIFIED/PUBLISHED。
23. **[IMPLEMENTED] Given** Run 已终止且 Proof 通过，**When** Owner finalize，**Then** 一次性完成 Claim decision/compile/Snapshot。
24. **[IMPLEMENTED] Given** 公开 slug，**When** 未登录浏览器访问，**Then** 可读取公开证据但不能修改原 Run。
25. **[BLOCKED] Given** 评委触发 Reverify，**When** EvoForge 完成新尝试，**Then** 追加新证据且旧 TestRun/Snapshot 不变。
26. **[BLOCKED] Given** 真实 60 分钟 Run，**When** 打开曲线任一点，**Then** 可反查原始事件、时间和成本记录。
27. **[BLOCKED] Given** 服务重启，**When** 恢复 Run，**Then** 从 checkpoint 继续且 requirement hash 不变。
28. **[IMPLEMENTED] Given** 浏览器 bundle，**When** 扫描字符串，**Then** 不含 BPP TEAM token、StepFun key 或私有 endpoint。
29. **[BLOCKED] Given** 断网，**When** 打开 Demo，**Then** 展示缓存真实 Run 并明确标记 `RECORDED_ACTUAL_RUN`。
30. **[IMPLEMENTED] Given** Demo reset 连续执行三次，**When** 每次启动，**Then** 不存在跨 Run 状态污染。
31. **[IMPLEMENTED] Given** Agent 根任务展开，**When** 创建第 501 个节点，**Then** 调度器拒绝新 lease。
32. **[IMPLEMENTED] Given** 任一 Codex 节点已有 3 个直接子节点，**When** 请求第 4 个，**Then** 调度器拒绝。
33. **[IMPLEMENTED] Given** 两个 Writer 请求同一路径，**When** 领取 lease，**Then** 只有一个成功。
34. **[IMPLEMENTED] Given** Claude CLI 未证明实际模型，**When** 任务启动，**Then** 该 Provider 不进入可用池。
35. **[IMPLEMENTED] Given** 峰值并发低于 500，**When** 生成报告，**Then** 文案输出“500 逻辑任务，实测峰值 N”。
36. **[IMPLEMENTED] Given** 105 秒 Demo，**When** 完成，**Then** 全程没有第二产品入口、第二 CTA 或切换叙事。该录屏固定为 `OFFLINE_FIXTURE` / `NON_COMPETITION`，不满足比赛真实视频或真实 Run Gate。

## 6. Phase B 发布 Gate

必须全部通过：

- 两个源 SHA 可追溯。
- Schema/fixture 校验通过。
- 两仓原测试和融合测试通过。
- 真实三轮、素材重画和代码修复证据齐全。
- 真实 60 分钟 Run 可重新计算。
- BPP 首次同步与重复同步通过。
- 篡改、断网、重启和 token 测试通过。
- 三次 reset、一次冷启动、一次预录回放通过。
- README、启动命令和证据索引可从干净 clone 复现。

## 7. 机器可核查状态索引

本节状态以基线 `f97e77c94cf0c4beb25d834c6b30aa1b1c032761` 的仓库文件为依据，精确路径与 hash 由 [`evidence/index.json`](../evidence/index.json) 记录。不把 `OFFLINE_FIXTURE`、`TEST_FIXTURE` 或 `NON_COMPETITION` 内容提升为真实运行证据。

三个状态字段只使用以下受控值，并由机器索引分别约束：

- `IMPLEMENTED`：仓库行为已由 hash 绑定的实现测试覆盖，不代表真实比赛证据。
- `REAL_EVIDENCE`：真实 Run、真人材料或官方记录同时具有可读取路径、SHA-256 和所需证据类型。
- `FAIL`：已执行或已检查，且条目要求未满足。
- `UNPROVEN`：当前没有足够证据下结论。
- `BLOCKED`：存在明确前置依赖，当前无法完成该验收。
- `待官方确认`：只能由赛事官方书面规则确定。

当前 Given/When/Then 汇总：

| 阶段 | IMPLEMENTED | REAL_EVIDENCE | FAIL | UNPROVEN | BLOCKED | 发布结论 |
|---|---:|---:|---:|---:|---:|---|
| Phase A 实现条目 | 21 | 0 | 0 | 0 | 0 | 实现测试存在；不构成比赛通过 |
| Phase B 真实条目 | 0 | 0 | 0 | 0 | 15 | **BLOCKED**：`SOURCE_LOCK.json` 的 `completionRevision` 仍为 `null` |

Phase A 的 `IMPLEMENTED` 证据仅适用于永久标记的 fixture 与非比赛材料。`completionRevision = null`、上游测试未全绿和 `ACCEPT` 不可表示仍阻断 Phase B。

机器校验：`node scripts/validate-evidence-index.mjs`。单测：`node --import tsx --test tests/evidence-index.test.ts`。任一证据缺路径、缺 SHA-256、文件摘要不符、引用悬空或 fixture 被提升为 `REAL_EVIDENCE` 时均以非零状态退出。

GitHub Actions 访问私有 EvoForge/BPP 时还需 `UPSTREAM_REPO_TOKEN`（两仓只读 Contents）。未配置时 upstream identity job 失败关闭；本地精确 SHA 验证通过不能代替该 CI job。
