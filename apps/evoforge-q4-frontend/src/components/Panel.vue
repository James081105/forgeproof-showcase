<script setup lang="ts">
/**
 * Panel - the workhorse card. A bracket-framed surface with an optional eyebrow
 * + title header. Slots: #title (default header content), default (body).
 * Props tweak the frame style; keep decoration restrained.
 */
withDefaults(
  defineProps<{
    /** render the HUD bracket corners + cross accent */
    frame?: boolean
    /** faint scanline overlay (for terminal-ish panels only) */
    scan?: boolean
    /** sunken background variant */
    sunken?: boolean
    /** remove padding for tables / full-bleed content */
    flush?: boolean
    title?: string
    eyebrow?: string
  }>(),
  { frame: true, scan: false, sunken: false, flush: false },
)
</script>

<template>
  <section
    class="panel"
    :class="{
      'panel--frame': frame,
      'panel--scan': scan,
      'panel--sunken': sunken,
      'panel--flush': flush,
    }"
  >
    <header v-if="title || eyebrow || $slots.header" class="panel__head">
      <div class="panel__heading">
        <span v-if="eyebrow" class="panel__eyebrow">{{ eyebrow }}</span>
        <h2 v-if="title" class="panel__title">
          <slot name="title">{{ title }}</slot>
        </h2>
      </div>
      <div v-if="$slots.actions" class="panel__actions">
        <slot name="actions" />
      </div>
    </header>
    <div v-if="$slots.header" class="panel__head">
      <slot name="header" />
    </div>
    <div class="panel__body">
      <slot />
    </div>
  </section>
</template>

<style scoped lang="scss">
@use '@/styles/tokens' as *;
@use '@/styles/decor' as *;

.panel {
  position: relative;
  background: $bg-elev;
  border: 1px solid $border;
  border-radius: $r-sm;
  padding: $sp-5;
  transition: border-color $dur $ease;

  &--sunken {
    background: $bg-sunken;
  }
  &--flush {
    padding: 0;
  }
  &--scan::after {
    content: '';
    position: absolute;
    inset: 0;
    pointer-events: none;
    background-image: repeating-linear-gradient(
      to bottom,
      transparent 0,
      transparent 2px,
      rgba(0, 0, 0, 0.22) 2px,
      rgba(0, 0, 0, 0.22) 3px
    );
    mix-blend-mode: overlay;
    border-radius: inherit;
  }
}

.panel--frame::before {
  content: '';
  position: absolute;
  inset: -1px;
  pointer-events: none;
  border-radius: inherit;
  // four corner brackets via 8 short gradient layers
  $len: 10px;
  $thick: 1px;
  background:
    linear-gradient($border-strong, $border-strong) top left / $len $thick no-repeat,
    linear-gradient($border-strong, $border-strong) top left / $thick $len no-repeat,
    linear-gradient($border-strong, $border-strong) top right / $len $thick no-repeat,
    linear-gradient($border-strong, $border-strong) top right / $thick $len no-repeat,
    linear-gradient($border-strong, $border-strong) bottom left / $len $thick no-repeat,
    linear-gradient($border-strong, $border-strong) bottom left / $thick $len no-repeat,
    linear-gradient($border-strong, $border-strong) bottom right / $len $thick no-repeat,
    linear-gradient($border-strong, $border-strong) bottom right / $thick $len no-repeat;
}

.panel__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: $sp-3;
  margin-bottom: $sp-4;
  padding-bottom: $sp-3;
  border-bottom: 1px dashed $border;
}

.panel__heading {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.panel__eyebrow {
  font-family: $font-pixel;
  font-size: 7px;
  letter-spacing: 0.16em;
  color: $cyan;
  text-transform: uppercase;
  &::before {
    content: '+ ';
  }
}

.panel__title {
  font-family: $font-display;
  font-size: 1.05rem;
  letter-spacing: 0.05em;
  color: $ink;
}

.panel__body {
  position: relative;
  z-index: 1;
}
</style>
