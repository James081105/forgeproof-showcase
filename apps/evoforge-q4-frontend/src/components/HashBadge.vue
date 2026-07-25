<script setup lang="ts">
import { computed } from 'vue'
import { useClipboard } from '@/composables/useClipboard'
import { shortHash } from '@/utils/hash'

const props = withDefaults(
  defineProps<{
    hash: string | null | undefined
    head?: number
    tail?: number
    /** show a small copy button */
    copy?: boolean
    /** show a tiny label prefix */
    label?: string
    /** full-width monospace block (no truncation) */
    full?: boolean
  }>(),
  { head: 8, tail: 6, copy: false, full: false },
)

const { copied, copy } = useClipboard()
const display = computed(() => shortHash(props.hash, props.head, props.tail))
</script>

<template>
  <span class="hb" :class="{ 'hb--full': full }">
    <span v-if="label" class="hb__label">{{ label }}</span>
    <code class="hb__hash" :title="hash ?? ''">{{ full ? hash ?? '-' : display }}</code>
    <button
      v-if="copy && hash"
      class="hb__copy"
      type="button"
      :aria-label="copied ? 'copied' : 'copy hash'"
      @click="copy(hash)"
    >
      {{ copied ? '✓' : '⧉' }}
    </button>
  </span>
</template>

<style scoped lang="scss">
@use '@/styles/tokens' as *;

.hb {
  display: inline-flex;
  align-items: center;
  gap: $sp-2;
  font-family: $font-mono;
  font-size: 0.82rem;
  color: $ink-dim;
  vertical-align: baseline;
}

.hb--full {
  width: 100%;
}

.hb__label {
  color: $ink-faint;
  font-size: 0.7rem;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.hb__hash {
  color: $ink;
  letter-spacing: 0.02em;
  word-break: break-all;
}

.hb--full .hb__hash {
  flex: 1;
}

.hb__copy {
  display: inline-grid;
  place-items: center;
  width: 18px;
  height: 18px;
  border: 1px solid $border-strong;
  border-radius: $r-xs;
  color: $ink-faint;
  font-size: 0.72rem;
  background: $bg-sunken;
  transition: color $dur $ease, border-color $dur $ease;
  &:hover {
    color: $cyan;
    border-color: $cyan;
  }
}
</style>
