// The header of a document: its menu, mode, theme, who is here, and whose words these are.
import assert from 'node:assert/strict'
import test, { afterEach, beforeEach } from 'node:test'
import { fakeBrowser, FakeElement, loadApp, mount } from './component_page.mjs'

const runtime = globalThis.componentPage
const load = loadApp({
  '@inertiajs/react': `export const Link = 'a'
    export const router = {}`,
  '@ruby-native/react': 'export const nativeHaptic = () => ({})',
  './ownership_chip': 'export const OwnershipChip = () => null',
  './feedback_button': `export const FeedbackButton = ({ automationEnabled }) => ({
    type: 'button', props: { className: 'feedback', children: automationEnabled ? 'Feedback, uploaded' : 'Feedback' },
  })`,
  './cookies': 'export const setCookie = (...cookie) => r.cookies.push(cookie)',
})
const { HeaderMenu } = await load('components/header_menu.tsx')
const { ModeControl, MODE_SHORTCUTS } = await load('components/mode_control.tsx')
const { ThemePicker, ThemeSwitcher } = await load('components/theme_picker.tsx')
const { PresenceBar } = await load('components/presence_bar.tsx')
const { ProvenanceSummaryChip } = await load('components/provenance_summary.tsx')
const { applyTheme } = await load('lib/theme.ts')
const { getStoredFlag, setStoredFlag } = await load('lib/local_storage.ts')

let browser
let mounted
let narrow
let media
beforeEach(() => {
  browser = fakeBrowser()
  mounted = []
  narrow = false
  media = new Set()
  runtime.cookies = []
  document.body = new FakeElement()
  // The page is narrow where its styles say so too.
  window.matchMedia = (query) => ({
    get matches() { return narrow && query === '(max-width: 48rem)' },
    addEventListener: (type, listener) => media.add({ type, listener }),
    removeEventListener: (type, listener) => media.forEach((entry) => {
      if (entry.type === type && entry.listener === listener) media.delete(entry)
    }),
  })
})
afterEach(() => mounted.forEach((page) => page.unmount()))
const keep = (page) => { mounted.push(page); return page }
const recorder = (...names) => {
  const calls = []
  return { calls, handlers: Object.fromEntries(names.map((name) => [name, (...args) => calls.push([name, ...args])])) }
}
const elsewhere = () => Object.assign(new FakeElement(), { type: 'main', props: {} })
const resize = (to) => { narrow = to; media.forEach(({ type, listener }) => { if (type === 'change') listener() }) }

/** Presses outside, as a pointer does: down first. */
const pressOutside = () => browser.emit('mousedown', { target: elsewhere() })

// What every header popover does. `use` is a press that belongs to it.
function closing(name, { open, trigger, popover, use }) {
  test(`${name} opens and closes by its own button`, () => {
    const page = open()
    assert.equal(page.find(popover), undefined)
    for (const expanded of [true, false]) {
      browser.emit('mousedown', { target: page.find(trigger) })
      page.press(page.find(trigger))
      assert.equal(Boolean(page.find(popover)), expanded)
      assert.equal(page.find(trigger).props['aria-expanded'], expanded)
    }
  })

  test(`${name} closes on Escape or a press elsewhere, and hears nothing while closed`, () => {
    const page = open()
    const quiet = browser.listening()
    for (const close of [() => browser.emit('keydown', { key: 'Escape' }), pressOutside]) {
      page.press(page.find(trigger))
      browser.emit('keydown', { key: 'a' })
      browser.emit('mousedown', { target: page.find(popover).children[0] })
      assert.ok(page.find(popover))
      close()
      assert.equal(page.find(popover), undefined)
      assert.equal(browser.listening(), quiet)
    }
  })

  test(`${name} covers a narrow page, stays open when used and closes on its backdrop`, () => {
    const page = open()
    page.press(page.find(trigger))
    assert.equal(page.find('.share-backdrop'), undefined)
    resize(true)
    const inside = use(page)
    browser.emit('mousedown', { target: inside })
    page.press(inside)
    assert.ok(page.find('.share-backdrop'))
    page.press(page.find('.share-backdrop'))
    assert.equal(page.find(popover), undefined)
    page.press(page.find(trigger))
    assert.ok(page.find('.share-backdrop'))
    resize(false)
    assert.deepEqual([page.find('.share-backdrop'), Boolean(page.find(popover))], [undefined, true])
    page.unmount()
    assert.equal(media.size, 0)
  })
}

