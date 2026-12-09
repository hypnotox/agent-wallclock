import { expect, test } from 'bun:test'
import { note } from './format'
import { type Host, type TurnRecord, Wallclock } from './wallclock'

// OpenCode beneath the adapter: a clock, its session records, the adapter's stored turns, and the notes it added.
class FakeOpenCode implements Host {
  time = 1_000_000
  readonly sessions = new Map<string, { parentID?: string; running: boolean }>()
  readonly stored = new Map<string, TurnRecord>()
  readonly notes: [string, string][] = []
  /** Runs while the adapter waits, so a test can deliver an event during the wait. */
  onSleep: () => void = () => {}

  now = () => this.time
  sleep = async (ms: number) => {
    this.time += ms
    this.onSleep()
  }
  session = async (id: string) => this.sessions.get(id) ?? { running: false }
  loadTurn = async (id: string) => this.stored.get(id)
  saveTurn = async (id: string, record: TurnRecord | undefined) => {
    if (record) this.stored.set(id, record)
    else this.stored.delete(id)
  }
  addNote = async (id: string, text: string) => {
    this.notes.push([id, text])
  }
}

const setup = (host = new FakeOpenCode()) => ({ host, clock: new Wallclock(host) })

// A turn of the given length in session `s`, ending now, with a model step in it.
async function turn(host: FakeOpenCode, clock: Wallclock, ms: number, s = 's') {
  await clock.onEvent({ type: 'execution.started', at: host.time, sessionID: s })
  await clock.onEvent({ type: 'step.started', sessionID: s })
  host.time += ms
  await clock.onEvent({ type: 'execution.ended', at: host.time, sessionID: s, shutdown: false })
}

const call = { id: 'c1', tool: 'shell', codemode: false }

test('a call of 2 s or more gets its duration, a faster one nothing', async () => {
  const { host, clock } = setup()
  clock.callStarted('c1')
  host.time += 3200
  expect(await clock.callNote(call)).toBe(note(['3.2s']))
  clock.callStarted('c2')
  host.time += 1999
  expect(await clock.callNote({ ...call, id: 'c2' })).toBeUndefined()
})

test('a Code Mode inner call and a background launch get no note', async () => {
  const { host, clock } = setup()
  clock.callStarted('c1')
  clock.callStarted('c2')
  host.time += 60_000
  expect(await clock.callNote({ ...call, codemode: true })).toBeUndefined()
  expect(await clock.callNote({ ...call, id: 'c2', job: 'sh_1' })).toBeUndefined()
})

test('an approval wait is left out of the call', async () => {
  const { host, clock } = setup()
  clock.callStarted('c1')
  await clock.onEvent({ type: 'permission.asked', at: host.time + 5, requestID: 'p1', callID: 'c1' })
  host.time += 10_005
  await clock.onEvent({ type: 'permission.replied', at: host.time, requestID: 'p1' })
  host.time += 3_000
  expect(await clock.callNote(call)).toBe(note(['3.0s']))
})

// OpenCode files the approval requests of a Code Mode program's calls under the program's `execute` call, and
// calls the program runs in parallel can wait at the same time.
test('approval waits that overlap are left out once', async () => {
  const { host, clock } = setup()
  clock.callStarted('c1')
  await clock.onEvent({ type: 'permission.asked', at: host.time, requestID: 'p1', callID: 'c1' })
  host.time += 2_000
  await clock.onEvent({ type: 'permission.asked', at: host.time, requestID: 'p2', callID: 'c1' })
  host.time += 8_000
  await clock.onEvent({ type: 'permission.replied', at: host.time, requestID: 'p1' })
  host.time += 2_000
  await clock.onEvent({ type: 'permission.replied', at: host.time, requestID: 'p2' })
  host.time += 3_000
  expect(await clock.callNote(call)).toBe(note(['3.0s']))
})

test('two separate approval waits of one call are both left out', async () => {
  const { host, clock } = setup()
  clock.callStarted('c1')
  await clock.onEvent({ type: 'permission.asked', at: host.time, requestID: 'p1', callID: 'c1' })
  host.time += 5_000
  await clock.onEvent({ type: 'permission.replied', at: host.time, requestID: 'p1' })
  host.time += 1_000
  await clock.onEvent({ type: 'permission.asked', at: host.time, requestID: 'p2', callID: 'c1' })
  host.time += 5_000
  await clock.onEvent({ type: 'permission.replied', at: host.time, requestID: 'p2' })
  host.time += 2_000
  expect(await clock.callNote(call)).toBe(note(['3.0s']))
})

