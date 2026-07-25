<script setup lang="ts">
import type { EventRecord } from '@/api/endpoints'
import EventRow from './EventRow.vue'

/**
 * The append-only event chain. Renders the causal hash-linked EventRecord
 * sequence top-to-bottom. Pass `live` to flag the streaming tail.
 */
defineProps<{
  events: EventRecord[]
  live?: boolean
  genesisHash?: string
}>()
</script>

<template>
  <div class="chain">
    <div class="chain__genesis">
      <span class="chain__genesis-label">genesis</span>
      <code class="chain__genesis-hash">{{ genesisHash ?? '0'.repeat(64) }}</code>
    </div>
    <EventRow
      v-for="(ev, i) in events"
      :key="ev.seq"
      :event="ev"
      :is-last="i === events.length - 1"
      :is-live="live && i === events.length - 1"
    />
    <div v-if="!events.length" class="chain__empty">
      <span class="anim-blink">▋</span> awaiting first commit…
    </div>
  </div>
</template>

<style scoped lang="scss">
@use '@/styles/tokens' as *;

.chain {
  display: flex;
  flex-direction: column;
}

.chain__genesis {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 0 0 $sp-3;
  margin-bottom: $sp-2;
  border-bottom: 1px dashed $border;
}

.chain__genesis-label {
  font-family: $font-pixel;
  font-size: 7px;
  letter-spacing: 0.14em;
  color: $ink-faint;
  text-transform: uppercase;
}

.chain__genesis-hash {
  font-family: $font-mono;
  font-size: 0.72rem;
  color: $ink-faint;
  word-break: break-all;
}

.chain__empty {
  font-family: $font-mono;
  font-size: 0.82rem;
  color: $cyan;
  padding: $sp-4 0;
}

.anim-blink {
  animation: blink 1.05s steps(1) infinite;
}
@keyframes blink {
  0%,
  49% {
    opacity: 1;
  }
  50%,
  100% {
    opacity: 0;
  }
}
</style>
