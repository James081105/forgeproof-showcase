<script setup lang="ts">
import { computed, onMounted, watch } from 'vue'
import { useRoute } from 'vue-router'
import { useRunsStore } from '@/stores/runs'
import { api } from '@/api/endpoints'
import type {
  Checkpoint,
  PatchPlan,
  RenderArtifact,
  RepairAttempt,
  RegressionReport,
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

const run = computed(() => runs.current)
const events = computed(() => runs.events)
const currentRound = computed(() => {
  let round = 1
  for (const event of events.value) {
    const match = event.artifact_ref?.match(/(?:^|\/)round-(\d+)-/u)
    if (match) round = Math.max(round, Number(match[1]))
  }
  return round
})

/** artifacts in causal order, deduped by ref */
const orderedArtifacts = computed(() => {
  if (!run.value) return [] as { ref: string; art: SealedArtifact }[]
  const seen = new Set<string>()
  const out: { ref: string; art: SealedArtifact }[] = []
  for (const ev of run.value.events) {
    if (!ev.artifact_ref) continue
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
const asRegression = (a: SealedArtifact) => a as RegressionReport
const asCheckpoint = (a: SealedArtifact) => a as Checkpoint
const asTerminal = (a: SealedArtifact) => a as unknown as TerminalRecord
const terminalReason = (a: SealedArtifact) => {
  const terminal = asTerminal(a)
  return terminal.type === 'ACCEPT' ? 'ALL_GATES_PASS' : terminal.stop_reason
}
const terminalDefects = (a: SealedArtifact) => {
  const terminal = asTerminal(a)
  return terminal.type === 'ESCALATE' ? terminal.open_defects : []
}
const terminalHint = (a: SealedArtifact) => {
  const terminal = asTerminal(a)
  return terminal.type === 'ACCEPT'
    ? `${terminal.meaningful_repair_count} autonomous repairs · evidence sealed`
    : terminal.resume_hint
}
const asHtml = (a: SealedArtifact) => a as SealedArtifact & { html?: string }
const failedUncommitted = computed(
  () => run.value?.execution?.completion_status === 'FAILED_UNCOMMITTED',
)
const settled = computed(
  () => ['ACCEPTED', 'ESCALATED', 'FAILED'].includes(run.value?.execution?.delivery_status ?? ''),
)
const longRunPercent = computed(() => Math.round((run.value?.execution?.long_run_progress ?? 0) * 100))
const formatElapsed = (milliseconds = 0) => {
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000))
  return `${Math.floor(totalSeconds / 60)}:${String(totalSeconds % 60).padStart(2, '0')}`
}

const currentTone = computed<'green' | 'cyan' | 'pink' | 'amber' | 'grey'>(() => {
  const delivery = run.value?.execution?.delivery_status
  if (failedUncommitted.value || delivery === 'FAILED' || delivery === 'ESCALATED') return 'pink'
  if (delivery === 'ACCEPTED') return 'green'
  const s = run.value?.current_state
  if (s === 'ESCALATE') return 'pink'
  if (s === 'ACCEPT') return 'cyan'
  if (s === 'RENDER' || s === 'BUILD') return 'green'
  if (s === 'VERIFY' || s === 'PREFLIGHT' || s === 'INGEST' || s === 'DECOMPOSE') return 'cyan'
  if (s === 'TRIAGE' || s === 'REPAIR' || s === 'REGRESSION' || s === 'CHECKPOINT') return 'amber'
  return 'grey'
})
</script>

<template>
  <div class="page">
    <header v-if="run" class="rd-head">
      <span class="eyebrow">{{ run.summary.run_id }}</span>
      <h1 class="page__title">{{ run.source.title }}</h1>
      <div class="rd-banner" :class="`rd-banner--${currentTone}`">
        <StatusDot :tone="currentTone" :pulse="!settled" />
        <span class="rd-banner__state">{{ run.current_state }}</span>
        <span class="rd-banner__verb">
          <VerbBadge
            :verb="
              failedUncommitted
                ? '失败 · 未封存'
                : run.current_state === 'ESCALATE'
                ? '门禁 · 封存'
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
          {{ run.summary.event_count }} 个事件 · 第 {{ currentRound }} 轮
        </span>
      </div>
      <p v-if="failedUncommitted" class="rd-failure">
        {{ run.execution?.completion_error ?? '控制器未提交终态记录' }}
      </p>
    </header>

    <div v-if="runs.loading" class="muted">正在加载运行…</div>
    <div v-else-if="runs.error" class="err">{{ runs.error }}</div>

    <template v-if="run">
      <!-- source + control -->
      <div class="rd-two">
        <Panel eyebrow="输入" title="输入与任务说明">
          <dl class="src">
            <div class="src__row">
              <dt>标题</dt>
              <dd>{{ run.source.title }}</dd>
            </div>
            <div class="src__row">
              <dt>时长</dt>
              <dd>{{ (run.source.duration_ms / 1000).toFixed(0) }}s</dd>
            </div>
            <div class="src__row">
              <dt>容器</dt>
              <dd>{{ run.source.container }}</dd>
            </div>
            <div class="src__row">
              <dt>source_lock</dt>
              <dd><HashBadge :hash="run.source.source_lock" copy /></dd>
            </div>
            <div class="src__row src__row--brief">
              <dt>任务说明</dt>
              <dd>{{ run.source.brief }}</dd>
            </div>
          </dl>
        </Panel>

        <Panel eyebrow="控制器" title="实时循环" scan>
          <div class="live">
            <div class="live__status">
              <StatusDot
                :tone="runs.isStreaming ? 'cyan' : 'grey'"
                :pulse="runs.isStreaming"
                :label="runs.isStreaming ? '传输中' : '空闲'"
              />
              <span class="live__count">{{ events.length }} / {{ run.events.length }}</span>
            </div>
            <div class="delivery-grid">
              <span>DELIVERY <b>{{ run.execution?.delivery_status ?? 'RUNNING' }}</b></span>
              <span>LONG RUN <b>{{ run.execution?.long_run_status ?? 'RUNNING' }}</b></span>
              <span>AUDIT <b>{{ run.execution?.audit_status ?? 'PENDING' }}</b></span>
            </div>
            <div class="long-run-progress" role="progressbar" :aria-valuenow="longRunPercent" aria-valuemin="0" aria-valuemax="100">
              <i :style="{ width: `${longRunPercent}%` }"></i>
            </div>
            <p class="long-run-meta">
              {{ longRunPercent }}% / {{ formatElapsed(run.execution?.long_run_elapsed_ms) }} / {{ formatElapsed(run.execution?.long_run_required_ms) }}
            </p>
            <p class="live__hint">
              控制器实时提交仅追加事件。每次提交都通过哈希链接至前序事件；首条事件的 <code>prev_event_hash</code> 为 <code>null</code>。
            </p>
            <div class="live__actions">
              <a
                v-if="run.terminal"
                class="btn btn--primary"
                :href="api.outputUrl(id)"
                target="_blank"
                rel="noopener"
              >打开生成前端</a>
              <button v-if="!settled" class="btn" :class="runs.isStreaming ? 'btn--danger' : 'btn--primary'" @click="toggleStream">
                <span v-if="!runs.isStreaming">▶ 重新连接实时流</span>
                <span v-else>■ 停止</span>
              </button>
              <RouterLink :to="{ name: 'run-gate', params: { id } }" class="btn btn--ghost">门禁 →</RouterLink>
            </div>
          </div>
        </Panel>
      </div>

      <!-- event chain -->
      <Panel eyebrow="仅追加链" title="事件日志 · 它写 / 它画 / 它验 / 它修" scan>
        <EventChain :events="events" :live="runs.isStreaming" />
      </Panel>

      <!-- artifacts -->
      <Panel eyebrow="已封存" title="制品 · 哈希已验证 · 模式已锁定">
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
                title="封存 HTML 预览"
                sandbox="allow-scripts allow-forms allow-downloads"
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
                    <th>ID</th><th>严重性</th><th>检查</th><th>消息</th>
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
                    <td colspan="4" class="muted">零缺陷 · 渲染正常</td>
                  </tr>
                </tbody>
              </table>
            </template>

            <template v-else-if="a.art.artifact_type === 'PatchPlan'">
              <p class="art-line"><span class="art-k">缺陷</span> {{ asPatch(a.art).defect_ids.join(', ') }}</p>
              <p class="art-line"><span class="art-k">摘要</span> {{ asPatch(a.art).patch_summary }}</p>
            </template>

            <template v-else-if="a.art.artifact_type === 'RepairAttempt'">
              <p class="art-line">
                <span class="art-k">结果</span>
                <span class="res" :class="`res--${asRepair(a.art).result.toLowerCase()}`">{{ asRepair(a.art).result }}</span>
              </p>
              <p class="art-line"><span class="art-k">差异</span> {{ asRepair(a.art).diff_summary }}</p>
            </template>

            <template v-else-if="a.art.artifact_type === 'RegressionReport'">
              <p class="art-line">
                <span class="art-k">回归</span>
                <span :class="asRegression(a.art).regress_pass ? 'res--applied' : 'res--failed'">
                  {{ asRegression(a.art).regress_pass ? 'PASS' : 'FAIL' }}
                </span>
              </p>
              <p class="art-line"><span class="art-k">说明</span> {{ asRegression(a.art).notes }}</p>
            </template>

            <template v-else-if="a.art.artifact_type === 'Checkpoint'">
              <p class="art-line">
                <span class="art-k">判定</span>
                <span class="verd verd--escalate">{{ asCheckpoint(a.art).verdict }}</span>
                <span class="art-k dim">第 {{ asCheckpoint(a.art).round }} 轮</span>
              </p>
            </template>

            <template v-else-if="a.art.artifact_type === 'TerminalRecord'">
              <div class="term-body">
                <StatusDot :tone="asTerminal(a.art).type === 'ACCEPT' ? 'green' : 'pink'" pulse :label="asTerminal(a.art).type" />
                <span class="term-body__reason">
                  {{ terminalReason(a.art) }}
                </span>
                <ul v-if="asTerminal(a.art).type === 'ESCALATE'" class="term-body__defects">
                  <li v-for="(d, i) in terminalDefects(a.art)" :key="i">▸ {{ d }}</li>
                </ul>
                <p class="term-body__hint">{{ terminalHint(a.art) }}</p>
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
.rd-failure {
  margin: $sp-3 0 0;
  padding: $sp-3 $sp-4;
  border-left: 3px solid $pink;
  background: $pink-soft;
  color: $pink;
  font-family: $font-mono;
  font-size: 0.78rem;
  line-height: 1.5;
  overflow-wrap: anywhere;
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
.delivery-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: $sp-2;
  font-family: $font-mono;
  font-size: 0.7rem;
  color: $ink-faint;
  span {
    min-width: 0;
    overflow-wrap: anywhere;
  }
  b {
    display: block;
    margin-top: 2px;
    color: $ink;
    font-weight: 600;
  }
}
.long-run-progress {
  height: 6px;
  overflow: hidden;
  border: 1px solid $border;
  background: $bg;
  i {
    display: block;
    height: 100%;
    background: $cyan;
    transition: width 200ms linear;
  }
}
.long-run-meta {
  margin: -$sp-2 0 0;
  font-family: $font-mono;
  font-size: 0.72rem;
  color: $ink-faint;
}
@media (max-width: 560px) {
  .delivery-grid {
    grid-template-columns: 1fr;
  }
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
  height: 360px;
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
