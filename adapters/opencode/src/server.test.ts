import { afterEach, expect, setSystemTime, spyOn, test } from 'bun:test'
import { note } from './format'
import type { ExecuteAfter, ExecuteBefore, Json, PluginContext, SessionInfo, SessionPrompt } from './opencode'
import plugin from './server'

// OpenCode around the plugin: the session records it reads, its key-value store, the hooks it registers, and the
// synthetic messages it adds. No bus events arrive; the stored turn stands in for the one an execution would leave.
class FakeOpenCode {
  readonly sessions = new Map<string, SessionInfo>()
  readonly storage = new Map<string, Json>()
  readonly notes: [string, string][] = []
  readonly #hooks = new Map<string, (event: never) => Promise<void> | void>()

  readonly context: PluginContext = {
    event: {
      subscribe: ({ signal }) => ({
        async *[Symbol.asyncIterator]() {
          await new Promise(resolve => signal.addEventListener('abort', resolve))
        },
      }),
    },
    session: {
      get: async ({ sessionID }) => this.sessions.get(sessionID) ?? { id: sessionID, time: {} },
      synthetic: async ({ sessionID, text }) => {
        this.notes.push([sessionID, text])
      },
      hook: async (name, callback) => {
        this.#hooks.set(`session.${name}`, callback)
      },
    },
    tool: {
      hook: async (name: string, callback: (event: never) => Promise<void> | void) => {
        this.#hooks.set(`tool.${name}`, callback)
      },
    },
    storage: {
      get: async key => this.storage.get(key),
      set: async (key, value) => {
        this.storage.set(key, value)
      },
      remove: async key => {
        this.storage.delete(key)
      },
    },
  }

  async #run<E>(name: string, event: E): Promise<void> {
    const hook = this.#hooks.get(name) as ((event: E) => Promise<void> | void) | undefined
    if (!hook) throw new Error(`no ${name} hook`)
    await hook(event)
  }

  executeBefore = (event: ExecuteBefore) => this.#run('tool.execute.before', event)
  executeAfter = (event: ExecuteAfter) => this.#run('tool.execute.after', event)
  prompt = (event: SessionPrompt) => this.#run('session.prompt', event)
}

let disposers: (() => void)[] = []

async function start(opencode = new FakeOpenCode()) {
  const dispose = await plugin.setup(opencode.context)
  if (dispose) disposers.push(dispose)
  return opencode
}

afterEach(() => {
  for (const dispose of disposers) dispose()
  disposers = []
  setSystemTime()
})

const T = 1_000_000
const call = { tool: 'shell', codemode: false, sessionID: 's', id: 'c1' }

test('a failed slow call gets the note before its error message, a completed one at the start of its result', async () => {
  const opencode = await start()
  setSystemTime(T)
  await opencode.executeBefore({ ...call, id: 'c1' })
  await opencode.executeBefore({ ...call, id: 'c2' })
  setSystemTime(T + 3_000)
  const failed: ExecuteAfter = { ...call, id: 'c1', status: 'error', error: { message: 'boom' } }
  const completed: ExecuteAfter = { ...call, id: 'c2', status: 'completed', result: { content: 'done' } }
  await opencode.executeAfter(failed)
  await opencode.executeAfter(completed)
  expect(failed.status === 'error' && failed.error.message).toBe(`${note(['3.0s'])}\nboom`)
  expect(completed.status === 'completed' && completed.result.content).toBe(`${note(['3.0s'])}\ndone`)
})

test('a failure inside a call hook is reported, not passed to the call', async () => {
  const opencode = await start()
  await opencode.executeBefore({ ...call, id: 'c1' })
  const reported = spyOn(console, 'error').mockImplementation(() => {})
  const now = spyOn(Date, 'now').mockImplementation(() => {
    throw new Error('clock failed')
  })
  try {
    await opencode.executeBefore({ ...call, id: 'c2' })
    await opencode.executeAfter({ ...call, id: 'c1', status: 'completed', result: { content: 'done' } })
    expect(reported).toHaveBeenCalledTimes(2)
  } finally {
    now.mockRestore()
    reported.mockRestore()
  }
})

// Session `s` whose last turn took 5 s and ended at T, with the session record's times as given.
async function afterTurn(time: SessionInfo['time']) {
  const opencode = new FakeOpenCode()
  opencode.storage.set('turn/s', { durationMs: 5_000, endedAt: T })
  opencode.sessions.set('s', { id: 's', time })
  setSystemTime(T + 20_000)
  return start(opencode)
}

test('a prompt to an idle session gets the turn report; one while an execution runs gets none', async () => {
  const idle = await afterTurn({ busy: T - 5_000, idle: T })
  await idle.prompt({ sessionID: 's', delivery: 'steer' })
  expect(idle.notes).toEqual([['s', note(['previous turn: 5.0s; user replied after 20s'])]])

  const running = await afterTurn({ busy: T + 10_000, idle: T })
  await running.prompt({ sessionID: 's', delivery: 'steer' })
  const first = await afterTurn({ busy: T + 10_000 })
  await first.prompt({ sessionID: 's', delivery: 'steer' })
  expect([...running.notes, ...first.notes]).toEqual([])
})

test('a prompt whose metadata names an automation gets no reply delay', async () => {
  const opencode = await afterTurn({ busy: T - 5_000, idle: T })
  await opencode.prompt({ sessionID: 's', delivery: 'steer', metadata: { automation: { id: 'nightly' } } })
  expect(opencode.notes).toEqual([['s', note(['previous turn: 5.0s'])]])
})
