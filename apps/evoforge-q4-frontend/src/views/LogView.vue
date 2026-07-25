<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import {
  api,
  type LogEntry,
  type LogLevel,
  type LogSource,
  type StreamSubscription,
} from '@/api/endpoints'
import Panel from '@/components/Panel.vue'
import LogLevelBadge from '@/components/LogLevelBadge.vue'
import { shortTime } from '@/utils/hash'
import { downloadText } from '@/utils/download'

const router = useRouter()

const entries = ref<LogEntry[]>([])
const loading = ref(false)
const error = ref<string | null>(null)

// filters
const LEVELS: LogLevel[] = ['ERROR', 'WARN', 'INFO', 'DEBUG']
const SOURCES: LogSource[] = [
  'CONTROLLER',
  'INVENTORY',
  'TIMELINE',
  'PLAN_AUDIT',
  'BUILDER',
  'RUNNER',
  'VERIFY',
  'GATE',
  'CANARY',
  'PREFLIGHT',
  'MODEL',
  'ADAPTER',
  'SYSTEM',
]
const activeLevels = ref<Set<LogLevel>>(new Set(LEVELS))
const activeSources = ref<Set<LogSource>>(new Set(SOURCES))
const q = ref('')

function toggle<T>(set: Set<T>, v: T) {
  const next = new Set(set)
  if (next.has(v)) next.delete(v)
  else next.add(v)
  return next
}

const filtered = computed(() =>
  entries.value.filter((e) => {
    if (!activeLevels.value.has(e.level)) return false
    if (!activeSources.value.has(e.source)) return false
    if (q.value) {
      const hay = `${e.message} ${e.source} ${e.run_id ?? ''} ${JSON.stringify(e.fields ?? {})}`.toLowerCase()
      if (!hay.includes(q.value.toLowerCase())) return false
    }
    return true
  }),
)

const counts = computed(() => {
  const c: Record<LogLevel, number> = { ERROR: 0, WARN: 0, INFO: 0, DEBUG: 0 }
  for (const e of entries.value) c[e.level]++
  return c
})

// live tail
const tailing = ref(false)
let sub: StreamSubscription | null = null
let controller: AbortController | null = null
let pollTimer: number | null = null

async function refreshEntries() {
  try {
    entries.value = await api.getLogs()
    error.value = null
  } catch (e) {
    error.value = e instanceof Error ? e.message : '日志加载失败'
  }
}

function startTail() {
  if (tailing.value) return
  tailing.value = true
  controller = new AbortController()
  sub = api.streamLogs(
    (e) => {
      // prepend new live entries
      entries.value = [e, ...entries.value]
    },
    controller.signal,
  )
  void refreshEntries()
  pollTimer = window.setInterval(() => void refreshEntries(), 2_000)
}

function stopTail() {
  sub?.unsubscribe()
  sub = null
  controller?.abort()
  controller = null
  if (pollTimer !== null) window.clearInterval(pollTimer)
  pollTimer = null
  tailing.value = false
}

onMounted(async () => {
  loading.value = true
  await refreshEntries()
  loading.value = false
  startTail()
})

onBeforeUnmount(stopTail)

const SOURCE_TONE: Record<LogSource, string> = {
  CONTROLLER: 'cyan',
  INVENTORY: 'amber',
  TIMELINE: 'amber',
  PLAN_AUDIT: 'amber',
  BUILDER: 'green',
  RUNNER: 'cyan',
  VERIFY: 'cyan',
  GATE: 'pink',
  CANARY: 'amber',
  PREFLIGHT: 'amber',
  MODEL: 'green',
  ADAPTER: 'cyan',
  SYSTEM: 'grey',
}

function openRun(runId?: string) {
  if (runId) router.push({ name: 'run-detail', params: { id: runId } })
}

// --- export the filtered log set ------------------------------------------
function fmtEntry(e: LogEntry): string {
  const run = e.run_id ? `  run=${e.run_id}` : ''
  const fields = e.fields
    ? '  ' +
      Object.entries(e.fields)
        .map(([k, v]) => `${k}=${v}`)
        .join(' ')
    : ''
  return `[${e.level}] ${e.ts} [${e.source}] ${e.message}${run}${fields}`
}

function stamp(): string {
  return new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19)
}

function downloadLog(): void {
  const lines = filtered.value.map(fmtEntry).join('\n')
  const header =
    `# evoforge-q4 控制器日志\n` +
    `# 导出时间 ${new Date().toISOString()}\n` +
    `# ${filtered.value.length} 行（筛选：级别=[${[...activeLevels.value].join(
      ',',
    )}] 来源=[${[...activeSources.value].join(',')}] 关键词="${q.value || ''}"）\n\n`
  downloadText(`evoforge-q4-${stamp()}.log`, header + lines, 'text/plain')
}

function downloadJson(): void {
  downloadText(
    `evoforge-q4-${stamp()}.json`,
    JSON.stringify(filtered.value, null, 2),
    'application/json',
  )
}
</script>

