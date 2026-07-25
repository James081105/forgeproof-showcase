<script setup lang="ts">
import { computed, onMounted, watch } from 'vue'
import { useRoute } from 'vue-router'
import { useRunsStore } from '@/stores/runs'
import type {
  Checkpoint,
  PatchPlan,
  RenderArtifact,
  RepairAttempt,
  SealedArtifact,
  TerminalRecord,
  VerificationReport,
} from '@/api/endpoints'
import Panel from '@/components/Panel.vue'
import EventChain from '@/components/EventChain.vue'
import ArtifactCard from '@/components/ArtifactCard.vue'
import HashBadge from '@/components/HashBadge.vue'
import StatusDot from '@/components/StatusDot.vue'
import VerbBadge from '@/components/VerbBadge.vue'
import { shortTime } from '@/utils/hash'

const route = useRoute()
const runs = useRunsStore()

const id = computed(() => String(route.params.id))

onMounted(() => runs.loadRun(id.value))
watch(id, (v) => runs.loadRun(v))

// auto-stop the simulated stream once it has replayed the whole chain
watch(
  () => runs.streamed.length,
  (n) => {
    if (runs.isStreaming && runs.current && n >= runs.current.events.length) {
      runs.stopStream()
    }
  },
)

const run = computed(() => runs.current)
const events = computed(() => runs.events)

/** artifacts in causal order, deduped by ref */
const orderedArtifacts = computed(() => {
  if (!run.value) return [] as { ref: string; art: SealedArtifact }[]
  const seen = new Set<string>()
  const out: { ref: string; art: SealedArtifact }[] = []
  for (const ev of run.value.events) {
    if (seen.has(ev.artifact_ref)) continue
    const art = run.value.artifacts[ev.artifact_ref]
    if (art) {
      out.push({ ref: ev.artifact_ref, art })
      seen.add(ev.artifact_ref)
    }
  }
  return out
})

function toggleStream() {
  if (runs.isStreaming) runs.stopStream()
  else runs.startStream(id.value)
}

// type-narrowing helpers (artifacts are stored as the base type)
const asRender = (a: SealedArtifact) => a as RenderArtifact
const asVerify = (a: SealedArtifact) => a as VerificationReport
const asPatch = (a: SealedArtifact) => a as PatchPlan
const asRepair = (a: SealedArtifact) => a as RepairAttempt
const asCheckpoint = (a: SealedArtifact) => a as Checkpoint
const asTerminal = (a: SealedArtifact) =>
  a as unknown as Extract<TerminalRecord, { type: 'ESCALATE' }>
const asHtml = (a: SealedArtifact) => a as SealedArtifact & { html?: string }

const currentTone = computed<'green' | 'cyan' | 'pink' | 'amber' | 'grey'>(() => {
  const s = run.value?.current_state
  if (s === 'ESCALATE') return 'pink'
  if (s === 'VERIFY') return 'cyan'
  if (s === 'RENDER' || s === 'BUILD') return 'green'
  if (s === 'CHECKPOINT') return 'amber'
  return 'grey'
})
</script>

