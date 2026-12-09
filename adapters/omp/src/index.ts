// omp adapter for the annotation contract (docs/topics/annotations.md).
// docs/topics/adapters/omp.md records the event choices and their evidence.
import { appendNote, note } from './format'
import type { CustomMessage, OmpContext, OmpExtensionAPI } from './omp'
import { type JobFrame, lastTurn, SessionTiming, TURN_ENTRY } from './session-timing'

const MESSAGE_TYPE = 'agent-wallclock'
const JOB_STATES = new Set(['running', 'completed', 'failed', 'cancelled'])
const NO_UI_DENIAL = 'no interactive UI available'

const message = (entries: readonly string[]): CustomMessage => ({ customType: MESSAGE_TYPE, content: note(entries), display: false })

/** Reads the `details.async` frame omp puts on a background job's call and on that job's last update. */
function jobFrame(details: unknown): JobFrame | undefined {
  const job = (details as { async?: Partial<JobFrame> } | undefined)?.async
  if (typeof job?.jobId !== 'string' || typeof job.type !== 'string' || !JOB_STATES.has(job.state ?? '')) return undefined
  return job as JobFrame
}

export function register(pi: OmpExtensionAPI, now: () => number): void {
  // omp shares this module across sessions and rebinds it for subagents; an advisor's calls reach
  // its session's handlers under its own agent id. Keep every timing per session and agent.
  const sessions = new Map<string, SessionTiming>()
  const keyOf = (ctx: OmpContext) => `${ctx.sessionManager.getSessionId()}#${ctx.agent.id}`
  const timing = (ctx: OmpContext) => {
    const key = keyOf(ctx)
    return sessions.get(key) ?? sessions.set(key, new SessionTiming()).get(key)!
  }
  const storedTurn = (ctx: OmpContext) => lastTurn(ctx.sessionManager.getBranch())

  // omp emits `tool_call` for a nested call before asking its approval, naming the call that made it.
  pi.on('tool_call', (e, ctx) => {
    if (e.parentToolCallId !== undefined) timing(ctx).nestedCallStarted(e.toolCallId, e.parentToolCallId)
  })
  pi.on('tool_execution_start', (e, ctx) => timing(ctx).callStarted(e.toolCallId, now()))
  pi.on('tool_approval_resolved', (e, ctx) => {
    // Without a UI omp denies at once and asks no one, so nothing waited.
    if (e.reason === NO_UI_DENIAL) return
    timing(ctx).approvalResolved(e.toolCallId, now())
  })

  pi.on('tool_result', (e, ctx) => {
    const entries = timing(ctx).callFinished(e.toolCallId, now(), {
      tool: e.toolName,
      nested: e.parentToolCallId !== undefined,
      job: jobFrame(e.details),
    })
    return entries.length === 0 ? undefined : { content: appendNote(e.content, note(entries)) }
  })

  // A job's last frame reaches its launching call as an update once the job has ended.
  pi.on('tool_execution_update', (e, ctx) => {
    const frame = jobFrame((e.partialResult as { details?: unknown } | undefined)?.details)
    if (!frame || frame.state === 'running') return
    const t = timing(ctx)
    // While a turn runs, omp hands the completion to that turn at a step boundary; a note sent now
    // could not land beside it without extending the turn. The job's entry is held for the next
    // result or prompt note instead.
    if (!t.jobSettled(e.toolCallId, now(), frame) || !ctx.isIdle()) return
    // Idle, omp holds the completion for a 1 s delivery window before it starts a turn. Appended now,
    // the note is stored directly ahead of it; `nextTurn` appends without starting a turn.
    const entries = t.completionEntries(storedTurn(ctx))
    if (entries.length > 0) pi.sendMessage(message(entries), { deliverAs: 'nextTurn' })
  })

  pi.on('before_agent_start', (e, ctx) => {
    if (e.reason !== 'prompt') return undefined
    // A prompt that starts a turn in the main session comes from a person: typed, sent over RPC or
    // the SDK, or given on the command line. Subagent prompts come from the parent agent.
    const entries = timing(ctx).prompt(now(), storedTurn(ctx), ctx.agent.kind === 'main')
    return entries.length === 0 ? undefined : { message: message(entries) }
  })

  pi.on('agent_start', (_e, ctx) => timing(ctx).loopStarted(now()))

  pi.on('agent_end', (e, ctx) => {
    const turn = timing(ctx).loopEnded(now(), e)
    if (turn) pi.appendEntry(TURN_ENTRY, turn)
  })

  pi.on('session_shutdown', (_e, ctx) => void sessions.delete(keyOf(ctx)))
}

export default function agentWallclock(pi: OmpExtensionAPI): void {
  register(pi, Date.now)
}
