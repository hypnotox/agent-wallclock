// Timing decisions for the OpenCode adapter, kept apart from OpenCode so they can be tested with plain numbers.
// docs/topics/adapters/opencode.md records the hooks and events behind each method and the evidence for each rule.
import { callEntry, isShown, jobEntry, note, turnEntry } from './format'
import type { Delivery, HostEvent } from './opencode'

/** The stored record of a finished turn; the report at the start of the next turn reads it. */
export type TurnRecord = { durationMs: number; endedAt: number }

/** What the adapter needs from OpenCode. */
export interface Host {
  now(): number
  sleep(ms: number): Promise<void>
  /** The session's parent, and whether it runs a turn now, from OpenCode's own session record. */
  session(sessionID: string): Promise<{ parentID?: string; running: boolean }>
  loadTurn(sessionID: string): Promise<TurnRecord | undefined>
  /** Stores the session's last turn, or removes it when `record` is undefined. */
  saveTurn(sessionID: string, record: TurnRecord | undefined): Promise<void>
  /** Stores a note as a message that the session's next delivery takes along, without starting a turn. */
  addNote(sessionID: string, text: string): Promise<void>
}

export type FinishedCall = {
  id: string
  /** The name the agent called the tool by. */
  tool: string
  /** A call made by a Code Mode program; the program's own `execute` call is the one the model sees. */
  codemode: boolean
  /** The background job the call started, when it started one and returned at once. */
  job?: string
}

export type Prompt = {
  sessionID: string
  delivery: Delivery
  /** Sent by an OpenCode automation rather than a person. */
  automation: boolean
}

// A permission reply is published before the waiting tool resumes, but its event may reach the adapter after a fast
// tool has already finished. A call that still has an open request waits this long for the reply.
const REPLY_GRACE_MS = 250
// The tool through which the model runs a Code Mode program.
const CODE_MODE_PROGRAM = 'execute'
const REPLY_POLL_MS = 10

// A call's approval waits: the time some request was open, and the requests open now. A Code Mode program's calls file
// their requests under its `execute` call, and calls it runs in parallel can wait at the same time, so waits that
// overlap count once.
type Approvals = { waitedMs: number; open: Set<string>; openSince: number }
type Execution = { startedAt: number; stepped: boolean }

export class Wallclock {
  readonly #host: Host
  readonly #calls = new Map<string, number>()
  readonly #approvals = new Map<string, Approvals>()
  // The call each open approval request belongs to.
  readonly #requests = new Map<string, string>()
  readonly #executions = new Map<string, Execution>()
  readonly #jobs = new Map<string, number>()
  // A cache of the stored turns: null when the store has none for the session.
  readonly #turns = new Map<string, TurnRecord | null>()
  // The end of the last turn each session reported, so each turn is reported once.
  readonly #reported = new Map<string, number>()

  constructor(host: Host) {
    this.#host = host
  }

  callStarted(callID: string): void {
    this.#calls.set(callID, this.#host.now())
  }

  /** The note for a finished call, or undefined when it gets none. */
  async callNote(call: FinishedCall): Promise<string | undefined> {
    const startedAt = this.#calls.get(call.id)
    this.#calls.delete(call.id)
    // A launch returns at once and is never annotated. Its job counts from the launching call, so a command moved to
    // the background after its timeout keeps its foreground time; a follow-up that joins a running job keeps its start.
    if (startedAt !== undefined && call.job !== undefined && !this.#jobs.has(call.job)) this.#jobs.set(call.job, startedAt)
    if (startedAt === undefined || call.job !== undefined || call.codemode) {
      this.#forgetApprovals(call.id)
      return undefined
    }
    const approvals = this.#approvals.get(call.id)
    if (approvals) await this.#awaitReplies(approvals)
    // A program's other calls can keep it busy while one of them waits on approval, so its waits cannot be told
    // apart from work and stay in.
    const program = call.tool === CODE_MODE_PROGRAM && approvals !== undefined
    const includesApproval = program || (approvals?.open.size ?? 0) > 0
    const ms = this.#host.now() - startedAt - (program ? 0 : (approvals?.waitedMs ?? 0))
    this.#forgetApprovals(call.id)
    return isShown(ms) ? note([callEntry(call.tool, ms, { includesApproval })]) : undefined
  }

  /** Adds the turn report to a prompt that starts a turn. */
  async onPrompt(prompt: Prompt): Promise<void> {
    // A queued prompt waits behind the running work; a steered note added before it would be delivered alone.
    if (prompt.delivery === 'queue') return
    const session = await this.#host.session(prompt.sessionID)
    if (session.running) return
    const now = this.#host.now()
    const last = await this.#takeTurn(prompt.sessionID)
    if (!last) return
    const automatic = session.parentID !== undefined || prompt.automation
    await this.#host.addNote(prompt.sessionID, note([turnEntry(last.durationMs, automatic ? undefined : now - last.endedAt)]))
  }

  async onEvent(event: HostEvent): Promise<void> {
    switch (event.type) {
      case 'permission.asked':
        return this.#asked(event.requestID, event.callID, event.at)
      case 'permission.replied':
        return this.#replied(event.requestID, event.at)
      case 'execution.started':
        this.#executions.set(event.sessionID, { startedAt: event.at, stepped: false })
        return
      case 'step.started': {
        const execution = this.#executions.get(event.sessionID)
        if (execution) execution.stepped = true
        return
      }
      case 'execution.ended':
        return this.#executionEnded(event.sessionID, event.at, event.shutdown)
      case 'job.ended':
        // OpenCode enqueues a job's completion message before its final update, so this only forgets a job that
        // ended without one.
        this.#jobs.delete(event.jobID)
        return
      case 'completion.enqueued':
        return this.#completed(event.sessionID, event.jobID, event.at)
      case 'session.deleted':
        this.#executions.delete(event.sessionID)
        this.#reported.delete(event.sessionID)
        return this.#setTurn(event.sessionID, undefined)
    }
  }

  #asked(requestID: string, callID: string | undefined, at: number): void {
    if (callID === undefined) return
    this.#requests.set(requestID, callID)
    const approvals = this.#approvals.get(callID) ?? { waitedMs: 0, open: new Set<string>(), openSince: at }
    if (approvals.open.size === 0) approvals.openSince = at
    approvals.open.add(requestID)
    this.#approvals.set(callID, approvals)
  }

