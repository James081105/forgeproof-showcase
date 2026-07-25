<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { api, USE_MOCK, API_BASE, type ControllerStatus } from '@/api/endpoints'
import Panel from '@/components/Panel.vue'
import StatBlock from '@/components/StatBlock.vue'
import DonutChart from '@/components/DonutChart.vue'
import BarChart from '@/components/BarChart.vue'
import BarList from '@/components/BarList.vue'
import StatusDot from '@/components/StatusDot.vue'
import { shortTime } from '@/utils/hash'

const status = ref<ControllerStatus | null>(null)
const loading = ref(false)
const error = ref<string | null>(null)

onMounted(async () => {
  loading.value = true
  try {
    status.value = await api.getStatus()
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'failed to load status'
  } finally {
    loading.value = false
  }
})

const healthTone = computed<'green' | 'amber' | 'pink'>(() => {
  const h = status.value?.health
  if (h === 'OPERATIONAL') return 'green'
  if (h === 'DEGRADED') return 'amber'
  return 'pink'
})

const gateSegments = computed(() => {
  if (!status.value) return []
  const g = status.value.gate
  return [
    { label: 'pass', value: g.pass, tone: 'green' },
    { label: 'unavailable', value: g.unavailable, tone: 'amber' },
    { label: 'fail', value: g.fail, tone: 'pink' },
  ]
})

const outcomeBars = computed(() => {
  if (!status.value) return []
  const o = status.value.outcomes
  return [
    { label: 'ESCALATE', value: o.escalated, tone: 'pink', sub: 'terminal' },
    { label: 'in-flight', value: o.in_flight, tone: 'cyan', sub: 'active' },
    { label: 'clean', value: o.clean, tone: 'green', sub: 'VERIFY' },
  ]
})

const realityItems = computed(() => {
  if (!status.value) return []
  const s = status.value.state_reality
  return [
    { label: 'real', value: s.real, tone: 'green', sub: `/ ${s.total}` },
    { label: 'partial', value: s.partial, tone: 'amber', sub: `/ ${s.total}` },
    { label: 'not yet', value: s.not_implemented, tone: 'grey', sub: `/ ${s.total}` },
    { label: 'blocked', value: s.blocked, tone: 'pink', sub: `/ ${s.total}` },
  ]
})
</script>

<template>
  <div class="page">
    <header class="page__header">
      <span class="eyebrow">telemetry</span>
      <h1 class="page__title">Controller Status</h1>
      <p class="page__lede">
        Aggregate health of the EvoForge factory - KPIs, gate-check breakdown,
        run outcomes, four-verb activity, and state-machine reality. The headline:
        11 of 15 gate checks are honestly <code class="kbd">UNAVAILABLE</code>, so
        <code class="kbd">all-pass = NO</code> and ACCEPT stays non-representable.
      </p>
    </header>

    <div v-if="loading" class="muted">loading status…</div>
    <div v-else-if="error" class="err">{{ error }}</div>

    <template v-if="status">
      <!-- status banner -->
      <Panel eyebrow="system" title="runtime" class="mb">
        <div class="banner">
          <div class="banner__cell">
            <span class="banner__k">mode</span>
            <StatusDot :tone="status.mode === 'LIVE' ? 'green' : 'amber'" :pulse="status.mode === 'LIVE'" :label="status.mode" />
          </div>
          <div class="banner__cell">
            <span class="banner__k">backend</span>
            <code class="banner__v">{{ status.backend }}</code>
          </div>
          <div class="banner__cell">
            <span class="banner__k">health</span>
            <StatusDot :tone="healthTone" pulse :label="status.health" />
          </div>
          <div class="banner__cell banner__cell--r">
            <span class="banner__k">generated</span>
            <code class="banner__v">{{ shortTime(status.generated_at) }}</code>
          </div>
        </div>
      </Panel>

      <!-- KPI row -->
      <div class="grid-auto mb">
        <Panel flush><div class="qstat"><StatBlock label="total runs" :value="status.kpi.total_runs" tone="cyan" /></div></Panel>
        <Panel flush><div class="qstat"><StatBlock label="in-flight" :value="status.kpi.in_flight" tone="cyan" hint="active loops" /></div></Panel>
        <Panel flush><div class="qstat"><StatBlock label="escalated" :value="status.kpi.escalated" tone="pink" hint="ESCALATE terminal" /></div></Panel>
        <Panel flush><div class="qstat"><StatBlock label="clean" :value="status.kpi.clean" tone="green" hint="stopped @ VERIFY" /></div></Panel>
        <Panel flush><div class="qstat"><StatBlock label="events" :value="status.kpi.events_total" tone="grey" hint="chain commits" /></div></Panel>
        <Panel flush><div class="qstat"><StatBlock label="gate pass" :value="`${status.kpi.gate_pass_rate}%`" tone="amber" hint="2 / 15 real" /></div></Panel>
      </div>

      <!-- charts -->
      <div class="charts">
        <Panel eyebrow="gate-v2" title="gate check breakdown">
          <div class="chart-flex">
            <DonutChart
              :segments="gateSegments"
              center-label="NO"
              center-sub="all-pass"
            />
            <ul class="legend">
              <li v-for="s in gateSegments" :key="s.label">
                <i class="ldot" :class="`ldot--${s.tone}`"></i>
                <span class="legend__label">{{ s.label }}</span>
                <span class="legend__val">{{ s.value }}</span>
                <span class="legend__pct">{{ Math.round((s.value / 15) * 100) }}%</span>
              </li>
            </ul>
          </div>
        </Panel>

        <Panel eyebrow="runs" title="run outcomes">
          <BarChart :bars="outcomeBars" />
          <p class="chart-note">
            ESCALATE is the expected terminal (ACCEPT non-representable); "clean"
            stops at VERIFY with zero defects (happy-path paradox).
          </p>
        </Panel>
      </div>

      <div class="charts">
        <Panel eyebrow="the loop" title="four-verb activity">
          <BarList :items="status.verbs.map(v => ({ label: v.verb, value: v.count, tone: v.tone, sub: v.state }))" />
          <p class="chart-note">commits per verb across the demo run's wired path.</p>
        </Panel>

        <Panel eyebrow="controller" title="state-machine reality">
          <BarList :items="realityItems" />
          <p class="chart-note">
            8 of 12 states real · INGEST/DECOMPOSE deferred · ACCEPT blocked.
          </p>
        </Panel>
      </div>
    </template>

    <p class="env-note">
      <span class="env-note__mark">·</span>
      data source: <code>{{ USE_MOCK ? 'mock fixtures (VITE_USE_MOCK=true)' : `live backend (${API_BASE})` }}</code>
    </p>
  </div>
