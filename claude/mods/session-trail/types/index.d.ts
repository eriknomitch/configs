export type Summary = { overview: string; trail: string } | null

// basic: the overview only. full: the overview and the trail.
export type Mode = 'basic' | 'full'

declare module 'claude-code' {
  interface PluginState {
    'session-trail': { summary: Summary; mode: Mode }
  }
}