  #replied(requestID: string, at: number): void {
    const callID = this.#requests.get(requestID)
    if (callID === undefined) return
    this.#requests.delete(requestID)
    const approvals = this.#approvals.get(callID)
    if (!approvals) return
    approvals.open.delete(requestID)
    if (approvals.open.size === 0) approvals.waitedMs += Math.max(0, at - approvals.openSince)
  }

  async #awaitReplies(approvals: Approvals): Promise<void> {
    for (let waited = 0; approvals.open.size > 0 && waited < REPLY_GRACE_MS; waited += REPLY_POLL_MS) {
      await this.#host.sleep(REPLY_POLL_MS)
    }
  }

  #forgetApprovals(callID: string): void {
    const approvals = this.#approvals.get(callID)
    if (!approvals) return
    for (const requestID of approvals.open) this.#requests.delete(requestID)
    this.#approvals.delete(callID)
  }

  async #executionEnded(sessionID: string, at: number, shutdown: boolean): Promise<void> {
    const execution = this.#executions.get(sessionID)
    this.#executions.delete(sessionID)
    // A shutdown is no turn end: OpenCode resumes the work after the restart.
    if (shutdown) return
    // Work that never called the model, such as a manual compaction, is no turn; the previous one stays the last.
    if (execution && !execution.stepped) return
    // A turn whose start the adapter missed has an unknown length; the stored turn is no longer the last one.
    await this.#setTurn(sessionID, execution ? { durationMs: at - execution.startedAt, endedAt: at } : undefined)
  }

  // A background job's completion is enqueued when the job ends and wakes an idle session, which starts a turn.
  // The note goes in right after it, so the turn's first model request takes both. The job counts from its launch
  // to the enqueueing, its actual end, not to its delivery, which waits for a running turn's next step.
  async #completed(sessionID: string, jobID: string, at: number): Promise<void> {
    const startedAt = this.#jobs.get(jobID)
    this.#jobs.delete(jobID)
    const entries: string[] = []
    if (!this.#executions.has(sessionID)) {
      const last = await this.#takeTurn(sessionID)
      if (last) entries.push(turnEntry(last.durationMs))
    }
    if (startedAt !== undefined && isShown(at - startedAt)) entries.push(jobEntry(jobID, at - startedAt))
    if (entries.length > 0) await this.#host.addNote(sessionID, note(entries))
  }

  // The session's last turn if it has not been reported yet, marking it reported.
  async #takeTurn(sessionID: string): Promise<TurnRecord | undefined> {
    let last = this.#turns.get(sessionID)
    if (last === undefined) {
      last = (await this.#host.loadTurn(sessionID)) ?? null
      this.#turns.set(sessionID, last)
    }
    if (last === null || this.#reported.get(sessionID) === last.endedAt) return undefined
    this.#reported.set(sessionID, last.endedAt)
    return last
  }

  async #setTurn(sessionID: string, record: TurnRecord | undefined): Promise<void> {
    this.#turns.set(sessionID, record ?? null)
    await this.#host.saveTurn(sessionID, record)
  }
}
