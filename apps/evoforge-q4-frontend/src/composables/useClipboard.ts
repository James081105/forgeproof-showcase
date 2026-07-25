import { ref } from 'vue'

/**
 * Tiny clipboard composable. Returns a reactive `copied` flag that resets
 * after a short delay so the UI can flash a ✓ on copy.
 */
export function useClipboard(resetMs = 1400) {
  const copied = ref(false)
  let timer: ReturnType<typeof setTimeout> | null = null

  async function copy(text: string | null | undefined): Promise<void> {
    if (!text) return
    try {
      if (navigator?.clipboard) {
        await navigator.clipboard.writeText(text)
      } else {
        // fallback for non-secure contexts
        const ta = document.createElement('textarea')
        ta.value = text
        ta.style.position = 'fixed'
        ta.style.opacity = '0'
        document.body.appendChild(ta)
        ta.select()
        document.execCommand('copy')
        document.body.removeChild(ta)
      }
      copied.value = true
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        copied.value = false
      }, resetMs)
    } catch {
      /* clipboard unavailable - silently no-op */
    }
  }

  return { copied, copy }
}