<template>
  <div class="page">
    <header v-if="run" class="rd-head">
      <span class="eyebrow">{{ run.summary.run_id }}</span>
      <h1 class="page__title">{{ run.source.title }}</h1>
      <div class="rd-banner" :class="`rd-banner--${currentTone}`">
        <StatusDot :tone="currentTone" :pulse="!run.summary.terminal" />
        <span class="rd-banner__state">{{ run.current_state }}</span>
        <span class="rd-banner__verb">
          <VerbBadge
            :verb="
              run.current_state === 'ESCALATE'
                ? 'gate · seal'
                : run.current_state === 'VERIFY'
                  ? '它验'
                  : run.current_state === 'RENDER'
                    ? '它写 / 它画'
                    : '它修'
            "
            small
          />
        </span>
        <span class="rd-banner__meta">
          {{ run.summary.event_count }} events · round {{ run.summary.meaningful_repair_count + 1 }}
        </span>
      </div>
    </header>

    <div v-if="runs.loading" class="muted">loading run…</div>
    <div v-else-if="runs.error" class="err">{{ runs.error }}</div>

    <template v-if="run">
      <!-- source + control -->
      <div class="rd-two">
        <Panel eyebrow="input" title="source video + brief">
          <dl class="src">
            <div class="src__row">
              <dt>title</dt>
              <dd>{{ run.source.title }}</dd>
            </div>
            <div class="src__row">
              <dt>duration</dt>
              <dd>{{ (run.source.duration_ms / 1000).toFixed(0) }}s</dd>
            </div>
            <div class="src__row">
              <dt>container</dt>
              <dd>{{ run.source.container }}</dd>
            </div>
            <div class="src__row">
              <dt>source_lock</dt>
              <dd><HashBadge :hash="run.source.source_lock" copy /></dd>
            </div>
            <div class="src__row src__row--brief">
              <dt>brief</dt>
              <dd>{{ run.source.brief }}</dd>
            </div>
          </dl>
        </Panel>

        <Panel eyebrow="controller" title="live loop" scan>
          <div class="live">
            <div class="live__status">
              <StatusDot
                :tone="runs.isStreaming ? 'cyan' : 'grey'"
                :pulse="runs.isStreaming"
                :label="runs.isStreaming ? 'streaming' : 'idle'"
              />
              <span class="live__count">{{ events.length }} / {{ run.events.length }}</span>
            </div>
            <p class="live__hint">
              replay the append-only event chain event-by-event. each commit is
              hash-linked to the previous; the genesis is <code>0×64</code>.
            </p>
            <div class="live__actions">
              <button class="btn" :class="runs.isStreaming ? 'btn--danger' : 'btn--primary'" @click="toggleStream">
                <span v-if="!runs.isStreaming">▶ watch live</span>
                <span v-else>■ stop</span>
              </button>
              <RouterLink to="/gate" class="btn btn--ghost">gate -></RouterLink>
            </div>
          </div>
        </Panel>
      </div>

      <!-- event chain -->
      <Panel eyebrow="append-only chain" title="event log · 它写 / 它画 / 它验 / 它修" scan>
        <EventChain :events="events" :live="runs.isStreaming" />
      </Panel>

      <!-- artifacts -->
      <Panel eyebrow="sealed" title="artifacts · hash-verified · schema-locked">
        <div class="rd-arts">
          <ArtifactCard
            v-for="a in orderedArtifacts"
            :key="a.ref"
            :artifact="a.art"
            :ref-label="a.ref"
          >
            <!-- type-specific body -->
            <template v-if="a.art.artifact_type === 'HtmlArtifact'">
              <iframe
                v-if="asHtml(a.art).html"
                class="html-preview"
                :srcdoc="asHtml(a.art).html ?? ''"
                title="sealed html preview"
                sandbox=""
              ></iframe>
            </template>

            <template v-else-if="a.art.artifact_type === 'RenderArtifact'">
              <ul class="checks">
                <li v-for="c in asRender(a.art).checks" :key="c.name">
                  <StatusDot :tone="c.pass ? 'green' : 'pink'" />
                  <code>{{ c.name }}</code>
                  <span class="checks__detail">{{ c.detail }}</span>
                </li>
              </ul>
            </template>

            <template v-else-if="a.art.artifact_type === 'VerificationReport'">
              <table class="dtable vtable">
                <thead>
                  <tr>
                    <th>id</th><th>sev</th><th>check</th><th>msg</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="d in asVerify(a.art).defects" :key="d.id">
                    <td class="mono">{{ d.id }}</td>
                    <td>
                      <span class="sev" :class="`sev--${d.severity.toLowerCase()}`">{{ d.severity }}</span>
                    </td>
                    <td class="mono">{{ d.check }}</td>
                    <td>{{ d.message }}</td>
                  </tr>
                  <tr v-if="!asVerify(a.art).defects.length">
                    <td colspan="4" class="muted">zero defects · clean render</td>
                  </tr>
                </tbody>
              </table>
            </template>

            <template v-else-if="a.art.artifact_type === 'PatchPlan'">
              <p class="art-line"><span class="art-k">defects</span> {{ asPatch(a.art).defect_ids.join(', ') }}</p>
              <p class="art-line"><span class="art-k">summary</span> {{ asPatch(a.art).patch_summary }}</p>
            </template>

            <template v-else-if="a.art.artifact_type === 'RepairAttempt'">
              <p class="art-line">
                <span class="art-k">result</span>
                <span class="res" :class="`res--${asRepair(a.art).result.toLowerCase()}`">{{ asRepair(a.art).result }}</span>
              </p>
              <p class="art-line"><span class="art-k">diff</span> {{ asRepair(a.art).diff_summary }}</p>
            </template>

            <template v-else-if="a.art.artifact_type === 'Checkpoint'">
              <p class="art-line">
                <span class="art-k">verdict</span>
                <span class="verd verd--escalate">{{ asCheckpoint(a.art).verdict }}</span>
                <span class="art-k dim">round {{ asCheckpoint(a.art).round }}</span>
              </p>
            </template>

            <template v-else-if="a.art.artifact_type === 'TerminalRecord'">
              <div class="term-body">
                <StatusDot tone="pink" pulse :label="asTerminal(a.art).type" />
                <span class="term-body__reason">{{ asTerminal(a.art).stop_reason }}</span>
                <ul class="term-body__defects">
                  <li v-for="(d, i) in asTerminal(a.art).open_defects" :key="i">▸ {{ d }}</li>
                </ul>
                <p class="term-body__hint">{{ asTerminal(a.art).resume_hint }}</p>
              </div>
            </template>
          </ArtifactCard>
        </div>
      </Panel>
    </template>
  </div>
