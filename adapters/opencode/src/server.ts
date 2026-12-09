// OpenCode server plugin for the annotation contract (docs/topics/annotations.md).
// docs/topics/adapters/opencode.md records the hook choices and their evidence.
import { type Json, type Plugin, type PluginContext, parseEvent, SUBSCRIBED_TYPES } from './opencode'
import { launchedJob, prependToError, prependToResult } from './result'
import { type Host, type TurnRecord, Wallclock } from './wallclock'

const turnKey = (sessionID: string) => `turn/${sessionID}`

function parseTurn(value: Json | undefined): TurnRecord | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const { durationMs, endedAt } = value as { readonly [key: string]: Json }
  return typeof durationMs === 'number' && typeof endedAt === 'number' ? { durationMs, endedAt } : undefined
}

function openCodeHost(ctx: PluginContext): Host {
  return {
    now: () => Date.now(),
    sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
    session: async sessionID => {
      const { parentID, time } = await ctx.session.get({ sessionID })
      // `busy` is the start of the latest execution; while it runs, `idle` still holds the previous one's end.
      const running = time.busy !== undefined && (time.idle === undefined || time.busy > time.idle)
      return parentID === undefined ? { running } : { parentID, running }
    },
    loadTurn: async sessionID => parseTurn(await ctx.storage.get(turnKey(sessionID))),
    saveTurn: (sessionID, record) =>
      record ? ctx.storage.set(turnKey(sessionID), record) : ctx.storage.remove(turnKey(sessionID)),
    addNote: async (sessionID, text) => {
      // Steered and not resumed: the session's next delivery takes the note along with the prompt it accompanies.
      await ctx.session.synthetic({ sessionID, text, metadata: { source: 'agent-wallclock' }, delivery: 'steer', resume: false })
    },
  }
}

// A failure here must never fail the user's prompt or the agent's tool call, so every entry point reports and
// swallows its own errors.
const report = (error: unknown) => console.error('agent-wallclock:', error)

async function listen(ctx: PluginContext, clock: Wallclock, signal: AbortSignal): Promise<void> {
  try {
    for await (const raw of ctx.event.subscribe({ types: SUBSCRIBED_TYPES, signal })) {
      const event = parseEvent(raw)
      if (event) await clock.onEvent(event).catch(report)
    }
  } catch (error) {
    if (!signal.aborted) report(error)
  }
}

const plugin: Plugin = {
  id: 'agent-wallclock',
  setup: async ctx => {
    const clock = new Wallclock(openCodeHost(ctx))
    const stop = new AbortController()
    void listen(ctx, clock, stop.signal)

    await ctx.tool.hook('execute.before', event => {
      try {
        clock.callStarted(event.id)
      } catch (error) {
        report(error)
      }
    })
    await ctx.tool.hook('execute.after', async event => {
      try {
        const job = event.status === 'completed' ? launchedJob(event.result) : undefined
        const call = { id: event.id, tool: event.tool, codemode: event.codemode }
        const text = await clock.callNote(job === undefined ? call : { ...call, job })
        if (!text) return
        if (event.status === 'completed') event.result = prependToResult(event.result, text)
        else event.error = prependToError(event.error, text)
      } catch (error) {
        report(error)
      }
    })
    await ctx.session.hook('prompt', async event => {
      try {
        const automation = event.metadata?.automation !== undefined
        await clock.onPrompt({ sessionID: event.sessionID, delivery: event.delivery, automation })
      } catch (error) {
        report(error)
      }
    })
    return () => stop.abort()
  },
}

export default plugin
