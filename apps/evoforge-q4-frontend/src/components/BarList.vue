<script setup lang="ts">
import { computed } from 'vue'

/**
 * Horizontal bar list - label on the left, a filled bar, value on the right.
 * Used for the four-verb activity + state-reality breakdowns.
 */
const props = defineProps<{
  items: { label: string; value: number; tone: string; sub?: string }[]
}>()

const max = computed(() => Math.max(1, ...props.items.map((x) => x.value)))
</script>

<template>
  <div class="barlist">
    <div v-for="(it, i) in items" :key="i" class="barlist__row">
      <span class="barlist__label">{{ it.label }}</span>
      <div class="barlist__track">
        <div
          class="barlist__fill"
          :class="`barlist__fill--${it.tone}`"
          :style="{ width: `${(it.value / max) * 100}%` }"
        ></div>
      </div>
      <span class="barlist__val">{{ it.value }}<small v-if="it.sub"> {{ it.sub }}</small></span>
    </div>
  </div>
</template>

<style scoped lang="scss">
@use '@/styles/tokens' as *;

.barlist {
  display: flex;
  flex-direction: column;
  gap: $sp-2;
}

.barlist__row {
  display: grid;
  grid-template-columns: 92px 1fr 52px;
  gap: $sp-3;
  align-items: center;
}

.barlist__label {
  font-family: $font-mono;
  font-size: 0.78rem;
  color: $ink-dim;
}

.barlist__track {
  height: 10px;
  background: $bg-sunken;
  border: 1px solid $border-faint;
  border-radius: $r-xs;
  overflow: hidden;
}

.barlist__fill {
  height: 100%;
  min-width: 2px;
  border-radius: $r-xs;
  animation: barlist-grow 520ms var(--ease-out) both;
  transform-origin: left;
}

@keyframes barlist-grow {
  from {
    transform: scaleX(0);
  }
  to {
    transform: scaleX(1);
  }
}

@each $name, $color in (
  "green": $green,
  "cyan": $cyan,
  "pink": $pink,
  "amber": $amber,
  "grey": $ink-faint,
) {
  .barlist__fill--#{$name} {
    background: linear-gradient(to right, rgba($color, 0.5), $color);
  }
}

.barlist__val {
  font-family: $font-mono;
  font-size: 0.8rem;
  color: $ink;
  text-align: right;
  small {
    color: $ink-faint;
    font-size: 0.68rem;
  }
}

@media (max-width: 520px) {
  .barlist__row {
    grid-template-columns: 72px 1fr 44px;
  }
}
</style>
