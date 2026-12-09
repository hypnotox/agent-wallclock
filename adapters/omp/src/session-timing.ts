// Timing decisions for one omp session, kept apart from omp so they can be tested with plain numbers.
// docs/topics/adapters/omp.md records the events behind each method and the evidence for each rule.
import { formatDuration, isShown, jobEntry, turnEntry } from './format'

/** The stored record of a finished turn; the turn report of the next turn reads it. */
export type TurnRecord = { durationMs: number; endedAt: number }

/** The custom session entry that stores a {@link TurnRecord}. */
export const TURN_ENTRY = 'agent-wallclock.turn'

/** A tool result's `details.async`: the background job a call started, and later that job's end. */
export type JobFrame = { state: 'running' | 'completed' | 'failed' | 'cancelled'; jobId: string; type: string }

export type FinishedCall = {
  /** The name the agent called the tool by. */
  tool: string
  /** A call another call made (a tool command inside bash, a tool called from an eval cell). */
  nested: boolean
  job?: JobFrame
}

/** How a model loop ended: omp's `agent_end` flags. */
export type LoopEnd = { willContinue?: boolean; awaitingAsyncWork?: boolean }

// Tools whose result already shows the agent its duration: bash appends `[took X.XXs]`,
// task results carry `duration="…"`. Their background jobs report the same way.
const SELF_TIMED = new Set(['bash', 'task'])

type Launch = { startedAt: number; type: string }

export class SessionTiming {
  readonly #calls = new Map<string, number>()
  readonly #launches = new Map<string, Launch>()
  #turn: { startedAt: number } | undefined
  #promptAt: number | undefined
  #completionReported = false

  get turnOpen(): boolean {
    return this.#turn !== undefined
  }

  callStarted(callId: string, now: number): void {
    if (!this.#calls.has(callId)) this.#calls.set(callId, now)
  }

  /** The call ran only once its approval was answered, so it is timed from then. */
  approvalResolved(callId: string, now: number): void {
    this.#calls.set(callId, now)
  }

  /** Returns the call's entry, or nothing when the call is not annotated. */
  callFinished(callId: string, now: number, call: FinishedCall): string | undefined {
    const startedAt = this.#calls.get(callId)
    this.#calls.delete(callId)
    if (call.job?.state === 'running') {
      // A launch returns at once and is never annotated; its job runs from the call's start.
      this.#launches.set(callId, { startedAt: startedAt ?? now, type: call.job.type })
      return undefined
    }
    if (call.nested || SELF_TIMED.has(call.tool) || startedAt === undefined) return undefined
    const ms = now - startedAt
    return isShown(ms) ? formatDuration(ms) : undefined
  }

  /**
   * Returns the job's entries when the job a call launched has ended: none for a job that is short
   * or shows its own duration. Returns nothing for a job this session did not see launch, or one that
   * was cancelled, since omp delivers no completion for it.
   */
  jobSettled(callId: string, now: number, frame: JobFrame): string[] | undefined {
    const launch = this.#launches.get(callId)
    this.#launches.delete(callId)
    if (!launch || frame.state === 'cancelled') return undefined
    const ms = now - launch.startedAt
    return SELF_TIMED.has(launch.type) || !isShown(ms) ? [] : [jobEntry(frame.jobId, ms)]
  }

  /** A prompt about to reach the model. Returns its turn report when it starts a turn after an earlier one. */
  prompt(now: number, last: TurnRecord | undefined, person: boolean): string | undefined {
    if (this.#turn) return undefined
    this.#promptAt = now
    if (!last) return undefined
    return turnEntry(last.durationMs, person ? now - last.endedAt : undefined)
  }

  loopStarted(now: number): void {
    if (this.#turn) return
    this.#turn = { startedAt: this.#promptAt ?? now }
    this.#promptAt = undefined
    this.#completionReported = false
  }

  /** Returns the finished turn to store, or nothing while the turn goes on. */
  loopEnded(now: number, end: LoopEnd): TurnRecord | undefined {
    this.#calls.clear()
    if (!this.#turn) return undefined
    // An automatic continuation is scheduled: the harness does not stop and wait, so the turn goes on.
    if (end.willContinue && !end.awaitingAsyncWork) return undefined
    const record = { durationMs: now - this.#turn.startedAt, endedAt: now }
    this.#turn = undefined
    return record
  }

  /**
   * The entries for a background completion that arrives while the session is idle and will start
   * the next turn: that turn's report first, once, then the job entries.
   */
  completionEntries(last: TurnRecord | undefined, jobs: readonly string[]): string[] {
    if (this.#turn || !last || this.#completionReported) return [...jobs]
    this.#completionReported = true
    return [turnEntry(last.durationMs), ...jobs]
  }
}

type StoredEntry = { type: string; customType?: string; data?: unknown }

/** The latest stored turn on the session's branch, unless a context reset (`/clear`) follows it. */
export function lastTurn(entries: readonly StoredEntry[]): TurnRecord | undefined {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]
    if (entry.type === 'reset_boundary') return undefined
    if (entry.type !== 'custom' || entry.customType !== TURN_ENTRY) continue
    const data = entry.data as Partial<TurnRecord> | undefined
    return typeof data?.durationMs === 'number' && typeof data.endedAt === 'number'
      ? { durationMs: data.durationMs, endedAt: data.endedAt }
      : undefined
  }
  return undefined
}
