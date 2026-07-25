<script setup lang="ts">
import { computed } from 'vue'
import type { StateReality } from '@/api/endpoints'

/**
 * One controller state node. Color follows implementation reality; the current
 * state pulses; wired-path states get a colored border.
 */
const props = defineProps<{
  state: string
  reality: StateReality
  current?: boolean
  wired?: boolean
  terminal?: boolean
  blocked?: boolean
}>()

const tone = computed(() => {
  switch (props.reality) {
    case 'real':
      return 'green'
    case 'partial':
      return 'amber'
    case 'not-implemented':
      return 'grey'
    case 'blocked':
      return 'pink'
    default:
      return 'grey'
  }
})

const realityLabel = computed(() => {
  const labels: Record<StateReality, string> = {
    real: '已实现',
    partial: '部分实现',
    'not-implemented': '尚未实现',
    blocked: '已阻断',
  }
  return labels[props.reality]
})
</script>

<template>
  <span
    class="snode"
    :class="[
      `snode--${tone}`,
      {
        'snode--current': current,
        'snode--wired': wired,
        'snode--blocked': blocked,
        'snode--terminal': terminal,
      },
    ]"
    :title="`${state} · ${realityLabel}`"
  >
    <span class="snode__dot"></span>
    <span class="snode__name">{{ state }}</span>
  </span>
</template>

<style scoped lang="scss">
@use '@/styles/tokens' as *;

.snode {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 9px;
  border: 1px solid $border;
  border-radius: $r-xs;
  background: $bg-elev-2;
  font-family: $font-mono;
  font-size: 0.72rem;
  letter-spacing: 0.04em;
  color: $ink-dim;
  white-space: nowrap;
  transition: border-color $dur $ease, color $dur $ease, background $dur $ease;
}

.snode__dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: $ink-faint;
  flex-shrink: 0;
}

@each $name, $color in (
  "green": $green,
  "amber": $amber,
  "pink": $pink,
  "cyan": $cyan,
  "grey": $ink-faint,
) {
  .snode--#{$name} .snode__dot {
    background: $color;
  }
  .snode--#{$name}.snode--wired {
    border-color: rgba($color, 0.5);
    color: $color;
    background: rgba($color, 0.06);
  }
}

.snode--current {
  border-color: $cyan !important;
  color: $cyan !important;
  background: $cyan-soft;
  box-shadow: 0 0 0 2px rgba($cyan, 0.15);
  animation: snode-pulse 2.2s ease-in-out infinite;
}

@keyframes snode-pulse {
  0%,
  100% {
    box-shadow: 0 0 0 2px rgba($cyan, 0.12);
  }
  50% {
    box-shadow: 0 0 0 4px rgba($cyan, 0.05);
  }
}

.snode--blocked {
  border-style: dashed;
  opacity: 0.6;
  text-decoration: line-through;
  text-decoration-color: rgba($pink, 0.5);
}

.snode--terminal.snode--green {
  border-color: rgba($pink, 0.5);
  color: $pink;
  .snode__dot {
    background: $pink;
  }
}
</style>
