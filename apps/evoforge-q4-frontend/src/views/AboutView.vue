<script setup lang="ts">
import { onMounted } from 'vue'
import { useMachineStore } from '@/stores/machine'
import Panel from '@/components/Panel.vue'
import VerbBadge from '@/components/VerbBadge.vue'
import StatusDot from '@/components/StatusDot.vue'
import HashBadge from '@/components/HashBadge.vue'

const machine = useMachineStore()
onMounted(() => machine.load())

const verbs = [
  {
    v: '它写 / 它画',
    states: 'RENDER（+ 图像金丝雀）',
    desc: '确定性渲染叶节点封存带哈希的 HTML 制品；仅在浏览器运行后发布图像金丝雀证据。',
  },
  {
    v: '它验',
    states: 'VERIFY',
    desc: '对封存制品执行 4 项检查（哈希不匹配 / 内容哈希 / 提供方证据 / HTML 哈希）并生成缺陷表。通过 = 零缺陷。',
  },
  {
    v: '它修',
    states: 'TRIAGE -> REPAIR -> REGRESSION -> CHECKPOINT',
    desc: '规划补丁，在沙箱中应用并协调变更，执行回归验证，再决定 CONTINUE / ESCALATE / ACCEPT_CANDIDATE。',
  },
  {
    v: '门禁',
    states: 'gate-v2 on CHECKPOINT->ESCALATE',
    desc: '唯一可以封存 TerminalRecord 制品的组件。重新计算与浏览器无关的检查；缺少证据 -> ESCALATE。',
  },
]

const deps = ['ajv', 'canonicalize', 'commander', 'zod']

const sourceLock = {
  locked_at: '2026-07-24T13:26:44+08:00',
  source_repository: 'github.com/AdventureX-Ciallo/PRD',
  files: [
    { name: 'PRD-v0.3.zh-CN.md', sha: '727dcf271d98c4ed08a935c150df9d48a8d512f6802b3ca587583511870cd913' },
    { name: 'contracts.v2.json', sha: 'bfa54a790baa5898ad46280a2abd37c52d05505dc3a1e0007c1f12b655ff50d1' },
    { name: 'controller-spec.v2.md', sha: '3baddd39ca42bdb51622d669297c776b60cf99005760404370580c8088c904ab' },
  ],
}

const boundaries = [
  {
    title: '单模型锁定',
    detail: '仅使用 step-explore，且仅使用端点 https://api.stepfun.com/v1/messages。不设回退、路由或别名。响应模型不同会判定为 PROVIDER_VIOLATION，而不是重试理由。',
  },
  {
    title: '仅追加式增长',
    detail: '制品模式与工厂只追加、绝不重写；锁定的源文档（PRD / contracts / controller-spec）通过 docs/source-lock.json 中的哈希跟踪。',
  },
  {
    title: '仓库中不存放密钥',
    detail: 'STEPFUN_API_KEY 仅存在于 shell；只提交 .env.example 占位符。绝不将密钥写入、打印或复制到提示词或证据中。',
  },
  {
    title: '对抗审查 + 属性模糊测试',
    detail: '每个切片都附带对抗审查、负向测试和带种子的属性模糊测试（mulberry32，不使用 Math.random）。失败时关闭，绝不因崩溃而放行。',
  },
]
</script>

