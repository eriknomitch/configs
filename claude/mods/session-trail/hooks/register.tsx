import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, SessionMessage } from 'claude-code'

import type { Mode, Summary, View } from '../types'

const summary = atom({ plugin: 'session-trail', key: 'summary' } as const, null as Summary)
const mode = atom({ plugin: 'session-trail', key: 'mode' } as const, 'full' as Mode)
const view = atom({ plugin: 'session-trail', key: 'view' } as const, 'oneline' as View)

// Settings are saved in $.store, shared by every session; `mode` and `view` hold this session's copies, which redraw the band.
const MODE_KEY = 'mode'
const VIEW_KEY = 'view'
const isMode = (value: unknown): value is Mode => value === 'basic' || value === 'full'
const isView = (value: unknown): value is View => value === 'oneline' || value === 'nested'

const syncSettings = async ($: EngineInterface) => {
  const savedMode = await $.store.get(MODE_KEY)
  if (isMode(savedMode)) {
    await update($, mode, () => savedMode)
  }
  const savedView = await $.store.get(VIEW_KEY)
  if (isView(savedView)) {
    await update($, view, () => savedView)
  }
}

const USAGE =
  'Use /session-trail with basic (overview only) or full (overview and trail), and oneline (trail on one line) or nested (one step per line), e.g. /session-trail full nested.'

const RECENT_MESSAGES = 16
const MAX_CHARS_PER_MESSAGE = 600
const MAX_FIELD_CHARS = 160
const GREY = '#303030'
// The nested view: the steps sit on a darker grey than the overview row, and the current step is drawn in its own color.
const STEPS_BG = '#1e1e1e'
const CURRENT = '#5555FF'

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

// "A · B -> Working on C" as its finished steps and its current step.
const splitTrail = (trail: string): { done: string[]; now: string | undefined } => {
  const parts = trail.split(' -> ')
  const now = parts.length > 1 ? parts.pop() : undefined
  const done = parts.flatMap(part => part.split(' · ')).map(step => step.trim()).filter(step => step !== '')

  return { done, now }
}

export const register: Register = on => {
  let running: AbortController | null = null

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'session-trail',
      description: 'Session box: overview only (basic) or with the trail (full); trail on one line (oneline) or one step per line (nested)',
      argumentHint: 'basic | full | oneline | nested',
    })
    await syncSettings($)

    return next(e)
  })

  // Answered here, with no Claude turn; the reply is shown to the person and not sent to Claude.
  on('command.run', { command: 'session-trail' }, async ($, e) => {
    const words = e.args.trim().split(/\s+/).filter(word => word !== '')
    const unknown = words.filter(word => !isMode(word) && !isView(word))

    // Nothing is saved unless every word is known, so a typo changes nothing.
    if (words.length > 0 && unknown.length === 0) {
      for (const word of words) {
        if (isMode(word)) {
          await $.store.set(MODE_KEY, word)
          await update($, mode, () => word)
        } else if (isView(word)) {
          await $.store.set(VIEW_KEY, word)
          await update($, view, () => word)
        }
      }

      return { text: `Session box: ${await read($, mode)}, ${await read($, view)}. Saved for every session.`, isTextDisplayOnly: true }
    }

    const note = unknown.length > 0 ? `Unknown option ${unknown.map(word => `"${word}"`).join(', ')}. ` : ''

    return { text: `${note}Session box: ${await read($, mode)}, ${await read($, view)}. ${USAGE}`, isTextDisplayOnly: true }
  })

  on('turn.complete', ($, e, next) => {
    if (e.agentId !== undefined) {
      return next(e)
    }

    // Picks up settings another session saved since this one last read them.
    syncSettings($).catch(err => $.ui.log(`session-trail: ${String(err)}`))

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
    const isNested = (await read($, view)) === 'nested'
    if (e.props.hasSurvey) {
      return next(e)
    }

    const { Box, Text } = $.ui.resolve(e)

    // Before the first summary (a new session, a /clear) the box still shows, as "Session New".
    const label = <Text backgroundColor={GREY} color="claude" bold>Session </Text>
    const overview = <Text backgroundColor={GREY} color="white" bold>{shown?.overview ?? 'New'}</Text>

    if (showTrail && isNested) {
      const { done, now } = splitTrail(shown.trail)
      const lineWidth = Math.max(
        `Session ${shown.overview}`.length,
        ...done.map(step => 4 + step.length),
        now === undefined ? 0 : 4 + now.length,
      )

      return (
        <Box flexGrow={1} justifyContent="flex-end">
          <Box flexDirection="column" borderStyle="round" borderDimColor>
            <Box backgroundColor={GREY} paddingX={1}>
              {label}
              {overview}
            </Box>
            {/* A rule under the overview, as wide as the widest line, sets it apart from the steps. */}
            <Box backgroundColor={STEPS_BG} paddingX={1}>
              <Text backgroundColor={STEPS_BG} dimColor wrap="truncate-end">{'─'.repeat(lineWidth)}</Text>
            </Box>
            {done.map((step, i) => (
              <Box key={`done-${i}`} backgroundColor={STEPS_BG} paddingX={1}>
                <Text backgroundColor={STEPS_BG} dimColor>{'  · '}</Text>
                <Text backgroundColor={STEPS_BG} wrap="truncate-end">{step}</Text>
              </Box>
            ))}
            {now !== undefined && (
              <Box key="now" backgroundColor={STEPS_BG} paddingX={1}>
                {/* ' -> ' is as wide as '  · ', so the current step's text lines up with the steps above it. */}
                <Text backgroundColor={STEPS_BG} color={CURRENT}>{' -> '}</Text>
                <Text backgroundColor={STEPS_BG} color={CURRENT} wrap="truncate-end">{now}</Text>
              </Box>
            )}
          </Box>
        </Box>
      )
    }

    return (
      <Box flexGrow={1} justifyContent="flex-end">
        <Box borderStyle="round" borderDimColor backgroundColor={GREY} paddingX={1}>
          {label}
          {overview}
          {showTrail && <Text backgroundColor={GREY} dimColor> · </Text>}
          {showTrail && <Text backgroundColor={GREY} wrap="truncate-end">{shown.trail}</Text>}
        </Box>
      </Box>
    )
  })
}
