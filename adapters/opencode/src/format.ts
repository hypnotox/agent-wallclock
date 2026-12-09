// Annotation text per docs/topics/annotations.md. Pure functions, no OpenCode access.
// Copied from the Claude Code adapter, because each adapter is packaged on its own; keep the two in step.

export const THRESHOLD_MS = 2000

/** Formats a duration, truncating, never rounding up. */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms))
  if (total < 10_000) return `${Math.floor(total / 1000)}.${Math.floor(total / 100) % 10}s`
  const s = Math.floor(total / 1000)
  if (s < 60) return `${s}s`
  const two = (n: number) => String(n).padStart(2, '0')
  if (s < 3600) return `${Math.floor(s / 60)}m${two(s % 60)}s`
  if (s < 86_400) return `${Math.floor(s / 3600)}h${two(Math.floor(s / 60) % 60)}m`
  return `${Math.floor(s / 86_400)}d${two(Math.floor(s / 3600) % 24)}h`
}

export const isShown = (ms: number) => ms >= THRESHOLD_MS

/** Where a call sat in the batch the model issued it in. */
export type BatchSlot = { position: number; size: number }

export type CallEntryOptions = {
  /** Set only for a separate note; a note inside the call's result needs no label. */
  slot?: BatchSlot
  /** The duration includes an approval wait that could not be removed. */
  includesApproval?: boolean
}

export function callEntry(tool: string, ms: number, options: CallEntryOptions = {}): string {
  const d = options.includesApproval ? `${formatDuration(ms)} incl. approval` : formatDuration(ms)
  const slot = options.slot
  return slot && slot.size > 1 ? `${slot.position}: ${tool} ${d}` : d
}

export const jobEntry = (jobId: string, ms: number) => `background job ${jobId}: ${formatDuration(ms)}`

export function turnEntry(turnMs: number, replyMs?: number): string {
  const turn = `previous turn: ${formatDuration(turnMs)}`
  return replyMs === undefined ? turn : `${turn}; user replied after ${formatDuration(replyMs)}`
}

const OPEN = '<inserted-context source="agent-wallclock">'
const CLOSE = '</inserted-context>'

/** Wraps entries in the tag that marks them as agent-wallclock's: one line for one entry. */
export const note = (entries: readonly string[]) =>
  entries.length === 1 ? `${OPEN}${entries[0]}${CLOSE}` : [OPEN, ...entries, CLOSE].join('\n')
