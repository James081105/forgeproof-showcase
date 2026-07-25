<script setup lang="ts">
import { RouterLink } from 'vue-router'
import { USE_MOCK } from '@/api/endpoints'

const nav = [
  { to: '/', label: '概览' },
  { to: '/status', label: '状态' },
  { to: '/log', label: '日志' },
  { to: '/runs', label: '运行' },
  { to: '/machine', label: '状态机' },
  { to: '/gate', label: '门禁' },
  { to: '/canary', label: '金丝雀' },
  { to: '/about', label: '关于' },
]
</script>

<template>
  <header class="app-header">
    <div class="app-header__inner">
      <RouterLink to="/" class="brand" aria-label="ForgeProof 验真进化场首页">
        <span class="brand__mark" aria-hidden="true">+</span>
        <span class="brand__text">
          ForgeProof<span class="brand__q">·验真进化场</span>
        </span>
      </RouterLink>

      <nav class="nav" aria-label="主导航">
        <RouterLink
          v-for="item in nav"
          :key="item.to"
          :to="item.to"
          class="nav__link"
          active-class="nav__link--active"
        >
          {{ item.label }}
        </RouterLink>
      </nav>

      <div class="app-header__meta">
        <span class="mode" :class="USE_MOCK ? 'mode--mock' : 'mode--live'">
          <span class="mode__dot"></span>{{ USE_MOCK ? 'MOCK' : 'LIVE' }}
        </span>
        <span class="tag tag--amber">候选版</span>
      </div>
    </div>
  </header>
</template>

<style scoped lang="scss">
@use '@/styles/tokens' as *;

.app-header {
  position: sticky;
  top: 0;
  z-index: $z-header;
  background: rgba(7, 8, 9, 0.82);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  border-bottom: 1px solid $border;
}

.app-header__inner {
  max-width: var(--content-max);
  margin: 0 auto;
  padding: 0 $gutter;
  height: 56px;
  display: flex;
  align-items: center;
  gap: $sp-4;
}

.brand {
  display: inline-flex;
  align-items: center;
  gap: $sp-2;
  color: $ink;
  font-family: $font-display;
  font-size: 1.1rem;
  letter-spacing: 0.04em;
  &:hover {
    text-decoration: none;
    color: $ink;
  }
}

.brand__mark {
  display: inline-grid;
  place-items: center;
  width: 22px;
  height: 22px;
  border: 1px solid $green;
  color: $green;
  background: $green-soft;
  font-family: $font-mono;
  font-size: 14px;
  line-height: 1;
  font-weight: 700;
}

.brand__q {
  color: $cyan;
}

.nav {
  display: flex;
  align-items: center;
  gap: 2px;
  margin-left: auto;
  overflow-x: auto;
  scrollbar-width: none;
  &::-webkit-scrollbar {
    display: none;
  }
}

.nav__link {
  font-family: $font-mono;
  font-size: 0.82rem;
  letter-spacing: 0.04em;
  color: $ink-dim;
  padding: $sp-1 $sp-3;
  border: 1px solid transparent;
  border-radius: $r-xs;
  white-space: nowrap;
  transition: color $dur $ease, border-color $dur $ease, background $dur $ease;
  &:hover {
    color: $ink;
    background: $ink-soft;
  }
  &--active {
    color: $cyan;
    border-color: rgba($cyan, 0.4);
    background: $cyan-soft;
  }
}

.app-header__meta {
  display: flex;
  align-items: center;
  gap: $sp-2;
  flex-shrink: 0;
}

.mode {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-family: $font-pixel;
  font-size: 7px;
  letter-spacing: 0.14em;
  color: $ink-faint;
  &__dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: $amber;
  }
  &--live {
    color: $green;
    .mode__dot {
      background: $green;
      animation: pulse-dot 2s ease-in-out infinite;
    }
  }
}

@keyframes pulse-dot {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.4;
  }
}

@media (max-width: 860px) {
  .brand__text {
    font-size: 0.95rem;
  }
  .app-header__meta .tag {
    display: none;
  }
}
@media (max-width: 620px) {
  .app-header__inner {
    height: auto;
    flex-wrap: wrap;
    padding: $sp-2 $gutter;
    gap: $sp-2;
  }
  .nav {
    order: 3;
    width: 100%;
    margin-left: 0;
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    overflow: visible;
  }
  .nav__link {
    padding: $sp-1 2px;
    text-align: center;
  }
}
</style>
