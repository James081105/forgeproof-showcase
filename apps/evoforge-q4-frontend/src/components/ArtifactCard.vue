<script setup lang="ts">
import { computed } from 'vue'
import type { SealedArtifact } from '@/api/endpoints'
import HashBadge from './HashBadge.vue'

/**
 * A generic sealed-artifact frame: shows the artifact_type, a "sealed ✓" badge,
 * the sha256 (copyable), created_at, and a slot for type-specific body content
 * (defect table, patch summary, html preview, etc.).
 */
const props = defineProps<{
  artifact: SealedArtifact
  refLabel?: string
}>()

const typeLabel = computed(() => {
  const labels: Record<string, string> = {
    SourceVideo: '源视频',
    HtmlArtifact: 'HTML 制品',
    RenderArtifact: '渲染制品',
    VerificationReport: '验证报告',
    PatchPlan: '补丁计划',
    RepairAttempt: '修复尝试',
    RegressionReport: '回归报告',
    Checkpoint: '检查点',
    TerminalRecord: '终态记录',
    ProviderAudit: '提供方审计',
    ImageCanaryReport: '图像金丝雀报告',
  }
  return labels[props.artifact.artifact_type] ?? props.artifact.artifact_type
})
</script>

<template>
  <article class="acard">
    <header class="acard__head">
      <div class="acard__title">
        <span class="acard__type">{{ typeLabel }}</span>
        <span v-if="refLabel" class="acard__ref">{{ refLabel }}</span>
      </div>
      <span class="acard__seal" title="哈希已验证 · 模式已锁定">
        <span class="acard__seal-mark">✓</span> 已封存
      </span>
    </header>

    <dl class="acard__meta">
      <div class="acard__field">
        <dt>sha256</dt>
        <dd><HashBadge :hash="artifact.sha256" copy /></dd>
      </div>
      <div class="acard__field">
        <dt>范围</dt>
        <dd>{{ artifact.scope }}</dd>
      </div>
      <div class="acard__field">
        <dt>创建时间</dt>
        <dd>{{ artifact.created_at }}</dd>
      </div>
    </dl>

    <div v-if="$slots.default" class="acard__body">
      <slot />
    </div>
  </article>
</template>

<style scoped lang="scss">
@use '@/styles/tokens' as *;

.acard {
  border: 1px solid $border;
  border-radius: $r-sm;
  background: $bg-elev-2;
  padding: $sp-4;
  display: flex;
  flex-direction: column;
  gap: $sp-3;
  transition: border-color $dur $ease;
  &:hover {
    border-color: $border-strong;
  }
}

.acard__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: $sp-3;
  padding-bottom: $sp-3;
  border-bottom: 1px dashed $border;
}

.acard__title {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.acard__type {
  font-family: $font-display;
  font-size: 1rem;
  letter-spacing: 0.04em;
  color: $ink;
}

.acard__ref {
  font-family: $font-mono;
  font-size: 0.74rem;
  color: $ink-faint;
}

.acard__seal {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-family: $font-pixel;
  font-size: 6px;
  letter-spacing: 0.12em;
  color: $green;
  background: $green-soft;
  border: 1px solid rgba($green, 0.4);
  border-radius: $r-xs;
  padding: 3px 5px;
  white-space: nowrap;
}

.acard__seal-mark {
  animation: acard-pop 380ms var(--ease-out, $ease-out) both;
}
@keyframes acard-pop {
  0% {
    transform: scale(0.4);
    opacity: 0;
  }
  60% {
    transform: scale(1.2);
  }
  100% {
    transform: scale(1);
  }
}

.acard__meta {
  display: flex;
  flex-direction: column;
  gap: $sp-2;
  margin: 0;
}

.acard__field {
  display: grid;
  grid-template-columns: 64px 1fr;
  gap: $sp-2;
  align-items: baseline;
  dt {
    font-family: $font-pixel;
    font-size: 6px;
    letter-spacing: 0.12em;
    color: $ink-faint;
    text-transform: uppercase;
  }
  dd {
    margin: 0;
  }
}

.acard__body {
  padding-top: $sp-2;
  border-top: 1px dashed $border;
}
</style>
