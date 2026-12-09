import { expect, test } from 'bun:test'
import { lastTurn, SessionTiming, TURN_ENTRY } from './session-timing'

/** Launches an eval job at 0 and ends it at `endedAt`, which holds its entry. */
function endJob(t: SessionTiming, jobId: string, endedAt: number): void {
  t.callStarted(jobId, 0)
  t.callFinished(jobId, 10, call('eval', { job: { state: 'running', jobId, type: 'eval' } }))
  t.jobSettled(jobId, endedAt, { state: 'completed', jobId, type: 'eval' })
}

const call = (tool: string, extra: Partial<Parameters<SessionTiming['callFinished']>[2]> = {}) => ({ tool, nested: false, ...extra })

test('a call is annotated with its duration from start to result, from 2 s up', () => {
  const t = new SessionTiming()
  t.callStarted('a', 1000)
  expect(t.callFinished('a', 4200, call('mcp__wc_sleep'))).toEqual(['3.2s'])
  t.callStarted('b', 1000)
  expect(t.callFinished('b', 2999, call('read'))).toEqual([])
})

test('tools that show their own duration, nested calls, and calls without a start get nothing', () => {
  const t = new SessionTiming()
  for (const [id, c] of [['bash', call('bash')], ['task', call('task')], ['nested', call('mcp__wc_sleep', { nested: true })]] as const) {
    t.callStarted(id, 0)
    expect(t.callFinished(id, 5000, c)).toEqual([])
  }
  expect(t.callFinished('unknown', 5000, call('read'))).toEqual([])
})

test('an approval wait is excluded: the call runs from the approval', () => {
  const t = new SessionTiming()
  t.callStarted('a', 0)
  t.approvalResolved('a', 10_000)
  expect(t.callFinished('a', 13_000, call('mcp__wc_sleep'))).toEqual(['3.0s'])
})

test('an approval a nested call waited on marks the call that made it', () => {
  const t = new SessionTiming()
  t.callStarted('cell', 0)
  t.nestedCallStarted('inner', 'cell')
  t.approvalResolved('inner', 10_000)
  expect(t.callFinished('inner', 12_000, call('mcp__wc_sleep', { nested: true }))).toEqual([])
  expect(t.callFinished('cell', 13_000, call('eval'))).toEqual(['13s incl. approval'])
  t.callStarted('next', 20_000)
  expect(t.callFinished('next', 23_000, call('eval'))).toEqual(['3.0s'])
})

test('a background launch gets no note and its job is timed from the call start to its end', () => {
  const t = new SessionTiming()
  t.callStarted('a', 1000)
  expect(t.callFinished('a', 3500, call('eval', { job: { state: 'running', jobId: 'j1', type: 'eval' } }))).toEqual([])
  expect(t.jobSettled('a', 12_000, { state: 'completed', jobId: 'j1', type: 'eval' })).toBe(true)
  expect(t.jobSettled('a', 13_000, { state: 'completed', jobId: 'j1', type: 'eval' })).toBe(false)
  expect(t.completionEntries(undefined)).toEqual(['background job j1: 11s'])
})

test('jobs whose completion shows their duration, short jobs, and cancelled jobs get no job entry', () => {
  const t = new SessionTiming()
  const launch = (id: string, type: string) => {
    t.callStarted(id, 0)
    t.callFinished(id, 10, call(type, { job: { state: 'running', jobId: id, type } }))
  }
  launch('b', 'bash')
  expect(t.jobSettled('b', 9000, { state: 'completed', jobId: 'b', type: 'bash' })).toBe(true)
  launch('t', 'task')
  expect(t.jobSettled('t', 9000, { state: 'failed', jobId: 't', type: 'task' })).toBe(true)
  launch('e', 'eval')
  expect(t.jobSettled('e', 1999, { state: 'completed', jobId: 'e', type: 'eval' })).toBe(true)
  launch('c', 'eval')
  expect(t.jobSettled('c', 9000, { state: 'cancelled', jobId: 'c', type: 'eval' })).toBe(false)
  expect(t.jobSettled('never-launched', 9000, { state: 'completed', jobId: 'x', type: 'eval' })).toBe(false)
  expect(t.completionEntries(undefined)).toEqual([])
})

