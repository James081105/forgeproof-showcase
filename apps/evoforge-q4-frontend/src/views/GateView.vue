<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { api, type GateReport } from '@/api/endpoints'
import { useRunsStore } from '@/stores/runs'
import Panel from '@/components/Panel.vue'
import GateGrid from '@/components/GateGrid.vue'
import StatBlock from '@/components/StatBlock.vue'
import StatusDot from '@/components/StatusDot.vue'
import HashBadge from '@/components/HashBadge.vue'
import { shortTime } from '@/utils/hash'

const runs = useRunsStore()
const gate = ref<GateReport | null>(null)
const loading = ref(false)
const error = ref<string | null>(null)

const terminal = computed(() => {
  const t = gate.value?.terminal ?? null
  return t && t.type === 'ESCALATE' ? t : null
})

onMounted(async () => {
  loading.value = true
  try {
    if (!runs.runs.length) await runs.loadRuns()
    const id = runs.runs.find((r) => r.terminal === 'ESCALATE')?.run_id ?? runs.runs[0]?.run_id
    if (id) gate.value = await api.getGate(id)
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'failed to load gate'
  } finally {
    loading.value = false
  }
})
</script>

<template>
  <div class="page">
    <header class="page__header">
      <span class="eyebrow">gate-v2-run</span>
      <h1 class="page__title">Gate</h1>
      <p class="page__lede">
        The keystone of invariant #6: the <strong>only</strong> component that may seal a
        <code class="kbd">TerminalRecord</code>. It recomputes browser-independent checks;
        missing evidence escalates. A missing or ambiguous proof is failure, never a pass.
        Of 15 checks, 4 are real this slice; 11 are honestly <code class="kbd">UNAVAILABLE</code>
        - so an all-pass set is arithmetically out of reach.
      </p>
    </header>

    <div v-if="loading" class="muted">loading gate…</div>
    <div v-else-if="error" class="err">{{ error }}</div>

    <template v-if="gate">
      <!-- gate stats -->
      <div class="gv-stats grid-auto">
        <Panel flush>
          <div class="qstat"><StatBlock label="pass" :value="gate.pass_count" tone="green" /></div>
        </Panel>
        <Panel flush>
          <div class="qstat"><StatBlock label="fail" :value="gate.fail_count" tone="pink" /></div>
        </Panel>
        <Panel flush>
          <div class="qstat"><StatBlock label="unavailable" :value="gate.unavailable_count" tone="amber" hint="honestly reported, never silent PASS" /></div>
        </Panel>
        <Panel flush>
          <div class="qstat"><StatBlock label="all-pass?" value="NO" tone="pink" hint="ACCEPT non-representable" /></div>
        </Panel>
      </div>

      <!-- the 15 checks -->
      <Panel eyebrow="checks" title="15 gate checks · PASS / FAIL / UNAVAILABLE">
        <GateGrid :set="gate.checks" />
      </Panel>

      <!-- three firewalls -->
      <Panel eyebrow="ACCEPT" title="three firewalls · why ACCEPT cannot be sealed">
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
      <Panel eyebrow="sealed" title="terminal record · ESCALATE" scan>
        <div v-if="terminal" class="term">
          <div class="term__head">
            <StatusDot tone="pink" pulse :label="terminal.type" />
            <span class="term__reason">stop_reason: {{ terminal.stop_reason }}</span>
            <span class="term__time">{{ shortTime(terminal.created_at) }}</span>
          </div>

          <div class="term__section">
            <span class="term__label">open defects</span>
            <ul class="term__defects">
              <li v-for="(d, i) in terminal.open_defects" :key="i"><span class="mark">▸</span>{{ d }}</li>
            </ul>
          </div>

          <div class="term__section">
            <span class="term__label">resume hint</span>
            <p class="term__hint">{{ terminal.resume_hint }}</p>
          </div>

          <div class="term__refs">
            <HashBadge label="checkpoint" :hash="terminal.checkpoint_ref" />
            <HashBadge label="provider_audit" :hash="terminal.provider_audit_hash" copy />
            <HashBadge label="best_html" :hash="terminal.best_html_ref" />
            <HashBadge label="event_head" :hash="terminal.event_log_head_hash ?? null" copy />
          </div>
        </div>
        <p v-else class="muted">no terminal record</p>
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
