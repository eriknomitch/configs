export type Summary = { overview: string; trail: string } | null

declare module 'claude-code' {
  interface PluginState {
    'session-trail': { summary: Summary }
  }
}