for (const [name, open, trigger, popover, label, role] of [
  ['the document menu', () => headerMenu(), '.header-menu-trigger', '.header-menu-popover', ['More options', 'Document options'], 'dialog'],
  ['the mode control', () => modeControl(), '.mode-control-trigger', '.mode-control-popover', ['Mode: Edit', 'Editor mode'], 'listbox'],
  ['the theme switcher', () => switcher(), '.theme-trigger', '.theme-popover', ['Change theme', 'Document theme'], 'dialog'],
]) {
  test(`${name} and its button are named, and the button says what it opens`, () => {
    const page = open()
    page.press(page.find(trigger))
    assert.deepEqual([page.find(trigger), page.find(popover)].map(({ props }) => props['aria-label']), label)
    assert.deepEqual([page.find(trigger).props['aria-haspopup'], page.find(popover).props.role], [role, role])
  })
}

// --- The document menu ---

const UNOWNED = { yours: false, claimed: false, claimable: false, link_access: 'edit' }
function headerMenu(props = {}) {
  const { calls, handlers } = recorder('onChangeTheme', 'onTogglePanel', 'onToggleFocus')
  const page = keep(mount(HeaderMenu, {
    theme: 'proof', panelOpen: false, focusMode: false, slug: 'flow', ownership: UNOWNED, claimerName: 'Ada', account: null,
    feedbackAutomationEnabled: false, ...handlers, ...props,
  }))
  return Object.assign(page, { calls })
}
closing('the document menu', {
  open: headerMenu, trigger: '.header-menu-trigger', popover: '.header-menu-popover', use: (page) => page.find('.header-menu-item'),
})

test('the document menu tells which views are on, and a press turns only its own view', () => {
  const page = headerMenu()
  page.press(page.find('.header-menu-trigger'))
  const views = () => page.all('.header-menu-item').map(({ text, props }) => [text, props['aria-pressed']])
  assert.deepEqual(views(), [['Side panel⌘\\', false], ['Suggestion focus⌘.', false]])
  page.update({ panelOpen: true })
  assert.deepEqual(views(), [['✓Side panel⌘\\', true], ['Suggestion focus⌘.', false]])
  page.update({ panelOpen: false, focusMode: true })
  assert.deepEqual(views(), [['Side panel⌘\\', false], ['✓Suggestion focus⌘.', true]])
  for (const item of page.all('.header-menu-item')) page.press(item)
  assert.deepEqual(page.calls.map(([name]) => name), ['onTogglePanel', 'onToggleFocus'])
  assert.ok(page.find('.header-menu-popover'))
})

test('the document menu offers the themes, staying open with the focus where it was', () => {
  const page = headerMenu({ theme: 'whitey' })
  page.press(page.find('.header-menu-trigger'))
  assert.equal(page.focused, null)
  assert.equal(page.find('.is-active').querySelector('.theme-label').text, 'Whitey')
  page.press(page.find('.theme-option'))
  assert.deepEqual(page.calls, [['onChangeTheme', 'proof']])
  assert.ok(page.find('.header-menu-popover'))
})

test('the document menu groups are named, and Help offers feedback as it will be handled', () => {
  const page = headerMenu()
  page.press(page.find('.header-menu-trigger'))
  const names = () => page.all('.header-menu-group').map((group) => {
    const label = group.children.find(({ props }) => props.id === group.props['aria-labelledby'])
    return label?.text
  })
  assert.deepEqual(names(), ['View', 'Help'])
  assert.ok(page.all('.header-menu-group').every(({ props }) => props.role === 'group'))
  assert.equal(page.find('.feedback').text, 'Feedback')
  page.update({ feedbackAutomationEnabled: true })
  assert.equal(page.find('.feedback').text, 'Feedback, uploaded')
})