test('a held job entry goes into the next note only: a result, a prompt, or a completion', () => {
  const t = new SessionTiming()
  t.prompt(0, undefined, true)
  t.loopStarted(0)
  endJob(t, 'j1', 5000)
  t.callStarted('launch', 5000)
  expect(t.callFinished('launch', 5010, call('eval', { job: { state: 'running', jobId: 'j2', type: 'eval' } }))).toEqual([])
  expect(t.callFinished('nested', 5020, call('read', { nested: true }))).toEqual([])
  t.callStarted('slow', 3000)
  expect(t.callFinished('slow', 6000, call('mcp__wc_sleep'))).toEqual(['3.0s', 'background job j1: 5.0s'])
  t.callStarted('fast', 6000)
  expect(t.callFinished('fast', 6100, call('read'))).toEqual([])
  endJob(t, 'j3', 7000)
  expect(t.prompt(7500, { durationMs: 1, endedAt: 0 }, true)).toEqual([])
  const turn = t.loopEnded(8000, {})
  expect(t.prompt(9000, turn, true)).toEqual(['previous turn: 8.0s; user replied after 1.0s', 'background job j3: 7.0s'])
  t.loopStarted(9000)
  endJob(t, 'j4', 9000)
  expect(t.loopEnded(9500, { willContinue: true, awaitingAsyncWork: true })).toEqual({ durationMs: 500, endedAt: 9500 })
  expect(t.completionEntries({ durationMs: 500, endedAt: 9500 })).toEqual(['previous turn: 0.5s', 'background job j4: 9.0s'])
})

test('the first prompt gets no report; a later one gets the turn and, from a person, the reply delay', () => {
  const t = new SessionTiming()
  expect(t.prompt(0, undefined, true)).toEqual([])
  t.loopStarted(50)
  const turn = t.loopEnded(4000, {})
  expect(turn).toEqual({ durationMs: 4000, endedAt: 4000 })
  expect(t.prompt(10_000, turn, true)).toEqual(['previous turn: 4.0s; user replied after 6.0s'])
  expect(t.prompt(10_000, turn, false)).toEqual(['previous turn: 4.0s'])
})

test('a turn starts at its prompt, or at the loop start when no prompt opened it', () => {
  const t = new SessionTiming()
  t.prompt(100, undefined, true)
  t.loopStarted(900)
  expect(t.loopEnded(2100, {})).toEqual({ durationMs: 2000, endedAt: 2100 })
  t.loopStarted(5000)
  expect(t.loopEnded(6000, {})).toEqual({ durationMs: 1000, endedAt: 6000 })
})

test('a prompt during a running turn gets no report, and an automatic continuation keeps the turn open', () => {
  const t = new SessionTiming()
  const last = { durationMs: 1000, endedAt: 0 }
  t.prompt(0, last, true)
  t.loopStarted(0)
  expect(t.prompt(500, last, true)).toEqual([])
  expect(t.loopEnded(1000, { willContinue: true })).toBeUndefined()
  expect(t.prompt(1500, last, true)).toEqual([])
  t.loopStarted(1500)
  expect(t.loopEnded(3000, {})).toEqual({ durationMs: 3000, endedAt: 3000 })
})

test('waiting on background work ends the turn', () => {
  const t = new SessionTiming()
  t.prompt(0, undefined, true)
  t.loopStarted(0)
  expect(t.loopEnded(2500, { willContinue: true, awaitingAsyncWork: true })).toEqual({ durationMs: 2500, endedAt: 2500 })
})

test('a completion while idle carries the turn report once, first, then its job entries', () => {
  const t = new SessionTiming()
  t.loopStarted(0)
  const turn = t.loopEnded(1900, { willContinue: true, awaitingAsyncWork: true })
  endJob(t, 'j1', 6000)
  expect(t.completionEntries(turn)).toEqual(['previous turn: 1.9s', 'background job j1: 6.0s'])
  endJob(t, 'j2', 7000)
  expect(t.completionEntries(turn)).toEqual(['background job j2: 7.0s'])
  expect(t.completionEntries(turn)).toEqual([])
  t.loopStarted(9000)
  expect(t.loopEnded(9500, {})).toEqual({ durationMs: 500, endedAt: 9500 })
  expect(t.completionEntries({ durationMs: 500, endedAt: 9500 })).toEqual(['previous turn: 0.5s'])
})

test('a completion gets no turn report while a turn is open or before any turn', () => {
  const t = new SessionTiming()
  endJob(t, 'j1', 6000)
  expect(t.completionEntries(undefined)).toEqual(['background job j1: 6.0s'])
  t.loopStarted(0)
  expect(t.completionEntries({ durationMs: 1, endedAt: 0 })).toEqual([])
})

test('the last turn comes from the latest stored entry, and a context reset hides earlier ones', () => {
  const stored = (durationMs: number) => ({ type: 'custom', customType: TURN_ENTRY, data: { durationMs, endedAt: 5 } })
  expect(lastTurn([])).toBeUndefined()
  expect(lastTurn([stored(1), { type: 'message' }, stored(2), { type: 'custom', customType: 'other', data: {} }])).toEqual({ durationMs: 2, endedAt: 5 })
  expect(lastTurn([stored(1), { type: 'reset_boundary' }])).toBeUndefined()
  expect(lastTurn([{ type: 'custom', customType: TURN_ENTRY, data: { durationMs: 'x' } }])).toBeUndefined()
})