<template>
  <div class="page">
    <header class="page__header">
      <span class="eyebrow">可观测性</span>
      <h1 class="page__title">日志</h1>
      <p class="page__lede">
        结构化分级控制器日志。每行包含级别徽标（<code class="kbd">[ERROR]</code> /
        <code class="kbd">[WARN]</code> / <code class="kbd">[INFO]</code> /
        <code class="kbd">[DEBUG]</code>）、来源子系统、时间戳和结构化字段。
        可按级别、来源或文本筛选，也可实时追踪。
      </p>
    </header>

    <!-- filter bar -->
    <Panel flush class="filters">
      <div class="filters__row">
        <div class="filter-group">
          <span class="filter-group__k">级别</span>
          <button
            v-for="lv in LEVELS"
            :key="lv"
            class="lvbtn"
            :class="[
              `lvbtn--${lv.toLowerCase()}`,
              { 'lvbtn--off': !activeLevels.has(lv) },
            ]"
            @click="activeLevels = toggle(activeLevels, lv)"
          >
            {{ lv }}<sup>{{ counts[lv] }}</sup>
          </button>
        </div>

        <div class="filter-group filter-group--r">
          <span class="filter-group__k">来源</span>
          <button
            v-for="s in SOURCES"
            :key="s"
            class="srcbtn"
            :class="{ 'srcbtn--off': !activeSources.has(s) }"
            @click="activeSources = toggle(activeSources, s)"
          >
            {{ s }}
          </button>
        </div>
      </div>

      <div class="filters__row">
        <input
          v-model="q"
          type="search"
          class="search"
          placeholder="筛选消息 / 来源 / run_id / 字段…"
        />
        <button
          class="btn"
          :class="tailing ? 'btn--danger' : 'btn--primary'"
          @click="tailing ? stopTail() : startTail()"
        >
          <span v-if="!tailing">▶ 实时追踪</span>
          <span v-else>■ 停止追踪</span>
        </button>
        <span class="dl-group">
          <button class="btn btn--ghost" :disabled="!filtered.length" title="将筛选日志下载为文本" @click="downloadLog">
            ↓ .log
          </button>
          <button class="btn btn--ghost" :disabled="!filtered.length" title="将筛选日志下载为 JSON" @click="downloadJson">
            ↓ .json
          </button>
        </span>
        <span class="filter-count">{{ filtered.length }} / {{ entries.length }} 行</span>
      </div>
    </Panel>

    <!-- log stream -->
    <Panel eyebrow="追踪" :title="`控制器日志 · ${filtered.length}`" scan flush>
      <div v-if="loading" class="empty">加载中…</div>
      <div v-else-if="error" class="empty err">{{ error }}</div>
      <div v-else-if="!filtered.length" class="empty">没有符合筛选条件的日志</div>

      <div v-else class="log">
        <div
          v-for="e in filtered"
          :key="e.id"
          class="logrow"
          :class="`logrow--${e.level.toLowerCase()}`"
        >
          <span class="logrow__ts">{{ shortTime(e.ts) }}</span>
          <LogLevelBadge :level="e.level" compact />
          <span class="srcchip" :class="`srcchip--${SOURCE_TONE[e.source]}`">{{ e.source }}</span>
          <span class="logrow__msg">{{ e.message }}</span>
          <span v-if="e.fields" class="logrow__fields">
            <span v-for="(v, k) in e.fields" :key="k" class="field">
              <span class="field__k">{{ k }}</span>=<span class="field__v">{{ v }}</span>
            </span>
          </span>
          <button
            v-if="e.run_id"
            class="logrow__run"
            :title="`打开运行 ${e.run_id}`"
            @click="openRun(e.run_id)"
          >
            {{ e.run_id.slice(0, 14) }}…
          </button>
        </div>
      </div>
    </Panel>
  </div>
</template>

<style scoped lang="scss">
@use '@/styles/tokens' as *;

.page__lede {
  max-width: 72ch;
}

.filters {
  margin-bottom: $sp-4;
}
.filters__row {
  display: flex;
  align-items: center;
  gap: $sp-3;
  padding: $sp-3 $sp-4;
  flex-wrap: wrap;
  &:not(:last-child) {
    border-bottom: 1px dashed $border;
  }
}

.filter-group {
  display: flex;
  align-items: center;
  gap: $sp-2;
  flex-wrap: wrap;
  &--r {
    margin-left: auto;
  }
  &__k {
    font-family: $font-pixel;
    font-size: 6px;
    letter-spacing: 0.12em;
    color: $ink-faint;
    text-transform: uppercase;
  }
}

