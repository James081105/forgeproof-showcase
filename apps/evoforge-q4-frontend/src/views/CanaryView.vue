<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { api, type ImageCanaryReport, type PreflightReport } from '@/api/endpoints'
import Panel from '@/components/Panel.vue'
import StatusDot from '@/components/StatusDot.vue'
import HashBadge from '@/components/HashBadge.vue'
import { shortTime } from '@/utils/hash'

const image = ref<ImageCanaryReport | null>(null)
const preflight = ref<PreflightReport | null>(null)
const loading = ref(false)
const error = ref<string | null>(null)

onMounted(async () => {
  loading.value = true
  try {
    const { image: img, preflight: pre } = await api.getCanary()
    image.value = img
    preflight.value = pre
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'failed to load canary'
  } finally {
    loading.value = false
  }
})

const canaryTone = (s: string): 'green' | 'amber' | 'pink' => {
  if (s === 'GO') return 'green'
  if (s === 'NO-GO') return 'pink'
  return 'amber'
}
</script>

<template>
  <div class="page">
    <header class="page__header">
      <span class="eyebrow">provider boundary</span>
      <h1 class="page__title">Canary &amp; Preflight</h1>
      <p class="page__lede">
        Two trust probes run before the chain. The image canary is a real, replayable Playwright
        screenshot check against <code class="kbd">step-explore</code>. The preflight is scoped
        <code class="kbd">PROVIDER_CONFIG_ONLY</code> - it proves only that two session IDs
        differ; it does not replace the later <code class="kbd">RoleIsolationEvidence</code>.
        A semantic pass is deliberately reported <code class="kbd">SEMANTIC_PASS_EGRESS_UNVERIFIED</code>,
        not GO, until an independent egress audit is attached.
      </p>
    </header>

    <div v-if="loading" class="muted">loading…</div>
    <div v-else-if="error" class="err">{{ error }}</div>

    <div class="cv-two">
      <!-- image canary -->
      <Panel eyebrow="canary-live" title="image canary · step-explore" scan>
        <div v-if="image" class="canary">
          <div class="canary__head">
            <StatusDot :tone="canaryTone(image.status)" :pulse="image.status === 'SEMANTIC_PASS_EGRESS_UNVERIFIED'" :label="image.status" />
            <span class="canary__seed">seed: {{ image.seed }}</span>
            <span class="canary__time">{{ shortTime(image.created_at) }}</span>
          </div>

          <dl class="canary__meta">
            <div class="row">
              <dt>request model</dt>
              <dd>{{ image.request_model }}</dd>
            </div>
            <div class="row">
              <dt>response model</dt>
              <dd>{{ image.response_model ?? '-' }}</dd>
            </div>
            <div class="row">
              <dt>request hash</dt>
              <dd><HashBadge :hash="image.request_hash" copy /></dd>
            </div>
          </dl>

          <p class="canary__obs">{{ image.observation }}</p>

          <div class="canary__evidence">
            <span class="canary__label">evidence</span>
            <ul>
              <li v-for="(e, i) in image.evidence" :key="i">
                <code class="eref">{{ e.ref }}</code>
                <span class="ekind">{{ e.kind }}</span>
              </li>
            </ul>
          </div>
        </div>
      </Panel>

      <!-- preflight -->
      <Panel eyebrow="preflight" title="provider preflight">
        <div v-if="preflight" class="pre">
          <div class="pre__head">
            <StatusDot tone="amber" :label="preflight.scope" />
            <span class="pre__status">{{ preflight.status }}</span>
            <span class="pre__time">{{ shortTime(preflight.created_at) }}</span>
          </div>

          <dl class="canary__meta">
            <div class="row">
              <dt>endpoint</dt>
              <dd><code>{{ preflight.endpoint }}</code></dd>
            </div>
            <div class="row">
              <dt>model</dt>
              <dd>{{ preflight.model }}</dd>
            </div>
          </dl>

          <div class="pre__session">
            <span class="canary__label">session check</span>
            <div class="pre__session-grid">
              <div><span class="k">builder</span><code>{{ preflight.session_check.builder_session_id }}</code></div>
              <div><span class="k">verify</span><code>{{ preflight.session_check.verify_session_id }}</code></div>
              <div><span class="k">differ</span><code :class="preflight.session_check.differ ? 'ok' : 'err'">{{ preflight.session_check.differ }}</code></div>
            </div>
          </div>

          <ul class="pre__notes">
            <li v-for="(n, i) in preflight.notes" :key="i"><span class="mark">▸</span>{{ n }}</li>
          </ul>
        </div>
      </Panel>
    </div>

    <!-- honest scope -->
    <Panel eyebrow="honesty" title="what this does &amp; does not prove">
      <ul class="scope">
        <li>
          <span class="scope__mark">+</span>
          <span><strong>canary-live</strong> writes the sanitized request, raw SSE response, <code class="kbd">ProviderCall</code>, observation, and result. The model is read from <code class="kbd">message_start.message.model</code> via SSE so a missing/different model is a <code class="kbd">PROVIDER_VIOLATION</code>, not a retry reason.</span>
        </li>
        <li>
          <span class="scope__mark">+</span>
          <span>The command exits <code class="kbd">3</code> on semantic pass and <code class="kbd">1</code> on NO-GO; <strong>neither exit code authorizes Gate A</strong>.</span>
        </li>
        <li>
          <span class="scope__mark">·</span>
          <span><strong>not yet independent:</strong> the launcher is not network-egress proof. Competition runs need an OS-level allowlist/audit before Gate A can pass.</span>
        </li>
        <li>
          <span class="scope__mark">·</span>
          <span><strong>auth path:</strong> the whitelist contract says <code class="kbd">x-api-key</code> + <code class="kbd">anthropic-version</code>; public StepFun docs show Bearer. This implementation follows the whitelist contract and fails on 401 - it never guesses a second auth method.</span>
        </li>
      </ul>
    </Panel>
  </div>