</template>

<style scoped lang="scss">
@use '@/styles/tokens' as *;

.rd-head {
  margin-bottom: $sp-5;
}
.rd-banner {
  display: flex;
  align-items: center;
  gap: $sp-3;
  flex-wrap: wrap;
  margin-top: $sp-3;
  padding: $sp-3 $sp-4;
  border: 1px solid $border-strong;
  border-left: 3px solid;
  border-radius: $r-xs;
  background: $bg-elev-2;
}
.rd-banner--green {
  border-left-color: $green;
}
.rd-banner--cyan {
  border-left-color: $cyan;
}
.rd-banner--pink {
  border-left-color: $pink;
}
.rd-banner--amber {
  border-left-color: $amber;
}
.rd-banner__state {
  font-family: $font-display;
  font-size: 1.4rem;
  letter-spacing: 0.04em;
  color: $ink;
}
.rd-banner__meta {
  margin-left: auto;
  font-family: $font-mono;
  font-size: 0.78rem;
  color: $ink-faint;
}

.rd-two {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: $sp-4;
  margin-bottom: $sp-4;
}
@media (max-width: 880px) {
  .rd-two {
    grid-template-columns: 1fr;
  }
}

.src {
  display: flex;
  flex-direction: column;
  gap: $sp-2;
  margin: 0;
}
.src__row {
  display: grid;
  grid-template-columns: 96px 1fr;
  gap: $sp-3;
  align-items: baseline;
  dt {
    font-family: $font-pixel;
    font-size: 6px;
    letter-spacing: 0.12em;
    color: $ink-faint;
    text-transform: uppercase;
  }
  dd {
    margin: 0;
    font-size: 0.86rem;
    color: $ink-dim;
  }
}
.src__row--brief dd {
  color: $ink;
  line-height: 1.6;
}

.live {
  display: flex;
  flex-direction: column;
  gap: $sp-3;
}
.live__status {
  display: flex;
  align-items: center;
  gap: $sp-3;
}
.live__count {
  font-family: $font-mono;
  font-size: 0.86rem;
  color: $cyan;
}
.live__hint {
  font-size: 0.8rem;
  color: $ink-faint;
  line-height: 1.6;
}
.live__actions {
  display: flex;
  gap: $sp-2;
  flex-wrap: wrap;
}

.rd-arts {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
  gap: $sp-4;
}

.html-preview {
  width: 100%;
  height: 140px;
  border: 1px solid $border;
  border-radius: $r-xs;
  background: #fff;
}

.checks {
  display: flex;
  flex-direction: column;
  gap: 4px;
  li {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 0.78rem;
    color: $ink-dim;
  }
  code {
    color: $ink;
    font-size: 0.76rem;
  }
}
.checks__detail {
  color: $ink-faint;
  font-size: 0.74rem;
}

.vtable {
  th,
  td {
    padding: 5px 8px;
    font-size: 0.76rem;
  }
}

.sev {
  font-family: $font-pixel;
  font-size: 6px;
  letter-spacing: 0.1em;
  padding: 2px 4px;
  border-radius: $r-xs;
}
.sev--blocker {
  color: $pink;
  background: $pink-soft;
}
.sev--major {
  color: $amber;
  background: $amber-soft;
}
.sev--minor {
  color: $ink-dim;
  background: $ink-soft;
}

.art-line {
  font-size: 0.8rem;
  color: $ink-dim;
  line-height: 1.6;
  display: flex;
  gap: 8px;
  align-items: baseline;
  flex-wrap: wrap;
}
.art-k {
  font-family: $font-pixel;
  font-size: 6px;
  letter-spacing: 0.12em;
  color: $ink-faint;
  text-transform: uppercase;
}
.art-k.dim {
  opacity: 0.6;
}

.res--applied {
  color: $green;
}
.res--noop,
.res--failed {
  color: $pink;
}
.res--plan_tampered {
  color: $amber;
}

.verd {
  font-family: $font-mono;
  font-size: 0.8rem;
}
.verd--escalate {
  color: $pink;
}

.term-body {
  display: flex;
  flex-direction: column;
  gap: $sp-2;
  align-items: flex-start;
}
.term-body__reason {
  font-family: $font-mono;
  color: $pink;
  font-size: 0.84rem;
}
.term-body__defects {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 0.78rem;
  color: $ink-dim;
}
.term-body__hint {
  font-size: 0.78rem;
  color: $ink-faint;
  font-style: italic;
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
