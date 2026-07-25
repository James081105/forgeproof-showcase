import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import {
  api,
  type ControllerState,
  type EventRecord,
  type LaunchRunRequest,
  type RunDetail,
  type RunSummary,
  type StreamSubscription,
} from '@/api/endpoints'

/**
 * Holds the runs list, the currently-selected run's full detail, and the
 * live/simulated event stream. In mock mode `startStream` replays the chain
 * event-by-event so the run-detail view animates the 它写/它画/它验/它修 loop.
 */
export const useRunsStore = defineStore('runs', () => {
  const runs = ref<RunSummary[]>([])
  const current = ref<RunDetail | null>(null)
  const currentId = ref<string | null>(null)
  const loading = ref(false)
  const error = ref<string | null>(null)

  // live stream state
  const streamed = ref<EventRecord[]>([])
  const isStreaming = ref(false)
  let subscription: StreamSubscription | null = null
  let controller: AbortController | null = null

  /** events shown: the live stream while active, otherwise the loaded chain */
  const events = computed<EventRecord[]>(() =>
    isStreaming.value ? streamed.value : (current.value?.events ?? []),
  )

  const currentState = computed<ControllerState | null>(
    () => current.value?.current_state ?? null,
  )

  async function loadRuns(): Promise<void> {
    loading.value = true
    error.value = null
    try {
      runs.value = await api.listRuns()
    } catch (e) {
      error.value = errMsg(e)
    } finally {
      loading.value = false
    }
  }

  async function loadRun(runId: string): Promise<void> {
    stopStream()
    loading.value = true
    error.value = null
    currentId.value = runId
    try {
      current.value = await api.getRun(runId)
    } catch (e) {
      error.value = errMsg(e)
      current.value = null
    } finally {
      loading.value = false
    }
  }

  async function launchRun(req: LaunchRunRequest): Promise<string | null> {
    error.value = null
    try {
      const { run_id } = await api.launchRun(req)
      return run_id
    } catch (e) {
      error.value = errMsg(e)
      return null
    }
  }

  /** Begin the live/simulated event stream; clears `streamed` and replays. */
  function startStream(runId: string): void {
    stopStream()
    streamed.value = []
    isStreaming.value = true
    controller = new AbortController()
    subscription = api.streamRunEvents(
      runId,
      (ev) => {
        streamed.value = [...streamed.value, ev]
      },
      controller.signal,
    )
  }

  function stopStream(): void {
    if (subscription) {
      subscription.unsubscribe()
      subscription = null
    }
    if (controller) {
      controller.abort()
      controller = null
    }
    isStreaming.value = false
  }

  function reset(): void {
    stopStream()
    current.value = null
    currentId.value = null
    streamed.value = []
    error.value = null
  }

  return {
    runs,
    current,
    currentId,
    loading,
    error,
    streamed,
    isStreaming,
    events,
    currentState,
    loadRuns,
    loadRun,
    launchRun,
    startStream,
    stopStream,
    reset,
  }
})

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : 'unknown error'
}
