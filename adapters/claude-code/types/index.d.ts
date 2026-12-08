/** The turn that ended last in this conversation. */
export type LastTurn = { durationMs: number; endedAt: number }

declare module 'claude-code' {
  interface PluginState {
    'agent-wallclock': { lastTurn: LastTurn | null }
  }
}
