<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useRunsStore } from '@/stores/runs'
import type { LaunchRunRequest } from '@/api/endpoints'

/**
 * Launch a new forge run: source title + task brief (+ optional duration).
 * Posts to the API layer (mock ok). On success navigates to the run detail.
 */
const emit = defineEmits<{ launched: [runId: string] }>()

const router = useRouter()
const runs = useRunsStore()

const title = ref('')
const brief = ref('')
const durationSec = ref<number | null>(null)
const submitting = ref(false)
const error = ref<string | null>(null)

const canSubmit = computed(
  () => title.value.trim().length >= 2 && brief.value.trim().length >= 8 && !submitting.value,
)

async function submit() {
  if (!canSubmit.value) return
  submitting.value = true
  error.value = null
  const req: LaunchRunRequest = {
    title: title.value.trim(),
    brief: brief.value.trim(),
    duration_ms: durationSec.value ? durationSec.value * 1000 : undefined,
  }
  const id = await runs.launchRun(req)
  submitting.value = false
  if (id) {
    emit('launched', id)
    router.push({ name: 'run-detail', params: { id } })
  } else {
    error.value = runs.error ?? 'launch failed'
  }
}
</script>

<template>
  <form class="lrf" @submit.prevent="submit">
    <label class="lrf__field">
      <span class="lrf__label">source title</span>
      <input
        v-model="title"
        type="text"
        class="lrf__input"
        placeholder="递归与分治 · 讲解视频复刻"
        maxlength="120"
      />
    </label>

    <label class="lrf__field">
      <span class="lrf__label">task brief</span>
      <textarea
        v-model="brief"
        class="lrf__input lrf__input--area"
        rows="4"
        placeholder="复刻一段约3分钟的讲解视频：单文件 HTML，自带播放控制与字幕轨，无外部资源依赖……"
        maxlength="800"
      />
    </label>

    <label class="lrf__field lrf__field--sm">
      <span class="lrf__label">duration (sec) · optional</span>
      <input
        v-model.number="durationSec"
        type="number"
        min="0"
        class="lrf__input"
        placeholder="184"
      />
    </label>

    <div class="lrf__actions">
      <button type="submit" class="btn btn--primary" :disabled="!canSubmit">
        <span v-if="!submitting">▶ forge run</span>
        <span v-else class="lrf__busy">sealing…</span>
      </button>
      <span v-if="error" class="lrf__error">{{ error }}</span>
      <span v-else class="lrf__hint">
        model proposes · deterministic code advances state
      </span>
    </div>
  </form>
</template>

<style scoped lang="scss">
@use '@/styles/tokens' as *;

.lrf {
  display: flex;
  flex-direction: column;
  gap: $sp-3;
}

.lrf__field {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.lrf__label {
  font-family: $font-pixel;
  font-size: 7px;
  letter-spacing: 0.14em;
  color: $ink-faint;
  text-transform: uppercase;
}

.lrf__input {
  font-family: $font-mono;
  font-size: 0.86rem;
  color: $ink;
  background: $bg-sunken;
  border: 1px solid $border-strong;
  border-radius: $r-xs;
  padding: $sp-2 $sp-3;
  transition: border-color $dur $ease, background $dur $ease;
  &::placeholder {
    color: $ink-faint;
  }
  &:focus {
    outline: none;
    border-color: $cyan;
    background: $bg-elev-2;
  }
}

.lrf__input--area {
  resize: vertical;
  min-height: 80px;
}

.lrf__actions {
  display: flex;
  align-items: center;
  gap: $sp-3;
  flex-wrap: wrap;
  margin-top: $sp-2;
}

.lrf__busy {
  color: $cyan;
}

.lrf__error {
  font-family: $font-mono;
  font-size: 0.78rem;
  color: $pink;
}

.lrf__hint {
  font-size: 0.74rem;
  color: $ink-faint;
  font-style: italic;
}
</style>