<template>
  <div class="page">
    <header class="page__header">
      <span class="eyebrow">文档</span>
      <h1 class="page__title">架构</h1>
      <p class="page__lede">
        ForgeProof 验真进化场是一个无人值守的自进化前端工厂。贯穿始终的设计原则是
        <strong>失败关闭的确定性</strong>：模型提出方案，但只有确定性、哈希已验证且模式已锁定的代码
        才能推进状态或封存终态记录。缺失或模糊的证明视为失败，绝不视为通过。
      </p>
    </header>

    <!-- four verbs -->
    <Panel eyebrow="循环" title="四个动作 · 它写 / 它画 / 它验 / 它修">
      <div class="verbs">
        <article v-for="x in verbs" :key="x.v" class="verb-doc">
          <div class="verb-doc__head">
            <VerbBadge :verb="x.v" />
            <code class="verb-doc__states">{{ x.states }}</code>
          </div>
          <p class="verb-doc__desc">{{ x.desc }}</p>
        </article>
      </div>
    </Panel>

    <!-- dependency rules -->
    <div class="av-two">
      <Panel eyebrow="依赖" title="外部运行时依赖 · 恰好 4 个">
        <div class="deps">
          <span v-for="d in deps" :key="d" class="dep">{{ d }}</span>
        </div>
        <ul class="rules">
          <li><StatusDot tone="green" /><span><strong>real-gate.ts 是纯叶节点</strong> - 仅导入 step-artifacts（类型）、store/artifact-hash、model/provider-gate。不使用 node:fs、环境变量或提供方客户端。</span></li>
          <li><StatusDot tone="green" /><span><strong>store/ 位于最底层</strong> - artifact-hash.ts 和 strict-json.ts 没有任何内部导入。</span></li>
          <li><StatusDot tone="green" /><span><strong>单向叶节点</strong> - 依赖严格向下，无循环，也不存在低层指向高层的反向边。</span></li>
          <li><StatusDot tone="green" /><span>zod 验证制品；ajv 验证内置的 JSON Schema 2020-12 契约，两者职责不重叠。</span></li>
        </ul>
      </Panel>

      <Panel eyebrow="源码锁定" title="实现基线">
        <dl class="lock">
          <div class="lock__row"><dt>锁定时间</dt><dd>{{ sourceLock.locked_at }}</dd></div>
          <div class="lock__row"><dt>源码仓库</dt><dd>{{ sourceLock.source_repository }}</dd></div>
        </dl>
        <div class="lock__files">
          <div v-for="f in sourceLock.files" :key="f.name" class="lock__file">
            <code class="lock__name">{{ f.name }}</code>
            <HashBadge :hash="f.sha" :head="10" :tail="6" />
          </div>
        </div>
        <p class="lock__note">
          运行时契约内置于 schemas/contracts.v2.json，因此构建不依赖同级仓库。
          将 PRD、contracts 和 controller-spec 的哈希作为实现源码锁。
        </p>
      </Panel>
    </div>

    <!-- hard boundaries -->
    <Panel eyebrow="继承约束" title="硬性边界">
      <div class="bounds">
        <article v-for="b in boundaries" :key="b.title" class="bound">
          <h3 class="bound__title"><span class="bound__mark">+</span>{{ b.title }}</h3>
          <p class="bound__detail">{{ b.detail }}</p>
        </article>
      </div>
    </Panel>

    <!-- fail-closed -->
    <Panel eyebrow="可靠性" title="失败关闭 · 三层防护">
      <p class="av-lede">
        每个真实叶节点都应用同一套三层失败关闭外壳（最初在 real-checkpoint.ts 中建立，
        由 real-gate.ts 复用）：
      </p>
      <ol class="layers">
        <li><strong>强制转换</strong>：使用前将恶意或畸形输入转换为哨兵值。</li>
        <li><strong>外层 try/catch</strong> -> 默认采用失败判定（例如 gate stop_reason = GATE_FAILED、decision = ESCALATE），绝不因崩溃而放行。</li>
        <li><strong>封存 try/catch</strong> -> 若封存制品时抛出异常，则返回 <code class="kbd">record: null</code>，而不是半封存对象；调用方明确暴露该 null。</li>
      </ol>
      <p class="av-note">
        属性模糊测试输入 null / undefined / 42 / {} / [] / Map / Date / throwing-getter，
        并断言门禁永不抛出异常且始终返回失败判定。
      </p>
    </Panel>

    <!-- verify -->
    <Panel eyebrow="如实范围" title="实现情况" scan>
      <div class="reality-grid">
        <div class="reality-item reality-item--green">
          <StatusDot tone="green" label="全部实现（12 个状态）" />
          <p>PREFLIGHT、INGEST、DECOMPOSE、BUILD、RENDER、VERIFY、TRIAGE、REPAIR、REGRESSION、CHECKPOINT、ACCEPT 与 ESCALATE 均已实现。ACCEPT 和 ESCALATE 均为终态，具体结果由证据门禁决定。</p>
        </div>
      </div>
    </Panel>
  </div>
</template>

<style scoped lang="scss">
@use '@/styles/tokens' as *;

.page__lede {
  max-width: 72ch;
  strong {
    color: $ink;
  }
}

