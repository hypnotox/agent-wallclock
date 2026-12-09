// Timing decisions for one omp session, kept apart from omp so they can be tested with plain numbers.
// docs/topics/adapters/omp.md records the events behind each method and the evidence for each rule.
import { callEntry, isShown, jobEntry, turnEntry } from './format'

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

type Call = { startedAt: number; includesApproval: boolean }
type Launch = { startedAt: number; type: string }

export class SessionTiming {
  readonly #calls = new Map<string, Call>()
  /** Nested calls, each to the call that made it. */
  readonly #parents = new Map<string, string>()
  readonly #launches = new Map<string, Launch>()
  /**
   * Entries of jobs that ended and are not yet in a note. Each goes into the next note this session
   * stores, whether in a result, a prompt's note, or a completion's note, and only there.
   */
  #heldJobs: string[] = []
  #turn: { startedAt: number } | undefined
  #promptAt: number | undefined
  #completionReported = false

  get turnOpen(): boolean {
    return this.#turn !== undefined
  }

  callStarted(callId: string, now: number): void {
    if (!this.#calls.has(callId)) this.#calls.set(callId, { startedAt: now, includesApproval: false })
  }

  /** A call another call made; omp names it before asking any approval for it. */
  nestedCallStarted(callId: string, parentId: string): void {
    this.#parents.set(callId, parentId)
  }

  /**
   * A call ran only once its approval was answered, so it is timed from then. A nested call's
   * approval holds up the call that made it, which cannot leave the wait out, so that call is marked.
   */
  approvalResolved(callId: string, now: number): void {
    const parentId = this.#parents.get(callId)
    if (parentId === undefined) {
      this.#calls.set(callId, { startedAt: now, includesApproval: false })
      return
    }
    const parent = this.#calls.get(parentId)
    if (parent) parent.includesApproval = true
  }

  /**
   * Returns the entries for a note inside the call's result: the call's own entry when it is
   * annotated, then the held job entries. A launch and a nested call carry none.
   */
  callFinished(callId: string, now: number, call: FinishedCall): string[] {
    const started = this.#calls.get(callId)
    this.#calls.delete(callId)
    this.#parents.delete(callId)
    if (call.job?.state === 'running') {
      // A launch returns at once and is never annotated; its job runs from the call's start.
      this.#launches.set(callId, { startedAt: started?.startedAt ?? now, type: call.job.type })
      return []
    }
    // A nested call's result goes to the call that made it, not to the model.
    if (call.nested) return []
    const own = SELF_TIMED.has(call.tool) || started === undefined ? undefined : this.#callEntry(now, started)
    return own === undefined ? this.#takeHeldJobs() : [own, ...this.#takeHeldJobs()]
  }

  #callEntry(now: number, call: Call): string | undefined {
    const ms = now - call.startedAt
    return isShown(ms) ? callEntry(ms, call.includesApproval) : undefined
  }

  /**
   * Records that the job a call launched has ended and holds its entry, unless the job is short or
   * shows its own duration. Returns whether omp delivers a completion for it: not for a job this
   * session did not see launch, nor for one that was cancelled.
   */
  jobSettled(callId: string, now: number, frame: JobFrame): boolean {
    const launch = this.#launches.get(callId)
    this.#launches.delete(callId)
    if (!launch || frame.state === 'cancelled') return false
    const ms = now - launch.startedAt
    if (!SELF_TIMED.has(launch.type) && isShown(ms)) this.#heldJobs.push(jobEntry(frame.jobId, ms))
    return true
  }

  /**
   * A prompt about to reach the model. When it starts a turn, returns its note's entries: the report
   * of the turn before, if any, then the held job entries.
   */
  prompt(now: number, last: TurnRecord | undefined, person: boolean): string[] {
    if (this.#turn) return []
    this.#promptAt = now
    const report = last && turnEntry(last.durationMs, person ? now - last.endedAt : undefined)
    return report === undefined ? this.#takeHeldJobs() : [report, ...this.#takeHeldJobs()]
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
    this.#parents.clear()
    if (!this.#turn) return undefined
    // An automatic continuation is scheduled: the harness does not stop and wait, so the turn goes on.
    if (end.willContinue && !end.awaitingAsyncWork) return undefined
    const record = { durationMs: now - this.#turn.startedAt, endedAt: now }
    this.#turn = undefined
    return record
  }

  /**
   * The entries for a background completion that arrives while the session is idle and will start
   * the next turn: that turn's report first, once, then the held job entries.
   */
  completionEntries(last: TurnRecord | undefined): string[] {
    if (this.#turn || !last || this.#completionReported) return this.#takeHeldJobs()
    this.#completionReported = true
    return [turnEntry(last.durationMs), ...this.#takeHeldJobs()]
  }

  #takeHeldJobs(): string[] {
    const jobs = this.#heldJobs
    this.#heldJobs = []
    return jobs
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
