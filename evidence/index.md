# Phase A / Phase B 验收与证据索引

> clean-clone 已验证基线：`5d2a97d253bcd626e92fe1321d980a67d5f2b39d`
>
> 分支：`codex/phase-a-core`
>
> 机器索引：[`evidence/index.json`](index.json)

## 结论

| 范围 | 结论 | 直接依据 |
|---|---|---|
| Phase A Development Go | `PASS` | 107/107 测试、正式 Runtime E2E 6/6、五个一键命令、上游 SHA 锁定与 secret scan 通过 |
| Phase B Release Go | `BLOCKED` | EvoForge `completionRevision` 为 `null`，`ACCEPT` 不可表示，真实运行证据不存在 |
| 阶跃星辰赛道 Gate | `FAIL/BLOCKED/UNPROVEN` | Phase A Fixture 不提升赛道状态；真实三轮、长跑、盲测和视频仍未齐 |
| 智能少年材料 | `BLOCKED/UNPROVEN` | 创作者经历、dogfooding、外部反馈和 10 后证据必须来自真人 |
| 赛事规则 | `待官方确认` | 双赛道、赛前代码、仓库接入和提交时点尚无书面裁定 |

不存在真实 `ACCEPT`、真实三轮、素材重画、代码修复、60 分钟长跑、隐藏卡或比赛通过结论。

## 事实边界

- EvoForge 开发基线：`a47168bf074e48964b9cf95065661c1385c4d5b4`。
- EvoForge 最新观察候选：`f7f0259d5385dfd62cb8ddf21acbc9e5ad5a6902`。
- `SOURCE_LOCK.json`：`completionRevision = null`、`implementationStatus = CANDIDATE_8_OF_12`、`currentIntegrationMode = OFFLINE_FIXTURE`。
- EvoForge 上游结果：`220 PASS / 32 FAIL / 252 total`；这是整体 `FAIL`。
- BPP 冻结 SHA：`8e83fa9dda72b5a509b39457155eac45da4cebcb`。
- 曾暴露的 Provider 凭据必须在外部轮换；仓库 secret scan 通过不证明外部轮换完成。

## 当前命令证据

| 命令 | 结果 | 说明 |
|---|---|---|
| `npm test` | `PASS` | Schema/语义/链接通过；107/107 测试通过 |
| `npm run typecheck` | `PASS` | `tsc --noEmit` 完成 |
| `npm run test:e2e` | `PASS` | 正式持久 Runtime；desktop + Pixel 7，6/6；前后 worktree delta 为 0 |
| `npm audit --audit-level=high` | `PASS` | 0 vulnerabilities |
| `node scripts/secret-scan.mjs .` | `PASS` | 126 个文本文件、12 个证据二进制，0 opaque/finding |
| `npm run source:verify` | `PASS/BLOCKED` | 两个上游 SHA/origin/HEAD/tracked-clean 通过；Phase A READY；Phase B 因 `completionRevision=null` 阻断 |
| `npm run ci:clean-clone` | `PASS` | 新 clone 安装 17 个包，完整 Gate 与 clean-tree 通过 |
| [PR CI upstream identity job](https://github.com/AdventureX-Ciallo/forgeproof/actions/runs/30152651701/job/89665513383) | `FAIL` | 当前 `GITHUB_TOKEN` 无权 checkout 私有兄弟仓库；需 `UPSTREAM_REPO_TOKEN` |

## Phase A Gate

| ID | 状态 | 验收点 | 证据 |
|---|---|---|---|
| `A-SOURCE-01` | `PASS` | 上游 SHA 和 Fixture 边界锁定 | `SOURCE_LOCK.json`、`source:verify` |
| `A-FIXTURE-01` | `PASS` | production Fixture 字节与 Manifest hash 一致 | `tests/core.test.ts`、`npm test` |
| `A-OPS-01` | `PASS` | install/verify/reset/dev/demo 命令存在 | `package.json` |
| `A-E2E-01` | `PASS` | 正式 Runtime、三次 reset、公开页、桌面/移动视口 | `tests/e2e/`、`npm run test:e2e` |
| `A-SECURITY-01` | `PASS` | 仓库、浏览器 bundle、UTF-16 和 ZIP/trace 无已提交密钥 | `tests/security.test.ts`、secret scan |
| `A-OVERALL` | `PASS` | Phase A Development Go | 上述 Gate 全部通过 |

## Phase B Gate

| ID | 状态 | 验收点 | 证据/依赖 |
|---|---|---|---|
| `B-SOURCE-01` | `BLOCKED` | 固定真实 EvoForge 完成 SHA | `SOURCE_LOCK.json` 中为 `null` |
| `B-UPSTREAM-TEST-01` | `FAIL` | 上游测试全绿 | `220/252` |
| `B-KEY-01` | `BLOCKED` | 凭据轮换并附外部证据 | 需外部控制面操作 |
| `B-LIVE-01` | `BLOCKED` | LiveEvoRunSource 接真实完成 SHA | 依赖 `B-SOURCE-01` |
| `B-ACCEPT-01` | `BLOCKED` | 真实 `ACCEPT` 可表示且有 Run | f7f0259 不可表示 |
| `B-RUN-EVIDENCE-01` | `BLOCKED` | 三轮、ESCALATE、双路修复、60 分钟、回放 | 依赖完成 SHA、Live Source 和 ACCEPT |
| `B-OVERALL` | `BLOCKED` | Phase B Release Go | 上述硬门未满足 |

## 36 条验收状态

| 阶段 | PASS | FAIL | UNPROVEN | BLOCKED |
|---|---:|---:|---:|---:|
| Phase A（21 条） | 20 | 0 | 1 | 0 |
| Phase B（15 条） | 0 | 0 | 0 | 15 |

- Phase A `PASS`：`GWT-01`–`03`、`GWT-15`–`24`、`GWT-28`、`GWT-30`–`35`。
- Phase A `UNPROVEN`：`GWT-36`，尚无 105 秒连续 Demo 证据。
- Phase B `BLOCKED`：`GWT-04`–`14`、`GWT-25`–`27`、`GWT-29`。

## 任务记录

- Provider/model：`codex` / `gpt-5.6-sol`。
- 完整读取集、命令、风险、时间戳和可复算输出 hash 位于 `index.json.task`。
- `index.json` hash 算法：删除 `task.outputHash`，`JSON.stringify(value, null, 2) + "\n"`，UTF-8 SHA-256。

## 剩余风险

1. Phase A PASS 只适用于永久标记的 `OFFLINE_FIXTURE`。
2. `completionRevision = null`、上游 32 项失败和 `ACCEPT` 不可表示共同阻断 Phase B。
3. 105 秒连续 Demo、真实 60 分钟运行、创作者 dogfooding 和外部反馈仍未发生。
4. 凭据轮换和赛事书面规则是外部解除条件。
5. PR 的 upstream identity job 需配置对 EvoForge/BPP 具有只读 Contents 权限的 `UPSTREAM_REPO_TOKEN`；当前 CI 不得标记为全绿。
