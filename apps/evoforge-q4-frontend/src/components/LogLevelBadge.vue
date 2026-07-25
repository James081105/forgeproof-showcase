<script setup lang="ts">
import { computed } from 'vue'
import type { LogLevel } from '@/api/endpoints'

/**
 * The leveled log badge - the user's explicit ask: `[Error] xxx` where the
 * level token gets special treatment (distinct color + glyph + left accent per
 * level), not just colored text.
 */
const props = defineProps<{ level: LogLevel; compact?: boolean }>()

const meta = computed(() => {
  switch (props.level) {
    case 'ERROR':
      return { tone: 'pink', glyph: '✕' }
    case 'WARN':
      return { tone: 'amber', glyph: '▲' }
    case 'INFO':
      return { tone: 'cyan', glyph: 'ℹ' }
    case 'DEBUG':
      return { tone: 'grey', glyph: '·' }
    default:
      return { tone: 'grey', glyph: '·' }
  }
})
</script>

<template>
  <span class="llb" :class="[`llb--${meta.tone}`, { 'llb--sm': compact }]">
    <span class="llb__bracket">[</span>
    <span class="llb__glyph" aria-hidden="true">{{ meta.glyph }}</span>
    <span class="llb__level">{{ level }}</span>
    <span class="llb__bracket">]</span>
  </span>
</template>

<style scoped lang="scss">
@use '@/styles/tokens' as *;

.llb {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  font-family: $font-pixel;
  font-size: 7px;
  letter-spacing: 0.1em;
  padding: 2px 5px 2px 3px;
  border-radius: $r-xs;
  border: 1px solid;
  white-space: nowrap;
  line-height: 1;
}

.llb--sm {
  font-size: 6px;
  padding: 1px 4px 1px 2px;
}

.llb__bracket {
  opacity: 0.6;
}

.llb__glyph {
  font-family: $font-mono;
  font-size: 0.9em;
  margin: 0 1px;
}

@each $name, $color in (
  "pink": $pink,
  "amber": $amber,
  "cyan": $cyan,
  "grey": $ink-faint,
) {
  .llb--#{$name} {
    color: $color;
    border-color: rgba($color, 0.45);
    background: rgba($color, 0.1);
  }
  .llb--#{$name} .llb__glyph {
    color: $color;
  }
}
</style>
