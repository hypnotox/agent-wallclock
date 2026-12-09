import { expect, test } from 'bun:test'
import { register } from './index'
import type { CustomMessage, OmpContext, OmpEvents, OmpExtensionAPI, SessionEntry } from './omp'

const NOTE = (...entries: string[]) =>
  entries.length === 1
    ? `<inserted-context source="agent-wallclock">${entries[0]}</inserted-context>`
    : ['<inserted-context source="agent-wallclock">', ...entries, '</inserted-context>'].join('\n')

// A stand-in for omp's extension runner: one handler per event, sessions with their own entries.
function harness() {
  let now = 0
  const handlers = new Map<string, (event: unknown, ctx: OmpContext) => unknown>()
  const branches = new Map<string, SessionEntry[]>()
  const sent: { session: string; message: CustomMessage; options: unknown }[] = []
  let current = 'main-session'
  const pi: OmpExtensionAPI = {
    on: (event, handler) => void handlers.set(event, handler as (event: unknown, ctx: OmpContext) => unknown),
    appendEntry: (customType, data) => void branchOf(current).push({ type: 'custom', customType, data }),
    sendMessage: (message, options) => void sent.push({ session: current, message, options }),
  }
  const branchOf = (session: string) => branches.get(session) ?? branches.set(session, []).get(session)!
  register(pi, () => now)
  const ctx = (session: string, kind: 'main' | 'sub', idle: boolean): OmpContext => ({
    sessionManager: { getSessionId: () => session, getBranch: () => branchOf(session) },
    agent: { kind, id: kind === 'main' ? 'main' : session },
    isIdle: () => idle,
  })
  return {
    sent,
    at(ms: number) {
      now = ms
    },
    emit<K extends keyof OmpEvents>(event: K, payload: OmpEvents[K], opts: { session?: string; kind?: 'main' | 'sub'; idle?: boolean } = {}) {
      current = opts.session ?? 'main-session'
      return handlers.get(event)?.(payload, ctx(current, opts.kind ?? 'main', opts.idle ?? false))
    },
  }
}

const result = (toolCallId: string, toolName: string, extra: Partial<OmpEvents['tool_result']> = {}): OmpEvents['tool_result'] => ({
  toolCallId, toolName, content: [{ type: 'text', text: 'slept' }], details: undefined, isError: false, ...extra,
})

test('a slow call gets its duration on its own line at the end of its result', () => {
  const h = harness()
  h.emit('tool_execution_start', { toolCallId: 'c1' })
  h.at(3200)
  expect(h.emit('tool_result', result('c1', 'mcp__wc_sleep', { isError: true }))).toEqual({
    content: [{ type: 'text', text: `slept\n${NOTE('3.2s')}` }],
  })
})

test('bash, nested calls, and fast calls keep their result', () => {
  const h = harness()
  for (const id of ['b', 'n', 'f']) h.emit('tool_execution_start', { toolCallId: id })
  h.at(1500)
  expect(h.emit('tool_result', result('f', 'read'))).toBeUndefined()
  h.at(5000)
  expect(h.emit('tool_result', result('b', 'bash'))).toBeUndefined()
  expect(h.emit('tool_result', result('n', 'mcp__wc_sleep', { parentToolCallId: 'b' }))).toBeUndefined()
})

test('the approval wait is left out of the call', () => {
  const h = harness()
  h.emit('tool_execution_start', { toolCallId: 'c1' })
  h.at(10_000)
  h.emit('tool_approval_resolved', { toolCallId: 'c1' })
  h.at(13_000)
  expect(h.emit('tool_result', result('c1', 'mcp__wc_sleep'))).toEqual({ content: [{ type: 'text', text: `slept\n${NOTE('3.0s')}` }] })
})

test('sessions keep their own calls', () => {
  const h = harness()
  h.emit('tool_execution_start', { toolCallId: 'same' }, { session: 'a' })
  h.at(5000)
  expect(h.emit('tool_result', result('same', 'mcp__wc_sleep'), { session: 'b' })).toBeUndefined()
})

