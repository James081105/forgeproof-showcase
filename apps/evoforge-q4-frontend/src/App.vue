<script setup lang="ts">
import { RouterView } from 'vue-router'
import AppHeader from '@/components/AppHeader.vue'
import AppFooter from '@/components/AppFooter.vue'
import DotGrid from '@/components/DotGrid.vue'
</script>

<template>
  <DotGrid />
  <AppHeader />
  <main class="app-main">
    <RouterView v-slot="{ Component }">
      <transition name="route" mode="out-in">
        <component :is="Component" />
      </transition>
    </RouterView>
  </main>
  <AppFooter />
</template>

<style scoped lang="scss">
@use '@/styles/tokens' as *;

.app-main {
  position: relative;
  z-index: $z-content;
  flex: 1 0 auto;
  width: 100%;
}
</style>