</template>

<style scoped lang="scss">
@use '@/styles/tokens' as *;

.page__lede {
  max-width: 72ch;
  strong {
    color: $ink;
  }
}

.cv-two {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: $sp-4;
  margin-bottom: $sp-4;
}
@media (max-width: 880px) {
  .cv-two {
    grid-template-columns: 1fr;
  }
}

.canary,
.pre {
  display: flex;
  flex-direction: column;
  gap: $sp-3;
}

.canary__head,
.pre__head {
  display: flex;
  align-items: center;
  gap: $sp-3;
  flex-wrap: wrap;
  padding-bottom: $sp-3;
  border-bottom: 1px dashed $border;
}
.canary__seed,
.pre__status {
  font-family: $font-mono;
  font-size: 0.78rem;
  color: $amber;
}
.canary__time,
.pre__time {
  margin-left: auto;
  font-family: $font-mono;
  font-size: 0.72rem;
  color: $ink-faint;
}

.canary__meta {
  display: flex;
  flex-direction: column;
  gap: $sp-2;
  margin: 0;
  .row {
    display: grid;
    grid-template-columns: 110px 1fr;
    gap: $sp-2;
    align-items: baseline;
  }
  dt {
    font-family: $font-pixel;
    font-size: 6px;
    letter-spacing: 0.12em;
    color: $ink-faint;
    text-transform: uppercase;
  }
  dd {
    margin: 0;
    font-size: 0.84rem;
    color: $ink-dim;
    code {
      color: $ink;
      word-break: break-all;
    }
  }
}

.canary__obs {
  font-size: 0.82rem;
  color: $ink;
  line-height: 1.6;
  border-left: 2px solid $cyan;
  padding-left: $sp-3;
}

.canary__label {
  display: block;
  font-family: $font-pixel;
  font-size: 7px;
  letter-spacing: 0.14em;
  color: $cyan;
  text-transform: uppercase;
  margin-bottom: 6px;
  &::before {
    content: '+ ';
  }
}

.canary__evidence ul {
  display: flex;
  flex-direction: column;
  gap: 4px;
  li {
    display: flex;
    gap: 8px;
    align-items: baseline;
    font-size: 0.78rem;
  }
}
.eref {
  color: $ink;
  font-size: 0.76rem;
}
.ekind {
  color: $ink-faint;
  font-size: 0.72rem;
}

.pre__session-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: $sp-2;
  > div {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .k {
    font-family: $font-pixel;
    font-size: 6px;
    letter-spacing: 0.12em;
    color: $ink-faint;
    text-transform: uppercase;
  }
  code {
    font-size: 0.78rem;
    color: $ink;
  }
  .ok {
    color: $green;
  }
  .err {
    color: $pink;
  }
}

.pre__notes {
  display: flex;
  flex-direction: column;
  gap: 5px;
  font-size: 0.8rem;
  color: $ink-dim;
  li {
    display: flex;
    gap: 6px;
  }
}
.mark {
  color: $amber;
}

.scope {
  display: flex;
  flex-direction: column;
  gap: $sp-3;
  li {
    display: flex;
    gap: $sp-3;
    align-items: flex-start;
    font-size: 0.84rem;
    color: $ink-dim;
    line-height: 1.7;
  }
  strong {
    color: $ink;
  }
  code {
    color: $ink;
  }
}
.scope__mark {
  font-family: $font-mono;
  color: $cyan;
  flex-shrink: 0;
  width: 14px;
}

.muted {
  color: $ink-faint;
  font-style: italic;
}
.err {
  color: $pink;
  font-family: $font-mono;
}
</style>
