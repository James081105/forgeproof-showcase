<script setup lang="ts">
/** A single status dot. tone is explicit so callers map domain status -> tone. */
withDefaults(
  defineProps<{
    tone?: 'green' | 'amber' | 'pink' | 'cyan' | 'grey'
    pulse?: boolean
    label?: string
  }>(),
  { tone: 'grey', pulse: false },
)
</script>

<template>
  <span class="sdot" :class="[`sdot--${tone}`, { 'sdot--pulse': pulse }]">
    <span class="sdot__core" aria-hidden="true"></span>
    <span v-if="label" class="sdot__label">{{ label }}</span>
  </span>
</template>

<style scoped lang="scss">
@use '@/styles/tokens' as *;

.sdot {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-family: $font-mono;
  font-size: 0.78rem;
}

.sdot__core {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: $ink-faint;
  flex-shrink: 0;
  box-shadow: 0 0 0 0 transparent;
}

.sdot__label {
  color: $ink-dim;
  letter-spacing: 0.03em;
}

@each $name, $color in (
  "green": $green,
  "amber": $amber,
  "pink": $pink,
  "cyan": $cyan,
  "grey": $ink-faint,
) {
  .sdot--#{$name} .sdot__core {
    background: $color;
    box-shadow: 0 0 0 2px rgba($color, 0.16);
  }
  .sdot--#{$name} .sdot__label {
    color: $color;
  }
}

.sdot--pulse .sdot__core {
  animation: sdot-pulse 2s ease-in-out infinite;
}

@keyframes sdot-pulse {
  0%,
  100% {
    opacity: 1;
    transform: scale(1);
  }
  50% {
    opacity: 0.55;
    transform: scale(0.82);
  }
}
</style>
