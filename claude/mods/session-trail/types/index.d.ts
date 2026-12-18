export type Summary = { overview: string; trail: string } | null

// basic: the overview only. full: the overview and the trail.
export type Mode = 'basic' | 'full'

// oneline: the trail on the overview's line. nested: each trail step on its own indented line.
export type View = 'oneline' | 'nested'

// The names /color takes. 'default' is /color reset by the person; null is no /color seen yet.
export type SessionColor = 'red' | 'blue' | 'green' | 'yellow' | 'purple' | 'orange' | 'pink' | 'cyan'

declare module 'claude-code' {
  interface PluginState {
    'session-trail': { summary: Summary; mode: Mode; view: View; color: SessionColor | 'default' | null }
  }
}
