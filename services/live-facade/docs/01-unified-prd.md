# ForgeProof 统一 PRD

> **当前状态（2026-07-25）**：ForgeProof 处于 Phase A 集成基础阶段，EvoForge 状态链仍在开发，当前只允许使用永久标记为 `OFFLINE_FIXTURE` 的数据验证融合边界。本 PRD 中的真实三轮、`ACCEPT`、素材重画、代码修复、60 分钟长跑和盲测均为 Phase B 发布目标，不是当前完成事实。

## 1. 产品定义

### 名称

- 中文名：ForgeProof 验真进化场
- 内部代号：ForgeProof
- 传播语：页面会进化，证据也会跟着长出来。

### 一句话定位

为使用 AI 创造真实项目的青少年 Builder，在无人值守前端开发与现实交付场景解决“AI 会自动改、自己和外部人却无法确认它改对了”的问题，通过独立多模态 Verify 驱动代码与素材自进化，并让每轮结果自动成为版本绑定证据，提供可运行、可追溯、可重跑的真实前端交付。

### 主要用户

第一位真实用户和产品主人公是项目创作者本人：一名 17 岁高中生 AI Builder。扩展用户是同样需要把 AI 想法变成可交付作品的中学生、独立学习者和青年创作者。

### 明确场景

用户需要在有限时间内完成一个必须交给真实对象使用或评审的前端作品，例如社团页面、参赛作品、个人项目或社区活动页。最终只能选有真实使用证据支持的场景作为答辩主人公场景。

## 2. 核心冲突

AI 生成第一版前端的成本很低，但用户仍需要亲自打开页面、判断图片是否切题、逐个点击控件、指出问题、等待修改并重新验收。生成只有一分钟，验收与返工可能持续一小时；完成后，用户还缺少一种办法向外部人解释当前版本为何可信。

## 3. 产品承诺

用户只输入两项：

1. 不超过 100 字的自然语言需求。
2. 一句参考风格描述。

之后系统无人值守地完成：生成前端、生成素材、渲染截图、多模态验收、浏览器交互、问题分类、代码修复或素材重画、重新渲染、回归验证、checkpoint 和终态判断。每轮事实同时被编译为版本绑定证据。

## 4. 为什么不可拆

### EvoForge 的角色

EvoForge 决定页面如何生成、如何验证、修什么以及何时继续或停止。它是唯一运行事实源，BPP 不参与轮间决策。

### Build Passport Pro 的角色

BPP 把冻结需求、每轮 Build、证据事件、TestRun、Claim 和 Snapshot 绑定起来，使外部人可以核查当前结论对应哪个版本以及使用了哪些证据。

### 数据因果关系

```text
EvoForge finding
-> repair decision
-> old/new artifact
-> rerender
-> regression
-> BPP evidence edge
-> version-bound claim
```

没有 EvoForge，BPP 只剩需要人工录入的证明工具；没有 BPP，EvoForge 只给出当前页面和内部日志，外部人难以确认结论对应哪个版本。两者围绕同一 Run 的因果链形成一个闭环。

## 5. 核心用户故事

作为一名 17 岁高中生 Builder，我希望只描述自己要做的页面和风格，让系统在我不陪跑的情况下完成生成、视觉与交互验收、修改和回归，并把整个过程变成可以分享和复验的结果，这样我能够把精力放在真实想法和用户上，而不是重复检查 AI 是否真的改对。

## 6. 主流程

```mermaid
flowchart TB
  A["输入真实需求卡与风格"] --> B["冻结 Requirement Contract"]
  B --> C["BUILD + 生成素材"]
  C --> D["RENDER 截图"]
  D --> E["独立多模态 Verify + Playwright"]
  E --> F{"问题路由"}
  F -->|"代码问题"| G["PATCH_CODE"]
  F -->|"素材问题"| H["REGENERATE_ASSET"]
  F -->|"二者都有"| I["BOTH"]
  G --> J["重新渲染与回归"]
  H --> J
  I --> J
  J --> K{"Checkpoint"}
  K -->|"继续"| D
  K -->|"通过"| L["ACCEPT"]
  K -->|"失败关闭"| M["ESCALATE"]
  L --> N["自动编译 Proof 与统一结果"]
  M --> N
```