// While one of a program's calls waits on approval, others can keep it busy, so its wait cannot be told apart from
// work: a 20 s inner call ran beside a 10 s wait of another.
test('a Code Mode program that waited on an approval keeps its full time, marked as including it', async () => {
  const { host, clock } = setup()
  clock.callStarted('c1')
  await clock.onEvent({ type: 'permission.asked', at: host.time, requestID: 'p1', callID: 'c1' })
  host.time += 10_000
  await clock.onEvent({ type: 'permission.replied', at: host.time, requestID: 'p1' })
  host.time += 10_000
  expect(await clock.callNote({ ...call, tool: 'execute' })).toBe(note(['20s incl. approval']))
})

test('a reply that arrives just after the call is still left out', async () => {
  const { host, clock } = setup()
  clock.callStarted('c1')
  await clock.onEvent({ type: 'permission.asked', at: host.time, requestID: 'p1', callID: 'c1' })
  host.time += 10_000
  const repliedAt = host.time
  host.time += 50
  host.onSleep = () => void clock.onEvent({ type: 'permission.replied', at: repliedAt, requestID: 'p1' })
  expect(await clock.callNote(call)).toBeUndefined()
})

test('an approval wait without a reply is marked as included', async () => {
  const { host, clock } = setup()
  clock.callStarted('c1')
  await clock.onEvent({ type: 'permission.asked', at: host.time, requestID: 'p1', callID: 'c1' })
  host.time += 12_000
  expect(await clock.callNote(call)).toMatch(/^<inserted-context source="agent-wallclock">12s incl\. approval</)
})

test('the first prompt gets no report; a typed prompt gets the previous turn and the reply delay, once', async () => {
  const { host, clock } = setup()
  await clock.onPrompt({ sessionID: 's', delivery: 'steer', automation: false })
  expect(host.notes).toEqual([])
  await turn(host, clock, 60_000)
  host.time += 3 * 3_600_000
  await clock.onPrompt({ sessionID: 's', delivery: 'steer', automation: false })
  await clock.onPrompt({ sessionID: 's', delivery: 'steer', automation: false })
  expect(host.notes).toEqual([['s', note(['previous turn: 1m00s; user replied after 3h00m'])]])
})

test('a prompt during a running turn, or queued, gets no report', async () => {
  const { host, clock } = setup()
  await turn(host, clock, 5_000)
  host.sessions.set('s', { running: true })
  await clock.onPrompt({ sessionID: 's', delivery: 'steer', automation: false })
  host.sessions.set('s', { running: false })
  await clock.onPrompt({ sessionID: 's', delivery: 'queue', automation: false })
  expect(host.notes).toEqual([])
})

test('a prompt to a subagent and an automation prompt get no reply delay', async () => {
  const { host, clock } = setup()
  host.sessions.set('child', { parentID: 's', running: false })
  await turn(host, clock, 5_000, 'child')
  await turn(host, clock, 7_000, 's')
  host.time += 60_000
  await clock.onPrompt({ sessionID: 'child', delivery: 'steer', automation: false })
  await clock.onPrompt({ sessionID: 's', delivery: 'steer', automation: true })
  expect(host.notes).toEqual([['child', note(['previous turn: 5.0s'])], ['s', note(['previous turn: 7.0s'])]])
})

test('an execution without a model step, such as a manual compaction, is not a turn', async () => {
  const { host, clock } = setup()
  await turn(host, clock, 5_000)
  await clock.onEvent({ type: 'execution.started', at: host.time, sessionID: 's' })
  host.time += 30_000
  await clock.onEvent({ type: 'execution.ended', at: host.time, sessionID: 's', shutdown: false })
  host.time += 10_000
  await clock.onPrompt({ sessionID: 's', delivery: 'steer', automation: false })
  expect(host.notes).toEqual([['s', note(['previous turn: 5.0s; user replied after 40s'])]])
})

test('a shutdown is no turn end; the previous turn stays the last', async () => {
  const { host, clock } = setup()
  await turn(host, clock, 5_000)
  await clock.onEvent({ type: 'execution.started', at: host.time, sessionID: 's' })
  await clock.onEvent({ type: 'step.started', sessionID: 's' })
  host.time += 30_000
  await clock.onEvent({ type: 'execution.ended', at: host.time, sessionID: 's', shutdown: true })
  host.time += 10_000
  await clock.onPrompt({ sessionID: 's', delivery: 'steer', automation: false })
  expect(host.notes).toEqual([['s', note(['previous turn: 5.0s; user replied after 40s'])]])
})

