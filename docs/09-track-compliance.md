# 双赛道合规矩阵

本文件只依据项目负责人提供的阶跃星辰与智能少年赛道原文设计产品 Gate。官方是否允许同一项目同时申报两个赛道、赛前代码和合并仓库的总规则仍应取得书面确认。

> 当前状态：Phase A 的 fixture 融合能力属于 `IMPLEMENTED`，但赛道证据仍是 `FIXTURE_ONLY`、`BLOCKED` 或 `UNPROVEN`。EvoForge 状态链仍在开发，因此三轮、`ACCEPT`、素材重画、代码修复、无恢复长跑和盲测均没有 `REAL_EVIDENCE`。候选提交、recorded 测试 bundle、105 秒离线录屏和截图变化都不提升真实运行状态。

## 1. 阶跃星辰

| ID | 赛道要求 | 实现状态 | 真实证据状态 | 验收状态 | 缺口 |
|---|---|---|---|---|---|
| `TRACK-STEP-01` | 输入 ≤100 字需求 + 一句风格 | `IMPLEMENTED` | `FIXTURE_ONLY` | `UNPROVEN` | 需真实现场输入记录 |
| `TRACK-STEP-02` | 前端生成 | `PARTIAL` | `BLOCKED` | `BLOCKED` | 完成 SHA、真实每轮 build hash |
| `TRACK-STEP-03` | 素材自产/搜索 | `PARTIAL` | `BLOCKED` | `BLOCKED` | 真实调用 ID、用途、成本、素材 hash |
| `TRACK-STEP-04` | 独立 Verify | `PARTIAL` | `BLOCKED` | `BLOCKED` | 独立身份与原始调用证据 |
| `TRACK-STEP-05` | 多模态截图理解 | `PARTIAL` | `BLOCKED` | `BLOCKED` | 原始截图输入、调用与 Finding |
| `TRACK-STEP-06` | 素材切题/风格检查 | `PARTIAL` | `BLOCKED` | `BLOCKED` | old/new 素材、模型调用、replacement edge、回归；截图变化不计 |
| `TRACK-STEP-07` | 浏览器交互 | `IMPLEMENTED` | `FIXTURE_ONLY` | `BLOCKED` | 真实 trace、失败步骤和回归 |
| `TRACK-STEP-08` | 自主改代码或重画 | `PARTIAL` | `BLOCKED` | `BLOCKED` | 真实 PATCH/REGENERATE/BOTH 因果链 |
| `TRACK-STEP-09` | 至少三轮无人闭环 | `PARTIAL` | `BLOCKED` | `BLOCKED` | 完成 SHA、原始事件链、人工事件审计 |
| `TRACK-STEP-10` | 长跑不少于一小时 | `PARTIAL` | `BLOCKED` | `BLOCKED` | 连续原始事件、checkpoint/recovery、成本序列；声明时长不计 |
| `TRACK-STEP-11` | 解决两个长程难题 | `PARTIAL` | `MISSING` | `UNPROVEN` | 两个真实翻车和工程修复 |
| `TRACK-STEP-12` | 最终网页 | `IMPLEMENTED` | `FIXTURE_ONLY` | `UNPROVEN` | 现场可操作真实页面 |
| `TRACK-STEP-13` | 完整迭代轨迹 | `IMPLEMENTED` | `BLOCKED` | `BLOCKED` | 真实每轮截图、素材、结论和摘要 |
| `TRACK-STEP-14` | 生图调用摘要 | `PARTIAL` | `BLOCKED` | `BLOCKED` | 真实次数、用途、金额 |
| `TRACK-STEP-15` | 隐藏卡盲测 | `PARTIAL` | `BLOCKED` | `BLOCKED` | 官方现场运行记录 |
| `TRACK-STEP-16` | 一键运行和 ≤3 分钟视频 | `IMPLEMENTED` | `FIXTURE_ONLY` | `FAIL` | 现有 105 秒视频为 `NON_COMPETITION`，仍缺比赛视频 |

`BLOCKED` 条目共同依赖真实 EvoForge 完成 SHA；当前 `completionRevision` 为 `null`。逐条证据路径、SHA-256、分类和阻断原因见 [`evidence/index.json`](../evidence/index.json)，人工索引见 [`evidence/index.md`](../evidence/index.md)。

### 评分对应

- 闭环完整度 30%：重点展示 Verify 打回权、Router 和真实回归。
- 自验收智能 25%：同屏展示截图、多模态 verdict、Playwright 和修复因果链。
- 长跑稳定 25%：真实时间、恢复、原始曲线和成本。
- 盲测与质感 20%：新卡走同一路径，最终网页可现场操作。

### 必答材料

1. 一句话输入、无人过程和输出。
2. Agent 组成、角色、模型和生图接入点。
3. 两个真实问题案例，至少一个素材重画。
4. 至少三轮完整轨迹和 60+ 分钟长跑。
5. 生图、token 和成本摘要。
6. 最严重一次真实翻车以及工程修复。
7. 解决的至少两个长跑难题。
8. 容易失败的需求卡、瓶颈和 API 建议。
9. 仓库、一键说明和不超过三分钟视频。

