// The parts of OpenCode 2.4.5's Promise plugin API (`@opencode/plugin`) this adapter uses, typed here so the
// adapter needs no dependency. Sources: packages/plugin/src/promise/{plugin,session,tool,event,storage}.ts and the
// generated event types in packages/client/src/promise/generated/types.ts at tag v2.4.5.

export type ToolContent =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'file'; readonly uri: string; readonly mime: string; readonly name?: string }

export type ToolResult = {
  readonly output?: unknown
  readonly content?: string | readonly ToolContent[]
  readonly metadata?: Readonly<Record<string, unknown>>
}

export type ToolError = { readonly message: string; readonly error?: unknown; readonly metadata?: Readonly<Record<string, unknown>> }

type CallEvent = {
  readonly tool: string
  /** True for a call a Code Mode program made; the program's own `execute` call is the one the model sees. */
  readonly codemode: boolean
  readonly sessionID: string
  readonly id: string
}

export type ExecuteBefore = CallEvent
export type ExecuteAfter = CallEvent &
  ({ readonly status: 'completed'; result: ToolResult } | { readonly status: 'error'; error: ToolError })

export type Delivery = 'steer' | 'queue'

export type SessionPrompt = {
  readonly sessionID: string
  metadata?: Record<string, unknown>
  delivery: Delivery
}

/** `Session.Info` as the API encodes it; times are milliseconds since the epoch. */
export type SessionInfo = {
  readonly id: string
  readonly parentID?: string
  readonly time: { readonly busy?: number; readonly idle?: number }
}

export type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json }

export type PluginContext = {
  readonly event: {
    subscribe(options: { readonly types: readonly string[]; readonly signal: AbortSignal }): AsyncIterable<unknown>
  }
  readonly session: {
    get(input: { sessionID: string }): Promise<SessionInfo>
    synthetic(input: {
      sessionID: string
      text: string
      description?: string
      metadata?: Record<string, unknown>
      delivery?: Delivery
      resume?: boolean
    }): Promise<unknown>
    hook(name: 'prompt', callback: (event: SessionPrompt) => Promise<void> | void): Promise<unknown>
  }
  readonly tool: {
    hook(name: 'execute.before', callback: (event: ExecuteBefore) => Promise<void> | void): Promise<unknown>
    hook(name: 'execute.after', callback: (event: ExecuteAfter) => Promise<void> | void): Promise<unknown>
  }
  readonly storage: {
    get(key: string): Promise<Json | undefined>
    set(key: string, value: Json): Promise<void>
    remove(key: string): Promise<void>
  }
}

export type Plugin = {
  readonly id: string
  readonly setup: (context: PluginContext) => Promise<(() => void) | void>
}

/** The bus events the adapter subscribes to, reduced to the fields it reads. `at` is the event's `created` time. */
export type HostEvent =
  | { readonly type: 'permission.asked'; readonly at: number; readonly requestID: string; readonly callID?: string }
  | { readonly type: 'permission.replied'; readonly at: number; readonly requestID: string }
  | { readonly type: 'execution.started'; readonly at: number; readonly sessionID: string }
  | { readonly type: 'execution.ended'; readonly at: number; readonly sessionID: string; readonly shutdown: boolean }
  | { readonly type: 'step.started'; readonly sessionID: string }
  | { readonly type: 'job.ended'; readonly jobID: string }
  | { readonly type: 'completion.enqueued'; readonly at: number; readonly sessionID: string; readonly jobID: string }
  | { readonly type: 'session.deleted'; readonly sessionID: string }

export const SUBSCRIBED_TYPES = [
  'permission.asked',
  'permission.replied',
  'session.execution.started',
  'session.execution.succeeded',
  'session.execution.failed',
  'session.execution.interrupted',
  'session.step.started',
  'experimental.job.updated',
  'session.inbox.enqueued',
  'session.deleted',
] as const

type Raw = Record<string, unknown>
const isRecord = (value: unknown): value is Raw => typeof value === 'object' && value !== null
const str = (value: unknown) => (typeof value === 'string' ? value : undefined)
const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : undefined)

// A background job's completion message names its job in `metadata`: shells by `jobID`, subagents by `childID`,
// the IDs its `<background-result>` text shows the agent. A user's `!` command has no `jobID` and is not a job.
function completedJob(item: unknown): string | undefined {
  if (!isRecord(item) || item.type !== 'synthetic' || !isRecord(item.payload)) return undefined
  const metadata = item.payload.metadata
  if (!isRecord(metadata)) return undefined
  if (metadata.source === 'shell') return str(metadata.jobID)
  if (metadata.source === 'subagent') return str(metadata.childID)
  return undefined
}

/** Parses a bus event the adapter subscribed to; anything else, or a malformed event, is undefined. */
export function parseEvent(raw: unknown): HostEvent | undefined {
  const at = isRecord(raw) ? num(raw.created) : undefined
  if (!isRecord(raw) || !isRecord(raw.data) || at === undefined) return undefined
  const data = raw.data
  const sessionID = str(data.sessionID)
  switch (raw.type) {
    case 'permission.asked': {
      const requestID = str(data.id)
      if (!requestID) return undefined
      const source = isRecord(data.source) && data.source.type === 'tool' ? str(data.source.id) : undefined
      return { type: 'permission.asked', at, requestID, ...(source ? { callID: source } : {}) }
    }
    case 'permission.replied': {
      const requestID = str(data.requestID)
      return requestID ? { type: 'permission.replied', at, requestID } : undefined
    }
    case 'session.execution.started':
      return sessionID ? { type: 'execution.started', at, sessionID } : undefined
    case 'session.execution.succeeded':
    case 'session.execution.failed':
    case 'session.execution.interrupted':
      return sessionID ? { type: 'execution.ended', at, sessionID, shutdown: data.reason === 'shutdown' } : undefined
    case 'session.step.started':
      return sessionID ? { type: 'step.started', sessionID } : undefined
    case 'experimental.job.updated': {
      const info = data.info
      if (!isRecord(info) || info.status === 'running') return undefined
      const jobID = str(info.id)
      return jobID ? { type: 'job.ended', jobID } : undefined
    }
    case 'session.inbox.enqueued': {
      const jobID = completedJob(data.item)
      return sessionID && jobID ? { type: 'completion.enqueued', at, sessionID, jobID } : undefined
    }
    case 'session.deleted':
      return sessionID ? { type: 'session.deleted', sessionID } : undefined
    default:
      return undefined
  }
}