test('the turn report comes from stored state after a restart, and is omitted when that state is gone', async () => {
  const host = new FakeOpenCode()
  await turn(host, new Wallclock(host), 5_000)
  host.time += 20_000
  await new Wallclock(host).onPrompt({ sessionID: 's', delivery: 'steer', automation: false })
  host.stored.clear()
  await turn(host, new Wallclock(host), 5_000)
  host.stored.clear()
  await new Wallclock(host).onPrompt({ sessionID: 's', delivery: 'steer', automation: false })
  expect(host.notes).toEqual([['s', note(['previous turn: 5.0s; user replied after 20s'])]])
})

// A call that launched background job `jobID`, started now and returned after `ms`.
async function launch(host: FakeOpenCode, clock: Wallclock, jobID: string, ms = 50) {
  clock.callStarted(`launch-${jobID}`)
  host.time += ms
  expect(await clock.callNote({ id: `launch-${jobID}`, tool: 'shell', codemode: false, job: jobID })).toBeUndefined()
}

test('a completion that starts a turn gets the turn report, then the job timed from its launching call to its end', async () => {
  const { host, clock } = setup()
  await clock.onEvent({ type: 'execution.started', at: host.time, sessionID: 's' })
  await clock.onEvent({ type: 'step.started', sessionID: 's' })
  await launch(host, clock, 'sh_1')
  host.time += 2_450
  await clock.onEvent({ type: 'execution.ended', at: host.time, sessionID: 's', shutdown: false })
  host.time += 3_500
  await clock.onEvent({ type: 'completion.enqueued', at: host.time, sessionID: 's', jobID: 'sh_1' })
  await clock.onEvent({ type: 'job.ended', jobID: 'sh_1' })
  expect(host.notes).toEqual([['s', note(['previous turn: 2.5s', 'background job sh_1: 6.0s'])]])
})

test('a completion during a running turn gets only its job entry', async () => {
  const { host, clock } = setup()
  await turn(host, clock, 1_000)
  await clock.onEvent({ type: 'execution.started', at: host.time, sessionID: 's' })
  await launch(host, clock, 'ses_child')
  host.time += 3_950
  await clock.onEvent({ type: 'completion.enqueued', at: host.time, sessionID: 's', jobID: 'ses_child' })
  expect(host.notes).toEqual([['s', note(['background job ses_child: 4.0s'])]])
})

test('a follow-up to a running job keeps the job\'s start; a new round after its end starts anew', async () => {
  const { host, clock } = setup()
  await clock.onEvent({ type: 'execution.started', at: host.time, sessionID: 's' })
  await launch(host, clock, 'ses_child')
  host.time += 5_000
  await launch(host, clock, 'ses_child')
  host.time += 4_950
  await clock.onEvent({ type: 'completion.enqueued', at: host.time, sessionID: 's', jobID: 'ses_child' })
  await clock.onEvent({ type: 'job.ended', jobID: 'ses_child' })
  await launch(host, clock, 'ses_child')
  host.time += 2_950
  await clock.onEvent({ type: 'completion.enqueued', at: host.time, sessionID: 's', jobID: 'ses_child' })
  expect(host.notes).toEqual([['s', note(['background job ses_child: 10s'])], ['s', note(['background job ses_child: 3.0s'])]])
})

test('a job that ended without a completion message is forgotten', async () => {
  const { host, clock } = setup()
  await clock.onEvent({ type: 'execution.started', at: host.time, sessionID: 's' })
  await launch(host, clock, 'ses_child')
  host.time += 60_000
  await clock.onEvent({ type: 'job.ended', jobID: 'ses_child' })
  await launch(host, clock, 'ses_child')
  host.time += 2_950
  await clock.onEvent({ type: 'completion.enqueued', at: host.time, sessionID: 's', jobID: 'ses_child' })
  expect(host.notes).toEqual([['s', note(['background job ses_child: 3.0s'])]])
})

test('a short job or one not seen launching gets no job entry', async () => {
  const { host, clock } = setup()
  await launch(host, clock, 'sh_1')
  host.time += 950
  await clock.onEvent({ type: 'completion.enqueued', at: host.time, sessionID: 's', jobID: 'sh_1' })
  await clock.onEvent({ type: 'completion.enqueued', at: host.time, sessionID: 's', jobID: 'sh_unknown' })
  expect(host.notes).toEqual([])
})

test('a deleted session loses its stored turn', async () => {
  const { host, clock } = setup()
  await turn(host, clock, 5_000)
  await clock.onEvent({ type: 'session.deleted', sessionID: 's' })
  expect(host.stored.size).toBe(0)
})
