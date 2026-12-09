import { expect, test } from 'bun:test'
import { launchedJob, prependToError, prependToResult } from './result'

const N = '<inserted-context source="agent-wallclock">3.0s</inserted-context>'

test('a text result gets the note as its own first line', () => {
  expect(prependToResult({ content: 'hi\n' }, N).content).toBe(`${N}\nhi\n`)
})

test('the first text part of several gets the note; other parts and fields stay', () => {
  const image = { type: 'file' as const, uri: 'data:image/png;base64,AA', mime: 'image/png' }
  const result = { output: { exitCode: 0 }, metadata: { exit: 0 }, content: [image, { type: 'text' as const, text: 'a' }, { type: 'text' as const, text: 'b' }] }
  expect(prependToResult(result, N)).toEqual({
    output: { exitCode: 0 },
    metadata: { exit: 0 },
    content: [image, { type: 'text', text: `${N}\na` }, { type: 'text', text: 'b' }],
  })
})

test('a result without a text part gets a new first text part', () => {
  const image = { type: 'file' as const, uri: 'data:image/png;base64,AA', mime: 'image/png' }
  expect(prependToResult({ content: [image] }, N).content).toEqual([{ type: 'text', text: N }, image])
})

test('a result without content gets the note before the output OpenCode would show', () => {
  expect(prependToResult({ output: 'slept' }, N).content).toBe(`${N}\nslept`)
  expect(prependToResult({ output: { a: 1 }, content: [] }, N).content).toBe(`${N}\n{"a":1}`)
})

test('a failed call gets the note before its error message', () => {
  expect(prependToError({ message: 'Exit code: 1', metadata: { exit: 1 } }, N)).toEqual({
    message: `${N}\nExit code: 1`,
    metadata: { exit: 1 },
  })
})

test('a background launch names the job it started', () => {
  expect(launchedJob({ output: { shellID: 'sh_1', exitCode: null }, metadata: { status: 'running', shellID: 'sh_1' } })).toBe('sh_1')
  expect(launchedJob({ output: { sessionID: 'ses_1', status: 'running', output: '…' } })).toBe('ses_1')
  expect(launchedJob({ output: { exitCode: 0 }, metadata: { status: 'completed' } })).toBeUndefined()
  expect(launchedJob({ content: 'slept' })).toBeUndefined()
})
