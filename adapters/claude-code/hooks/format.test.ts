import { expect, test } from 'claude-code/testing'
import { callEntry, formatDuration, isShown, jobEntry, note, parseTaskNotification, turnEntry } from './format'

test('durations match the contract vectors', async () => {
  const vectors: [number, string][] = [
    [0, '0.0s'], [1999, '1.9s'], [2000, '2.0s'], [9999, '9.9s'], [10000, '10s'], [59999, '59s'],
    [60000, '1m00s'], [3599999, '59m59s'], [3600000, '1h00m'], [86399999, '23h59m'], [86400000, '1d00h'],
  ]
  for (const [ms, text] of vectors) expect(formatDuration(ms)).toBe(text)
})

test('a negative duration counts as 0', async () => {
  expect(formatDuration(-5)).toBe('0.0s')
})

test('the threshold is 2 s', async () => {
  expect(isShown(1999)).toBe(false)
  expect(isShown(2000)).toBe(true)
})

test('a call is labeled only in a batch of several', async () => {
  expect(callEntry('Bash', 3200)).toBe('3.2s')
  expect(callEntry('Bash', 3200, { position: 1, size: 1 })).toBe('3.2s')
  expect(callEntry('Bash', 332000, { position: 2, size: 3 })).toBe('2: Bash 5m32s')
})

test('job and turn entries', async () => {
  expect(jobEntry('bx7k2', 680000)).toBe('background job bx7k2: 11m20s')
  expect(turnEntry(724000, 11400000)).toBe('previous turn: 12m04s; user replied after 3h10m')
  expect(turnEntry(602000)).toBe('previous turn: 10m02s')
})

test('a note is one line for one entry and one line per entry for several', async () => {
  expect(note(['3.2s'])).toBe('<inserted-context source="agent-wallclock">3.2s</inserted-context>')
  expect(note(['previous turn: 1.9s', 'background job b1: 6.0s'])).toBe(
    '<inserted-context source="agent-wallclock">\nprevious turn: 1.9s\nbackground job b1: 6.0s\n</inserted-context>',
  )
})

test('task notifications yield job and launching call', async () => {
  const shell = '<task-notification>\n<task-id>bxm1tbzw3</task-id>\n<tool-use-id>toolu_01C5</tool-use-id>\n<status>completed</status>\n</task-notification>'
  const agent = '<task-notification><task-id>a1</task-id><tool-use-id>toolu_02</tool-use-id><usage><duration_ms>5047</duration_ms></usage></task-notification>'
  expect(parseTaskNotification(shell + agent)).toEqual([
    { taskId: 'bxm1tbzw3', toolUseId: 'toolu_01C5', showsDuration: false },
    { taskId: 'a1', toolUseId: 'toolu_02', showsDuration: true },
  ])
})
