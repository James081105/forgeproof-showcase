<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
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

let refreshTimer: ReturnType<typeof setInterval> | null = null

async function loadStatus() {
  loading.value = true
  try {
    status.value = await api.getStatus()
    error.value = null
  } catch (e) {
    error.value = e instanceof Error ? e.message : '状态加载失败'
  } finally {
    loading.value = false
  }
}

onMounted(async () => {
  await loadStatus()
  refreshTimer = setInterval(() => void loadStatus(), 2000)
})

onBeforeUnmount(() => {
  if (refreshTimer) clearInterval(refreshTimer)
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
    { label: '通过', value: g.pass, tone: 'green' },
    { label: '不可用', value: g.unavailable, tone: 'amber' },
    { label: '失败', value: g.fail, tone: 'pink' },
  ]
})

const outcomeBars = computed(() => {
  if (!status.value) return []
  const o = status.value.outcomes
  return [
    { label: 'ESCALATE', value: o.escalated, tone: 'pink', sub: '终态' },
    { label: '进行中', value: o.in_flight, tone: 'cyan', sub: '活跃' },
    { label: '正常', value: o.clean, tone: 'green', sub: 'VERIFY' },
  ]
})

const realityItems = computed(() => {
  if (!status.value) return []
  const s = status.value.state_reality
  return [
    { label: '已实现', value: s.real, tone: 'green', sub: `/ ${s.total}` },
    { label: '部分实现', value: s.partial, tone: 'amber', sub: `/ ${s.total}` },
    { label: '尚未实现', value: s.not_implemented, tone: 'grey', sub: `/ ${s.total}` },
    { label: '已阻断', value: s.blocked, tone: 'pink', sub: `/ ${s.total}` },
  ]
})
</script>

<template>
  <div class="page">
    <header class="page__header">
      <span class="eyebrow">遥测</span>
      <h1 class="page__title">控制器状态</h1>
      <p class="page__lede">
        汇总 ForgeProof 验真进化场的运行健康度、关键指标、门禁检查明细、运行结果、四动作活跃度与状态机实现情况。
        门禁结果和运行结果均由已持久化的实时事件重新计算。缺失证据保持为
        <code class="kbd">UNAVAILABLE</code>，所有证据齐备前 <code class="kbd">all-pass = NO</code>。
      </p>
    </header>

    <div v-if="loading" class="muted">正在加载状态…</div>
    <div v-else-if="error" class="err">{{ error }}</div>

    <template v-if="status">
      <!-- status banner -->
      <Panel eyebrow="系统" title="运行时" class="mb">
        <div class="banner">
          <div class="banner__cell">
            <span class="banner__k">模式</span>
            <StatusDot :tone="status.mode === 'LIVE' ? 'green' : 'amber'" :pulse="status.mode === 'LIVE'" :label="status.mode" />
          </div>
          <div class="banner__cell">
            <span class="banner__k">后端</span>
            <code class="banner__v">{{ status.backend }}</code>
          </div>
          <div class="banner__cell">
            <span class="banner__k">健康度</span>
            <StatusDot :tone="healthTone" pulse :label="status.health" />
          </div>
          <div class="banner__cell banner__cell--r">
            <span class="banner__k">生成时间</span>
            <code class="banner__v">{{ shortTime(status.generated_at) }}</code>
          </div>
        </div>
      </Panel>

      <!-- KPI row -->
      <div class="grid-auto mb">
        <Panel flush><div class="qstat"><StatBlock label="运行总数" :value="status.kpi.total_runs" tone="cyan" /></div></Panel>
        <Panel flush><div class="qstat"><StatBlock label="进行中" :value="status.kpi.in_flight" tone="cyan" hint="活跃循环" /></div></Panel>
        <Panel flush><div class="qstat"><StatBlock label="已升级" :value="status.kpi.escalated" tone="pink" hint="ESCALATE 终态" /></div></Panel>
        <Panel flush><div class="qstat"><StatBlock label="正常" :value="status.kpi.clean" tone="green" hint="停止于 VERIFY" /></div></Panel>
        <Panel flush><div class="qstat"><StatBlock label="事件" :value="status.kpi.events_total" tone="grey" hint="事件链提交" /></div></Panel>
        <Panel flush><div class="qstat"><StatBlock label="门禁通过率" :value="`${status.kpi.gate_pass_rate}%`" tone="amber" :hint="`${status.gate.pass} / ${status.gate.total} 通过`" /></div></Panel>
      </div>

      <!-- charts -->
      <div class="charts">
        <Panel eyebrow="gate-v2" title="门禁检查明细">
          <div class="chart-flex">
            <DonutChart
              :segments="gateSegments"
              center-label="NO"
              center-sub="全部通过"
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

        <Panel eyebrow="运行" title="运行结果">
          <BarChart :bars="outcomeBars" />
          <p class="chart-note">
            ACCEPT 与 ESCALATE 均为已实现终态；当前运行根据证据门禁结果进入 ESCALATE。
          </p>
        </Panel>
      </div>

      <div class="charts">
        <Panel eyebrow="循环" title="四动作活跃度">
          <BarList :items="status.verbs.map(v => ({ label: v.verb, value: v.count, tone: v.tone, sub: v.state }))" />
          <p class="chart-note">所有已持久化实时运行中各动作的提交数。</p>
        </Panel>

        <Panel eyebrow="控制器" title="状态机实现情况">
          <BarList :items="realityItems" />
          <p class="chart-note">
            {{ status.state_reality.total }} 个状态已全部实现，其中 {{ status.state_reality.real }} 个可在本地执行；
            当前未实现或阻断状态数为 {{ status.state_reality.not_implemented + status.state_reality.blocked }}。
          </p>
        </Panel>
      </div>
    </template>

    <p class="env-note">
      <span class="env-note__mark">·</span>
      数据源：<code>{{ USE_MOCK ? '模拟数据 (VITE_USE_MOCK=true)' : `实时后端 (${API_BASE})` }}</code>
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