## 7. 成功指标

### 阶跃技术指标

- 合法输入完成率。
- 无人轮次数与 `human_events_between_rounds = 0`。
- 素材相关度、风格一致性和布局分数趋势。
- Playwright 关键交互通过率。
- finding 到 repair 到 regression 的闭环率。
- checkpoint 恢复成功率与目标哈希不变率。
- 每 Run token、生图调用、耗时和失败重试成本。

### 智能少年真实性指标

- 创作者本人完成真实自用 Run。
- 最终作品用于一个现实任务，而不是只停留在截图。
- 至少记录一次真实失败以及由此产生的产品修改。
- 如有同龄外部用户，保留原始需求、完整 Run 和 Run 后原话反馈。

### 融合指标

- 单一 `run_id` 覆盖输入、轮次、Build、TestRun、Claim 和 Snapshot。
- Projector 重复同步不产生重复对象。
- 所有公开 Claim 都可反查版本与证据源。
- 普通用户路径中没有 BPP 独立首页或手工填表。

## 8. Phase A、Phase B 与明确不做

### Phase A：当前 5 小时集成基础

- 单一入口、Run 页、统一结果页和公开验证页骨架。
- `EvoRunSource` 接口与 `FixtureRunSource`；Live Source 未就绪时明确返回 `LIVE_SOURCE_UNAVAILABLE`。
- `run-manifest.v1`、Proof Validator、BPP Projector、幂等 journal 和 outbox。
- 使用 `OFFLINE_FIXTURE` 验证四个结构化 Claim 与 Snapshot 投影，所有页面永久显示数据模式。
- 一键启动、reset、失败关闭、断网 Fixture 回放和集成演示。
- 冻结 EvoForge 事件映射表，使 Phase B 只需增加 Live Adapter，不重写融合层。

Phase A 的交付结论只能是“融合接口和失败关闭已工作”，不得表述为阶跃星辰闭环、真实 Demo 或比赛硬门已经通过。

### Phase B：EvoForge 状态链完成后的发布 Gate

- 将真实完成提交写入 `completionRevision`，并保持当前开发基线可追溯。
- 实现 `LiveEvoRunSource`，从真实事件生成 Manifest，禁止手工补写事件。
- 取得至少三轮、轮间零人工干预、素材重画、代码修复、回归和 `ACCEPT` 的完整因果链。
- 用独立负例覆盖 `ESCALATE`，避免把两个互斥终态描述成单次 Run 的 12 状态。
- 取得真实 60 分钟以上 wall-clock 日志、曲线、checkpoint、成本和至少两个长程问题的工程证据。
- 通过真实 BPP 投影、重复同步、断网、冷启动、reset、隐藏卡和 105 秒连续 Demo Gate。
- 只有全部发布 Gate 通过后，数据模式才可切为 `LIVE` 或 `RECORDED_ACTUAL_RUN`。

### P1：Phase A 或 Phase B 有余量再做

- Result 轨迹筛选和搜索。
- 外部 Reviewer token 流程的品牌化页面。
- 多张需求卡的批处理视图。
- 500 Agent 压测可视化。

### 不做

- 语音、课程、排行榜、通用项目管理、数字人和 3D 展示。
- 新建一套独立 Agent 平台作为第三产品。
- 为了赛道增加与主闭环无关的孤立功能。

## 9. 智能少年提交材料草案

以下文案只使用已知真实信息，具体困难和结果必须由创作者本人复核：

> 我是一名 17 岁高中生，也是一名正在用 AI 把想法做成真实产品的 Builder。我的困难不只是让 AI 写出第一版网页，而是持续检查按钮、移动端布局、视觉素材以及每次修改是否真正有效。为了让 AI 不再把“已经生成”当成“已经完成”，我构建了 ForgeProof：它独立看页面、操作页面、发现问题并自主决定修改代码或重画素材，同时把缺陷、修复和回归结果绑定到对应版本。我既是它的创造者，也是第一位真实用户，因为这正是我交付真实项目时需要的工具。

创作者本人自用属于真实 dogfooding，不应包装成外部用户调研。完整无人 Run 结束后可以进行一次本人 sign-off；若邀请同龄人测试，反馈必须发生在 Run 结束后，不能插入三轮之间。
