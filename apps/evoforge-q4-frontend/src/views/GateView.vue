<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { api, type GateReport } from '@/api/endpoints'
import { useRunsStore } from '@/stores/runs'
import Panel from '@/components/Panel.vue'
import GateGrid from '@/components/GateGrid.vue'
import StatBlock from '@/components/StatBlock.vue'
import StatusDot from '@/components/StatusDot.vue'
import HashBadge from '@/components/HashBadge.vue'
import { shortTime } from '@/utils/hash'

const runs = useRunsStore()
const route = useRoute()
const gate = ref<GateReport | null>(null)
const selectedRunId = ref<string | null>(null)
const loading = ref(false)
const error = ref<string | null>(null)
let pollTimer: ReturnType<typeof setInterval> | null = null

const terminal = computed(() => gate.value?.terminal ?? null)

async function loadGate(silent = false): Promise<void> {
  if (!silent) loading.value = true
  error.value = null
  try {
    if (!runs.runs.length) await runs.loadRuns()
    const routeId = typeof route.params.id === 'string' ? route.params.id : null
    const id = routeId ?? runs.runs.find((r) => r.terminal === 'ESCALATE')?.run_id ?? runs.runs[0]?.run_id
    selectedRunId.value = id ?? null
    gate.value = id ? await api.getGate(id) : null
  } catch (e) {
    error.value = e instanceof Error ? e.message : '门禁加载失败'
  } finally {
    if (!silent) loading.value = false
  }
}

onMounted(() => {
  void loadGate()
  pollTimer = setInterval(() => { void loadGate(true) }, 2_000)
})
onUnmounted(() => { if (pollTimer) clearInterval(pollTimer) })
watch(() => route.params.id, () => { void loadGate() })
</script>

<template>
  <div class="page">
    <header class="page__header">
      <span class="eyebrow">{{ selectedRunId ?? 'gate-v2-run' }}</span>
      <h1 class="page__title">门禁</h1>
      <p class="page__lede">
        不变量 #6 的关键：这是<strong>唯一</strong>可以封存 <code class="kbd">TerminalRecord</code>
        的组件。它重新计算与浏览器无关的检查；缺少证据即升级。缺失或模糊的证明视为失败，绝不视为通过。
        下方计数由选中的持久化运行重新计算。任何 <code class="kbd">FAIL</code> 或
        <code class="kbd">UNAVAILABLE</code> 都会保持 all-pass 为 false 并封存升级结果。
      </p>
    </header>

    <div v-if="loading" class="muted">正在加载门禁…</div>
    <div v-else-if="error" class="err">{{ error }}</div>

    <template v-if="gate">
      <!-- gate stats -->
      <div class="gv-stats grid-auto">
        <Panel flush>
          <div class="qstat"><StatBlock label="通过" :value="gate.pass_count" tone="green" /></div>
        </Panel>
        <Panel flush>
          <div class="qstat"><StatBlock label="失败" :value="gate.fail_count" tone="pink" /></div>
        </Panel>
        <Panel flush>
          <div class="qstat"><StatBlock label="不可用" :value="gate.unavailable_count" tone="amber" hint="如实报告，绝不静默判定 PASS" /></div>
        </Panel>
        <Panel flush>
          <div class="qstat">
            <StatBlock
              label="全部通过？"
              :value="gate.pass_count === 15 ? 'YES' : 'NO'"
              :tone="gate.pass_count === 15 ? 'green' : 'pink'"
              :hint="gate.pass_count === 15 ? '15 项证据门禁均已通过' : '当前证据未满足 ACCEPT'"
            />
          </div>
        </Panel>
      </div>

      <!-- the 15 checks -->
      <Panel eyebrow="检查" title="15 项门禁检查 · PASS / FAIL / UNAVAILABLE">
        <GateGrid :set="gate.checks" />
      </Panel>

      <!-- three firewalls -->
      <Panel eyebrow="ACCEPT" title="验收状态 · 证据条件">
        <div class="firewalls">
          <div v-for="f in gate.firewalls" :key="f.id" class="firewall">
            <div class="firewall__head">
              <span class="firewall__id">{{ f.id }}</span>
              <span class="firewall__kind">{{ f.kind }}</span>
            </div>
            <p class="firewall__label">{{ f.label }}</p>
            <p class="firewall__detail">{{ f.detail }}</p>
          </div>
        </div>
      </Panel>

      <!-- terminal record -->
      <Panel eyebrow="已封存" :title="`终态记录 · ${terminal?.type ?? 'RUNNING'}`" scan>
        <div v-if="terminal" class="term">
          <div class="term__head">
            <StatusDot :tone="terminal.type === 'ACCEPT' ? 'green' : 'pink'" pulse :label="terminal.type" />
            <span class="term__reason">
              {{ terminal.type === 'ACCEPT' ? '15 / 15 ALL_GATES_PASS' : `stop_reason: ${terminal.stop_reason}` }}
            </span>
            <span class="term__time">{{ shortTime(terminal.created_at) }}</span>
          </div>

          <div v-if="terminal.type === 'ESCALATE'" class="term__section">
            <span class="term__label">未解决缺陷</span>
            <ul class="term__defects">
              <li v-for="(d, i) in terminal.open_defects" :key="i"><span class="mark">▸</span>{{ d }}</li>
            </ul>
          </div>

          <div v-if="terminal.type === 'ESCALATE'" class="term__section">
            <span class="term__label">恢复提示</span>
            <p class="term__hint">{{ terminal.resume_hint }}</p>
          </div>

          <div v-if="terminal.type === 'ESCALATE'" class="term__refs">
            <HashBadge label="checkpoint" :hash="terminal.checkpoint_ref" />
            <HashBadge label="provider_audit" :hash="terminal.provider_audit_hash" copy />
            <HashBadge label="best_html" :hash="terminal.best_html_ref" />
            <HashBadge label="event_head" :hash="terminal.event_log_head_hash ?? null" copy />
          </div>
          <div v-else class="term__refs">
            <HashBadge label="final_html" :hash="terminal.final_html_ref" />
            <HashBadge label="event_head" :hash="terminal.event_log_head_hash" copy />
          </div>
        </div>
        <p v-else class="muted">暂无终态记录</p>
      </Panel>
    </template>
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