// --- The mode control ---

function modeControl(props = {}) {
  const { calls, handlers } = recorder('onChange')
  return Object.assign(keep(mount(ModeControl, { mode: 'edit', ...handlers, ...props })), { calls })
}
closing('the mode control', {
  open: modeControl, trigger: '.mode-control-trigger', popover: '.mode-control-popover', use: (page) => page.find('.mode-control-popover'),
})

test('the mode control names the mode it is in, closed and open', () => {
  const page = modeControl()
  for (const [mode, label] of [['edit', 'Edit'], ['suggest', 'Suggest'], ['comment', 'Comment'], ['read', 'Read']]) {
    page.update({ mode })
    const trigger = page.find('.mode-control-trigger')
    assert.match(trigger.text, new RegExp(`^${label} mode`))
    assert.equal(trigger.props['aria-label'], `Mode: ${label}`)
    page.press(trigger)
    const selected = page.all('.mode-control-option').filter(({ props }) => props['aria-selected'])
    assert.deepEqual(selected.map((option) => option.querySelector('.mode-control-option-label').text), [label])
    assert.equal(selected[0].props.title, trigger.props.title)
    assert.deepEqual(page.all('.mode-control-option').filter((option) => option.querySelector('.mode-control-option-check').text !== ''), selected)
    assert.equal(selected[0].querySelector('.mode-control-option-check').text, '✓')
    assert.equal(page.all('.is-active').length, 1)
    page.press(trigger)
  }
})

test('choosing a mode asks for it and closes', () => {
  const page = modeControl()
  for (const label of ['Edit', 'Suggest', 'Comment', 'Read']) {
    page.press(page.find('.mode-control-trigger'))
    page.press(page.all('.mode-control-option').find((option) => option.querySelector('.mode-control-option-label').text === label))
    assert.equal(page.find('.mode-control-popover'), undefined)
  }
  assert.deepEqual(page.calls, ['edit', 'suggest', 'comment', 'read'].map((mode) => ['onChange', mode]))
})

test('each mode shows the key that chooses it', () => {
  const page = modeControl()
  page.press(page.find('.mode-control-trigger'))
  const shown = page.all('.mode-control-option').map((option) => {
    const key = option.querySelector('kbd')
    const digit = key.text.replace('⌘', '')
    assert.equal(key.props['aria-label'], `Command or Control ${digit}`)
    return [`Digit${digit}`, option.querySelector('.mode-control-option-label').text.toLowerCase()]
  })
  assert.deepEqual(shown, [['Digit1', 'edit'], ['Digit2', 'suggest'], ['Digit3', 'comment'], ['Digit4', 'read']])
  assert.deepEqual(Object.fromEntries(shown), { ...MODE_SHORTCUTS })
  assert.ok(page.all('.mode-control-option').every(({ props }) => props.role === 'option'))
})

test('a mode this page does not offer is shown, cannot be chosen, and says so', () => {
  const page = modeControl({ mode: 'read', availableModes: ['comment', 'read'] })
  page.press(page.find('.mode-control-trigger'))
  const options = page.all('.mode-control-option')
  assert.deepEqual(options.map(({ props }) => props.disabled), [true, true, false, false])
  assert.deepEqual(options.map(({ props }) => /cannot use (\w+) mode/.exec(props.title)?.[1]), ['Edit', 'Suggest', undefined, undefined])
  for (const option of options) page.press(option)
  assert.deepEqual(page.calls[0], ['onChange', 'comment'])
  assert.ok(page.calls.every(([, mode]) => ['comment', 'read'].includes(mode)))
})

