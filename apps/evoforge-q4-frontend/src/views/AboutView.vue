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
    states: 'RENDER (+ image canary)',
    desc: 'deterministic render leaf seals a hashed HTML artifact; the image-canary subsystem is a real, replayable Playwright screenshot check.',
  },
  {
    v: '它验',
    states: 'VERIFY',
    desc: '4-check defect table (hash mismatch / content-hash / provider-evidence / html-hash) over the sealed artifact. Pass = zero defects.',
  },
  {
    v: '它修',
    states: 'TRIAGE -> REPAIR -> REGRESSION -> CHECKPOINT',
    desc: 'plan a patch, apply it in a sandbox with reconciliation, regress the result, then decide CONTINUE / ESCALATE / ACCEPT_CANDIDATE.',
  },
  {
    v: 'the gate',
    states: 'gate-v2 on CHECKPOINT->ESCALATE',
    desc: 'the only component that may seal a TerminalRecord artifact. Recomputes browser-independent checks; missing evidence -> ESCALATE.',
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
    title: 'single-model lock',
    detail: 'step-explore only, endpoint https://api.stepfun.com/v1/messages only. No fallback / router / alias. A different response model is a PROVIDER_VIOLATION, not a retry reason.',
  },
  {
    title: 'append-only growth',
    detail: 'artifact schemas + factories are appended, never rewritten; locked source docs (PRD / contracts / controller-spec) tracked by hash in docs/source-lock.json.',
  },
  {
    title: 'no secrets in the repo',
    detail: 'STEPFUN_API_KEY lives only in the shell; only .env.example placeholders are committed. Never written, printed, or copied into prompts or evidence.',
  },
  {
    title: 'adversarial review + property fuzz',
    detail: 'every slice ships adversarial review + negative tests + seeded property fuzz (mulberry32, no Math.random). Fail-closed, never crash-open.',
  },
]
</script>

<template>
  <div class="page">
    <header class="page__header">
      <span class="eyebrow">docs</span>
      <h1 class="page__title">Architecture</h1>
      <p class="page__lede">
        EvoForge is an unattended self-evolving front-end factory. The design principle
        throughout is <strong>fail-closed determinism</strong>: the model proposes, but only
        deterministic, hash-verified, schema-locked code may advance state or seal a terminal
        record. A missing or ambiguous proof is treated as failure, never as a pass.
      </p>
    </header>

    <!-- four verbs -->
    <Panel eyebrow="the loop" title="four verbs · 它写 / 它画 / 它验 / 它修">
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
      <Panel eyebrow="deps" title="external runtime dependencies · exactly 4">
        <div class="deps">
          <span v-for="d in deps" :key="d" class="dep">{{ d }}</span>
        </div>
        <ul class="rules">
          <li><StatusDot tone="green" /><span><strong>real-gate.ts is a pure leaf</strong> - imports only step-artifacts (types), store/artifact-hash, model/provider-gate. No node:fs, no env, no provider client.</span></li>
          <li><StatusDot tone="green" /><span><strong>store/ is leaf-most</strong> - artifact-hash.ts and strict-json.ts have zero internal imports.</span></li>
          <li><StatusDot tone="green" /><span><strong>single-direction leaves</strong> - dependencies point strictly downward, no cycles, no back-edges from a lower layer to a higher one.</span></li>
          <li><StatusDot tone="green" /><span>zod validates artifacts; ajv validates the vendored JSON Schema 2020-12 contracts. The two do not overlap.</span></li>
        </ul>
      </Panel>

      <Panel eyebrow="source-lock" title="implementation baseline">
        <dl class="lock">
          <div class="lock__row"><dt>locked at</dt><dd>{{ sourceLock.locked_at }}</dd></div>
          <div class="lock__row"><dt>source repo</dt><dd>{{ sourceLock.source_repository }}</dd></div>
        </dl>
        <div class="lock__files">
          <div v-for="f in sourceLock.files" :key="f.name" class="lock__file">
            <code class="lock__name">{{ f.name }}</code>
            <HashBadge :hash="f.sha" :head="10" :tail="6" />
          </div>
        </div>
        <p class="lock__note">
          Runtime contracts are vendored under schemas/contracts.v2.json so builds do not
          depend on a sibling repository. Treat PRD, contracts, and controller-spec hashes as
          the implementation source lock.
        </p>
      </Panel>
    </div>

    <!-- hard boundaries -->
    <Panel eyebrow="inherited constraints" title="hard boundaries">
      <div class="bounds">
        <article v-for="b in boundaries" :key="b.title" class="bound">
          <h3 class="bound__title"><span class="bound__mark">+</span>{{ b.title }}</h3>
          <p class="bound__detail">{{ b.detail }}</p>
        </article>
      </div>
    </Panel>

    <!-- fail-closed -->
    <Panel eyebrow="safety" title="fail-closed · three layers">
      <p class="av-lede">
        Every real leaf applies the same three-layer fail-closed shell (first established in
        real-checkpoint.ts, reused by real-gate.ts):
      </p>
      <ol class="layers">
        <li><strong>Coerce</strong> hostile/malformed input to sentinels before use.</li>
        <li><strong>Outer try/catch</strong> -> default to the failing decision (e.g. gate stop_reason = GATE_FAILED, decision = ESCALATE) - never crash-open.</li>
        <li><strong>Seal try/catch</strong> -> if sealing the artifact throws, return <code class="kbd">record: null</code> rather than a half-sealed object; callers surface the null explicitly.</li>
      </ol>
      <p class="av-note">
        Property fuzzers feed null / undefined / 42 / {} / [] / Map / Date / throwing-getter
        and assert the gate never throws and always returns the failing decision.
      </p>
    </Panel>

    <!-- verify -->
    <Panel eyebrow="honest scope" title="implementation reality" scan>
      <div class="reality-grid">
        <div class="reality-item reality-item--green">
          <StatusDot tone="green" label="real (8 states)" />
          <p>BUILD-stub, RENDER, VERIFY, TRIAGE, REPAIR, REGRESSION, CHECKPOINT, gate-v2 ESCALATE terminal record + image-canary subsystem.</p>
        </div>
        <div class="reality-item reality-item--grey">
          <StatusDot tone="grey" label="not implemented" />
          <p>INGEST, DECOMPOSE (source canonicalize/freeze + plan decomposition). PREFLIGHT exists as a CLI preflight but is not wired into the chain loop.</p>
        </div>
        <div class="reality-item reality-item--pink">
          <StatusDot tone="pink" label="structurally blocked" />
          <p>ACCEPT (non-representable). COMPETITION_READY belongs to a separate future gate-v2-release slice.</p>
        </div>
        <div class="reality-item reality-item--amber">
          <StatusDot tone="amber" label="deferred debt" />
          <p>true semantic closure (re-render -> re-verify -> diff), full provenance binding, the 11 browser-dependent gate checks.</p>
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