.gv-stats {
  margin-bottom: $sp-4;
}
.qstat {
  padding: $sp-4;
}

.firewalls {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: $sp-3;
}
.firewall {
  border: 1px solid $border;
  border-left: 2px solid $pink;
  border-radius: $r-xs;
  background: $bg-elev-2;
  padding: $sp-3;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.firewall__head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: $sp-2;
}
.firewall__id {
  font-family: $font-pixel;
  font-size: 7px;
  letter-spacing: 0.1em;
  color: $pink;
}
.firewall__kind {
  font-family: $font-mono;
  font-size: 0.68rem;
  color: $ink-faint;
}
.firewall__label {
  font-size: 0.8rem;
  color: $ink;
}
.firewall__detail {
  font-size: 0.78rem;
  color: $ink-dim;
  line-height: 1.6;
}

.term {
  display: flex;
  flex-direction: column;
  gap: $sp-4;
}
.term__head {
  display: flex;
  align-items: center;
  gap: $sp-3;
  flex-wrap: wrap;
  padding-bottom: $sp-3;
  border-bottom: 1px dashed $border;
}
.term__reason {
  font-family: $font-mono;
  font-size: 0.86rem;
  color: $pink;
}
.term__time {
  margin-left: auto;
  font-family: $font-mono;
  font-size: 0.74rem;
  color: $ink-faint;
}
.term__section {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.term__label {
  font-family: $font-pixel;
  font-size: 7px;
  letter-spacing: 0.14em;
  color: $cyan;
  text-transform: uppercase;
  &::before {
    content: '+ ';
  }
}
.term__defects {
  display: flex;
  flex-direction: column;
  gap: 3px;
  font-size: 0.82rem;
  color: $ink-dim;
  li {
    display: flex;
    gap: 6px;
  }
}
.mark {
  color: $amber;
}
.term__hint {
  font-size: 0.82rem;
  color: $ink;
  line-height: 1.6;
  border-left: 2px solid $border-strong;
  padding-left: $sp-3;
}
.term__refs {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: $sp-2;
  padding-top: $sp-3;
  border-top: 1px dashed $border;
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
