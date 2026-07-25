<script setup lang="ts">
import { onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { useRunsStore } from '@/stores/runs'
import type { RunSummary } from '@/api/endpoints'
import Panel from '@/components/Panel.vue'
import StatusDot from '@/components/StatusDot.vue'
import { shortTime } from '@/utils/hash'

const router = useRouter()
const runs = useRunsStore()

onMounted(() => {
  if (!runs.runs.length) runs.loadRuns()
})

function open(id: string) {
  router.push({ name: 'run-detail', params: { id } })
}

function failedUncommitted(run: RunSummary) {
  return run.completion_status === 'FAILED_UNCOMMITTED' || run.delivery_status === 'FAILED'
}

function runTone(run: RunSummary): 'green' | 'pink' | 'cyan' {
  if (failedUncommitted(run) || run.delivery_status === 'ESCALATED') return 'pink'
  return run.delivery_status === 'ACCEPTED' ? 'green' : 'cyan'
}

function runLabel(run: RunSummary) {
  return failedUncommitted(run) ? `${run.state} / FAILED` : `${run.state} / ${run.delivery_status ?? 'RUNNING'}`
}

</script>

<template>
  <div class="page">
    <header class="page__header">
      <span class="eyebrow">可观测性</span>
      <h1 class="page__title">运行记录</h1>
      <p class="page__lede">
        每次运行都会驱动控制器执行它写 / 它画 / 它验 / 它修，直到确定性门禁封存终态记录。
        点击运行可检查其仅追加事件链、封存制品和门禁结果。
      </p>
    </header>

    <Panel eyebrow="历史" :title="`运行 · ${runs.runs.length}`" flush>
      <table class="dtable rtable">
        <thead>
          <tr>
            <th>运行 ID</th>
            <th>标题</th>
            <th>状态</th>
            <th>终态</th>
            <th class="r">事件</th>
            <th class="r">修复</th>
            <th>门禁</th>
            <th class="r">创建时间</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="runs.loading">
            <td colspan="8" class="muted">加载中…</td>
          </tr>
          <tr v-else-if="!runs.runs.length">
            <td colspan="8" class="muted">暂无运行</td>
          </tr>
          <tr
            v-for="r in runs.runs"
            :key="r.run_id"
            class="runrow"
            @click="open(r.run_id)"
          >
            <td class="mono runid">{{ r.run_id }}</td>
            <td>{{ r.title }}</td>
            <td>
              <StatusDot
                :tone="runTone(r)"
                :pulse="r.delivery_status === 'RUNNING'"
                :label="runLabel(r)"
              />
            </td>
            <td class="mono">{{ r.terminal ?? '—' }}</td>
            <td class="mono r">{{ r.event_count }}</td>
            <td class="mono r">{{ r.meaningful_repair_count }}</td>
            <td>
              <span class="gate-mini">
                <i class="g g--green"></i>{{ r.gate_pass }}
                <i class="g g--amber"></i>{{ r.gate_unavailable }}
                <i class="g g--pink"></i>{{ r.gate_fail }}
              </span>
            </td>
            <td class="mono r">{{ shortTime(r.created_at) }}</td>
          </tr>
        </tbody>
      </table>
    </Panel>
  </div>
</template>

<style scoped lang="scss">
@use '@/styles/tokens' as *;

.page__lede {
  max-width: 70ch;
}

.rtable {
  th,
  td {
    padding: $sp-3 $sp-4;
  }
}

.runrow {
  cursor: pointer;
  &:hover {
    background: $ink-soft;
  }
}

.runid {
  color: $cyan;
  max-width: 200px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.muted {
  color: $ink-faint;
  font-style: italic;
  text-align: center;
}

.gate-mini {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-family: $font-mono;
  font-size: 0.78rem;
  .g {
    display: inline-block;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    margin: 0 2px 0 6px;
  }
  .g--green {
    background: $green;
  }
  .g--amber {
    background: $amber;
  }
  .g--pink {
    background: $pink;
  }
}

.r {
  text-align: right;
}
</style>
