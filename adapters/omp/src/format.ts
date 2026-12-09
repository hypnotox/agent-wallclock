// Annotation text and placement per docs/topics/annotations.md. Pure functions, no omp access.
// The duration and note text match the Claude Code adapter's formatter; adapters share the contract, not code.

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

/** A call's entry: its duration, marked when it includes an approval wait that could not be removed. */
export const callEntry = (ms: number, includesApproval: boolean) =>
  includesApproval ? `${formatDuration(ms)} incl. approval` : formatDuration(ms)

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

export type TextPart = { type: 'text'; text: string }
export type ContentPart = TextPart | { type: 'image'; data: string; mimeType: string }

/**
 * Puts a note on its own line at the end of a tool result: in its last text part, or in a new
 * text part when it has none. omp keeps a long result's head and tail, so the end survives.
 */
export function appendNote(content: readonly ContentPart[], text: string): ContentPart[] {
  const last = content.findLastIndex(part => part.type === 'text')
  if (last < 0) return [...content, { type: 'text', text }]
  const part = content[last] as TextPart
  const separator = part.text === '' || part.text.endsWith('\n') ? '' : '\n'
  return content.map((p, i) => (i === last ? { ...part, text: `${part.text}${separator}${text}` } : p))
}
