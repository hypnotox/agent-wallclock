// Puts a note at the start of a tool result, as its own line. OpenCode truncates long results after the
// execute.after hook and keeps their head, so a note at the end could be cut off.
import type { ToolContent, ToolError, ToolResult } from './opencode'

const before = (note: string, text: string) => `${note}\n${text}`

// What OpenCode shows the model for a result without content (packages/core/src/tool/runtime.ts `stringify`).
function shownOutput(output: unknown): string {
  if (typeof output === 'string') return output
  try {
    return JSON.stringify(output) ?? String(output)
  } catch {
    return String(output)
  }
}

function prependToContent(content: readonly ToolContent[], note: string): ToolContent[] {
  const first = content.findIndex(part => part.type === 'text')
  if (first < 0) return [{ type: 'text', text: note }, ...content]
  return content.map((part, index) => (index === first && part.type === 'text' ? { ...part, text: before(note, part.text) } : part))
}

export function prependToResult(result: ToolResult, note: string): ToolResult {
  const content = result.content
  if (typeof content === 'string') return { ...result, content: before(note, content) }
  if (content !== undefined && content.length > 0) return { ...result, content: prependToContent(content, note) }
  return { ...result, content: before(note, shownOutput(result.output)) }
}

/** A failed call's error with the note before its message; OpenCode accepts a plain object with `message`. */
export function prependToError(error: ToolError, note: string): ToolError {
  return { ...error, message: before(note, error.message) }
}

// A shell call that starts or moves its command to the background returns `metadata.status: "running"` and the
// shell ID, which is also its job's ID; the subagent tool, whose subagents always run in the background, returns
// `output.status: "running"` and the child session's ID, its job's ID.
export function launchedJob(result: ToolResult): string | undefined {
  const output: Readonly<Record<string, unknown>> =
    typeof result.output === 'object' && result.output !== null ? (result.output as Record<string, unknown>) : {}
  const metadata = result.metadata ?? {}
  if (metadata.status === 'running' && typeof metadata.shellID === 'string') return metadata.shellID
  if (output.status === 'running' && typeof output.sessionID === 'string') return output.sessionID
  return undefined
}
