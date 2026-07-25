# Phase A / Phase B 验收与证据索引

> 基线：`266c47a14b44a372a9e10eaf8fc83a8eb63f1116`
>
> 分支：`codex/phase-a-acceptance-index`
>
> 机器索引：[`evidence/index.json`](index.json)

## 结论

| 范围 | 结论 | 直接原因 |
|---|---|---|
| Phase A Development Go | `FAIL` | Windows worktree 的 production Fixture byte/hash 用例失败；reset/dev/demo 命令缺失；离线 E2E、三次 reset 和冷启动未证明 |
| Phase B Release Go | `BLOCKED` | EvoForge `completionRevision` 为 `null`，`ACCEPT` 不可表示，真实运行证据不存在 |
| 阶跃星辰赛道 Gate | `FAIL/BLOCKED/UNPROVEN` | Fixture 不提升赛道状态；一键运行/视频项已失败，其余真实运行项被完成 SHA 阻断或缺证据 |
| 智能少年材料 | `BLOCKED/UNPROVEN` | 完成度依赖 Phase B；创作者、dogfooding、外部反馈和 10 后证据必须由真人提供 |
| 赛事规则 | `待官方确认` | 双赛道、赛前代码、仓库接入和提交时点尚无书面确认 |

不存在真实 `ACCEPT`、真实三轮、素材重画、代码修复、60 分钟长跑、隐藏卡或比赛通过结论。

## 不可越过的事实边界

- EvoForge 观察提交：`f7f0259d5385dfd62cb8ddf21acbc9e5ad5a6902`。
- `SOURCE_LOCK.json`：`completionRevision = null`、`implementationStatus = CANDIDATE_8_OF_12`、`currentIntegrationMode = OFFLINE_FIXTURE`。
- 上游等价 PowerShell 测试命令：`$env:NODE_ENV='test'; node --import tsx --test tests/*.test.ts`。
- 上游结果：`220 PASS / 32 FAIL / 252 total`。该结果是 `FAIL`，不是“220 项已通过所以整体通过”。
- `E:/documents/evoforge-completion-audit-f7f0259/docs/STATE-MACHINE.md` 明确 `ACCEPT` 当前不可表示。
- `E:/documents/evoforge-completion-audit-f7f0259/docs/real-verify-smoke.md` 记录 smoke 使用的 StepFun 密钥曾进入聊天记录，必须轮换。仓库内密钥扫描通过只证明值未提交，不能证明外部轮换已经完成。

## 命令证据

| 命令 | 结果 | 说明 |
|---|---|---|
| `git status --short --branch`（主 checkout） | `PASS` | 主 checkout 干净，未写入 |
| `git worktree add -b codex/phase-a-acceptance-index ... 266c47a...` | `PASS` | 独立 worktree 从指定基线创建 |
| `npm ci` | `PASS` | 安装 14 个包，0 vulnerabilities |
| 针对性：`node --import tsx --test tests/core.test.ts tests/bpp-sync.test.ts tests/gateway.test.ts tests/orchestrator.test.ts tests/security.test.ts` | `FAIL` | 53/54；唯一失败是 production Fixture byte/hash |
| 上游：`npm test` | `FAIL` | package script 使用 POSIX `NODE_ENV` 写法，PowerShell 无法直接执行 |
| 上游等价 PowerShell 测试 | `FAIL` | 220/252；32 项失败，包含缺少 ffmpeg 及 browser/media 相关失败 |
| `npm run typecheck` | `PASS` | `tsc --noEmit` 完成 |
| `npm test` | `FAIL` | Schema/语义/Markdown 链接通过；unit 53/54，唯一失败为 production Fixture byte/hash |
| `node scripts/secret-scan.mjs .` | `PASS` | 88 个文本文件，0 finding |
| JSON 状态/ID/证据/阻断引用完整性检查 | `PASS` | 75 个唯一验收对象 |
| `git diff --check` | `PASS` | 无空白错误 |

## Phase A Gate

| ID | 状态 | 验收点 | 证据 |
|---|---|---|---|
| `A-SOURCE-01` | `PASS` | 上游 SHA、Fixture 模式和 Phase B 阻断被锁定 | `SOURCE_LOCK.json`、`tests/security.test.ts` |
| `A-FIXTURE-01` | `FAIL` | production Fixture 文件字节必须匹配 Manifest hash | `tests/core.test.ts`、针对性测试 53/54 |
| `A-OPS-01` | `FAIL` | install/verify/reset/dev/demo 命令必须存在 | `package.json` |
| `A-E2E-01` | `UNPROVEN` | 离线浏览器 E2E、三次 reset、冷启动 | 当前没有执行证据 |
| `A-SECURITY-01` | `PASS` | 仓库和浏览器静态文件无已提交密钥 | `tests/security.test.ts`、`scripts/secret-scan.mjs` |
| `A-OVERALL` | `FAIL` | Phase A Development Go | 被 `A-FIXTURE-01`、`A-OPS-01`、`A-E2E-01` 阻断 |

