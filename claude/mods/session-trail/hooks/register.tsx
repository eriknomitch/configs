import { atom, read, update } from 'claude-code'
import type { Register, SessionMessage } from 'claude-code'

import type { Summary } from '../types'

const summary = atom({ plugin: 'session-trail', key: 'summary' } as const, null as Summary)

const RECENT_MESSAGES = 16
const MAX_CHARS_PER_MESSAGE = 600
const MAX_FIELD_CHARS = 160
const GREY = '#303030'

const SYSTEM = `You keep a short summary of what a Claude Code session is working on, so the user can glance at it after time away and remember.
Reply with exactly these two lines and nothing else:
OVERVIEW: <what the whole session is for, in 2 to 6 words, like "Custom session-trail mod">
TRAIL: <the steps taken toward it>
Rules for OVERVIEW:
- Name the goal of the whole session, not the latest step.
- Keep the current overview unless the session's goal has clearly changed.
Rules for TRAIL:
- Each step is a short verb phrase, like "Using mod-finder for status mod". Join steps with " -> ".
- Keep the earlier steps of the current trail. Add a step only when the work moved to something new; otherwise reword the last step if it is no longer accurate.
- At most 4 steps and 120 characters. Drop the oldest steps first.
No quotes and no trailing period on either line.`

const describe = (m: SessionMessage): string | null => {
  const text = m.text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim()
  const tools = m.toolUses.map(t => t.tool)
  if (text === '' && tools.length === 0) {
    return null
  }

  const said = text.length > MAX_CHARS_PER_MESSAGE ? `${text.slice(0, MAX_CHARS_PER_MESSAGE)}...` : text
  const used = tools.length > 0 ? ` [tools: ${tools.join(', ')}]` : ''

  return `${m.role}: ${said}${used}`
}

// The text after `NAME:` on its own line of the reply, quotes stripped; '' when absent.
const field = (reply: string, name: string): string => {
  const found = reply.match(new RegExp(`^\\s*${name}:\\s*(.+)$`, 'mi'))?.[1] ?? ''

  return found.trim().replace(/^["']|["']$/g, '').slice(0, MAX_FIELD_CHARS)
}

export const register: Register = on => {
  let running: AbortController | null = null

  on('turn.complete', ($, e, next) => {
    if (e.agentId !== undefined) {
      return next(e)
    }

    running?.abort()
    const stop = new AbortController()
    running = stop

    const refresh = async () => {
      const recent = await $.session.messages({ last: RECENT_MESSAGES })
      if ('deny' in recent) {
        return
      }

      const excerpt = recent.map(describe).filter(s => s !== null).join('\n')
      const current = await read($, summary)
      const reply = await $.model.complete(
        {
          model: 'haiku',
          system: SYSTEM,
          maxTokens: 150,
          prompt: `Current overview: ${current?.overview ?? '(none yet)'}\nCurrent trail: ${current?.trail ?? '(none yet)'}\n\nRecent conversation, oldest first:\n${excerpt}\n\nWrite the two lines.`,
        },
        { signal: stop.signal },
      )

      if (!reply.isAnswered) {
        if (reply.reason !== 'aborted') {
          $.ui.log(`session-trail: Haiku call failed (${reply.reason})`)
        }
        return
      }

      const overview = field(reply.text, 'OVERVIEW')
      const trail = field(reply.text, 'TRAIL')
      if (overview === '' || trail === '') {
        $.ui.log('session-trail: Haiku reply had no OVERVIEW or TRAIL line; kept the old summary')
        return
      }

      await update($, summary, () => ({ overview, trail }), { lasts: 'transcript' })
    }

    refresh().catch(err => $.ui.log(`session-trail: ${String(err)}`))

    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const shown = await read($, summary)
    if (e.props.hasSurvey) {
      return next(e)
    }

    const { Box, Text } = $.ui.resolve(e)

    // Before the first summary (a new session, a /clear) the box still shows, as "Session New".
    return (
      <Box flexGrow={1} justifyContent="flex-end">
        <Box borderStyle="round" borderDimColor backgroundColor={GREY} paddingX={1}>
          <Text backgroundColor={GREY} color="claude" bold>Session </Text>
          <Text backgroundColor={GREY} color="white" bold>{shown?.overview ?? 'New'}</Text>
          {shown !== null && <Text backgroundColor={GREY} dimColor> · </Text>}
          {shown !== null && <Text backgroundColor={GREY} wrap="truncate-end">{shown.trail}</Text>}
        </Box>
      </Box>
    )
  })
}
