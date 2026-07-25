<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'

/**
 * Typing effect for terminal-style headers. Respects prefers-reduced-motion:
 * if the user prefers reduced motion, the full text is shown immediately.
 */
const props = withDefaults(
  defineProps<{
    text: string
    /** ms per char */
    speed?: number
    /** show a blinking cursor after the text */
    cursor?: boolean
  }>(),
  { speed: 38, cursor: true },
)

const shown = ref('')
let timer: ReturnType<typeof setInterval> | null = null

const prefersReduced = (): boolean =>
  typeof window !== 'undefined' &&
  window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

function start() {
  stop()
  if (prefersReduced()) {
    shown.value = props.text
    return
  }
  shown.value = ''
  let i = 0
  timer = setInterval(() => {
    if (i >= props.text.length) {
      stop()
      return
    }
    const ch = props.text[i]
    if (ch !== undefined) shown.value += ch
    i++
  }, props.speed)
}

function stop() {
  if (timer) {
    clearInterval(timer)
    timer = null
  }
}

onMounted(start)
onBeforeUnmount(stop)
watch(() => props.text, start)
</script>

<template>
  <span class="tt"><span class="tt__text">{{ shown }}</span><span
      v-if="cursor && !prefersReduced()"
      class="tt__cursor anim-blink"
      aria-hidden="true"
    >▋</span></span>
</template>

<style scoped lang="scss">
@use '@/styles/tokens' as *;

.tt {
  font-family: $font-mono;
  white-space: pre-wrap;
}

.tt__cursor {
  color: $cyan;
  margin-left: 1px;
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
