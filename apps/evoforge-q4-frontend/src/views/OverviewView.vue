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
import { shortTime } from '@/utils/hash'

const router = useRouter()
const machine = useMachineStore()
const runs = useRunsStore()

const featured = computed(() => runs.current)
const featuredSummary = computed(() => featured.value?.summary ?? runs.runs[0] ?? null)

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
  return t && t.type === 'ESCALATE' ? t : null
})
const realStates = computed(() =>
  machine.meta ? Object.values(machine.meta.reality).filter((r) => r === 'real').length : 0,
)

onMounted(async () => {
  await Promise.all([machine.load(), runs.loadRuns()])
  const id = runs.runs.find((r) => r.terminal === 'ESCALATE')?.run_id ?? runs.runs[0]?.run_id
  if (id) await runs.loadRun(id)
})

const verbs = [
  {
    v: '它写 / 它画',
    state: 'RENDER',
    tone: 'green' as const,
    desc: 'deterministic render leaf seals a hashed HTML artifact · the image canary replays a Playwright screenshot',
  },
  {
    v: '它验',
    state: 'VERIFY',
    tone: 'cyan' as const,
    desc: '4-check defect table over the sealed artifact · pass = zero defects',
  },
  {
    v: '它修',
    state: 'TRIAGE→CHECKPOINT',
    tone: 'pink' as const,
    desc: 'plan a patch · sandbox-apply · regress · decide CONTINUE / ESCALATE / ACCEPT_CANDIDATE',
  },
  {
    v: 'the gate',
    state: 'gate-v2',
    tone: 'amber' as const,
    desc: 'the only component that may seal a TerminalRecord · recompute, never crash-open',
  },
]
</script>

<template>
  <div class="page overview">
    <!-- hero -->
    <header class="hero">
      <span class="eyebrow">AdventureX 2026 · StepFun Q4 · 讲解视频复刻</span>
      <h1 class="hero__title">
        EvoForge<span class="hero__q">·Q4</span>
      </h1>
      <p class="hero__sub">
        <TerminalText text="unattended self-evolving front-end factory" />
      </p>
      <p class="hero__lede">
        给定源讲解视频 + 任务简报，确定性 12 状态控制器驱动
        <VerbBadge verb="它写 / 它画" small />
        <VerbBadge verb="它验" small />
        <VerbBadge verb="它修" small />
        循环，直到门控接受或升级。模型提议；只有确定性、哈希校验、模式锁定的代码才能推进状态或封存终态记录。
      </p>
      <div class="hero__cta">
        <RouterLink to="/runs" class="btn btn--primary">▶ view runs</RouterLink>
        <RouterLink to="/machine" class="btn btn--ghost">state machine →</RouterLink>
        <span class="tag tag--amber">product · Candidate</span>
      </div>
    </header>

    <!-- quick stats -->
    <div class="overview__stats grid-auto">
      <Panel flush>
        <div class="qstat">
          <StatBlock label="controller states" value="12" hint="PREFLIGHT → ESCALATE" tone="cyan" />
        </div>
      </Panel>
      <Panel flush>
        <div class="qstat">
          <StatBlock label="real states" :value="realStates" hint="of 12 · 8 wired" tone="green" />
        </div>
      </Panel>
      <Panel flush>
        <div class="qstat">
          <StatBlock
            label="gate checks"
            value="15"
            :hint="`${gateStats.pass} pass · ${gateStats.unavailable} unavail · ${gateStats.fail} fail`"
            tone="amber"
          />
        </div>
      </Panel>
      <Panel flush>
        <div class="qstat">
          <StatBlock label="terminal" value="ESCALATE" hint="ACCEPT non-representable" tone="pink" />
        </div>
      </Panel>
    </div>

    <!-- machine + terminal -->
    <div class="overview__two">
      <Panel eyebrow="controller" title="state machine · 12 states">
        <template #actions>
          <RouterLink to="/machine" class="panel__link">full diagram →</RouterLink>
        </template>
        <StateMachine
          v-if="machine.meta"
          :meta="machine.meta"
          :current="featured?.current_state"
          legend
        />
        <p v-else class="muted">loading machine…</p>
      </Panel>

      <Panel eyebrow="gate-v2" title="latest terminal record" scan>
        <template #actions>
          <RouterLink to="/gate" class="panel__link">gate detail →</RouterLink>
        </template>
        <div v-if="terminal" class="term">
          <div class="term__head">
            <StatusDot tone="pink" pulse label="ESCALATE" />
            <span class="term__reason">{{ terminal.stop_reason }}</span>
          </div>
          <ul class="term__defects">
            <li v-for="(d, i) in terminal.open_defects" :key="i">
              <span class="term__defect-mark">▸</span>{{ d }}
            </li>
          </ul>
          <p class="term__hint">{{ terminal.resume_hint }}</p>
          <div class="term__foot">
            <HashBadge label="head" :hash="terminal.event_log_head_hash" copy />
            <span class="term__time">{{ shortTime(terminal.created_at) }}</span>
          </div>
        </div>
        <p v-else class="muted">no terminal record yet</p>
      </Panel>
    </div>

    <!-- four verbs -->
    <Panel eyebrow="the loop" title="four verbs · 它写 / 它画 / 它验 / 它修">
      <div class="verbs">
        <div v-for="x in verbs" :key="x.v" class="verb-card" :class="`verb-card--${x.tone}`">
          <VerbBadge :verb="x.v" />
          <code class="verb-card__state">{{ x.state }}</code>
          <p class="verb-card__desc">{{ x.desc }}</p>
        </div>
      </div>
    </Panel>

    <!-- recent runs -->
    <Panel eyebrow="observability" title="recent runs">
      <template #actions>
        <RouterLink to="/runs" class="panel__link">all runs →</RouterLink>
      </template>
      <table class="dtable">
        <thead>
          <tr>
            <th>run</th>
            <th>title</th>
            <th>state</th>
            <th>terminal</th>
            <th class="r">events</th>
            <th class="r">created</th>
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
                :tone="r.terminal === 'ESCALATE' ? 'pink' : r.terminal ? 'green' : 'cyan'"
                :pulse="!r.terminal"
                :label="r.state"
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
.hero__cta {
  display: flex;
  gap: $sp-3;
  align-items: center;
  flex-wrap: wrap;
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
