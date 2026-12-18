import type { SessionMessage } from 'claude-code'
import { expect, test } from 'claude-code/testing'

// The test runner has setTimeout; the hooks module's types leave it out.
declare const setTimeout: (fn: () => void, ms: number) => unknown

const BAND = {
  plugin: 'session-trail',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 10,
    bodyColumns: 80,
    scroll: { offset: 0, bodyRows: 10 },
    view: {},
  },
} as const

const TURN = { answer: 'done', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' } as const

const USAGE = { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

// The Haiku call runs after the turn's hook returns, so the band updates later
// in real time; poll the drawing for up to 2 seconds.
const eventually = async (check: () => Promise<boolean>) => {
  for (let i = 0; i < 100; i++) {
    if (await check()) {
      return true
    }
    await sleep(20)
  }
  return false
}

test('a new session shows the box as "Session New" before its first summary, so the bar is always there', async $ => {
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    expect((await ui.find({ type: 'Text', text: /Session/ }))?.text).toBe('Session ')
    expect((await ui.find({ type: 'Text', text: /New/ }))?.text).toBe('New')
    // No separator dangles after "New" while there is no trail yet.
    expect(await ui.find({ type: 'Text', text: /·/ })).toBe(undefined)
    await ui.unmount()
  }
})

const RECENT = [
  { role: 'user', text: 'Find a mod that adds a one-liner about the session', toolUses: [] },
  { role: 'assistant', text: 'Here are four matches.', toolUses: [{ tool: 'mcp__mods__search_mods' }] },
  { role: 'user', text: "Let's create our own", toolUses: [] },
] as unknown as SessionMessage[]

const answer = (text: string) => ({ value: { isAnswered: true, text, usage: USAGE, model: 'haiku' } }) as const

test('after a main-thread turn, Haiku writes the overview and trail from the recent messages and the band shows both', async ($, on) => {
  const prompts: string[] = []

  on('turn.complete', () => ({ text: 'done' }))
  on('ui.log', () => ({ value: undefined }))
  on('store.get', () => ({ value: undefined }))
  on('session.messages', () => ({ value: RECENT }))
  on('model.complete', (_, e) => {
    prompts.push(String(e.prompt))
    // A preamble line and quotes, which the mod must not show.
    return answer('Here you go:\nOVERVIEW: "Custom session-trail mod"\nTRAIL: Using mod-finder for status mod -> Creating a custom mod')
  })

  await $.turn.complete(TURN)

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  const shown = await eventually(async () => (await ui.find({ type: 'Text', text: /Creating a custom mod/ })) !== undefined)

  expect(shown).toBe(true)
  expect((await ui.find({ type: 'Text', text: /session-trail mod/ }))?.text).toBe('Custom session-trail mod')
  expect((await ui.find({ type: 'Text', text: /Creating a custom mod/ }))?.text).toBe(
    'Using mod-finder for status mod -> Creating a custom mod',
  )
  // Haiku saw the conversation, the tool names and that there was no summary yet.
  expect(prompts.length).toBe(1)
  expect(prompts[0]).toContain("user: Let's create our own")
  expect(prompts[0]).toContain('[tools: mcp__mods__search_mods]')
  expect(prompts[0]).toContain('Current overview: (none yet)')
  expect(prompts[0]).toContain('Current trail: (none yet)')
  await ui.unmount()
})

test('a reply without both lines keeps the old summary and logs why', async ($, on) => {
  const logs: string[] = []
  const replies = [
    'OVERVIEW: Custom session-trail mod\nTRAIL: Building the mod',
    'Building the mod -> Styling the band',
  ]

  on('turn.complete', () => ({ text: 'done' }))
  on('ui.log', (_, e) => {
    logs.push(String(e.text))
    return { value: undefined }
  })
  on('store.get', () => ({ value: undefined }))
  on('session.messages', () => ({ value: RECENT }))
  on('model.complete', () => answer(replies.shift() ?? ''))

  await $.turn.complete(TURN)
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await eventually(async () => (await ui.find({ type: 'Text', text: /Building the mod/ })) !== undefined)).toBe(true)

  await $.turn.complete({ ...TURN, turnId: 't2' })
  expect(await eventually(async () => logs.length > 0)).toBe(true)

  expect(logs[0]).toContain('no OVERVIEW or TRAIL line')
  expect((await ui.find({ type: 'Text', text: /Building the mod/ }))?.text).toBe('Building the mod')
  await ui.unmount()
})

test("a subagent's turn does not call Haiku", async ($, on) => {
  let calls = 0

  on('turn.complete', () => ({ text: 'done' }))
  on('session.messages', () => ({ value: [] }))
  on('model.complete', () => {
    calls += 1
    return { value: { isAnswered: true, text: 'x', usage: USAGE, model: 'haiku' } }
  })

  await $.turn.complete({ ...TURN, agentId: 'a1' })
  await sleep(300)

  expect(calls).toBe(0)
})

// A command typed by the person at the terminal's prompt.
const typed = (args: string) =>
  ({ command: 'session-trail', args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } }) as const

