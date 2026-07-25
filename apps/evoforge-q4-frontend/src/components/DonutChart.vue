<script setup lang="ts">
import { computed } from 'vue'

/**
 * SVG donut chart. Segments are colored by tone (green/cyan/pink/amber/grey).
 * Center shows a label + sub. Pure SVG, no deps - fits the 8-bit aesthetic.
 */
const props = withDefaults(
  defineProps<{
    segments: { label: string; value: number; tone: string }[]
    centerLabel?: string
    centerSub?: string
    size?: number
  }>(),
  { size: 168 },
)

const R = 64
const C = 2 * Math.PI * R

const total = computed(() =>
  props.segments.reduce((s, x) => s + Math.max(0, x.value), 0) || 1,
)

const arcs = computed(() => {
  let acc = 0
  return props.segments.map((seg) => {
    const frac = Math.max(0, seg.value) / total.value
    const len = frac * C
    const offset = -acc
    acc += len
    return { ...seg, len, offset, frac }
  })
})
</script>

<template>
  <div class="donut">
    <svg :width="size" :height="size" :viewBox="`0 0 ${size} ${size}`">
      <g :transform="`rotate(-90 ${size / 2} ${size / 2})`">
        <circle
          :cx="size / 2"
          :cy="size / 2"
          :r="R"
          fill="none"
          stroke="var(--border-faint)"
          :stroke-width="14"
        />
        <circle
          v-for="(a, i) in arcs"
          :key="i"
          :cx="size / 2"
          :cy="size / 2"
          :r="R"
          fill="none"
          :class="`seg seg--${a.tone}`"
          :stroke-width="14"
          :stroke-dasharray="`${Math.max(a.len - 1.5, 0)} ${C - Math.max(a.len - 1.5, 0)}`"
          :stroke-dashoffset="a.offset"
          stroke-linecap="butt"
        />
      </g>
    </svg>
    <div class="donut__center">
      <span class="donut__label">{{ centerLabel }}</span>
      <span class="donut__sub">{{ centerSub }}</span>
    </div>
  </div>
</template>

<style scoped lang="scss">
@use '@/styles/tokens' as *;

.donut {
  position: relative;
  display: inline-grid;
  place-items: center;
}

.donut__center {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  pointer-events: none;
}

.donut__label {
  font-family: $font-display;
  font-size: 1.5rem;
  color: $ink;
  line-height: 1;
}

.donut__sub {
  font-family: $font-pixel;
  font-size: 6px;
  letter-spacing: 0.14em;
  color: $ink-faint;
  text-transform: uppercase;
}

.seg {
  transition: stroke-dashoffset 600ms var(--ease);
}

.seg--green {
  stroke: $green;
}
.seg--cyan {
  stroke: $cyan;
}
.seg--pink {
  stroke: $pink;
}
.seg--amber {
  stroke: $amber;
}
.seg--grey {
  stroke: $ink-faint;
}
</style>
