<script setup lang="ts">
import { computed, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { useMachineStore } from '@/stores/machine'
import { useRunsStore } from '@/stores/runs'
import Panel from '@/components/Panel.vue'
import StatBlock from '@/components/StatBlock.vue'
import StateMachine from '@/components/StateMachine.vue'
import TerminalText from '@/components/TerminalText.vue'
import HashBadge from '@/components/HashBadge.vue'
import VerbBadge from '@/components/VerbBadge.vue'
import StatusDot from '@/components/StatusDot.vue'
import LaunchRunForm from '@/components/LaunchRunForm.vue'
import { shortTime } from '@/utils/hash'

const router = useRouter()
const machine = useMachineStore()
const runs = useRunsStore()

const preferredSummary = computed(() =>
  runs.runs.find((run) => run.delivery_status === 'ACCEPTED')
  ?? runs.runs.find((run) => run.delivery_status === 'RUNNING')
  ?? runs.runs[0]
  ?? null,
)
const featured = computed(() =>
  runs.current?.summary.run_id === preferredSummary.value?.run_id ? runs.current : null,
)
const featuredSummary = computed(() => featured.value?.summary ?? preferredSummary.value)
const deliveryStatus = computed(() => featuredSummary.value?.delivery_status ?? 'RUNNING')
const deliveryTone = computed<'green' | 'pink' | 'cyan'>(() =>
  deliveryStatus.value === 'ACCEPTED'
    ? 'green'
    : ['ESCALATED', 'FAILED'].includes(deliveryStatus.value)
      ? 'pink'
      : 'cyan',
)

// gate stats pulled from the featured run
const gateStats = computed(() => {
  const s = featuredSummary.value
  return {
    pass: s?.gate_pass ?? 0,
    unavailable: s?.gate_unavailable ?? 0,
    fail: s?.gate_fail ?? 0,
  }
})

const terminal = computed(() => {
  const t = featured.value?.terminal ?? null
  return deliveryStatus.value !== 'RUNNING' ? t : null
})
const realStates = computed(() =>
  machine.meta ? Object.values(machine.meta.reality).filter((r) => r === 'real').length : 0,
)

onMounted(async () => {
  await Promise.all([machine.load(), runs.loadRuns()])
  const id = preferredSummary.value?.run_id
  if (id) await runs.loadRun(id)
})

const verbs = [
  {
    v: '它写 / 它画',
    state: 'RENDER',
    tone: 'green' as const,
    desc: '确定性渲染叶节点封存带哈希的 HTML 制品 · 仅在浏览器运行后展示图像证据',
  },
  {
    v: '它验',
    state: 'VERIFY',
    tone: 'cyan' as const,
    desc: '对封存制品执行 4 项检查并生成缺陷表 · 通过 = 零缺陷',
  },
  {
    v: '它修',
    state: 'TRIAGE→CHECKPOINT',
    tone: 'pink' as const,
    desc: '规划补丁 · 沙箱应用 · 回归验证 · 决定 CONTINUE / ESCALATE / ACCEPT_CANDIDATE',
  },
  {
    v: '门禁',
    state: 'gate-v2',
    tone: 'amber' as const,
    desc: '唯一可封存 TerminalRecord 的组件 · 重新计算，绝不因崩溃而放行',
  },
]
</script>

<template>
  <div class="page overview">
    <!-- hero -->
    <header class="hero">
      <span class="eyebrow">AdventureX 2026</span>
      <h1 class="hero__title">
        ForgeProof<span class="hero__q">·验真进化场</span>
      </h1>
      <p class="hero__sub">
        <TerminalText text="无人值守的自进化前端工厂" />
      </p>
      <p class="hero__lede">
        给定源讲解视频 + 任务简报，确定性 12 状态控制器驱动
        <VerbBadge verb="它写 / 它画" small />
        <VerbBadge verb="它验" small />
        <VerbBadge verb="它修" small />
        循环，直到门控接受或升级。模型提议；只有确定性、哈希校验、模式锁定的代码才能推进状态或封存终态记录。
      </p>
      <div class="hero__launch">
        <LaunchRunForm />
      </div>
    </header>

    <!-- quick stats -->
    <div class="overview__stats grid-auto">
      <Panel flush>
        <div class="qstat">
          <StatBlock label="控制器状态" value="12" hint="PREFLIGHT → ESCALATE" tone="cyan" />
        </div>
      </Panel>
      <Panel flush>
        <div class="qstat">
          <StatBlock label="已实现状态" :value="realStates" hint="共 12 个 · 全部实现" tone="green" />
        </div>
      </Panel>
      <Panel flush>
        <div class="qstat">
          <StatBlock
            label="门禁检查"
            value="15"
            :hint="`${gateStats.pass} 通过 · ${gateStats.unavailable} 不可用 · ${gateStats.fail} 失败`"
            tone="amber"
          />
        </div>
      </Panel>
      <Panel flush>
        <div class="qstat">
          <StatBlock label="当前交付状态" :value="deliveryStatus" hint="ACCEPTED 需门禁、长跑与审计全部通过" :tone="deliveryTone" />
        </div>
      </Panel>
    </div>

    <!-- machine + terminal -->
    <div class="overview__two">
      <Panel eyebrow="控制器" title="状态机 · 12 个状态">
        <template #actions>
          <RouterLink to="/machine" class="panel__link">完整图表 →</RouterLink>
        </template>
        <StateMachine
          v-if="machine.meta"
          :meta="machine.meta"
          :current="featured?.current_state"
          legend
        />
        <p v-else class="muted">正在加载状态机…</p>
      </Panel>

      <Panel eyebrow="gate-v2" title="最新终态记录" scan>
        <template #actions>
          <RouterLink to="/gate" class="panel__link">门禁详情 →</RouterLink>
        </template>
        <div v-if="terminal" class="term">
          <div class="term__head">
            <StatusDot :tone="deliveryTone" :label="deliveryStatus" />
            <span class="term__reason">{{ terminal.type === 'ACCEPT' ? 'ALL_GATES_PASS' : terminal.stop_reason }}</span>
          </div>
          <ul v-if="terminal.type === 'ESCALATE'" class="term__defects">
            <li v-for="(d, i) in terminal.open_defects" :key="i">
              <span class="term__defect-mark">▸</span>{{ d }}
            </li>
          </ul>
          <p class="term__hint">{{ terminal.type === 'ACCEPT' ? '门禁、长跑与独立审计均已通过。' : terminal.resume_hint }}</p>
          <div class="term__foot">
            <HashBadge label="链头" :hash="terminal.event_log_head_hash" copy />
            <span class="term__time">{{ shortTime(terminal.created_at) }}</span>
          </div>
        </div>
        <p v-else class="muted">暂无终态记录</p>
      </Panel>
    </div>

    <!-- four verbs -->
    <Panel eyebrow="循环" title="四个动作 · 它写 / 它画 / 它验 / 它修">
      <div class="verbs">
        <div v-for="x in verbs" :key="x.v" class="verb-card" :class="`verb-card--${x.tone}`">
          <VerbBadge :verb="x.v" />
          <code class="verb-card__state">{{ x.state }}</code>
          <p class="verb-card__desc">{{ x.desc }}</p>
        </div>
      </div>
    </Panel>

    <!-- recent runs -->
    <Panel eyebrow="可观测性" title="最近运行">
      <template #actions>
        <RouterLink to="/runs" class="panel__link">全部运行 →</RouterLink>
      </template>
      <table class="dtable">
        <thead>
          <tr>
            <th>运行</th>
            <th>标题</th>
            <th>状态</th>
            <th>终态</th>
            <th class="r">事件</th>
            <th class="r">创建时间</th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="r in runs.runs.slice(0, 3)"
            :key="r.run_id"
            class="runrow"
            @click="router.push({ name: 'run-detail', params: { id: r.run_id } })"
          >
            <td class="mono">{{ r.run_id.slice(0, 18) }}…</td>
            <td>{{ r.title }}</td>
            <td>
              <StatusDot
                :tone="r.delivery_status === 'ACCEPTED' ? 'green' : ['ESCALATED', 'FAILED'].includes(r.delivery_status ?? '') ? 'pink' : 'cyan'"
                :pulse="r.delivery_status === 'RUNNING'"
                :label="`${r.state} / ${r.delivery_status ?? 'RUNNING'}`"
              />
            </td>
            <td class="mono">{{ r.terminal ?? '—' }}</td>
            <td class="mono r">{{ r.event_count }}</td>
            <td class="mono r">{{ shortTime(r.created_at) }}</td>
          </tr>
        </tbody>
      </table>
    </Panel>
  </div>
</template>

<style scoped lang="scss">
@use '@/styles/tokens' as *;

.overview {
  display: flex;
  flex-direction: column;
  gap: $sp-6;
}

.hero {
  padding: $sp-8 0 $sp-2;
}
.hero__title {
  font-size: clamp(2.2rem, 7vw, 3.6rem);
  letter-spacing: 0.04em;
  margin: $sp-2 0;
}
.hero__q {
  color: $cyan;
}
.hero__sub {
  font-family: $font-mono;
  font-size: 0.95rem;
  color: $green;
  margin-bottom: $sp-3;
}
.hero__lede {
  max-width: 70ch;
  color: $ink-dim;
  font-size: 0.92rem;
  line-height: 1.7;
  display: inline;
  :deep(.verb) {
    margin: 0 2px;
  }
}
.hero__launch {
  max-width: 760px;
  margin-top: $sp-5;
}

.overview__stats {
  margin-top: $sp-2;
}
.qstat {
  padding: $sp-4;
}

.overview__two {
  display: grid;
  grid-template-columns: 1.4fr 1fr;
  gap: $sp-4;
}
@media (max-width: 880px) {
  .overview__two {
    grid-template-columns: 1fr;
  }
}

.muted {
  color: $ink-faint;
  font-style: italic;
  font-size: 0.85rem;
}

.term {
  display: flex;
  flex-direction: column;
  gap: $sp-3;
}
.term__head {
  display: flex;
  align-items: center;
  gap: $sp-3;
  flex-wrap: wrap;
}
.term__reason {
  font-family: $font-mono;
  font-size: 0.86rem;
  color: $pink;
  letter-spacing: 0.04em;
}
.term__defects {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 0.82rem;
  color: $ink-dim;
  li {
    display: flex;
    gap: 6px;
  }
}
.term__defect-mark {
  color: $amber;
}
.term__hint {
  font-size: 0.8rem;
  color: $ink-faint;
  font-style: italic;
  border-left: 2px solid $border-strong;
  padding-left: $sp-3;
}
.term__foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: $sp-3;
  flex-wrap: wrap;
  padding-top: $sp-2;
  border-top: 1px dashed $border;
}
.term__time {
  font-family: $font-mono;
  font-size: 0.74rem;
  color: $ink-faint;
}

.verbs {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: $sp-3;
}
.verb-card {
  display: flex;
  flex-direction: column;
  gap: $sp-2;
  padding: $sp-3;
  border: 1px solid $border;
  border-left: 2px solid;
  border-radius: $r-xs;
  background: $bg-elev-2;
}
.verb-card--green {
  border-left-color: $green;
}
.verb-card--cyan {
  border-left-color: $cyan;
}
.verb-card--pink {
  border-left-color: $pink;
}
.verb-card--amber {
  border-left-color: $amber;
}
.verb-card__state {
  font-family: $font-mono;
  font-size: 0.74rem;
  color: $ink-faint;
}
.verb-card__desc {
  font-size: 0.8rem;
  color: $ink-dim;
  line-height: 1.6;
}

.panel__link {
  font-family: $font-mono;
  font-size: 0.78rem;
  color: $cyan;
  &:hover {
    text-decoration: underline;
    text-decoration-style: dotted;
  }
}

.runrow {
  cursor: pointer;
  &:hover {
    background: $ink-soft;
  }
}

.dtable .r {
  text-align: right;
}
</style>
