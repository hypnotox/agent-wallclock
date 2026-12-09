import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import { note } from './format'

// The engine beneath the plugin: each event answers as it would with nothing added,
// and the session's messages are the given model messages.
const engine = (on: On, messages: unknown[] = []) => {
  on('classic.PostToolUse', () => ({}))
  on('classic.PostToolUseFailure', () => ({}))
  on('prompt.submit', ($, e) => ({ text: e.text, context: e.context, origin: e.origin }))
  on('turn.complete', () => ({ text: '' }))
  on('session.state', ($, e) => ({ status: e.status }))
  on('session.messages', () => ({ value: messages }))
}

const call = (id: string, ms: number, tool = 'Bash', response: Record<string, unknown> = {}) => ({
  tool_name: tool, tool_input: {}, tool_response: response, tool_use_id: id, duration_ms: ms,
})
const assistant = (...ids: string[]) => ({ role: 'assistant', content: ids.map(id => ({ type: 'tool_use', id, name: 'Bash', input: {} })) })
const turnDone = (durationMs: number, agentId?: string) =>
  ({ answer: '', durationMs, isAborted: false, turnId: `t${durationMs}`, agentId, reason: 'answer' as const })
const notification = (taskId: string, toolUseId: string) =>
  `<task-notification>\n<task-id>${taskId}</task-id>\n<tool-use-id>${toolUseId}</tool-use-id>\n<status>completed</status>\n</task-notification>`

test('a call of 2 s or more gets its duration, a faster one nothing', async ($, on) => {
  engine(on, [assistant('a')])
  expect((await $.classic.PostToolUse(call('a', 3200))).additionalContext).toEqual([note(['3.2s'])])
  expect((await $.classic.PostToolUse(call('a', 1999))).additionalContext ?? []).toEqual([])
})

test('a call in a batch of several is labeled with its position', async ($, on) => {
  engine(on, [assistant('x', 'a', 'y')])
  expect((await $.classic.PostToolUse(call('a', 332000))).additionalContext).toEqual([note(['2: Bash 5m32s'])])
})

test('a failed call is annotated, an Agent call is not', async ($, on) => {
  engine(on, [assistant('a')])
  expect((await $.classic.PostToolUseFailure({ ...call('a', 3000), error: 'exit 1' })).additionalContext).toEqual([note(['3.0s'])])
  expect((await $.classic.PostToolUse(call('a', 9000, 'Agent'))).additionalContext ?? []).toEqual([])
})

test('a typed prompt reports the previous turn and the reply delay', async ($, on) => {
  engine(on)
  const clock = mock.clock(on, { now: 1_000_000 })
  expect((await $.prompt.submit({ text: 'first', origin: { kind: 'composer' }, wait: false })).context ?? []).toEqual([])
  await $.turn.complete(turnDone(60_000))
  await $.session.state({ status: 'idle' })
  await clock.advance(3 * 3_600_000)
  expect((await $.prompt.submit({ text: 'next', origin: { kind: 'composer' }, wait: false })).context)
    .toEqual([note(['previous turn: 1m00s; user replied after 3h00m'])])
})

test('a prompt held until the turn ended reports that turn without the reply delay', async ($, on) => {
  engine(on)
  const clock = mock.clock(on, { now: 1_000_000 })
  await $.turn.complete(turnDone(7_000))
  await clock.advance(5)
  expect((await $.prompt.submit({ text: 'queued', origin: { kind: 'sdk' }, wait: false })).context)
    .toEqual([note(['previous turn: 7.0s'])])
})

test('a session that waited on the person counts as having gone idle', async ($, on) => {
  engine(on)
  const clock = mock.clock(on, { now: 1_000_000 })
  await $.turn.complete(turnDone(7_000))
  await $.session.state({ status: 'waiting', waitingFor: 'input needed' })
  await clock.advance(4_000)
  expect((await $.prompt.submit({ text: 'typed', origin: { kind: 'composer' }, wait: false })).context)
    .toEqual([note(['previous turn: 7.0s; user replied after 4.0s'])])
})

test('a subagent turn ending after the main turn does not take the next reply delay', async ($, on) => {
  engine(on)
  const clock = mock.clock(on, { now: 1_000_000 })
  await $.turn.complete(turnDone(7_000))
  await $.session.state({ status: 'idle' })
  await $.turn.complete(turnDone(3_000, 'sub-agent'))
  await clock.advance(4_000)
  expect((await $.prompt.submit({ text: 'typed', origin: { kind: 'composer' }, wait: false })).context)
    .toEqual([note(['previous turn: 7.0s; user replied after 4.0s'])])
})

test('automatic, mid-turn, and subagent prompts', async ($, on) => {
  engine(on)
  mock.clock(on, { now: 1_000_000 })
  await $.turn.complete(turnDone(5_000))
  await $.turn.complete(turnDone(99_000, 'sub-agent'))
  expect((await $.prompt.submit({ text: 'tick', origin: { kind: 'scheduled-trigger' }, wait: false })).context)
    .toEqual([note(['previous turn: 5.0s'])])
  expect((await $.prompt.submit({ text: 'also', origin: { kind: 'composer' }, turnId: 'running', wait: false })).context ?? []).toEqual([])
})

test('a background job reports from launch to the queueing of its notification', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  engine(on, [assistant('bg')])
  expect((await $.classic.PostToolUse(call('bg', 10, 'Bash', { backgroundTaskId: 'job1' }))).additionalContext ?? []).toEqual([])
  await $.turn.complete(turnDone(2_500))
  await clock.advance(3_000)
  await $.session.append({ door: 'queue', message: { type: 'user', content: [{ type: 'text', text: notification('job1', 'bg') }] } })
  await clock.advance(7_000)
  expect((await $.prompt.submit({ text: notification('job1', 'bg'), origin: { kind: 'task-notification' }, wait: false })).context)
    .toEqual([note(['previous turn: 2.5s', 'background job job1: 3.0s'])])
})