test('a typed prompt after a turn gets the turn and the reply delay from stored state', () => {
  const h = harness()
  expect(h.emit('before_agent_start', { reason: 'prompt' })).toBeUndefined()
  h.emit('agent_start', {})
  h.at(1900)
  h.emit('agent_end', {}, { idle: true })
  h.at(7600)
  expect(h.emit('before_agent_start', { reason: 'prompt' }, { idle: true })).toEqual({
    message: { customType: 'agent-wallclock', content: NOTE('previous turn: 1.9s; user replied after 5.7s'), display: false },
  })
})

test('a subagent prompt gets no reply delay, and a revive gets nothing', () => {
  const h = harness()
  const sub = { session: 'sub-1', kind: 'sub' as const }
  h.emit('before_agent_start', { reason: 'prompt' }, sub)
  h.emit('agent_start', {}, sub)
  h.at(2000)
  h.emit('agent_end', {}, sub)
  h.at(9000)
  expect(h.emit('before_agent_start', { reason: 'revive' }, sub)).toBeUndefined()
  expect(h.emit('before_agent_start', { reason: 'prompt' }, sub)).toEqual({
    message: { customType: 'agent-wallclock', content: NOTE('previous turn: 2.0s'), display: false },
  })
})

test('a background completion while idle stores the waiting turn and the job ahead of the wake', () => {
  const h = harness()
  h.emit('before_agent_start', { reason: 'prompt' })
  h.emit('agent_start', {})
  h.at(100)
  h.emit('tool_execution_start', { toolCallId: 'c1' })
  h.at(200)
  const launch = { async: { state: 'running', jobId: 'j1', type: 'eval' } }
  expect(h.emit('tool_result', result('c1', 'eval', { details: launch }))).toBeUndefined()
  h.at(1900)
  h.emit('agent_end', { willContinue: true, awaitingAsyncWork: true }, { idle: true })
  h.at(12_100)
  h.emit('tool_execution_update', { toolCallId: 'c1', partialResult: { details: { async: { state: 'completed', jobId: 'j1', type: 'eval' } } } }, { idle: true })
  expect(h.sent).toEqual([{
    session: 'main-session',
    message: { customType: 'agent-wallclock', content: NOTE('previous turn: 1.9s', 'background job j1: 12s'), display: false },
    options: { deliverAs: 'nextTurn' },
  }])
})

const jobFrameOf = (state: 'running' | 'completed', jobId = 'j1') => ({ async: { state, jobId, type: 'eval' } })

// An eval job launched at 0 whose job ends at 9 s while a turn runs; returns the stand-in.
function jobEndsMidTurn() {
  const h = harness()
  h.emit('before_agent_start', { reason: 'prompt' })
  h.emit('agent_start', {})
  h.emit('tool_execution_start', { toolCallId: 'launch' })
  h.emit('tool_result', result('launch', 'eval', { details: jobFrameOf('running') }))
  h.at(6000)
  h.emit('tool_execution_start', { toolCallId: 'c2' })
  h.at(9000)
  h.emit('tool_execution_update', { toolCallId: 'launch', partialResult: { details: jobFrameOf('completed') } })
  return h
}

test('a job that ends during another call goes into that call\'s result with its full duration, once', () => {
  const h = jobEndsMidTurn()
  h.at(10_000)
  expect(h.emit('tool_result', result('c2', 'mcp__wc_sleep'))).toEqual({
    content: [{ type: 'text', text: `slept\n${NOTE('4.0s', 'background job j1: 9.0s')}` }],
  })
  h.emit('tool_execution_start', { toolCallId: 'c3' })
  h.at(10_100)
  expect(h.emit('tool_result', result('c3', 'read'))).toBeUndefined()
  expect(h.sent).toEqual([])
})

test('a job that ends mid-turn goes into the next result even when that call is not annotated', () => {
  const h = jobEndsMidTurn()
  h.at(9100)
  expect(h.emit('tool_result', result('c2', 'bash'))).toEqual({
    content: [{ type: 'text', text: `slept\n${NOTE('background job j1: 9.0s')}` }],
  })
})

test('a launch and a nested call do not carry a job that ended mid-turn', () => {
  const h = jobEndsMidTurn()
  h.emit('tool_execution_start', { toolCallId: 'launch2' })
  h.at(9500)
  expect(h.emit('tool_result', result('launch2', 'eval', { details: jobFrameOf('running', 'j2') }))).toBeUndefined()
  expect(h.emit('tool_result', result('n1', 'read', { parentToolCallId: 'c2' }))).toBeUndefined()
  h.at(9600)
  expect(h.emit('tool_result', result('c2', 'read'))).toEqual({
    content: [{ type: 'text', text: `slept\n${NOTE('3.6s', 'background job j1: 9.0s')}` }],
  })
})

