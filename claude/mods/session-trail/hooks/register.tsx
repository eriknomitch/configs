import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, SessionMessage } from 'claude-code'

import type { Mode, Summary } from '../types'

const summary = atom({ plugin: 'session-trail', key: 'summary' } as const, null as Summary)
const mode = atom({ plugin: 'session-trail', key: 'mode' } as const, 'full' as Mode)

// The mode is saved in $.store, shared by every session; `mode` holds this session's copy, which redraws the band.
const MODE_KEY = 'mode'
const isMode = (value: unknown): value is Mode => value === 'basic' || value === 'full'

const syncMode = async ($: EngineInterface) => {
  const saved = await $.store.get(MODE_KEY)
  if (isMode(saved)) {
    await update($, mode, () => saved)
  }
}

const USAGE = 'Use /session-trail basic (overview only) or /session-trail full (overview and trail).'

const RECENT_MESSAGES = 16
const MAX_CHARS_PER_MESSAGE = 600
const MAX_FIELD_CHARS = 160
const GREY = '#303030'

const SYSTEM = `You keep a short overview of a Claude Code session, so the user can glance at it after time away and remember what the session has done and where it is now.
Reply with exactly these two lines and nothing else:
OVERVIEW: <what the whole session is for>
TRAIL: <milestones done so far, then the current step>
Rules for OVERVIEW:
- 2 to 6 words starting with a verb ending in -ing, like "Writing session-trail mod".
- Name the goal of the whole session, not the latest step. Keep the current overview unless the session's goal has clearly changed.
Rules for TRAIL:
- Format: <milestone> · <milestone> · <milestone> -> Working on <current step>
- Example: Created mod · UI decisions made · Checked mod docs -> Working on /session-trail skill
- A milestone is a finished piece of work in 2 to 4 words, in the past tense. Leave out commit hashes, file names and single commands; fold small steps into the milestone they belong to.
- Keep the work recorded in the current trail, but rewrite any of its steps that break these rules (a commit hash, a file name, a single command, not past tense). Add a milestone only when a piece of work is finished.
- At most 4 milestones. When there would be more, merge the oldest two into one broader milestone.
- The step in progress, or the one worked on most recently, comes last as "Working on <what>".
- At most 120 characters.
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

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'session-trail',
      description: 'Show the session box as the overview only (basic) or with the trail (full)',
      argumentHint: 'basic | full',
    })
    await syncMode($)

    return next(e)
  })

  // Answered here, with no Claude turn; the reply is shown to the person and not sent to Claude.
  on('command.run', { command: 'session-trail' }, async ($, e) => {
    const asked = e.args.trim()
    if (isMode(asked)) {
      await $.store.set(MODE_KEY, asked)
      await update($, mode, () => asked)
      const what = asked === 'basic' ? 'the overview only' : 'the overview and the trail'

      return { text: `Session box now shows ${what}, in every session.`, isTextDisplayOnly: true }
    }

    const current = await read($, mode)
    const unknown = asked === '' ? '' : `Unknown option "${asked}". `

    return { text: `${unknown}Session box mode: ${current}. ${USAGE}`, isTextDisplayOnly: true }
  })

  on('turn.complete', ($, e, next) => {
    if (e.agentId !== undefined) {
      return next(e)
    }

    // Picks up a mode another session saved since this one last read it.
    syncMode($).catch(err => $.ui.log(`session-trail: ${String(err)}`))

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
    const showTrail = shown !== null && (await read($, mode)) === 'full'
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
          {showTrail && <Text backgroundColor={GREY} dimColor> · </Text>}
          {showTrail && <Text backgroundColor={GREY} wrap="truncate-end">{shown.trail}</Text>}
        </Box>
      </Box>
    )
  })
}
