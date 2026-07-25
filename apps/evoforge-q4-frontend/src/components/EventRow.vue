<script setup lang="ts">
import { computed } from 'vue'
import type { ControllerState, EventRecord } from '@/api/endpoints'
import VerbBadge from './VerbBadge.vue'
import HashBadge from './HashBadge.vue'

const props = defineProps<{
  event: EventRecord
  isLast?: boolean
  isLive?: boolean
}>()

/** map a state to the four-verb for the chip */
function verbFor(state: ControllerState | string): string {
  switch (state) {
    case 'BUILD':
    case 'RENDER':
      return '它写 / 它画'
    case 'VERIFY':
      return '它验'
    case 'TRIAGE':
    case 'REPAIR':
    case 'REGRESSION':
    case 'CHECKPOINT':
      return '它修'
    case 'ESCALATE':
      return '门禁 · 封存'
    default:
      return state
  }
}

const seqLabel = computed(() => '#' + String(props.event.seq).padStart(2, '0'))
</script>

<template>
  <div class="erow" :class="{ 'erow--live': isLive, 'erow--last': isLast }">
    <div class="erow__rail">
      <span class="erow__seq">{{ seqLabel }}</span>
      <span v-if="!isLast" class="erow__line" aria-hidden="true"></span>
    </div>

    <div class="erow__body">
      <div class="erow__top">
        <VerbBadge :verb="verbFor(event.state)" small />
        <span class="erow__state">{{ event.state }}</span>
        <span v-if="isLive" class="erow__live" aria-hidden="true">● 实时</span>
      </div>

      <div class="erow__mid">
        <code class="erow__type">{{ event.event_type }}</code>
        <span class="erow__sep">·</span>
        <code class="erow__ref">{{ event.artifact_ref }}</code>
        <span class="erow__sep">·</span>
        <span class="erow__actor">{{ event.actor }}</span>
      </div>

      <div class="erow__hashes">
        <HashBadge label="hash" :hash="event.event_hash" copy />
        <span class="erow__prev">
          <span class="erow__prev-label">前序</span>
          <code>{{ event.prev_event_hash ? `${event.prev_event_hash.slice(0, 8)}…` : 'GENESIS' }}</code>
        </span>
      </div>
    </div>
  </div>
</template>

<style scoped lang="scss">
@use '@/styles/tokens' as *;

.erow {
  display: grid;
  grid-template-columns: 48px 1fr;
  gap: $sp-3;
  padding: $sp-3 0;
  animation: fade-up 320ms var(--ease-out, $ease-out) both;
}

@keyframes fade-up {
  from {
    opacity: 0;
    transform: translateY(6px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

.erow__rail {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
}

.erow__seq {
  font-family: $font-pixel;
  font-size: 8px;
  letter-spacing: 0.08em;
  color: $ink-faint;
  background: $bg-sunken;
  border: 1px solid $border;
  border-radius: $r-xs;
  padding: 3px 4px;
  z-index: 1;
}

.erow__line {
  flex: 1;
  width: 1px;
  background: repeating-linear-gradient(
    to bottom,
    $border-strong 0,
    $border-strong 3px,
    transparent 3px,
    transparent 6px
  );
  margin-top: 4px;
}

.erow__body {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-bottom: $sp-2;
}

.erow__top {
  display: flex;
  align-items: center;
  gap: $sp-2;
  flex-wrap: wrap;
}

.erow__state {
  font-family: $font-display;
  font-size: 0.95rem;
  letter-spacing: 0.04em;
  color: $ink;
}

.erow__live {
  font-family: $font-mono;
  font-size: 0.68rem;
  color: $cyan;
  animation: erow-live 1.1s steps(1) infinite;
}
@keyframes erow-live {
  0%,
  60% {
    opacity: 1;
  }
  61%,
  100% {
    opacity: 0.3;
  }
}

.erow__mid {
  display: flex;
  align-items: center;
  gap: $sp-2;
  flex-wrap: wrap;
  font-size: 0.78rem;
  color: $ink-dim;
}

.erow__type {
  color: $green;
}

.erow__ref {
  color: $ink;
}

.erow__sep {
  color: $border-strong;
}

.erow__actor {
  font-size: 0.7rem;
  color: $ink-faint;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.erow__hashes {
  display: flex;
  align-items: center;
  gap: $sp-4;
  flex-wrap: wrap;
  padding-top: 2px;
}

.erow__prev {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-family: $font-mono;
  font-size: 0.74rem;
  color: $ink-faint;
}

.erow__prev-label {
  font-size: 0.66rem;
  letter-spacing: 0.1em;
  text-transform: uppercase;
}

@media (max-width: 620px) {
  .erow {
    grid-template-columns: 36px 1fr;
  }
}
</style>