test('a locked mode control does not open and says why', () => {
  const page = modeControl({ locked: true })
  const trigger = () => page.find('.mode-control-trigger')
  page.press(trigger())
  assert.equal(page.find('.mode-control-popover'), undefined)
  assert.match(trigger().props.title, /disabled on the demo/)
  page.update({ lockedReason: 'Not yet.' })
  assert.equal(trigger().props.title, 'Not yet.')
  page.update({ locked: false })
  assert.doesNotMatch(trigger().props.title, /Not yet|demo/)
})

// --- The theme ---

function switcher(props = {}) {
  const { calls, handlers } = recorder('onChange', 'onOpenChange')
  return Object.assign(keep(mount(ThemeSwitcher, { theme: 'proof', ...handlers, ...props })), { calls })
}
closing('the theme switcher', {
  open: switcher, trigger: '.theme-trigger', popover: '.theme-popover', use: (page) => page.find('.theme-shortcut'),
})

test('the theme switcher opens on the theme in use, without moving the page', () => {
  const page = switcher({ theme: 'whitey' })
  page.press(page.find('.theme-trigger'))
  assert.match(page.focused.text, /Whitey/)
  assert.deepEqual(page.focusOptions, { preventScroll: true })
  page.focused = null
  page.update({ theme: 'whitey' })
  assert.equal(page.focused, null)
})

test('choosing a theme asks for it, closes, and gives the focus back', () => {
  const page = switcher()
  page.press(page.find('.theme-trigger'))
  page.press(page.all('.theme-option')[1])
  assert.deepEqual(page.calls.filter(([name]) => name === 'onChange'), [['onChange', 'whitey']])
  assert.equal(page.find('.theme-popover'), undefined)
  assert.equal(page.focused, page.find('.theme-trigger'))
  assert.deepEqual(page.focusOptions, { preventScroll: true })
})

test('Escape gives the focus back to the theme button; a press elsewhere keeps what was pressed', () => {
  const page = switcher()
  page.press(page.find('.theme-trigger'))
  pressOutside()
  assert.match(page.focused.text, /Thinkroom/)
  page.press(page.find('.theme-trigger'))
  browser.emit('keydown', { key: 'Escape' })
  assert.equal(page.focused, page.find('.theme-trigger'))
})

test('the page is told when the theme switcher opens and closes, by whichever handler it has now', () => {
  const page = switcher()
  page.press(page.find('.theme-trigger'))
  page.press(page.find('.theme-trigger'))
  assert.deepEqual(page.calls.map(([, open]) => open), [false, true, false])
  const later = []
  page.update({ onOpenChange: (open) => later.push(open) })
  page.press(page.find('.theme-trigger'))
  assert.equal(later.at(-1), true)
  assert.equal(page.calls.length, 3)
})

function picker(props = {}) {
  const calls = []
  const page = keep(mount(ThemePicker, { theme: 'proof', onChange: (theme) => { calls.push(theme); page.update({ theme }) }, ...props }))
  const options = () => page.all('.theme-option')
  return Object.assign(page, {
    calls, options,
    key: (at, key) => page.send(options()[at], 'onKeyDown', { key }),
    checked: () => options().map(({ props }) => props['aria-checked']),
  })
}

test('one theme is checked and reached by Tab', () => {
  const page = picker()
  const group = page.find('.theme-picker')
  assert.deepEqual([group.props.role, group.props['aria-label']], ['radiogroup', 'Theme'])
  for (const [theme, checked] of [['proof', [true, false]], ['whitey', [false, true]]]) {
    page.update({ theme })
    assert.deepEqual(page.checked(), checked)
    assert.deepEqual(page.options().map(({ props }) => props.tabIndex === 0), checked)
    assert.deepEqual(page.options().map((option) => option.querySelector('.theme-check').text), checked.map((on) => (on ? '✓' : '')))
    assert.deepEqual(page.options().map(({ classes }) => classes.includes('is-active')), checked)
  }
})

