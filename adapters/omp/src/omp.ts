// The part of omp's extension API this adapter uses (omp 19.4.9, `@oh-my-pi/pi-coding-agent`
// `extensibility/extensions/types.ts`), declared here because each adapter is packaged on its own.
import type { ContentPart } from './format'

export type SessionEntry = { type: string; customType?: string; data?: unknown }

export interface OmpContext {
  sessionManager: { getSessionId(): string; getBranch(): readonly SessionEntry[] }
  /** The agent this session runs; subagents and advisors have `kind: "sub"`. */
  agent: { kind: 'main' | 'sub'; id: string }
  isIdle(): boolean
}

export interface OmpEvents {
  before_agent_start: { reason: 'prompt' | 'revive' }
  agent_start: object
  agent_end: { willContinue?: boolean; awaitingAsyncWork?: boolean }
  tool_call: {
    toolCallId: string
    toolName: string
    /** Set for a call another call made: a tool command inside bash, a tool called from an eval cell. */
    parentToolCallId?: string
  }
  tool_execution_start: { toolCallId: string }
  /** `reason` explains a denial; omp sends `no interactive UI available` when it denied without asking. */
  tool_approval_resolved: { toolCallId: string; approved?: boolean; reason?: string }
  tool_result: {
    toolCallId: string
    toolName: string
    /** Set for a call another call made: a tool command inside bash, a tool called from an eval cell. */
    parentToolCallId?: string
    content: ContentPart[]
    details: unknown
    isError: boolean
  }
  tool_execution_update: { toolCallId: string; partialResult: unknown }
  session_shutdown: object
}

export type CustomMessage = { customType: string; content: string; display: boolean }

export interface OmpResults {
  before_agent_start: { message: CustomMessage } | undefined
  tool_result: { content: ContentPart[] } | undefined
}

type Result<K> = K extends keyof OmpResults ? OmpResults[K] : void

export interface OmpExtensionAPI {
  on<K extends keyof OmpEvents>(event: K, handler: (event: OmpEvents[K], ctx: OmpContext) => Result<K>): void
  appendEntry(customType: string, data: unknown): void
  sendMessage(message: CustomMessage, options: { deliverAs: 'nextTurn' }): void
}