500 Agent 和私有 `step-explore` 只能作为工程执行补充，不能替代上述闭环证据。若使用私有模型，提交材料如实记录实际模型和调用证据，同时准备评委可运行的 Provider 配置。

## 2. 智能少年

### 当前状态索引

| ID | 验收项 | 实现状态 | 真实证据状态 | 验收状态 |
|---|---|---|---|---|
| `TRACK-YOUTH-01` | 创作者身份、真实经历与具体困难由本人核验 | `EXTERNAL_INPUT_REQUIRED` | `MISSING` | `UNPROVEN` |
| `TRACK-YOUTH-02` | 创作者真实 dogfooding Run 与复盘 | `EXTERNAL_INPUT_REQUIRED` | `MISSING` | `UNPROVEN` |
| `TRACK-YOUTH-03` | 同龄 Builder 外部反馈原话 | `EXTERNAL_INPUT_REQUIRED` | `MISSING` | `UNPROVEN` |
| `TRACK-YOUTH-04` | 真实三轮、双路修复、长跑与统一 Proof 完成度 | `PARTIAL` | `BLOCKED` | `BLOCKED` |
| `TRACK-YOUTH-05` | 真实 10 后或家长试用证据 | `EXTERNAL_INPUT_REQUIRED` | `MISSING` | `UNPROVEN` |

### 唯一性 40%

真实基础：

- 创作者本人是 17 岁高中生和青少年 AI Builder。
- 产品来自本人完成真实项目时的验收与交付困难。
- 本人同时实现前端自进化控制和版本证据机制。
- Commit、失败日志、真实 Run 和迭代复盘共同证明“为什么是我”，年龄本身不作为唯一壁垒。

建议提交文案：

> 我是一名 17 岁高中生，也是一名正在用 AI 把想法做成真实产品的 Builder。我的困难不只是让 AI 写出第一版网页，而是持续检查按钮、移动端布局、视觉素材以及每次修改是否真正有效。为了让 AI 不再把“已经生成”当作“已经完成”，我构建了 ForgeProof：它独立看页面、操作页面、发现问题并自主决定修改代码或重画素材，同时把缺陷、修复和回归结果绑定到对应版本。我既是它的创造者，也是第一位真实用户，因为这正是我交付真实项目时需要的工具。

提交前必须由创作者核对每句话，并用具体真实项目替换泛化描述。

### 真实性 40%

- 创作者本人完成真实 dogfooding，记录真实需求、Run 和结果。
- 本人反馈标为“创作者自用复盘”，不称外部用户研究。
- 最好再邀请一名同龄 Builder 提交自己的真实卡；Run 结束后采集原话。
- 反馈必须保留正负内容、时间、Run ID 和实际产品修改。
- Run 中不得插入人工修改，否则阶跃硬门失效。
- 涉及未成年人时不公开学校班级、联系方式或未经同意的素材。

### 完成度与想象力 20%

真实可运行页面、三轮无人闭环、素材/代码双路修复、一小时长跑和统一 Proof 构成完成度。Build Passport 使青少年作品不只是一张最终截图，而是可解释、可追溯的持续资产，构成想象力。

### 不偏离原则

不增加课程、升学证书、排行榜、家长后台或青少年换皮聊天框。智能少年价值来自真实创作者和现实交付，不来自孤立教育功能。

### “为 10 后而造”

创作者是 K12 学生不自动等于有 10 后家庭场景。只有取得真实 10 后或家长试用证据后才申报特别奖；否则不写虚构的 10 岁儿童故事。

## 3. 两赛道为什么不可拆

- 阶跃解决“一个青少年如何在不陪跑的情况下把网页做对”。
- 智能少年解释“为什么这个问题由一名真实高中生亲自发现并解决”。
- BPP 把每轮技术事实变成外部人可以检查的同一份交付，使真实性不只依赖创作者自述。
- 真人反馈在完整 Run 后发生，既保留阶跃无人闭环，也形成智能少年真实使用证据。

答辩中不说“这是阶跃模块，这是智能少年模块”，而说：

> 一个高中生把自己的真实需求交给 ForgeProof；系统无人完成作品，并把整个过程变成别人可以核查的结果。

## 4. 证据目录建议

```text
evidence/
├── stepfun/
│   ├── three-round-run/
│   ├── asset-redraw/
│   ├── code-repair/
│   ├── long-run/
│   └── cost-summary/
├── youth/
│   ├── creator-story.md
│   ├── dogfooding-log.md
│   └── external-feedback/       # 有真实数据时才存在
├── repository/
│   ├── source-lock.json
│   └── commit-disclosure.md
└── demo/
    ├── script.md
    ├── primary-video.txt
    └── fallback-video.txt
```

## 5. 提交前待官方确认

- `OFFICIAL-01` `[待官方确认]` 同一项目是否允许同时选择两个赛道。
- `OFFICIAL-02` `[待官方确认]` 主/副赛道或多赛道的提交方式。
- `OFFICIAL-03` `[待官方确认]` 赛前代码和既有仓库的认定规则。
- `OFFICIAL-04` `[待官方确认]` 两个既有仓库以 subtree/submodule/API 接入的要求。
- `OFFICIAL-05` `[待官方确认]` Commit、视频、部署和最终提交时间要求。

未获得书面确认前标记“待官方确认”，不自行推导为已合规。
