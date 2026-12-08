// Claude Code adapter for the annotation contract (docs/topics/annotations.md).
// docs/topics/adapters/claude-code.md records the hook choices and their evidence.
import type { EngineInterface, Register } from 'claude-code'
import { type BatchSlot, callNote, isShown, jobNote, parseTaskNotification, turnReport } from './format'

const LAST_TURN = { plugin: 'agent-wallclock', key: 'lastTurn' } as const

// Prompt origins that a person sent; every other origin starts an automatic turn.
const PERSON = new Set(['composer', 'bridge', 'sdk'])

// Tools whose result already shows the agent its duration.
const SELF_TIMED = new Set(['Agent'])

type FinishedCall = { tool_name: string; tool_use_id: string; duration_ms?: number; agent_id?: string }

// The call's place among the calls of the model message that issued it. The API view
// keeps a message whole; the transcript view splits parallel calls into separate rows.
async function slotOf($: EngineInterface, id: string, agentId?: string): Promise<BatchSlot | undefined> {
  const messages = await $.session.messages(agentId ? { agentId, as: 'api', last: 20 } : { as: 'api', last: 20 })
  if ('deny' in messages) return undefined
  for (const message of [...messages].reverse()) {
    if (message.role !== 'assistant' || typeof message.content === 'string') continue
    const ids = message.content.flatMap(block => (block.type === 'tool_use' ? [block.id] : []))
    const index = ids.indexOf(id)
    if (index >= 0) return { position: index + 1, size: ids.length }
  }
  return undefined
}

async function noteFor($: EngineInterface, e: FinishedCall): Promise<string | undefined> {
  const ms = e.duration_ms
  if (ms === undefined || SELF_TIMED.has(e.tool_name) || !isShown(ms)) return undefined
  return callNote(e.tool_name, ms, await slotOf($, e.tool_use_id, e.agent_id))
}

export const register: Register = on => {
  // Background jobs do not outlive the process, so their start times live in memory.
  const launches = new Map<string, number>()

  on('classic.PostToolUse', async ($, e, next) => {
    const result = await next(e)
    const response = e.tool_response as { backgroundTaskId?: unknown } | undefined
    if (typeof response?.backgroundTaskId === 'string') {
      launches.set(e.tool_use_id, await $.clock.now())
      return result
    }
    const note = await noteFor($, e)
    return note ? { ...result, additionalContext: [...(result.additionalContext ?? []), note] } : result
  })

  on('classic.PostToolUseFailure', async ($, e, next) => {
    const result = await next(e)
    const note = await noteFor($, e)
    return note ? { ...result, additionalContext: [...(result.additionalContext ?? []), note] } : result
  })

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    if (!e.agentId) {
      const endedAt = await $.clock.now()
      await $.state.set(LAST_TURN, { durationMs: e.durationMs, endedAt }, { lasts: 'transcript' })
    }
    return result
  })

  on('prompt.submit', async ($, e, next) => {
    const now = await $.clock.now()
    const notes: string[] = []
    // A prompt delivered into a running turn starts no turn, so it gets no report.
    if (e.turnId === undefined) {
      const { value: last } = await $.state.get(LAST_TURN)
      if (last) notes.push(turnReport(last.durationMs, PERSON.has(e.origin.kind) ? now - last.endedAt : undefined))
    }
    if (e.origin.kind === 'task-notification') {
      for (const job of parseTaskNotification(e.text)) {
        const startedAt = launches.get(job.toolUseId)
        launches.delete(job.toolUseId)
        if (startedAt !== undefined && !job.showsDuration && isShown(now - startedAt)) notes.push(jobNote(job.taskId, now - startedAt))
      }
    }
    return notes.length ? next({ ...e, context: [...(e.context ?? []), ...notes] }) : next(e)
  })
}