const showsTrail = async (ui: { find: (q: { type: string; text: RegExp }) => Promise<unknown> }, trail: RegExp) =>
  (await ui.find({ type: 'Text', text: trail })) !== undefined

test('/session-trail basic hides the trail at once and saves the mode for every session; full brings the trail back', async ($, on) => {
  const saved: unknown[] = []

  on('turn.complete', () => ({ text: 'done' }))
  on('ui.log', () => ({ value: undefined }))
  on('store.get', () => ({ value: undefined }))
  on('store.set', (_, e) => {
    saved.push([e.key, e.value])
    return { value: undefined }
  })
  on('session.messages', () => ({ value: RECENT }))
  on('model.complete', () => answer('OVERVIEW: Custom session-trail mod\nTRAIL: Building the mod'))

  await $.turn.complete(TURN)
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await eventually(() => showsTrail(ui, /Building the mod/))).toBe(true)

  const basic = await $.command.run(typed('basic'))
  // The reply is for the person; Claude never reads it, so no turn or tokens are spent.
  expect(basic.isTextDisplayOnly).toBe(true)
  expect(saved).toEqual([['mode', 'basic']])
  expect(await eventually(async () => !(await showsTrail(ui, /Building the mod/)))).toBe(true)
  expect((await ui.find({ type: 'Text', text: /session-trail mod/ }))?.text).toBe('Custom session-trail mod')
  expect(await ui.find({ type: 'Text', text: /·/ })).toBe(undefined)

  await $.command.run(typed('full'))
  expect(saved.at(-1)).toEqual(['mode', 'full'])
  expect(await eventually(() => showsTrail(ui, /Building the mod/))).toBe(true)
  await ui.unmount()
})