`A-FIXTURE-01` 是已确认基线 P0：`.gitattributes` 只设 `text=auto` 时，Windows checkout 可将 production Fixture 的 `*.js/*.svg/*.patch` 转为 CRLF。此分支没有修改 `.gitattributes`、Fixture、Validator 或 Manifest，也没有重算哈希。

## Phase B Gate

| ID | 状态 | 验收点 | 证据/依赖 |
|---|---|---|---|
| `B-SOURCE-01` | `BLOCKED` | 固定真实 EvoForge 完成 SHA | `SOURCE_LOCK.json` 中为 `null` |
| `B-UPSTREAM-TEST-01` | `FAIL` | 上游测试全绿 | `220/252` |
| `B-KEY-01` | `BLOCKED` | 密钥轮换并附外部证据 | 上游 smoke 文档要求轮换 |
| `B-LIVE-01` | `BLOCKED` | LiveEvoRunSource 接真实完成 SHA | 依赖 `B-SOURCE-01` |
| `B-ACCEPT-01` | `BLOCKED` | 真实 `ACCEPT` 可表示且有 Run | f7f0259 明确不可表示 |
| `B-RUN-EVIDENCE-01` | `BLOCKED` | 三轮、ESCALATE、双路修复、长跑、回放 | 依赖完成 SHA、Live Source 和 ACCEPT |
| `B-OVERALL` | `BLOCKED` | Phase B Release Go | 上述硬门未满足 |

## 36 条验收状态

逐条对象位于 [`index.json`](index.json) 的 `givenWhenThen` 数组，ID 与 [`docs/08-testing-and-acceptance.md`](../docs/08-testing-and-acceptance.md) 第 1–36 条一一对应。

| 阶段 | PASS | FAIL | UNPROVEN | BLOCKED |
|---|---:|---:|---:|---:|
| Phase A（21 条） | 15 | 1 | 5 | 0 |
| Phase B（15 条） | 0 | 0 | 0 | 15 |

- Phase A `PASS`：`GWT-03`、`GWT-15`–`GWT-23`、`GWT-28`、`GWT-31`–`GWT-34`。
- Phase A `FAIL`：`GWT-30`。
- Phase A `UNPROVEN`：`GWT-01`、`GWT-02`、`GWT-24`、`GWT-35`、`GWT-36`。
- Phase B `BLOCKED`：`GWT-04`–`GWT-14`、`GWT-25`–`GWT-27`、`GWT-29`。

## 赛道与官方确认

[`docs/09-track-compliance.md`](../docs/09-track-compliance.md) 的 16 个阶跃 Gate 已逐行标注稳定 ID 与状态；`index.json.trackRequirements` 同步保存 16 个阶跃条目和 5 个智能少年条目。所有 Fixture 结果都没有被标为赛道 `PASS`。

`OFFICIAL-01`–`OFFICIAL-05` 均为 `待官方确认`：双赛道资格、主副赛道提交方式、赛前代码认定、既有仓库接入方式，以及 Commit/视频/部署/最终提交时点。

## 任务记录

- Provider：`codex`。
- Reported model：`gpt-5.6-sol`。
- Started at：`2026-07-25T07:46:43.7404329Z`。
- Completed at：`2026-07-25T08:07:34.1694560Z`。
- 指定读取集：`AGENTS.md`、`SOURCE_LOCK.json`、`docs/00-scope-and-assumptions.md`、`docs/07-five-hour-runbook.md`、`docs/08-testing-and-acceptance.md`、`docs/09-track-compliance.md`。
- 修改范围：`docs/08-testing-and-acceptance.md`、`docs/09-track-compliance.md`、`evidence/index.md`、`evidence/index.json`。
- 完整读取文件、命令、测试、风险、时间戳和可复算输出哈希位于 `index.json.task`。
- `index.json` 自身输出哈希（删除 `task.outputHash` 后按声明算法复算）：`5bbf4a200ea0ee8a68f8a79f567567071eb54fb73e283a61f9545d161d451191`。

## 风险

1. runtime Writer 的 LF 修复尚未进入本分支基线；本索引当前必须保留 Fixture `FAIL`。
2. 缺 reset/dev/demo 脚本和浏览器 E2E，Phase A 尚不满足 Development Go。
3. `completionRevision = null`、上游 32 项失败和 `ACCEPT` 不可表示共同阻断 Phase B。
4. 密钥轮换属于外部控制面动作，必须附轮换证据后才能解除 `B-KEY-01`。
5. 赛事规则未书面确认前不得宣称双赛道和既有代码处理已合规。
