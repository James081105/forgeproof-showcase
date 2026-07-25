<script setup lang="ts">
import { computed } from 'vue'
import type { ControllerState, StateMachineMeta } from '@/api/endpoints'
import StateNode from './StateNode.vue'

/**
 * The 12-state controller diagram. Linear chain for the non-terminal states,
 * then a vertical fork at CHECKPOINT -> { ACCEPT | ESCALATE }.
 * The current state pulses; wired-path states are highlighted.
 */
const props = defineProps<{
  meta: StateMachineMeta
  current?: ControllerState | null
  /** show the implementation-reality legend below */
  legend?: boolean
}>()

const chain = computed<ControllerState[]>(
  () => props.meta.states.filter((s) => !props.meta.terminal.includes(s)) as ControllerState[],
)
const terminals = computed<ControllerState[]>(
  () => props.meta.terminal as ControllerState[],
)

function isWired(s: string): boolean {
  return props.meta.wired_path.includes(s as ControllerState)
}
function realityOf(s: string) {
  return props.meta.reality[s as ControllerState] ?? 'not-implemented'
}
</script>

<template>
  <div class="sm">
    <div class="sm__chain">
      <template v-for="(s, i) in chain" :key="s">
        <span v-if="i > 0" class="sm__conn" aria-hidden="true">→</span>
        <StateNode
          :state="s"
          :reality="realityOf(s)"
          :wired="isWired(s)"
          :current="s === current"
        />
      </template>
    </div>

    <div class="sm__fork">
      <span class="sm__fork-trunk" aria-hidden="true"></span>
      <div class="sm__fork-branches">
        <div class="sm__branch">
          <span class="sm__conn sm__conn--dash" aria-hidden="true">⇢</span>
          <StateNode
            :state="terminals[0]!"
            :reality="realityOf(terminals[0]!)"
            :wired="true"
            :terminal="true"
            :current="terminals[0] === current"
          />
          <span class="sm__fork-note">已实现终态 · 由证据门禁控制</span>
        </div>
        <div class="sm__branch">
          <span class="sm__conn" aria-hidden="true">→</span>
          <StateNode
            :state="terminals[1]!"
            :reality="realityOf(terminals[1]!)"
            :wired="true"
            :terminal="true"
            :current="terminals[1] === current"
          />
          <span class="sm__fork-note">真实终态 · 由 gate-v2 封存</span>
        </div>
      </div>
    </div>

    <div v-if="legend" class="sm__legend">
      <span><i class="ldot ldot--green"></i> 已实现</span>
      <span><i class="ldot ldot--amber"></i> 部分实现</span>
      <span><i class="ldot ldot--grey"></i> 尚未实现</span>
      <span><i class="ldot ldot--pink"></i> 已阻断</span>
      <span class="sm__legend-note">12 个状态全部实现：PREFLIGHT → … → CHECKPOINT → ACCEPT / ESCALATE</span>
    </div>
  </div>
</template>

<style scoped lang="scss">
@use '@/styles/tokens' as *;

.sm {
  display: flex;
  flex-direction: column;
  gap: $sp-4;
}

.sm__chain {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: $sp-2;
}

.sm__conn {
  font-family: $font-mono;
  color: $ink-faint;
  font-size: 0.8rem;
  user-select: none;
}

.sm__conn--dash {
  color: rgba($pink, 0.6);
}

.sm__fork {
  position: relative;
  padding-left: $sp-5;
  margin-top: $sp-2;
}

.sm__fork-trunk {
  position: absolute;
  left: 0;
  top: 0;
  bottom: 50%;
  width: 1px;
  background: $border-strong;
  &::before,
  &::after {
    content: '';
    position: absolute;
    background: $border-strong;
  }
  // horizontal stub into the branches column
  &::before {
    left: 0;
    top: 100%;
    width: 16px;
    height: 1px;
  }
}

.sm__fork-branches {
  display: flex;
  flex-direction: column;
  gap: $sp-3;
  border-left: 1px dashed $border-strong;
  padding-left: $sp-4;
}

.sm__branch {
  display: flex;
  align-items: center;
  gap: $sp-2;
  flex-wrap: wrap;
}

.sm__fork-note {
  font-size: 0.72rem;
  color: $ink-faint;
  font-style: italic;
}

.sm__legend {
  display: flex;
  flex-wrap: wrap;
  gap: $sp-4;
  align-items: center;
  font-size: 0.76rem;
  color: $ink-dim;
  padding-top: $sp-3;
  border-top: 1px dashed $border;
}

.ldot {
  display: inline-block;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  margin-right: 6px;
  vertical-align: middle;
}
.ldot--green {
  background: $green;
}
.ldot--amber {
  background: $amber;
}
.ldot--grey {
  background: $ink-faint;
}
.ldot--pink {
  background: $pink;
}

.sm__legend-note {
  margin-left: auto;
  color: $ink-faint;
  font-family: $font-mono;
  font-size: 0.72rem;
}
</style>