test('arrows, Home and End choose a theme and move to it, around the ends', () => {
  const page = picker()
  for (const [from, key, to] of [
    [0, 'ArrowDown', 1], [1, 'ArrowDown', 0], [0, 'ArrowRight', 1], [1, 'ArrowRight', 0], [0, 'ArrowUp', 1],
    [1, 'ArrowUp', 0], [0, 'ArrowLeft', 1], [1, 'ArrowLeft', 0], [0, 'End', 1], [1, 'Home', 0],
  ]) {
    page.focusOptions = null
    assert.ok(page.key(from, key).defaultPrevented)
    assert.equal(page.calls.at(-1), ['proof', 'whitey'][to], `${key} from ${from}`)
    assert.equal(page.focused, page.options()[to])
    assert.deepEqual(page.focusOptions, { preventScroll: true })
  }
})

test('any other key on a theme is left alone', () => {
  const page = picker()
  for (const key of ['Enter', ' ', 'Tab', 'a']) assert.ok(!page.key(0, key).defaultPrevented)
  assert.deepEqual([page.calls, page.focused], [[], null])
})

test('a theme picker takes the focus only when asked to', () => {
  const page = picker()
  assert.equal(page.focused, null)
  page.update({ autoFocus: true })
  assert.equal(page.focused, page.options()[0])
})

// The page a theme is applied to: each block's top by theme, 20 high.
const HEADER_BOTTOM = 50
function themed({ blocks, header = true, editor = true, stored = new Map() }) {
  const happened = []
  const theme = () => document.documentElement.dataset.theme ?? 'proof'
  const at = ([tag, tops]) => ({ tag, getBoundingClientRect: () => ({ top: tops[theme()], bottom: tops[theme()] + 20 }) })
  const elements = blocks.map(at)
  const found = {
    '.doc-header': header && { getBoundingClientRect: () => ({ bottom: HEADER_BOTTOM }) },
    editor: editor && { querySelectorAll: (list) => elements.filter(({ tag }) => list.split(', ').includes(tag)) },
  }
  document.querySelector = (selector) => found[selector.includes('ProseMirror') ? 'editor' : selector] || null
  window.scrollBy = (options) => happened.push(['scroll', theme(), options])
  window.dispatchEvent = ({ type }) => happened.push([type, theme()])
  storage({ setItem: (key, value) => stored.set(key, value) })
  return { happened, stored, apply: (name) => { applyTheme(name); return happened.splice(0) } }
}
const storage = (value) => Object.defineProperty(globalThis, 'localStorage', { value, configurable: true, writable: true })
const TALLER = [['p', { proof: -100, whitey: -120 }], ['p', { proof: 20, whitey: 10 }], ['h2', { proof: 40, whitey: 70 }], ['p', { proof: 90, whitey: 95 }]]

test('a theme shows at once and is kept for the next visit', () => {
  const page = themed({ blocks: [] })
  page.apply('whitey')
  assert.equal(document.documentElement.dataset.theme, 'whitey')
  assert.deepEqual(runtime.cookies, [['proof_theme', 'whitey']])
  assert.deepEqual([...page.stored], [['proof:theme', 'whitey']])
})

test('changing theme keeps the first line in view below the header where it was, then has the page measure again', () => {
  const page = themed({ blocks: TALLER })
  assert.deepEqual(page.apply('whitey'), [['scroll', 'whitey', { top: 30, behavior: 'instant' }], ['resize', 'whitey']])
})

test('changing theme scrolls nothing when no text is in view', () => {
  for (const layout of [
    { blocks: [['p', { proof: -100, whitey: -90 }], ['p', { proof: 800, whitey: 900 }]] },
    { blocks: [['span', { proof: 100, whitey: 130 }]] },
    { blocks: TALLER, editor: false },
  ]) {
    document.documentElement.dataset = {}
    const page = themed(layout)
    assert.deepEqual(page.apply('whitey'), [['resize', 'whitey']])
  }
})

test('without a header, text at the top of the window stays where it was', () => {
  const page = themed({ blocks: TALLER, header: false })
  assert.equal(page.apply('whitey')[0][2].top, -10)
})

