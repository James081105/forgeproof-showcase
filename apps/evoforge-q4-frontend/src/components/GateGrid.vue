<script setup lang="ts">
import { computed } from 'vue'
import type { GateCheckSet } from '@/api/endpoints'
import GateCheck from './GateCheck.vue'

const props = defineProps<{ set: GateCheckSet }>()

const list = computed(() => Object.values(props.set))
</script>

<template>
  <div class="ggrid">
    <GateCheck v-for="c in list" :key="c.name" :check="c" />
  </div>
</template>

<style scoped lang="scss">
@use '@/styles/tokens' as *;

.ggrid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
  gap: $sp-3;
}
</style>
