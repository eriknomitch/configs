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
