<script setup lang="ts">
withDefaults(
  defineProps<{
    label: string
    value: string | number
    hint?: string
    tone?: 'green' | 'amber' | 'pink' | 'cyan' | 'grey'
  }>(),
  { tone: 'grey' },
)
</script>

<template>
  <div class="stat" :class="`stat--${tone}`">
    <span class="stat__label">{{ label }}</span>
    <span class="stat__value">{{ value }}</span>
    <span v-if="hint" class="stat__hint">{{ hint }}</span>
  </div>
</template>

<style scoped lang="scss">
@use '@/styles/tokens' as *;

.stat {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.stat__label {
  font-family: $font-pixel;
  font-size: 7px;
  letter-spacing: 0.14em;
  color: $ink-faint;
  text-transform: uppercase;
}

.stat__value {
  font-family: $font-display;
  font-size: 1.7rem;
  line-height: 1;
  color: $ink;
}

.stat__hint {
  font-size: 0.74rem;
  color: $ink-faint;
}

@each $name, $color in (
  "green": $green,
  "amber": $amber,
  "pink": $pink,
  "cyan": $cyan,
  "grey": $ink,
) {
  .stat--#{$name} .stat__value {
    color: $color;
  }
}
</style>
