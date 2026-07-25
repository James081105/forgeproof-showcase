<script setup lang="ts">
import { computed } from 'vue'
import type { GateCheck } from '@/api/endpoints'
import StatusDot from './StatusDot.vue'

const props = defineProps<{ check: GateCheck }>()

const tone = computed<'green' | 'pink' | 'amber'>(() => {
  switch (props.check.status) {
    case 'PASS':
      return 'green'
    case 'FAIL':
      return 'pink'
    default:
      return 'amber'
  }
})

const statusLabel = computed(() => props.check.status)
</script>

<template>
  <div class="gcheck" :class="`gcheck--${tone}`">
    <div class="gcheck__head">
      <StatusDot :tone="tone" :pulse="tone === 'pink'" />
      <span class="gcheck__name">{{ check.name }}</span>
      <span class="gcheck__status">{{ statusLabel }}</span>
    </div>
    <dl class="gcheck__fields">
      <div class="gcheck__field">
        <dt>measured</dt>
        <dd>{{ check.measured }}</dd>
      </div>
      <div class="gcheck__field">
        <dt>threshold</dt>
        <dd>{{ check.threshold }}</dd>
      </div>
      <div class="gcheck__field">
        <dt>exit</dt>
        <dd :class="`gcheck__exit--${check.exit_code === 0 ? 'ok' : 'err'}`">
          {{ check.exit_code }}
        </dd>
      </div>
    </dl>
    <code class="gcheck__cmd">{{ check.command }}</code>
  </div>
</template>

<style scoped lang="scss">
@use '@/styles/tokens' as *;

.gcheck {
  border: 1px solid $border;
  border-left: 2px solid $border-strong;
  border-radius: $r-xs;
  background: $bg-elev-2;
  padding: $sp-3;
  display: flex;
  flex-direction: column;
  gap: $sp-2;
}

@each $name, $color in (
  green: $green,
  pink: $pink,
  amber: $amber,
) {
  .gcheck--#{$name} {
    border-left-color: $color;
  }
}

.gcheck__head {
  display: flex;
  align-items: center;
  gap: $sp-2;
}

.gcheck__name {
  font-family: $font-mono;
  font-size: 0.8rem;
  color: $ink;
  letter-spacing: 0.02em;
  flex: 1;
}

.gcheck__status {
  font-family: $font-pixel;
  font-size: 6px;
  letter-spacing: 0.12em;
  padding: 2px 5px;
  border-radius: $r-xs;
}

.gcheck--green .gcheck__status {
  color: $green;
  background: $green-soft;
}
.gcheck--pink .gcheck__status {
  color: $pink;
  background: $pink-soft;
}
.gcheck--amber .gcheck__status {
  color: $amber;
  background: $amber-soft;
}

.gcheck__fields {
  display: grid;
  grid-template-columns: 1fr 1fr auto;
  gap: $sp-2;
  margin: 0;
}

.gcheck__field {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
  dt {
    font-family: $font-pixel;
    font-size: 6px;
    letter-spacing: 0.12em;
    color: $ink-faint;
    text-transform: uppercase;
  }
  dd {
    margin: 0;
    font-family: $font-mono;
    font-size: 0.74rem;
    color: $ink-dim;
    word-break: break-word;
  }
}

.gcheck__exit--ok {
  color: $green;
}
.gcheck__exit--err {
  color: $pink;
}

.gcheck__cmd {
  font-family: $font-mono;
  font-size: 0.68rem;
  color: $ink-faint;
  background: $bg-sunken;
  padding: 4px 6px;
  border-radius: $r-xs;
  overflow-x: auto;
  white-space: nowrap;
}
</style>