test('a job that ends mid-turn with no later result goes into the next prompt\'s note, after the turn report', () => {
  const h = jobEndsMidTurn()
  h.at(10_000)
  h.emit('agent_end', {}, { idle: true })
  h.at(15_000)
  expect(h.emit('before_agent_start', { reason: 'prompt' }, { idle: true })).toEqual({
    message: { customType: 'agent-wallclock', content: NOTE('previous turn: 10s; user replied after 5.0s', 'background job j1: 9.0s'), display: false },
  })
  expect(h.sent).toEqual([])
})

test('a job that ends mid-turn with no later result goes into the next idle completion\'s note', () => {
  const h = jobEndsMidTurn()
  h.emit('tool_execution_start', { toolCallId: 'launch2' })
  h.emit('tool_result', result('launch2', 'eval', { details: jobFrameOf('running', 'j2') }))
  h.at(10_000)
  h.emit('agent_end', { willContinue: true, awaitingAsyncWork: true }, { idle: true })
  h.at(20_000)
  h.emit('tool_execution_update', { toolCallId: 'launch2', partialResult: { details: jobFrameOf('completed', 'j2') } }, { idle: true })
  expect(h.sent.map(s => s.message.content)).toEqual([NOTE('previous turn: 10s', 'background job j1: 9.0s', 'background job j2: 11s')])
})

test('an approval a nested call waited on is marked on the call that made it', () => {
  const h = harness()
  h.emit('tool_execution_start', { toolCallId: 'cell' })
  h.emit('tool_call', { toolCallId: 'js-sleep-1', toolName: 'mcp__wc_sleep', parentToolCallId: 'cell' })
  h.at(10_000)
  h.emit('tool_approval_resolved', { toolCallId: 'js-sleep-1' })
  h.at(13_000)
  expect(h.emit('tool_result', result('js-sleep-1', 'mcp__wc_sleep', { parentToolCallId: 'cell' }))).toBeUndefined()
  h.at(13_500)
  expect(h.emit('tool_result', result('cell', 'eval'))).toEqual({ content: [{ type: 'text', text: `slept\n${NOTE('13s incl. approval')}` }] })
})

test('only the parent is marked, not other calls still running', () => {
  const h = harness()
  h.emit('tool_execution_start', { toolCallId: 'cell' })
  h.emit('tool_execution_start', { toolCallId: 'sibling' })
  h.emit('tool_call', { toolCallId: 'js-sleep-1', toolName: 'mcp__wc_sleep', parentToolCallId: 'cell' })
  h.at(10_000)
  h.emit('tool_approval_resolved', { toolCallId: 'js-sleep-1', approved: true })
  h.at(13_000)
  expect(h.emit('tool_result', result('sibling', 'mcp__wc_sleep'))).toEqual({ content: [{ type: 'text', text: `slept\n${NOTE('13s')}` }] })
})

test('a nested call omp denies at once for lack of a UI marks nothing, since no one was asked', () => {
  const h = harness()
  h.emit('tool_execution_start', { toolCallId: 'cell' })
  h.emit('tool_call', { toolCallId: 'js-sleep-1', toolName: 'mcp__wc_sleep', parentToolCallId: 'cell' })
  h.emit('tool_approval_resolved', { toolCallId: 'js-sleep-1', approved: false, reason: 'no interactive UI available' })
  h.at(3_000)
  expect(h.emit('tool_result', result('cell', 'eval'))).toEqual({ content: [{ type: 'text', text: `slept\n${NOTE('3.0s')}` }] })
})

test('a job held in one session does not go into another session\'s result', () => {
  const h = jobEndsMidTurn()
  h.emit('tool_execution_start', { toolCallId: 'other' }, { session: 'other-session' })
  h.at(10_000)
  expect(h.emit('tool_result', result('other', 'read'), { session: 'other-session' })).toBeUndefined()
  expect(h.emit('tool_result', result('c2', 'mcp__wc_sleep'))).toEqual({
    content: [{ type: 'text', text: `slept\n${NOTE('4.0s', 'background job j1: 9.0s')}` }],
  })
})