</template>

<style scoped lang="scss">
@use '@/styles/tokens' as *;

.mb {
  margin-bottom: $sp-4;
}

.page__lede {
  max-width: 72ch;
}

.banner {
  display: flex;
  flex-wrap: wrap;
  gap: $sp-5;
  align-items: center;
}
.banner__cell {
  display: flex;
  flex-direction: column;
  gap: 3px;
  &--r {
    margin-left: auto;
  }
}
.banner__k {
  font-family: $font-pixel;
  font-size: 6px;
  letter-spacing: 0.12em;
  color: $ink-faint;
  text-transform: uppercase;
}
.banner__v {
  font-family: $font-mono;
  font-size: 0.82rem;
  color: $ink;
}

.qstat {
  padding: $sp-4;
}

.charts {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: $sp-4;
  margin-bottom: $sp-4;
}
@media (max-width: 880px) {
  .charts {
    grid-template-columns: 1fr;
  }
}

.chart-flex {
  display: flex;
  align-items: center;
  gap: $sp-5;
  flex-wrap: wrap;
}

.legend {
  display: flex;
  flex-direction: column;
  gap: $sp-2;
  li {
    display: grid;
    grid-template-columns: 14px 1fr auto auto;
    gap: $sp-2;
    align-items: center;
    font-size: 0.82rem;
  }
}
.legend__label {
  color: $ink-dim;
}
.legend__val {
  font-family: $font-mono;
  color: $ink;
}
.legend__pct {
  font-family: $font-mono;
  font-size: 0.74rem;
  color: $ink-faint;
}
.ldot {
  display: inline-block;
  width: 9px;
  height: 9px;
  border-radius: 50%;
}
.ldot--green {
  background: $green;
}
.ldot--amber {
  background: $amber;
}
.ldot--pink {
  background: $pink;
}
.ldot--cyan {
  background: $cyan;
}
.ldot--grey {
  background: $ink-faint;
}

.chart-note {
  margin-top: $sp-3;
  font-size: 0.78rem;
  color: $ink-faint;
  line-height: 1.6;
}

.env-note {
  margin-top: $sp-4;
  font-size: 0.76rem;
  color: $ink-faint;
  font-family: $font-mono;
  &__mark {
    color: $cyan;
  }
  code {
    color: $ink-dim;
  }
}

.muted {
  color: $ink-faint;
  font-style: italic;
}
.err {
  color: $pink;
  font-family: $font-mono;
}
</style>
