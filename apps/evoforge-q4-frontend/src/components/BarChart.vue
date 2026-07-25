<script setup lang="ts">
import { computed } from 'vue'

/**
 * Vertical bar chart. Each bar colored by tone; value label on top, category
 * label below. Zero deps - flex + CSS heights.
 */
const props = withDefaults(
  defineProps<{
    bars: { label: string; value: number; tone: string; sub?: string }[]
    unit?: string
    height?: number
  }>(),
  { unit: '', height: 140 },
)

const max = computed(() => Math.max(1, ...props.bars.map((b) => b.value)))
</script>

<template>
  <div class="bchart" :style="{ height: `${height + 44}px` }">
    <div class="bchart__plot" :style="{ height: `${height}px` }">
      <div v-for="(b, i) in bars" :key="i" class="bchart__col">
        <span class="bchart__val">{{ b.value }}{{ unit }}</span>
        <div
          class="bchart__bar"
          :class="`bchart__bar--${b.tone}`"
          :style="{ height: `${(b.value / max) * 100}%` }"
        ></div>
      </div>
    </div>
    <div class="bchart__labels">
      <div v-for="(b, i) in bars" :key="i" class="bchart__lab">
        <span class="bchart__lab-name">{{ b.label }}</span>
        <span v-if="b.sub" class="bchart__lab-sub">{{ b.sub }}</span>
      </div>
    </div>
  </div>
</template>

<style scoped lang="scss">
@use '@/styles/tokens' as *;

.bchart {
  display: flex;
  flex-direction: column;
  gap: $sp-2;
}

.bchart__plot {
  display: flex;
  align-items: flex-end;
  gap: $sp-3;
  border-bottom: 1px dashed $border;
  padding-bottom: 2px;
}

.bchart__col {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-end;
  gap: 4px;
  height: 100%;
  min-width: 0;
}

.bchart__val {
  font-family: $font-mono;
  font-size: 0.78rem;
  color: $ink-dim;
}

.bchart__bar {
  width: 60%;
  max-width: 42px;
  min-height: 2px;
  border-radius: $r-xs $r-xs 0 0;
  animation: bchart-grow 480ms var(--ease-out) both;
  transform-origin: bottom;
}

@keyframes bchart-grow {
  from {
    transform: scaleY(0);
  }
  to {
    transform: scaleY(1);
  }
}

@each $name, $color in (
  "green": $green,
  "cyan": $cyan,
  "pink": $pink,
  "amber": $amber,
  "grey": $ink-faint,
) {
  .bchart__bar--#{$name} {
    background: linear-gradient(to top, $color, rgba($color, 0.55));
    box-shadow: 0 0 0 1px rgba($color, 0.25);
  }
}

.bchart__labels {
  display: flex;
  gap: $sp-3;
}

.bchart__lab {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 1px;
  min-width: 0;
}

.bchart__lab-name {
  font-family: $font-mono;
  font-size: 0.72rem;
  color: $ink-dim;
  text-align: center;
}

.bchart__lab-sub {
  font-family: $font-pixel;
  font-size: 5px;
  letter-spacing: 0.1em;
  color: $ink-faint;
  text-transform: uppercase;
}
</style>