test('settings another session saved apply when this session starts, and the command is registered', async ($, on) => {
  const registered: string[] = []
  const saved: Record<string, string> = { mode: 'basic', view: 'nested' }

  on('store.get', (_, e) => ({ value: saved[e.key] }))
  on('command.register', (_, e) => {
    registered.push(e.name)
    return { value: { command: e.name } }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const status = await $.command.run(typed(''))

  expect(registered).toEqual(['session-trail'])
  expect(status.text).toContain('Session box: basic, nested.')
})

test('an unknown word saves nothing, even next to a known one, and prints the usage', async ($, on) => {
  let writes = 0

  on('store.set', () => {
    writes += 1
    return { value: undefined }
  })

  const reply = await $.command.run(typed('nested compact'))

  expect(reply.text).toContain('Unknown option "compact"')
  expect(reply.text).toContain('Session box: full, oneline.')
  expect(reply.text).toContain('/session-trail full nested')
  expect(writes).toBe(0)
})

test('nested puts the overview, each finished step and the current step on their own lines; oneline joins them again', async ($, on) => {
  const saved: unknown[] = []

  on('turn.complete', () => ({ text: 'done' }))
  on('ui.log', () => ({ value: undefined }))
  on('store.get', () => ({ value: undefined }))
  on('store.set', (_, e) => {
    saved.push([e.key, e.value])
    return { value: undefined }
  })
  on('session.messages', () => ({ value: RECENT }))
  on('model.complete', () =>
    answer('OVERVIEW: Writing session-trail mod\nTRAIL: Created mod · Checked mod docs -> Working on /session-trail skill'),
  )

  await $.turn.complete(TURN)
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await eventually(() => showsTrail(ui, /Created mod/))).toBe(true)

  await $.command.run(typed('nested'))
  expect(saved).toEqual([['view', 'nested']])
  // Each step is its own piece of text, so the band draws it on its own line.
  expect(await eventually(async () => (await ui.find({ type: 'Text', text: /^Created mod$/ })) !== undefined)).toBe(true)
  expect((await ui.find({ type: 'Text', text: /^Checked mod docs$/ }))?.text).toBe('Checked mod docs')
  const current = await ui.find({ type: 'Text', text: /^Working on/ })
  expect(current?.text).toBe('Working on /session-trail skill')
  // The current step stands out by its color alone, not bold.
  expect(current?.props).toEqual(expect.objectContaining({ color: '#5555FF' }))
  expect(current?.props.bold).toBe(undefined)
  // The overview row sits on a lighter grey than the steps, with a rule between them.
  expect((await ui.find({ type: 'Text', text: /session-trail mod/ }))?.props.backgroundColor).toBe('#303030')
  expect((await ui.find({ type: 'Text', text: /^Created mod$/ }))?.props.backgroundColor).toBe('#1e1e1e')
  expect((await ui.find({ type: 'Text', text: /^─+$/ }))?.text.length).toBe('  · Working on /session-trail skill'.length)
  // Its marker is as wide as a finished step's, so the texts line up.
  expect((await ui.find({ type: 'Text', text: /->/ }))?.text.length).toBe('  · '.length)

  // basic still shows the overview alone in the nested view.
  await $.command.run(typed('basic'))
  expect(await eventually(async () => !(await showsTrail(ui, /Created mod/)))).toBe(true)
  expect((await ui.find({ type: 'Text', text: /Writing session-trail mod/ }))?.text).toBe('Writing session-trail mod')

  // Both words in one command; oneline brings back the trail as one piece of text.
  const reply = await $.command.run(typed('full oneline'))
  expect(reply.text).toContain('Session box: full, oneline.')
  expect(saved.slice(-2)).toEqual([['mode', 'full'], ['view', 'oneline']])
  expect(await eventually(async () => (await ui.find({ type: 'Text', text: /^Created mod ·/ })) !== undefined)).toBe(true)
  expect((await ui.find({ type: 'Text', text: /^Created mod ·/ }))?.text).toBe(
    'Created mod · Checked mod docs -> Working on /session-trail skill',
  )
  await ui.unmount()
})

test('the nested box is at most 50 columns wide even when a step is longer and the band has room', async ($, on) => {
  on('turn.complete', () => ({ text: 'done' }))
  on('ui.log', () => ({ value: undefined }))
  on('store.get', (_, e) => ({ value: e.key === 'view' ? 'nested' : undefined }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.messages', () => ({ value: RECENT }))
  on('model.complete', () =>
    answer(`OVERVIEW: Writing session-trail mod\nTRAIL: Created mod · ${'Checked a very long list of things '.repeat(3).trim()} -> Working on it`),
  )

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.turn.complete(TURN)
  const ui = await $.ui.mount({ ...BAND, props: { ...BAND.props, bodyColumns: 200 }, surface: 'terminal' })
  expect(await eventually(async () => (await ui.find({ type: 'Box', key: 'nested' })) !== undefined)).toBe(true)

  // Even with 200 columns free, the box stops at 50; its rule fills the 46 columns inside the border and padding.
  expect((await ui.find({ type: 'Box', key: 'nested' }))?.props.width).toBe(50)
  expect((await ui.find({ type: 'Text', text: /^─+$/ }))?.text.length).toBe(46)
  await ui.unmount()
})

const typedColor = (args: string) => ({ ...typed(args), command: 'color' }) as const

test('/color red draws the border and the Session label in red; /color default puts them back to grey and orange', async ($, on) => {
  on('command.run', { command: 'color' }, () => ({ text: 'ok' }))

  await $.command.run(typedColor('red'))
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await eventually(async () => (await ui.find({ type: 'Box', key: 'oneline' }))?.props.borderColor === '#E5534B')).toBe(true)
  expect((await ui.find({ type: 'Text', text: /^Session $/ }))?.props.color).toBe('#E5534B')

  await $.command.run(typedColor('default'))
  expect(await eventually(async () => (await ui.find({ type: 'Box', key: 'oneline' }))?.props.borderColor === undefined)).toBe(true)
  expect((await ui.find({ type: 'Box', key: 'oneline' }))?.props.borderDimColor).toBe(true)
  expect((await ui.find({ type: 'Text', text: /^Session $/ }))?.props.color).toBe('claude')
  await ui.unmount()
})

test('a bare /color gets one of its 8 colors picked here, so Claude Code and the box show the same one', async ($, on) => {
  const passed: string[] = []
  on('command.run', { command: 'color' }, (_, e) => {
    passed.push(e.args)
    return { text: 'ok' }
  })

  await $.command.run(typedColor(''))
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

  expect(passed.length).toBe(1)
  expect(['red', 'blue', 'green', 'yellow', 'purple', 'orange', 'pink', 'cyan']).toContain(passed[0])
  expect(await eventually(async () => (await ui.find({ type: 'Box', key: 'oneline' }))?.props.borderColor !== undefined)).toBe(true)
  await ui.unmount()
})

const startSession = async (
  $: { session: { start: (e: { cwd: string; surface: 'terminal'; isInteractive: boolean }) => Promise<unknown> } },
  isInteractive: boolean,
) => $.session.start({ cwd: '/', surface: 'terminal', isInteractive })

test('an interactive session with no color gets a random one through /color shortly after it starts', async ($, on) => {
  const passed: string[] = []
  const delays: number[] = []
  // Stands for the engine's timer: it fires at once and records the delay asked for.
  on('clock.after', (_, e) => {
    delays.push(e.ms)
    return { value: undefined }
  })
  on('store.get', () => ({ value: undefined }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.run', { command: 'color' }, (_, e) => {
    passed.push(e.args)
    return { text: 'ok' }
  })

  await startSession($, true)
  expect(delays).toEqual([1000])
  expect(await eventually(async () => passed.length > 0)).toBe(true)
  expect(['red', 'blue', 'green', 'yellow', 'purple', 'orange', 'pink', 'cyan']).toContain(passed[0])
})

test('a headless session, or one that already has a color, runs no /color at start', async ($, on) => {
  let runs = 0
  let timers = 0
  on('clock.after', () => {
    timers += 1
    return { value: undefined }
  })
  on('store.get', () => ({ value: undefined }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.run', { command: 'color' }, () => {
    runs += 1
    return { text: 'ok' }
  })

  await startSession($, false)
  expect(timers).toBe(0)
  expect(runs).toBe(0)

  // An interactive session whose color came back with the transcript (a resume) keeps it.
  await $.command.run(typedColor('green'))
  runs = 0
  await startSession($, true)
  expect(timers).toBe(0)
  expect(runs).toBe(0)
})
