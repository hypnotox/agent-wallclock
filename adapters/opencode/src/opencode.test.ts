import { expect, test } from 'bun:test'
import { parseEvent } from './opencode'

// Event shapes as OpenCode 2.4.5 delivered them to a probe plugin, trimmed to the fields that matter.
const S = 'ses_da7cea21affekMHiz1s3kw25hD'

test('execution, step, and permission events', () => {
  expect(parseEvent({ type: 'session.execution.started', created: 10, data: { sessionID: S } })).toEqual({ type: 'execution.started', at: 10, sessionID: S })
  expect(parseEvent({ type: 'session.execution.interrupted', created: 20, data: { sessionID: S, reason: 'shutdown' } }))
    .toEqual({ type: 'execution.ended', at: 20, sessionID: S, shutdown: true })
  expect(parseEvent({ type: 'session.execution.succeeded', created: 20, data: { sessionID: S } }))
    .toEqual({ type: 'execution.ended', at: 20, sessionID: S, shutdown: false })
  expect(parseEvent({ type: 'session.step.started', created: 11, data: { sessionID: S, agent: 'build' } })).toEqual({ type: 'step.started', sessionID: S })
  expect(parseEvent({
    type: 'permission.asked', created: 30,
    data: { id: 'per_1', sessionID: S, action: 'wc_sleep', resources: ['*'], source: { type: 'tool', messageID: 'msg_1', id: 'call_1' } },
  })).toEqual({ type: 'permission.asked', at: 30, requestID: 'per_1', callID: 'call_1' })
  expect(parseEvent({ type: 'permission.replied', created: 40, data: { sessionID: S, requestID: 'per_1', reply: 'once' } }))
    .toEqual({ type: 'permission.replied', at: 40, requestID: 'per_1' })
})

test('a job update counts only when the job ended', () => {
  const shell = { kind: 'shell', id: 'sh_1', sessionID: S, status: 'running', title: 'sleep 6', time: { started: 100 }, shellID: 'sh_1', command: 'sleep 6' }
  expect(parseEvent({ type: 'experimental.job.updated', created: 101, data: { info: shell } }))
    .toBeUndefined()
  const subagent = { kind: 'subagent', id: 'ses_child', sessionID: S, status: 'completed', time: { started: 100, completed: 900 }, childSessionID: 'ses_child' }
  expect(parseEvent({ type: 'experimental.job.updated', created: 901, data: { info: subagent } }))
    .toEqual({ type: 'job.ended', jobID: 'ses_child' })
})

const enqueued = (payload: unknown) => ({
  type: 'session.inbox.enqueued', created: 500,
  data: { sessionID: S, inboxID: 'msg_2', item: { type: 'synthetic', payload, delivery: 'steer' } },
})

test('only background job completions count as completions', () => {
  expect(parseEvent(enqueued({ text: '<background-result kind="shell" id="sh_1">…', metadata: { source: 'shell', shellID: 'sh_1', jobID: 'sh_1', state: 'completed' } })))
    .toEqual({ type: 'completion.enqueued', at: 500, sessionID: S, jobID: 'sh_1' })
  expect(parseEvent(enqueued({ text: '<background-result kind="subagent" sessionID="ses_child">…', metadata: { source: 'subagent', childID: 'ses_child', state: 'completed' } })))
    .toEqual({ type: 'completion.enqueued', at: 500, sessionID: S, jobID: 'ses_child' })
  // A command the user ran with `!`, and the adapter's own note.
  expect(parseEvent(enqueued({ text: 'The following shell command was executed by the user:…', metadata: { source: 'shell', shellID: 'sh_2', state: 'completed' } }))).toBeUndefined()
  expect(parseEvent(enqueued({ text: '<inserted-context source="agent-wallclock">…', metadata: { source: 'agent-wallclock' } }))).toBeUndefined()
})

test('other and malformed events are ignored', () => {
  expect(parseEvent({ type: 'server.connected', data: {} })).toBeUndefined()
  expect(parseEvent({ type: 'session.execution.started', created: 1, data: {} })).toBeUndefined()
  expect(parseEvent({ type: 'session.execution.started', data: { sessionID: S } })).toBeUndefined()
  expect(parseEvent(null)).toBeUndefined()
})
