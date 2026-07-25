<script setup lang="ts">
import { onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { useRunsStore } from '@/stores/runs'
import Panel from '@/components/Panel.vue'
import StatusDot from '@/components/StatusDot.vue'
import LaunchRunForm from '@/components/LaunchRunForm.vue'
import { shortTime } from '@/utils/hash'

const router = useRouter()
const runs = useRunsStore()

onMounted(() => {
  if (!runs.runs.length) runs.loadRuns()
})

function open(id: string) {
  router.push({ name: 'run-detail', params: { id } })
}

async function onLaunched() {
  // the form navigates; refresh the list so the new run appears
  await runs.loadRuns()
}
</script>

<template>
  <div class="page">
    <header class="page__header">
      <span class="eyebrow">observability</span>
      <h1 class="page__title">Runs</h1>
      <p class="page__lede">
        Each run drives the controller through 它写 / 它画 / 它验 / 它修 until a
        deterministic gate seals a terminal record. Click a run to inspect its
        append-only event chain, sealed artifacts, and gate result.
      </p>
    </header>

    <Panel eyebrow="forge" title="launch a run">
      <LaunchRunForm @launched="onLaunched" />
    </Panel>

    <Panel eyebrow="history" :title="`runs · ${runs.runs.length}`" flush>
      <table class="dtable rtable">
        <thead>
          <tr>
            <th>run id</th>
            <th>title</th>
            <th>state</th>
            <th>terminal</th>
            <th class="r">events</th>
            <th class="r">repairs</th>
            <th>gate</th>
            <th class="r">created</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="runs.loading">
            <td colspan="8" class="muted">loading…</td>
          </tr>
          <tr v-else-if="!runs.runs.length">
            <td colspan="8" class="muted">no runs</td>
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
                :tone="r.terminal === 'ESCALATE' ? 'pink' : r.terminal ? 'green' : 'cyan'"
                :pulse="!r.terminal"
                :label="r.state"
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
