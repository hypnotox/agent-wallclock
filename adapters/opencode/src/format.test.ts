import { expect, test } from 'bun:test'
import { callEntry, formatDuration, isShown, jobEntry, note, turnEntry } from './format'

test('durations match the contract vectors', () => {
  const vectors: [number, string][] = [
    [0, '0.0s'], [1999, '1.9s'], [2000, '2.0s'], [9999, '9.9s'], [10000, '10s'], [59999, '59s'],
    [60000, '1m00s'], [3599999, '59m59s'], [3600000, '1h00m'], [86399999, '23h59m'], [86400000, '1d00h'],
  ]
  for (const [ms, text] of vectors) expect(formatDuration(ms)).toBe(text)
})

test('a negative duration counts as 0', () => {
  expect(formatDuration(-5)).toBe('0.0s')
})

test('the threshold is 2 s', () => {
  expect(isShown(1999)).toBe(false)
  expect(isShown(2000)).toBe(true)
})

test('a call is labeled only in a batch of several, and marks an included approval wait', () => {
  expect(callEntry('shell', 3200)).toBe('3.2s')
  expect(callEntry('shell', 192000, { includesApproval: true })).toBe('3m12s incl. approval')
  expect(callEntry('shell', 332000, { slot: { position: 2, size: 3 } })).toBe('2: shell 5m32s')
})

test('job and turn entries', () => {
  expect(jobEntry('bx7k2', 680000)).toBe('background job bx7k2: 11m20s')
  expect(turnEntry(724000, 11400000)).toBe('previous turn: 12m04s; user replied after 3h10m')
  expect(turnEntry(602000)).toBe('previous turn: 10m02s')
})

test('a note is one line for one entry and one line per entry for several', () => {
  expect(note(['3.2s'])).toBe('<inserted-context source="agent-wallclock">3.2s</inserted-context>')
  expect(note(['previous turn: 1.9s', 'background job b1: 6.0s'])).toBe(
    '<inserted-context source="agent-wallclock">\nprevious turn: 1.9s\nbackground job b1: 6.0s\n</inserted-context>',
  )
})
