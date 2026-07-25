<script setup lang="ts">
/**
 * Fixed decorative backdrop: dot-matrix field + a few `+` cross accents.
 * Purely visual, sits behind all content (z-index 0), pointer-events none.
 * Kept very faint so it reads as texture, not pattern.
 */
</script>

<template>
  <div class="dotgrid" aria-hidden="true">
    <div class="dotgrid__dots"></div>
    <div class="dotgrid__vignette"></div>
    <span class="dotgrid__cross dotgrid__cross--1">+</span>
    <span class="dotgrid__cross dotgrid__cross--2">+</span>
    <span class="dotgrid__cross dotgrid__cross--3">+</span>
    <span class="dotgrid__cross dotgrid__cross--4">+</span>
  </div>
</template>

<style scoped lang="scss">
@use '@/styles/tokens' as *;

.dotgrid {
  position: fixed;
  inset: 0;
  z-index: 0;
  pointer-events: none;
  overflow: hidden;
}

.dotgrid__dots {
  position: absolute;
  inset: 0;
  background-image: radial-gradient(
    circle,
    rgba(230, 237, 243, 0.05) 1px,
    transparent 1px
  );
  background-size: 22px 22px;
  // a faint top cyan glow to break the flatness
  mask-image: radial-gradient(ellipse 90% 70% at 50% 0%, #000 40%, transparent 100%);
  -webkit-mask-image: radial-gradient(
    ellipse 90% 70% at 50% 0%,
    #000 40%,
    transparent 100%
  );
}

.dotgrid__vignette {
  position: absolute;
  inset: 0;
  background: radial-gradient(
    ellipse 70% 50% at 50% 100%,
    rgba(0, 0, 0, 0.4),
    transparent 70%
  );
}

.dotgrid__cross {
  position: absolute;
  font-family: $font-mono;
  font-size: 12px;
  line-height: 1;
  color: rgba(74, 216, 232, 0.18);
  user-select: none;

  &--1 {
    top: 12%;
    left: 6%;
  }
  &--2 {
    top: 22%;
    right: 8%;
    color: rgba(62, 230, 138, 0.14);
  }
  &--3 {
    bottom: 18%;
    left: 9%;
    color: rgba(255, 93, 143, 0.12);
  }
  &--4 {
    bottom: 26%;
    right: 5%;
    color: rgba(245, 185, 66, 0.12);
  }
}

@media (max-width: 760px) {
  .dotgrid__cross {
    display: none;
  }
}
</style>