.verbs {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: $sp-3;
}
.verb-doc {
  border: 1px solid $border;
  border-left: 2px solid $border-strong;
  border-radius: $r-xs;
  background: $bg-elev-2;
  padding: $sp-3;
  display: flex;
  flex-direction: column;
  gap: $sp-2;
}
.verb-doc__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: $sp-2;
  flex-wrap: wrap;
}
.verb-doc__states {
  font-family: $font-mono;
  font-size: 0.7rem;
  color: $ink-faint;
}
.verb-doc__desc {
  font-size: 0.82rem;
  color: $ink-dim;
  line-height: 1.6;
}

.av-two {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: $sp-4;
  margin: $sp-4 0;
}
@media (max-width: 880px) {
  .av-two {
    grid-template-columns: 1fr;
  }
}

.deps {
  display: flex;
  flex-wrap: wrap;
  gap: $sp-2;
  margin-bottom: $sp-4;
}
.dep {
  font-family: $font-mono;
  font-size: 0.8rem;
  color: $green;
  background: $green-soft;
  border: 1px solid rgba($green, 0.4);
  border-radius: $r-xs;
  padding: 3px 8px;
}

.rules {
  display: flex;
  flex-direction: column;
  gap: $sp-2;
  li {
    display: flex;
    gap: 8px;
    align-items: flex-start;
    font-size: 0.82rem;
    color: $ink-dim;
    line-height: 1.6;
    span {
      flex: 1;
    }
    strong {
      color: $ink;
    }
  }
}

.lock {
  margin: 0 0 $sp-3;
  &__row {
    display: grid;
    grid-template-columns: 90px 1fr;
    gap: $sp-2;
    margin-bottom: 4px;
    dt {
      font-family: $font-pixel;
      font-size: 6px;
      letter-spacing: 0.12em;
      color: $ink-faint;
      text-transform: uppercase;
    }
    dd {
      margin: 0;
      font-family: $font-mono;
      font-size: 0.8rem;
      color: $ink-dim;
    }
  }
}
.lock__files {
  display: flex;
  flex-direction: column;
  gap: $sp-2;
  margin-bottom: $sp-3;
}
.lock__file {
  display: flex;
  align-items: center;
  gap: $sp-3;
  flex-wrap: wrap;
  border: 1px solid $border-faint;
  border-radius: $r-xs;
  padding: $sp-2 $sp-3;
  background: $bg-sunken;
}
.lock__name {
  font-size: 0.76rem;
  color: $cyan;
}
.lock__note {
  font-size: 0.78rem;
  color: $ink-faint;
  line-height: 1.6;
}

.bounds {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: $sp-3;
}
.bound {
  border: 1px solid $border;
  border-radius: $r-xs;
  background: $bg-elev-2;
  padding: $sp-3;
}
.bound__title {
  font-family: $font-display;
  font-size: 0.95rem;
  letter-spacing: 0.04em;
  color: $ink;
  margin-bottom: $sp-2;
  display: flex;
  gap: 8px;
  align-items: center;
}
.bound__mark {
  color: $cyan;
  font-family: $font-mono;
}
.bound__detail {
  font-size: 0.8rem;
  color: $ink-dim;
  line-height: 1.6;
  code {
    color: $ink;
  }
}

.av-lede {
  color: $ink-dim;
  margin-bottom: $sp-3;
  max-width: 70ch;
}
.layers {
  display: flex;
  flex-direction: column;
  gap: $sp-2;
  counter-reset: layer;
  li {
    font-size: 0.84rem;
    color: $ink-dim;
    line-height: 1.6;
    padding-left: $sp-4;
    position: relative;
    &::before {
      content: counter(layer);
      counter-increment: layer;
      position: absolute;
      left: 0;
      top: 0;
      font-family: $font-pixel;
      font-size: 7px;
      color: $cyan;
    }
    strong {
      color: $ink;
    }
  }
}
.av-note {
  font-size: 0.78rem;
  color: $ink-faint;
  margin-top: $sp-3;
  font-style: italic;
}

.reality-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: $sp-3;
}
.reality-item {
  border: 1px solid $border;
  border-left: 2px solid;
  border-radius: $r-xs;
  background: $bg-elev-2;
  padding: $sp-3;
  display: flex;
  flex-direction: column;
  gap: $sp-2;
  p {
    font-size: 0.8rem;
    color: $ink-dim;
    line-height: 1.6;
  }
}
.reality-item--green {
  border-left-color: $green;
}
.reality-item--grey {
  border-left-color: $ink-faint;
}
.reality-item--pink {
  border-left-color: $pink;
}
.reality-item--amber {
  border-left-color: $amber;
}
</style>
