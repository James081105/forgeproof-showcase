import { defineStore } from 'pinia'
import { ref } from 'vue'
import { api, type StateMachineMeta } from '@/api/endpoints'

/**
 * Holds the static controller state-machine metadata: the 12 states, the legal
 * transition table, terminal states, per-state implementation reality, and the
 * wired path. Loaded once; cached for the session.
 */
export const useMachineStore = defineStore('machine', () => {
  const meta = ref<StateMachineMeta | null>(null)
  const loading = ref(false)
  const error = ref<string | null>(null)
  const loaded = ref(false)

  async function load(): Promise<void> {
    if (loaded.value || loading.value) return
    loading.value = true
    error.value = null
    try {
      meta.value = await api.getStateMachine()
      loaded.value = true
    } catch (e) {
      error.value = e instanceof Error ? e.message : 'failed to load state machine'
    } finally {
      loading.value = false
    }
  }

  /** which states can legally follow `from` */
  function nextStates(from: string): string[] {
    if (!meta.value) return []
    return (meta.value.transitions as Record<string, string[]>)[from] ?? []
  }

  return { meta, loading, error, loaded, load, nextStates }
})