test('every kind of block can hold the page still', () => {
  for (const tag of ['p', 'h1', 'h2', 'h3', 'h4', 'pre', 'li', 'figure']) {
    document.documentElement.dataset = {}
    const page = themed({ blocks: [[tag, { proof: 100, whitey: 105 }]] })
    assert.equal(page.apply('whitey')[0][2]?.top, 5, tag)
  }
})

test('a theme is applied and kept as a cookie when the browser stores nothing', () => {
  themed({ blocks: [] })
  storage({ setItem() { throw new Error('denied') } })
  applyTheme('whitey')
  assert.equal(document.documentElement.dataset.theme, 'whitey')
  assert.deepEqual(runtime.cookies, [['proof_theme', 'whitey']])
})

// --- Remembered choices ---

test('a remembered choice reads back as it was set, and falls back when never set', () => {
  const kept = new Map()
  storage({ getItem: (key) => kept.get(key) ?? null, setItem: (key, value) => kept.set(key, String(value)) })
  assert.deepEqual([getStoredFlag('panel', true), getStoredFlag('panel', false)], [true, false])
  for (const value of [true, false]) {
    setStoredFlag('panel', value)
    assert.deepEqual([getStoredFlag('panel', !value), getStoredFlag('panel', value)], [value, value])
  }
  assert.equal(getStoredFlag('focus', true), true)
})

test('a choice stored by an earlier visit is still read', () => {
  storage({ getItem: (key) => ({ on: '1', off: '0' })[key] ?? null })
  assert.deepEqual([getStoredFlag('on', false), getStoredFlag('off', true)], [true, false])
})

test('a browser that stores nothing gives the fallback and does not fail', () => {
  const denied = () => { throw new Error('denied') }
  storage({ getItem: denied, setItem: denied })
  setStoredFlag('panel', true)
  assert.deepEqual([getStoredFlag('panel', true), getStoredFlag('panel', false)], [true, false])
})

// --- Who is here ---

const human = (clientId, name = `Person ${clientId}`) => ({ clientId, name, color: `color-${clientId}` })
function presence(props = {}) {
  const { calls, handlers } = recorder('onFollow')
  return Object.assign(keep(mount(PresenceBar, { humans: [], agents: [], ...handlers, ...props })), { calls })
}

test('with no one else here the bar is there but says nothing', () => {
  const page = presence()
  const bar = () => page.find('.presence-bar')
  assert.deepEqual([bar().text, bar().props['aria-hidden'], bar().props['aria-label'], bar().props['data-empty']], ['', true, undefined, ''])
  page.update({ humans: [human(1), human(2)], agents: [{ id: 1, agent_name: 'Scout' }] })
  assert.deepEqual([bar().props['aria-hidden'], bar().props['aria-label'], bar().props['data-empty']], [undefined, '3 collaborators present', undefined])
})

test('people show as their initials in their color, with their whole name to assistive technology', () => {
  const page = presence({ humans: [human(1, 'Quiet Falcon'), human(2, ' ada'), human(3, 'the  red fox')] })
  assert.deepEqual(page.all('.presence-avatar--human').map(({ text, props }) => [text, props.style.background, props['aria-label'], props.title]), [
    ['QF', 'color-1', 'Follow Quiet Falcon', 'Follow Quiet Falcon'],
    ['A', 'color-2', 'Follow  ada', 'Follow  ada'],
    ['TR', 'color-3', 'Follow the  red fox', 'Follow the  red fox'],
  ])
})

