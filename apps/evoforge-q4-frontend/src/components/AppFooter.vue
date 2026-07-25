<script setup lang="ts">
import { USE_MOCK } from '@/api/endpoints'
</script>

<template>
  <footer class="app-footer">
    <div class="app-footer__inner">
      <div class="app-footer__col">
        <span class="app-footer__mark" aria-hidden="true">+</span>
        <span class="app-footer__brand">ForgeProof 验真进化场</span>
        <span class="app-footer__sep">·</span>
        <span>AdventureX 2026</span>
      </div>
      <div class="app-footer__col app-footer__col--right">
        <span class="app-footer__status">
          {{ USE_MOCK ? '模拟数据 · 未连接后端' : '实时后端' }}
        </span>
        <span class="app-footer__sep">·</span>
        <span>产品状态：<em>候选版</em></span>
      </div>
    </div>
    <p class="app-footer__note">
      确定性 12 状态控制器 · 模型提出方案，只有通过哈希验证且锁定模式的代码才能推进状态。
      缺少证据即判定失败，绝不视为通过。
    </p>
  </footer>
</template>

<style scoped lang="scss">
@use '@/styles/tokens' as *;

.app-footer {
  flex-shrink: 0;
  margin-top: $sp-12;
  border-top: 1px solid $border;
  background: $bg-sunken;
}

.app-footer__inner {
  max-width: var(--content-max);
  margin: 0 auto;
  padding: $sp-4 $gutter;
  display: flex;
  flex-wrap: wrap;
  gap: $sp-3;
  align-items: center;
  justify-content: space-between;
  font-size: 0.78rem;
  color: $ink-faint;
}

.app-footer__col {
  display: flex;
  align-items: center;
  gap: $sp-2;
  flex-wrap: wrap;
  &--right {
    justify-content: flex-end;
  }
}

.app-footer__mark {
  color: $green;
  font-family: $font-mono;
}

.app-footer__brand {
  font-family: $font-display;
  color: $ink-dim;
  letter-spacing: 0.04em;
}

.app-footer__sep {
  color: $border-strong;
}

.app-footer__status em,
.app-footer__col em {
  font-style: normal;
  color: $amber;
}

.app-footer__note {
  max-width: var(--content-max);
  margin: 0 auto $sp-4;
  padding: 0 $gutter;
  font-size: 0.74rem;
  color: $ink-faint;
  letter-spacing: 0.01em;
}

@media (max-width: 620px) {
  .app-footer__col--right {
    justify-content: flex-start;
  }
}
</style>