.lvbtn {
  font-family: $font-mono;
  font-size: 0.74rem;
  letter-spacing: 0.04em;
  padding: 3px 8px;
  border: 1px solid;
  border-radius: $r-xs;
  background: $bg-sunken;
  cursor: pointer;
  transition: opacity $dur $ease, background $dur $ease;
  sup {
    font-size: 0.6em;
    color: $ink-faint;
    margin-left: 2px;
  }
  &--off {
    opacity: 0.32;
  }
}
.lvbtn--error {
  color: $pink;
  border-color: rgba($pink, 0.4);
}
.lvbtn--warn {
  color: $amber;
  border-color: rgba($amber, 0.4);
}
.lvbtn--info {
  color: $cyan;
  border-color: rgba($cyan, 0.4);
}
.lvbtn--debug {
  color: $ink-dim;
  border-color: $border-strong;
}

.srcbtn {
  font-family: $font-mono;
  font-size: 0.68rem;
  padding: 3px 7px;
  border: 1px solid $border-strong;
  border-radius: $r-xs;
  background: $bg-sunken;
  color: $ink-dim;
  cursor: pointer;
  transition: opacity $dur $ease;
  &--off {
    opacity: 0.3;
  }
}

.search {
  flex: 1;
  min-width: 200px;
  font-family: $font-mono;
  font-size: 0.84rem;
  color: $ink;
  background: $bg-sunken;
  border: 1px solid $border-strong;
  border-radius: $r-xs;
  padding: $sp-2 $sp-3;
  &::placeholder {
    color: $ink-faint;
  }
  &:focus {
    outline: none;
    border-color: $cyan;
  }
}

.filter-count {
  font-family: $font-mono;
  font-size: 0.76rem;
  color: $ink-faint;
  white-space: nowrap;
}

.dl-group {
  display: inline-flex;
  gap: $sp-2;
}

.log {
  font-family: $font-mono;
  font-size: 0.8rem;
}

.logrow {
  display: grid;
  grid-template-columns: auto auto auto 1fr auto auto;
  gap: $sp-2;
  align-items: baseline;
  padding: 5px $sp-4;
  border-left: 2px solid transparent;
  &:not(:last-child) {
    border-bottom: 1px solid $border-faint;
  }
  animation: logrow-in 300ms var(--ease-out) both;
}
@keyframes logrow-in {
  from {
    opacity: 0;
    transform: translateX(-4px);
  }
  to {
    opacity: 1;
    transform: translateX(0);
  }
}

.logrow--error {
  border-left-color: $pink;
  background: rgba($pink, 0.04);
  .logrow__msg {
    color: $ink;
  }
}
.logrow--warn {
  border-left-color: $amber;
  background: rgba($amber, 0.03);
}
.logrow--info {
  border-left-color: $cyan;
}
.logrow--debug {
  border-left-color: $border-strong;
  .logrow__msg,
  .logrow__ts {
    opacity: 0.7;
  }
}

.logrow__ts {
  color: $ink-faint;
  font-size: 0.74rem;
  white-space: nowrap;
}

.logrow__msg {
  color: $ink-dim;
  word-break: break-word;
}

.logrow__fields {
  display: inline-flex;
  gap: $sp-2;
  flex-wrap: wrap;
}
.field {
  font-size: 0.72rem;
  color: $ink-faint;
  background: $bg-sunken;
  border: 1px solid $border-faint;
  border-radius: $r-xs;
  padding: 1px 5px;
  &__k {
    color: $cyan;
  }
  &__v {
    color: $ink-dim;
  }
}

.srcchip {
  font-family: $font-pixel;
  font-size: 5px;
  letter-spacing: 0.1em;
  padding: 2px 4px;
  border-radius: $r-xs;
  border: 1px solid;
  white-space: nowrap;
}
.srcchip--cyan {
  color: $cyan;
  border-color: rgba($cyan, 0.4);
  background: $cyan-soft;
}
.srcchip--pink {
  color: $pink;
  border-color: rgba($pink, 0.4);
  background: $pink-soft;
}
.srcchip--amber {
  color: $amber;
  border-color: rgba($amber, 0.4);
  background: $amber-soft;
}
.srcchip--green {
  color: $green;
  border-color: rgba($green, 0.4);
  background: $green-soft;
}
.srcchip--grey {
  color: $ink-faint;
  border-color: $border-strong;
  background: $bg-sunken;
}

.logrow__run {
  font-family: $font-mono;
  font-size: 0.72rem;
  color: $cyan;
  background: transparent;
  border: 1px dashed rgba($cyan, 0.4);
  border-radius: $r-xs;
  padding: 1px 5px;
  cursor: pointer;
  white-space: nowrap;
  &:hover {
    background: $cyan-soft;
  }
}

.empty {
  padding: $sp-6;
  text-align: center;
  color: $ink-faint;
  font-style: italic;
  font-family: $font-mono;
}
.err {
  color: $pink;
}

@media (max-width: 760px) {
  .logrow {
    grid-template-columns: auto auto 1fr;
    .logrow__fields,
    .logrow__run {
      grid-column: 1 / -1;
    }
  }
}
</style>
