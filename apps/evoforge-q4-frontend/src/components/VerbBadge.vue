<script setup lang="ts">
import { computed } from 'vue'

/**
 * A four-verb chip: 它写 / 它画 / 它验 / 它修 (+ the gate + controller).
 * Color mapping: 写/画 = green (render), 验 = cyan (verify), 修 = pink (repair),
 * gate = amber, controller = grey.
 */
const props = defineProps<{ verb: string; small?: boolean }>()

const meta = computed(() => {
  const v = props.verb
  if (v.includes('写') || v.includes('画')) return { tone: 'green', glyph: '✎' }
  if (v.includes('验')) return { tone: 'cyan', glyph: '✓' }
  if (v.includes('修')) return { tone: 'pink', glyph: '⟳' }
  if (v.toLowerCase().includes('gate')) return { tone: 'amber', glyph: '⚑' }
  return { tone: 'grey', glyph: '·' }
})
</script>

<template>
  <span class="verb" :class="[`verb--${meta.tone}`, { 'verb--sm': small }]">
    <span class="verb__glyph" aria-hidden="true">{{ meta.glyph }}</span>
    <span class="verb__text">{{ verb }}</span>
  </span>
</template>

<style scoped lang="scss">
@use '@/styles/tokens' as *;

.verb {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-family: $font-display;
  font-size: 0.92rem;
  letter-spacing: 0.06em;
  padding: 3px $sp-2;
  border: 1px solid;
  border-radius: $r-xs;
  background: $bg-sunken;
}

.verb--sm {
  font-size: 0.72rem;
  padding: 1px 6px;
}

.verb__glyph {
  font-family: $font-mono;
  font-size: 0.82em;
  opacity: 0.9;
}

@each $name, $color in (
  "green": $green,
  "cyan": $cyan,
  "pink": $pink,
  "amber": $amber,
  "grey": $ink-dim,
) {
  .verb--#{$name} {
    color: $color;
    border-color: rgba($color, 0.4);
    background: rgba($color, 0.08);
  }
  .verb--#{$name} .verb__glyph {
    color: $color;
  }
}
</style>
