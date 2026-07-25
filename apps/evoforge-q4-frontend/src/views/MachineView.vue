<script setup lang="ts">
import { computed, onMounted } from 'vue'
import { useMachineStore } from '@/stores/machine'
import { useRunsStore } from '@/stores/runs'
import Panel from '@/components/Panel.vue'
import StateMachine from '@/components/StateMachine.vue'
import StatusDot from '@/components/StatusDot.vue'
import { stateRealityLabel } from '@/utils/hash'

const machine = useMachineStore()
const runs = useRunsStore()

onMounted(async () => {
  await Promise.all([machine.load(), runs.loadRuns()])
  const active = runs.runs.find((run) => !run.terminal) ?? runs.runs[0]
  if (active) await runs.loadRun(active.run_id)
})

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
    title: '状态类型',
    detail:
      'ACCEPT 与 ESCALATE 均已在 12 状态联合类型和终态集合中定义。',
  },
  {
    id: '02 · SCHEMA',
    title: '合法转换',
    detail:
      'CHECKPOINT 已定义到 ACCEPT 与 ESCALATE 的合法转换，两条终态路径均已实现。',
  },
  {
    id: '03 · NOT-ALL-PASS',
    title: '调用方约束',
    detail:
      '每项门禁检查都由选中的持久化运行重新计算。FAIL 或 UNAVAILABLE 绝不会静默变成 PASS。',
  },
]
</script>

<template>
  <div class="page">
    <header class="page__header">
      <span class="eyebrow">控制器</span>
      <h1 class="page__title">状态机</h1>
      <p class="page__lede">
        这是一个 12 状态机。<strong>控制器是唯一可以转换状态、写入检查点或写入
        TerminalRecord 的组件。</strong>每次转换均由 <code class="kbd">transition(from, to)</code>
        守卫；非法边会抛出 <code class="kbd">IllegalTransitionError</code>。模型提出方案；
        只有确定性、哈希已验证且模式已锁定的代码才能推进状态。
      </p>
    </header>

    <Panel eyebrow="图表" title="12 状态机 · 高亮已接通路径">
      <StateMachine v-if="machine.meta" :meta="machine.meta" :current="runs.currentState" legend />
      <p v-else class="muted">加载中…</p>
    </Panel>

    <div class="mv-two">
      <Panel eyebrow="§4" title="转换表">
        <table class="dtable ttable">
          <thead>
            <tr>
              <th>当前状态</th>
              <th>允许的下一状态</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="r in rows" :key="r.state">
              <td class="mono">
                {{ r.state }}
                <span v-if="r.terminal" class="term-mark">终态</span>
              </td>
              <td class="mono next">
                <span v-if="!r.next.length" class="muted">— 无出边</span>
                <span v-for="n in r.next" :key="n" class="next-chip">{{ n }}</span>
              </td>
            </tr>
          </tbody>
        </table>
      </Panel>

      <Panel eyebrow="实现情况" title="实现状态">
        <table class="dtable rtable2">
          <thead>
            <tr>
              <th>状态</th>
              <th>实现情况</th>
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

    <Panel eyebrow="ACCEPT" title="验收状态 · 证据门禁">
      <p class="mv-lede">
        ACCEPT 状态已经实现。是否进入该终态由类型、转换规则和运行时证据三层门禁共同决定：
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

    <Panel eyebrow="当前" title="已接通路径">
      <p class="mv-lede">
        <code class="kbd">runStepChainWithRender</code> 驱动已实现部分：
      </p>
      <pre class="path">RENDER -> VERIFY -> (defects?) -> TRIAGE -> REPAIR -> REGRESSION -> CHECKPOINT
                                                                   │
                                              ACCEPT_CANDIDATE ─────┤
                                                                   ▼
                                                    gate-v2-run -> ESCALATE（终态记录）</pre>
      <p class="mv-note">
        <em>正常</em>渲染以零缺陷通过 VERIFY，事件链停止在 VERIFY（“正常路径悖论”）。
        当前示例运行因证据尚未全部通过而进入 ESCALATE；ACCEPT 路径已定义并受证据门禁控制。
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
