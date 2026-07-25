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

function isSettled(detail: RunDetail): boolean {
  return ['ACCEPTED', 'ESCALATED', 'FAILED'].includes(detail.execution?.delivery_status ?? '')
}

/**
 * Holds the runs list, the currently-selected run's full detail, and the
 * live event stream. A non-terminal run subscribes automatically so the
 * detail view follows the persisted controller state without manual polling.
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
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let detailPollTimer: ReturnType<typeof setInterval> | null = null
  let streamSession = 0

  /** Events shown from SSE while connected, otherwise from the latest snapshot. */
  const events = computed<EventRecord[]>(() =>
    isStreaming.value ? streamed.value : (current.value?.events ?? []),
  )

  const currentState = computed<ControllerState | null>(() =>
    streamed.value.at(-1)?.state ?? current.value?.current_state ?? null,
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
      if (!isSettled(current.value)) startStream(runId)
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

  /** Subscribe to the persisted event chain and then tail new commits. */
  function startStream(runId: string): void {
    stopStream()
    const session = ++streamSession
    streamed.value = current.value?.summary.run_id === runId ? [...current.value.events] : []
    isStreaming.value = true
    controller = new AbortController()
    const signal = controller.signal
    subscription = api.streamRunEvents(
      runId,
      (ev) => {
        if (session !== streamSession) return
        if (streamed.value.some((item) => item.seq === ev.seq)) return
        streamed.value = [...streamed.value, ev].sort((a, b) => a.seq - b.seq)
        if (current.value) {
          if (!current.value.events.some((item) => item.seq === ev.seq)) {
            current.value.events = [...current.value.events, ev].sort((a, b) => a.seq - b.seq)
          }
          current.value.current_state = ev.state
          current.value.summary.state = ev.state
          current.value.summary.event_count = Math.max(
            current.value.summary.event_count,
            ev.seq + 1,
          )
        }
        void hydrateArtifact(runId, ev, session)
        if (ev.state === 'ACCEPT' || ev.state === 'ESCALATE') {
          void refreshRunSnapshot(runId, session)
        }
      },
      signal,
      () => {
        if (session !== streamSession || signal.aborted) return
        isStreaming.value = false
        subscription = null
        void recoverDisconnectedRun(runId, session)
      },
    )
    detailPollTimer = setInterval(() => { void refreshRunSnapshot(runId, session) }, 2_000)
  }

  async function hydrateArtifact(
    runId: string,
    event: EventRecord,
    session: number,
  ): Promise<void> {
    const artifactRef = event.artifact_ref
    if (!artifactRef || current.value?.artifacts[artifactRef]) return
    try {
      const artifact = await api.getArtifact(runId, artifactRef)
      if (session !== streamSession || currentId.value !== runId || !current.value) return
      current.value.artifacts = {
        ...current.value.artifacts,
        [artifactRef]: artifact,
      }
    } catch {
      // The next snapshot refresh will retry any artifact that was not yet durable.
    }
  }

  async function recoverDisconnectedRun(runId: string, session: number): Promise<void> {
    try {
      const detail = await api.getRun(runId)
      if (session !== streamSession || currentId.value !== runId) return
      current.value = detail
      streamed.value = [...detail.events]
      if (isSettled(detail)) {
        stopStream()
        await loadRuns()
        return
      }
      reconnectTimer = setTimeout(() => {
        if (session === streamSession && currentId.value === runId) startStream(runId)
      }, 750)
    } catch (e) {
      if (session === streamSession) error.value = errMsg(e)
    }
  }

  async function refreshRunSnapshot(runId: string, session: number): Promise<void> {
    try {
      const detail = await api.getRun(runId)
      if (session !== streamSession || currentId.value !== runId) return
      current.value = detail
      streamed.value = [...detail.events]
      if (isSettled(detail)) {
        stopStream()
        await loadRuns()
      }
    } catch (e) {
      error.value = errMsg(e)
    }
  }

  function stopStream(): void {
    streamSession += 1
    if (reconnectTimer) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
    if (detailPollTimer) {
      clearInterval(detailPollTimer)
      detailPollTimer = null
    }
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