test('a press follows that person, and the one followed says so and can be let go', () => {
  const page = presence({ humans: [human(1, 'Ada'), human(2, 'Bo')] })
  assert.equal(page.find('.presence-following'), undefined)
  page.press(page.all('.presence-avatar--human')[1])
  page.update({ followingClientId: 2 })
  const [ada, bo] = page.all('.presence-avatar--human')
  assert.deepEqual([ada, bo].map(({ props }) => props['aria-pressed']), [false, true])
  assert.deepEqual([bo.props.title, bo.props['aria-label'], bo.classes.includes('is-following')], ['Stop following Bo', 'Stop following Bo', true])
  assert.ok(!ada.classes.includes('is-following'))
  assert.equal(page.find('.presence-following').text, 'Following Bo')
  page.press(bo)
  assert.deepEqual(page.calls, [['onFollow', 2], ['onFollow', 2]])
})

test('a crowd shows the first five people, or three on a compact page, and how many more', () => {
  const page = presence({ humans: [1, 2, 3, 4, 5].map((id) => human(id)) })
  const shown = () => [page.all('.presence-avatar--human').map(({ props }) => props.title.at(-1)).join(''), page.find('.presence-overflow')?.text]
  assert.deepEqual(shown(), ['12345', undefined])
  page.update({ humans: [1, 2, 3, 4, 5, 6].map((id) => human(id)) })
  assert.deepEqual(shown(), ['12345', '+1'])
  page.update({ humans: [1, 2, 3, 4, 5, 6, 7].map((id) => human(id)) })
  assert.deepEqual(shown(), ['12345', '+2'])
  assert.equal(page.find('.presence-overflow').props.title, '2 more')
  page.update({ compact: true })
  assert.deepEqual(shown(), ['123', '+4'])
  assert.ok(page.find('.presence-bar--compact'))
  page.update({ followingClientId: 7 })
  assert.equal(page.find('.presence-following').text, 'Following Person 7')
})

test('agents are named, counted, and cannot be followed', () => {
  const page = presence({ agents: [{ id: 1, agent_name: 'Scout' }] })
  assert.equal(page.find('.presence-agent-name').text, 'Scout')
  assert.match(page.find('.presence-agent').props.title, /Scout — agent/)
  assert.deepEqual([page.all('button'), page.find('.presence-count')], [[], undefined])
  page.update({ humans: [human(1)] })
  assert.equal(page.find('.presence-count').text, '2 here')
})

test('a presence bar with nothing to follow by does not fail on a press', () => {
  const page = presence({ humans: [human(1)], onFollow: undefined })
  page.press(page.find('.presence-avatar--human'))
})

// --- Whose words these are ---

const words = (chars, kind, state) => ({ chars, kind, state })
function summary(props = {}) {
  const { calls, handlers } = recorder('onNavigate')
  return Object.assign(keep(mount(ProvenanceSummaryChip, {
    spans: [words(60, 'human'), words(30, 'ai', 'pending'), words(10, 'ai', 'reviewed')], ready: true, ...handlers, ...props,
  })), { calls })
}

test('the summary tells each share of the words, seen and spoken', () => {
  const page = summary()
  assert.deepEqual(page.all('button').map(({ text, props }) => [text, props['aria-label']]), [
    ['60% human', 'Find next human text (60%)'], ['40% AI', 'Find next AI text (40%)'], ['30% unreviewed', 'Find next unreviewed text (30%)'],
  ])
  page.update({ spans: [] })
  assert.deepEqual(page.all('button').map(({ text }) => text), ['0% human', '0% AI', '0% unreviewed'])
})

test('a share finds its own text, and tells a key from a press', () => {
  const page = summary()
  const buttons = page.all('button')
  buttons.forEach((button, index) => page.send(button, 'onClick', { detail: index === 1 ? 0 : 1 }))
  assert.deepEqual(page.calls, [
    ['onNavigate', 'human', buttons[0], false], ['onNavigate', 'ai', buttons[1], true], ['onNavigate', 'unreviewed', buttons[2], false],
  ])
})

test('until the text is ready nothing can be found', () => {
  const page = summary({ ready: false })
  assert.deepEqual(page.all('button').map(({ props }) => props.disabled), [true, true, true])
  page.update({ ready: true })
  assert.deepEqual(page.all('button').map(({ props }) => props.disabled), [false, false, false])
})
