// Claude Code adapter for the annotation contract (docs/topics/annotations.md).
// docs/topics/adapters/claude-code.md records the hook choices and their evidence.
import type { EngineInterface, Register } from 'claude-code'
import { type BatchSlot, callEntry, isShown, jobEntry, note, parseTaskNotification, turnEntry } from './format'

const LAST_TURN = { plugin: 'agent-wallclock', key: 'lastTurn' } as const

// Prompt origins that a person sent; every other origin starts an automatic turn.
const PERSON = new Set(['composer', 'bridge', 'sdk', 'slack-ping', 'channel'])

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
  return note([callEntry(e.tool_name, ms, await slotOf($, e.tool_use_id, e.agent_id))])
}

export const register: Register = on => {
  // Background jobs do not outlive the process, so their times live in memory,
  // keyed by the id of the call that launched them.
  const launches = new Map<string, number>()
  const finishes = new Map<string, number>()
  // Set when a main-loop turn ends, cleared once the session leaves `busy`. A prompt that
  // starts a turn while it is set was held during the turn that just ended (a queued
  // prompt): its sender wrote it before that turn ended, so it gets no reply delay.
  let busySinceTurnEnd = false

  on('session.state', async ($, e, next) => {
    if (e.status !== 'busy') busySinceTurnEnd = false
    return next(e)
  })

  // A task's notification is queued when the task ends and delivered later: when the
  // session goes idle, or when a running tool returns. The first queue record is the end.
  on('session.append', { door: 'queue' }, async ($, e, next) => {
    const blocks = typeof e.message.content === 'string' ? [{ type: 'text', text: e.message.content }] : e.message.content
    const text = blocks.flatMap(block => (block.type === 'text' ? [block.text] : [])).join('')
    for (const job of parseTaskNotification(text)) {
      if (launches.has(job.toolUseId) && !finishes.has(job.toolUseId)) finishes.set(job.toolUseId, await $.clock.now())
    }
    return next(e)
  })

  on('classic.PostToolUse', async ($, e, next) => {
    const result = await next(e)
    const response = e.tool_response as { backgroundTaskId?: unknown } | undefined
    if (typeof response?.backgroundTaskId === 'string') {
      // A command moved to the background after it started ran in the foreground first.
      launches.set(e.tool_use_id, (await $.clock.now()) - (e.duration_ms ?? 0))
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
    // Set before the engine handles the end, so that a change to idle reported meanwhile clears it.
    if (!e.agentId) busySinceTurnEnd = true
    const result = await next(e)
    if (!e.agentId) {
      const endedAt = await $.clock.now()
      await $.state.set(LAST_TURN, { durationMs: e.durationMs, endedAt }, { lasts: 'transcript' })
    }
    return result
  })

  on('prompt.submit', async ($, e, next) => {
    const now = await $.clock.now()
    const entries: string[] = []
    // A prompt delivered into a running turn starts no turn, so it gets no report.
    if (e.turnId === undefined) {
      const { value: last } = await $.state.get(LAST_TURN)
      const replied = PERSON.has(e.origin.kind) && !busySinceTurnEnd
      if (last) entries.push(turnEntry(last.durationMs, replied ? now - last.endedAt : undefined))
    }
    if (e.origin.kind === 'task-notification') {
      for (const job of parseTaskNotification(e.text)) {
        const startedAt = launches.get(job.toolUseId)
        const endedAt = finishes.get(job.toolUseId) ?? now
        launches.delete(job.toolUseId)
        finishes.delete(job.toolUseId)
        if (startedAt === undefined || job.showsDuration || !isShown(endedAt - startedAt)) continue
        entries.push(jobEntry(job.taskId, endedAt - startedAt))
      }
    }
    return entries.length ? next({ ...e, context: [...(e.context ?? []), note(entries)] }) : next(e)
  })
}
