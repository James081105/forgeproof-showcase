<script setup lang="ts">
import { computed, onMounted } from 'vue'
import { useMachineStore } from '@/stores/machine'
import Panel from '@/components/Panel.vue'
import StateMachine from '@/components/StateMachine.vue'
import StatusDot from '@/components/StatusDot.vue'
import { stateRealityLabel } from '@/utils/hash'

const machine = useMachineStore()

onMounted(() => machine.load())

const rows = computed(() => {
  if (!machine.meta) return []
  return machine.meta.states.map((s) => ({
    state: s,
    next: machine.meta!.transitions[s] ?? [],
    reality: machine.meta!.reality[s] ?? 'not-implemented',
    terminal: machine.meta!.terminal.includes(s),
  }))
})

const realityTone = (r: string): 'green' | 'amber' | 'pink' | 'grey' => {
  switch (r) {
    case 'real':
      return 'green'
    case 'partial':
      return 'amber'
    case 'blocked':
      return 'pink'
    default:
      return 'grey'
  }
}

const firewalls = [
  {
    id: '01 · TYPE',
    title: 'gate-intrinsic',
    detail:
      'GateDecision is a single-member union "ESCALATE". There is no ACCEPT value to return — mirrors loop-controller\'s "accept intentionally NOT a possible return".',
  },
  {
    id: '02 · SCHEMA',
    title: 'gate-intrinsic',
    detail:
      'The sealed record fixes decision: z.literal("ESCALATE") and gate_all_pass: z.literal(false). Even a logic bug computing true could not be sealed.',
  },
  {
    id: '03 · NOT-ALL-PASS',
    title: 'caller-bounded',
    detail:
      '≥11 of 15 checks are UNAVAILABLE (no upstream browser artifacts), never silently PASS. An all-pass set is arithmetically out of reach.',
  },
]
</script>

<template>
  <div class="page">
    <header class="page__header">
      <span class="eyebrow">controller</span>
      <h1 class="page__title">State Machine</h1>
      <p class="page__lede">
        A 12-state machine. <strong>The controller is the only component that may transition
        state, write a checkpoint, or write a TerminalRecord.</strong> Every transition is
        guarded by <code class="kbd">transition(from, to)</code>; an illegal edge throws
        <code class="kbd">IllegalTransitionError</code>. The model proposes; only deterministic,
        hash-verified, schema-locked code advances state.
      </p>
    </header>

    <Panel eyebrow="diagram" title="12-state machine · wired path highlighted">
      <StateMachine v-if="machine.meta" :meta="machine.meta" legend />
      <p v-else class="muted">loading…</p>
    </Panel>

    <div class="mv-two">
      <Panel eyebrow="§4" title="transition table">
        <table class="dtable ttable">
          <thead>
            <tr>
              <th>from</th>
              <th>allowed next</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="r in rows" :key="r.state">
              <td class="mono">
                {{ r.state }}
                <span v-if="r.terminal" class="term-mark">terminal</span>
              </td>
              <td class="mono next">
                <span v-if="!r.next.length" class="muted">— no out-edges</span>
                <span v-for="n in r.next" :key="n" class="next-chip">{{ n }}</span>
              </td>
            </tr>
          </tbody>
        </table>
      </Panel>

      <Panel eyebrow="reality" title="implementation status">
        <table class="dtable rtable2">
          <thead>
            <tr>
              <th>state</th>
              <th>status</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="r in rows" :key="r.state">
              <td class="mono">{{ r.state }}</td>
              <td>
                <StatusDot :tone="realityTone(r.reality)" :label="stateRealityLabel(r.reality)" />
              </td>
            </tr>
          </tbody>
        </table>
      </Panel>
    </div>

    <Panel eyebrow="ACCEPT" title="three firewalls · why ACCEPT is non-representable">
      <p class="mv-lede">
        ACCEPT is not merely unreachable — it is structurally non-representable.
        Three independent firewalls each block it:
      </p>
      <div class="firewalls">
        <div v-for="f in firewalls" :key="f.id" class="firewall">
          <div class="firewall__head">
            <span class="firewall__id">{{ f.id }}</span>
            <span class="firewall__kind">{{ f.title }}</span>
          </div>
          <p class="firewall__detail">{{ f.detail }}</p>
        </div>
      </div>
    </Panel>

    <Panel eyebrow="today" title="the wired path">
      <p class="mv-lede">
        <code class="kbd">runStepChainWithRender</code> drives the real portion:
      </p>
      <pre class="path">RENDER -> VERIFY -> (defects?) -> TRIAGE -> REPAIR -> REGRESSION -> CHECKPOINT
                                                                   │
                                              ACCEPT_CANDIDATE ─────┤
                                                                   ▼
                                                    gate-v2-run -> ESCALATE (terminal record)</pre>
      <p class="mv-note">
        A <em>clean</em> render passes VERIFY with zero defects and the chain stops at VERIFY
        (the "happy-path paradox"). The gate's ESCALATE arm is exercised by constructing a
        defect-producing render; <strong>ACCEPT is never emitted</strong>.
      </p>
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

.mv-two {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: $sp-4;
  margin-top: $sp-4;
}
@media (max-width: 880px) {
  .mv-two {
    grid-template-columns: 1fr;
  }
}

.ttable,
.rtable2 {
  th,
  td {
    padding: $sp-2 $sp-3;
    font-size: 0.82rem;
  }
}

.next {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.next-chip {
  font-size: 0.72rem;
  padding: 1px 6px;
  border: 1px solid $border-strong;
  border-radius: $r-xs;
  color: $ink-dim;
  background: $bg-sunken;
}

.term-mark {
  font-family: $font-pixel;
  font-size: 5px;
  letter-spacing: 0.1em;
  color: $pink;
  margin-left: 6px;
  vertical-align: middle;
}

.muted {
  color: $ink-faint;
  font-style: italic;
}

.mv-lede {
  color: $ink-dim;
  margin-bottom: $sp-4;
  max-width: 70ch;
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
  gap: $sp-2;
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
  font-size: 0.7rem;
  color: $ink-faint;
}
.firewall__detail {
  font-size: 0.8rem;
  color: $ink-dim;
  line-height: 1.6;
}

.path {
  font-family: $font-mono;
  font-size: 0.74rem;
  color: $green;
  background: $bg-sunken;
  border: 1px solid $border;
  border-radius: $r-xs;
  padding: $sp-3;
  overflow-x: auto;
  white-space: pre;
  line-height: 1.5;
}

.mv-note {
  font-size: 0.82rem;
  color: $ink-faint;
  margin-top: $sp-3;
  max-width: 70ch;
  em {
    color: $ink-dim;
    font-style: italic;
  }
  strong {
    color: $pink;
  }
}
</style>
