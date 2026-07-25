/**
 * hash formatting helpers - shared across components.
 */

/** Truncate a 64-char hex digest to a readable `head…tail` form. */
export function shortHash(hash: string | null | undefined, head = 8, tail = 6): string {
  if (!hash) return '—'
  if (hash.length <= head + tail + 1) return hash
  return `${hash.slice(0, head)}…${hash.slice(-tail)}`
}

/** pretty iso time -> `2026-07-25 09:14:02` */
export function shortTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(
    d.getHours(),
  )}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

/** relative-ish label for a state machine status */
export function stateRealityLabel(reality: string): string {
  switch (reality) {
    case 'real':
      return 'real'
    case 'partial':
      return 'partial'
    case 'not-implemented':
      return 'not yet'
    case 'blocked':
      return 'blocked'
    default:
      return reality
  }
}
