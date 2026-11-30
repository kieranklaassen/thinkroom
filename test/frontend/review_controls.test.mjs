// What a reader reviews with: the dock and its sheets, the highlight legend,
// the selection toolbar and the review popover.
import assert from 'node:assert/strict'
import test, { afterEach, beforeEach, mock } from 'node:test'
import { fakeBrowser, jsx, loadApp, mount } from './component_page.mjs'

const runtime = globalThis.componentPage
const load = loadApp({
  '@inertiajs/react': 'export const router = { reload: (options) => r.reloads.push(options) }',
  '@ruby-native/react': 'export const nativeHaptic = () => ({})',
})
const { MobileDock, MobileSheet, SuggestionSheetList } = await load('components/mobile_dock.tsx')
const { HighlightLegendPanel } = await load('components/highlight_legend_panel.tsx')
const { HIGHLIGHT_COLORS } = await load('editor/text_highlighter/palette.ts')
const { SelectionToolbar } = await load('components/selection_toolbar.tsx')
const { ReviewPopover } = await load('components/review_popover.tsx')

let browser
let mounted
let requests
let answer
beforeEach(() => {
  browser = fakeBrowser()
  mounted = []
  requests = []
  answer = async () => ({ ok: true })
  runtime.reloads = []
  document.body = { style: { overflow: 'auto' } }
  document.querySelector = () => null
  mock.method(console, 'warn', () => {})
  mock.method(globalThis, 'fetch', (url, { method, body }) => {
    requests.push([method, url, JSON.parse(body)])
    return answer()
  })
})
afterEach(() => {
  mounted.forEach((page) => page.unmount())
  mock.restoreAll()
})
const keep = (page) => { mounted.push(page); return page }
const recorder = (...names) => {
  const calls = []
  return { calls, handlers: Object.fromEntries(names.map((name) => [name, (...args) => calls.push([name, ...args])])) }
}
const settled = () => new Promise((resolve) => setImmediate(resolve))

// --- The dock ---

function dock(props = {}) {
  const { calls, handlers } = recorder('onOpen')
  const page = keep(mount(MobileDock, { suggestionCount: 0, commentCount: 0, active: null, ...handlers, ...props }))
  return Object.assign(page, { calls, items: () => page.all('.dock-item').map(({ text }) => text) })
}

test('the dock offers each tool with how many wait in it, and opens the one pressed', () => {
  const page = dock()
  assert.deepEqual(page.items(), ['Suggestions', 'Comments', 'Activity'])
  page.update({ suggestionCount: 1, commentCount: 3 })
  assert.deepEqual(page.items(), ['Suggestions1', 'Comments3', 'Activity'])
  for (const item of page.all('.dock-item')) page.press(item)
  assert.deepEqual(page.calls, [['onOpen', 'suggestions'], ['onOpen', 'comments'], ['onOpen', 'activity']])
})

test('the dock offers reviewers when there are any to ask, even with nothing found', () => {
  const page = dock({ reviewerFindingCount: 0 })
  assert.deepEqual(page.items(), ['Suggestions', 'Comments', 'Reviewers', 'Activity'])
  page.update({ reviewerFindingCount: 4 })
  assert.equal(page.items()[2], 'Reviewers4')
  page.press(page.all('.dock-item')[2])
  assert.deepEqual(page.calls, [['onOpen', 'reviewers']])
})

test('the dock shows which sheet is open', () => {
  const page = dock({ reviewerFindingCount: 0 })
  const kinds = ['suggestions', 'comments', 'reviewers', 'activity']
  for (const active of [...kinds, null]) {
    page.update({ active })
    assert.deepEqual(page.all('.dock-item').map(({ props }) => props['aria-pressed']), kinds.map((kind) => kind === active))
    assert.deepEqual(page.all('.dock-item').map(({ classes }) => classes.includes('is-active')), kinds.map((kind) => kind === active))
  }
})

// --- A sheet ---

function sheet() {
  const { calls, handlers } = recorder('onClose')
  const Page = ({ open, onClose }) => open && jsx(MobileSheet, { title: 'Comments', onClose }, jsx('button', { className: 'inside' }, 'Inside'))
  const page = keep(mount(Page, { open: true, ...handlers }))
  return Object.assign(page, { calls })
}

test('a sheet is named and holds what it was given', () => {
  const page = sheet()
  const named = ['.sheet', '.sheet-close'].map((name) => page.find(name).props['aria-label'])
  assert.deepEqual([...named, page.find('.sheet').props.role], ['Comments', 'Close', 'dialog'])
  assert.equal(page.find('h2').text, 'Comments')
  assert.ok(page.find('.sheet-body').querySelector('.inside'))
})

test('a sheet closes on its button, its backdrop or Escape, and on nothing inside it', () => {
  const page = sheet()
  page.press(page.find('.inside'))
  page.press(page.find('.sheet'))
  browser.emit('keydown', { key: 'Enter' })
  assert.deepEqual(page.calls, [])
  page.press(page.find('.sheet-close'))
  assert.equal(page.calls.length, 1)
  page.press(page.find('.sheet-backdrop'))
  assert.equal(page.calls.length, 2)
  browser.emit('keydown', { key: 'Escape' })
  assert.equal(page.calls.length, 3)
})

test('the page under a sheet does not scroll, and then scrolls as before', () => {
  const page = sheet()
  assert.equal(document.body.style.overflow, 'hidden')
  page.update({ onClose: () => {} })
  assert.equal(document.body.style.overflow, 'hidden')
  page.update({ open: false })
  assert.deepEqual([document.body.style.overflow, browser.listening()], ['auto', 0])
})

test('Escape closes a sheet by the handler it has now, once', () => {
  const page = sheet()
  const later = []
  page.update({ onClose: () => later.push('closed') })
  browser.emit('keydown', { key: 'Escape' })
  assert.deepEqual([page.calls, later], [[], ['closed']])
})

// --- Suggestions in a sheet ---

const suggestion = (key, rest = {}) => ({
  key, authorName: 'Ada', chipKind: 'ai', glyph: null, intent: null, oldText: null, newText: key, canResolve: true, inline: false,
  markerTitle: key, range: null, accept() {}, reject() {}, ...rest,
})
const suggestions = (items, props = {}) => keep(mount(SuggestionSheetList, { items, focusKey: null, ...props }))

test('a sheet with no suggestions says so', () => {
  const page = suggestions([], { onAcceptAll() {} })
  assert.match(page.text(), /No pending suggestions/)
  assert.equal(page.find('button'), undefined)
  page.update({ items: [suggestion('row-1')] })
  assert.doesNotMatch(page.text(), /No pending/)
  assert.equal(page.all('li').length, 1)
})

test('each suggestion is shown up to what a sheet has room for, tracked edits apart', () => {
  const page = suggestions([suggestion('row-1', { oldText: 'o'.repeat(500), newText: 'n'.repeat(500) }), suggestion('inline-1', { inline: true })])
  const length = (selector) => page.find(selector).text.replace('…', '').length
  assert.deepEqual([length('.margin-old'), length('.margin-new')], [160, 400])
  assert.deepEqual(page.all('li').map(({ classes }) => classes.includes('sheet-card--inline')), [false, true])
})

test('accepting or rejecting acts on its own suggestion, once', () => {
  const done = []
  const acting = (key) => suggestion(key, { accept: () => done.push(['accept', key]), reject: () => done.push(['reject', key]) })
  const items = [acting('row-1'), acting('row-2')]
  const page = suggestions(items)
  for (let press = 0; press < 2; press += 1) page.press(page.all('.btn-accept')[0])
  assert.deepEqual(page.all('.btn-reject').map(({ props }) => props.disabled), [true, false])
  page.press(page.all('.btn-reject')[0])
  page.press(page.all('.btn-reject')[1])
  assert.deepEqual(done, [['accept', 'row-1'], ['reject', 'row-2']])
})

test('a suggestion that comes back can be answered again', () => {
  const page = suggestions([suggestion('row-1'), suggestion('row-2')])
  page.press(page.find('.btn-accept'))
  page.update({ items: [suggestion('row-2')] })
  page.update({ items: [suggestion('row-1'), suggestion('row-2')] })
  assert.deepEqual(page.all('.btn-accept').map(({ props }) => props.disabled), [false, false])
})

test('accepting all counts what it will accept, and waits for itself', () => {
  let accepted = 0
  const items = [suggestion('row-1'), suggestion('row-2'), suggestion('row-3', { canResolve: false }), suggestion('inline-1', { inline: true })]
  const page = suggestions(items)
  const button = () => page.find('.accept-all-button')
  assert.equal(button(), undefined)
  page.update({ onAcceptAll: async () => { accepted += 1 } })
  assert.deepEqual([button().text, button().props.disabled], ['Accept all 2', false])
  page.press(button())
  page.update({ acceptingAll: true })
  assert.deepEqual([button().text, button().props.disabled], ['Accepting…', true])
  page.press(button())
  assert.equal(accepted, 1)
})

test('opening on a suggestion brings it into view and marks it, again only for another', () => {
  const page = suggestions([suggestion('row-1'), suggestion('row-2')], { focusKey: 'row-2' })
  const [first, second] = page.all('li')
  const brought = () => page.scrolls.splice(0)
  const focused = () => page.all('.is-focused')
  assert.deepEqual(brought(), [[second, { block: 'nearest' }]])
  assert.deepEqual(focused(), [second])
  page.update({ items: [suggestion('row-1'), suggestion('row-2'), suggestion('row-3')] })
  assert.deepEqual(brought(), [])
  page.update({ focusKey: 'row-1' })
  assert.deepEqual([brought(), focused()], [[[first, { block: 'nearest' }]], [first]])
  page.update({ focusKey: null })
  assert.deepEqual([brought(), focused()], [[], []])
})

test('opening on a suggestion that is gone shows the rest', () => {
  const page = suggestions([suggestion('row-1')], { focusKey: 'row-9' })
  assert.deepEqual([page.scrolls, page.all('li').length], [[], 1])
})

// --- The highlight legend ---

const snippet = (text, from) => ({ text, from, to: from + text.length })
const YELLOW = { color: 'yellow', snippets: [snippet('first', 1), snippet('second', 20)] }
const GREEN = { color: 'green', snippets: [snippet('third', 40)] }
function legend(props = {}) {
  const { calls, handlers } = recorder('onJumpTo')
  const page = keep(mount(HighlightLegendPanel, { groups: [YELLOW, GREEN], names: { yellow: 'Urgent' }, canWrite: true, slug: 'flow', ...handlers, ...props }))
  const input = (at = 0) => page.all('input')[at]
  return Object.assign(page, {
    calls, input,
    shown: () => page.all('input').map(({ props }) => props.value),
    type: (value, at) => page.send(input(at), 'onChange', { target: { value } }),
    leave: (at) => page.send(input(at), 'onBlur'),
    key: (key, at) => { input(at).focus(); return page.send(input(at), 'onKeyDown', { key }) },
  })
}
const renamed = (color, name) => ['PATCH', '/d/flow/highlight_names', { names: { [color]: name } }]

test('a document without highlights has no legend', () => {
  const page = legend({ groups: [] })
  assert.equal(page.find('section'), undefined)
  page.update({ groups: [GREEN] })
  assert.ok(page.find('section'))
})

test('the legend lists each color, its name and its passages, and jumps to the one pressed', () => {
  const page = legend()
  assert.deepEqual(page.all('input').map(({ props }) => [props.value, props.placeholder, props['aria-label']]), [
    ['Urgent', 'Yellow', 'Name for Yellow highlights'], ['', 'Green', 'Name for Green highlights'],
  ])
  const swatch = (color) => HIGHLIGHT_COLORS.find(({ id }) => id === color).swatch
  assert.deepEqual(page.all('.highlight-legend-swatch').map(({ props }) => props.style.background), [swatch('yellow'), swatch('green')])
  assert.ok(page.all('input').every(({ props }) => props.maxLength === 64))
  assert.deepEqual(page.all('.highlight-legend-snippet').map(({ text }) => text), ['first', 'second', 'third'])
  page.press(page.all('.highlight-legend-snippet')[1])
  assert.deepEqual(page.calls, [['onJumpTo', YELLOW.snippets[1]]])
})

test('a reader who may not write sees the names and cannot change them', () => {
  const page = legend({ canWrite: false })
  assert.deepEqual([page.shown(), page.all('input').map(({ props }) => props.disabled)], [['Urgent', ''], [true, true]])
  page.update({ canWrite: true })
  assert.deepEqual(page.all('input').map(({ props }) => props.disabled), [false, false])
})

test('a name is saved when its field is left, trimmed, and kept on show', () => {
  const page = legend()
  page.type('  Later ', 1)
  assert.deepEqual([page.shown(), requests], [['Urgent', '  Later '], []])
  page.leave(1)
  assert.deepEqual([page.shown(), requests], [['Urgent', 'Later'], [renamed('green', 'Later')]])
  page.update({ slug: 'flow' })
  page.leave(1)
  assert.deepEqual([page.shown(), requests.length], [['Urgent', 'Later'], 1])
})

test('names being typed for two colors are kept apart', () => {
  const page = legend()
  page.type('Now', 0)
  page.type('Later', 1)
  page.leave(0)
  assert.deepEqual([page.shown(), requests], [['Now', 'Later'], [renamed('yellow', 'Now')]])
  page.key('Escape', 1)
  assert.deepEqual([page.shown(), requests.length], [['Now', ''], 1])
})

test('Enter saves a name and leaves the field; another key does neither', () => {
  const page = legend()
  page.type('Soon')
  page.key('a')
  assert.deepEqual([requests, page.focused], [[], page.input()])
  page.key('Enter')
  assert.deepEqual([requests, page.focused, page.shown()[0]], [[renamed('yellow', 'Soon')], null, 'Soon'])
})

test('Escape drops what was typed and leaves the field, and the next name is saved', () => {
  const page = legend()
  page.type('Soon')
  page.key('Escape')
  assert.deepEqual([requests, page.focused, page.shown()[0]], [[], null, 'Urgent'])
  page.type('Next')
  page.leave()
  assert.deepEqual(requests, [renamed('yellow', 'Next')])
})

test('an emptied name is taken away, and an unchanged one is not sent', () => {
  const page = legend()
  page.type(' Urgent ')
  page.leave()
  page.type('   ', 1)
  page.leave(1)
  assert.deepEqual([requests, page.shown()], [[], ['Urgent', '']])
  page.type('')
  page.leave()
  assert.deepEqual([requests, page.shown()], [[renamed('yellow', '')], ['', '']])
  page.update({ groups: [YELLOW] })
  assert.deepEqual(page.shown(), [''])
})

test('names changed elsewhere show at once, except over what is being typed', () => {
  const page = legend()
  page.type('Mine')
  page.update({ names: { yellow: 'Theirs', green: 'Done' } })
  assert.deepEqual(page.shown(), ['Mine', 'Done'])
  page.key('Escape')
  assert.deepEqual(page.shown(), ['Theirs', 'Done'])
})

for (const [how, reply] of [['refused', async () => ({ ok: false, status: 500 })], ['lost', async () => { throw new Error('offline') }]]) {
  test(`a name whose saving is ${how} is fetched again; a saved one is not`, async () => {
    const page = legend()
    page.type('Saved')
    page.leave()
    await settled()
    assert.deepEqual(runtime.reloads, [])
    answer = reply
    page.type('Failed')
    page.leave()
    await settled()
    assert.equal(runtime.reloads.length, 1)
    assert.deepEqual(runtime.reloads[0].only, ['highlight_names'])
    assert.equal(runtime.reloads[0].async, true)
    page.update({ names: { yellow: 'Saved' } })
    assert.equal(page.shown()[0], 'Saved')
  })
}

// --- The selection toolbar ---

const PLACE = { x: 30, y: 40 }
function toolbar(props = {}) {
  const pressed = []
  const action = (label, rest) => ({ label, onClick: () => pressed.push(label), ...rest })
  const swatch = (id, rest) => ({ id, label: id, color: `#${id}`, active: false, onClick: () => pressed.push(id), ...rest })
  const page = keep(mount(SelectionToolbar, {
    rootRef: { current: null }, position: PLACE,
    actions: [action('Comment'), action('Improve', { disabled: true, title: 'Not now' })],
    swatches: [swatch('yellow', { active: true, label: 'Urgent' }), swatch('green')], ...props,
  }))
  return Object.assign(page, { pressed, bar: () => page.find('.selection-toolbar') })
}

test('the toolbar offers its actions and colors, and each press does its own', () => {
  const page = toolbar()
  for (const button of page.all('button')) page.press(button)
  assert.deepEqual(page.pressed, ['Comment', 'yellow', 'green'])
  assert.deepEqual(page.all('button').slice(0, 2).map(({ text, props }) => [text, props.disabled, props.title]), [
    ['Comment', undefined, undefined], ['Improve', true, 'Not now'],
  ])
})

test('a color says by its own name whether a press adds or removes it', () => {
  const page = toolbar()
  assert.deepEqual(page.all('.selection-swatch').map(({ props }) => [props['aria-label'], props.title, props['aria-pressed'], props.style.background]), [
    ['Remove Urgent highlight', 'Remove Urgent highlight', true, '#yellow'], ['green', 'green', false, '#green'],
  ])
  assert.deepEqual(page.all('.selection-swatch').map(({ classes }) => classes.includes('is-active')), [true, false])
})

test('the toolbar is there for actions or colors, and gone with neither', () => {
  const page = toolbar({ swatches: undefined })
  assert.equal(page.all('button').length, 2)
  assert.equal(page.find('.selection-toolbar-swatches'), undefined)
  const { actions } = page.props
  page.update({ actions: [], swatches: [{ id: 'red', label: 'Red', color: 'red', active: false, onClick() {} }] })
  assert.equal(page.all('button').length, 1)
  page.update({ actions: [], swatches: [] })
  assert.equal(page.bar(), undefined)
  page.update({ actions })
  assert.ok(page.bar())
})

test('something stands between neighbors only', () => {
  const page = toolbar()
  const between = () => page.all('.selection-toolbar-sep').length
  const kinds = page.bar().children.map(({ type, classes }) => (classes.includes('selection-toolbar-sep') ? 'between' : type))
  assert.deepEqual(kinds, ['button', 'between', 'button', 'between', 'span'])
  page.update({ swatches: page.props.swatches.slice(1) })
  assert.equal(between(), 2)
  page.update({ actions: page.props.actions.slice(1) })
  assert.equal(between(), 1)
  page.update({ actions: [...page.props.actions, { label: 'More', onClick() {} }] })
  page.update({ swatches: [] })
  assert.equal(between(), 1)
  page.update({ actions: [], swatches: [{ id: 'red', label: 'Red', color: 'red', active: false, onClick() {} }] })
  assert.equal(between(), 0)
})

test('the toolbar stands where it was measured to, and cannot be used before', () => {
  const rootRef = { current: null }
  const page = toolbar({ position: null, rootRef })
  assert.equal(rootRef.current, page.bar())
  assert.deepEqual([page.bar().props.inert, page.bar().props.style, page.bar().classes.includes('is-placed')], [true, undefined, false])
  page.update({ position: PLACE })
  assert.deepEqual([page.bar().props.inert, page.bar().props.style, page.bar().classes.includes('is-placed')], [false, { left: 30, top: 40 }, true])
})

test('the toolbar is named, and pressing it keeps the words selected', () => {
  const page = toolbar()
  assert.deepEqual([page.bar().props.role, page.bar().props['aria-label']], ['toolbar', 'Selection actions'])
  assert.ok(page.send(page.find('button'), 'onMouseDown').defaultPrevented)
})

// --- The review popover ---

const passage = (state, author = 'Scout') => ({ from: 1, to: 9, kind: 'ai', attrs: { state, author } })
function popover(props = {}) {
  const { calls, handlers } = recorder('onAdvance', 'onClose')
  const page = keep(mount(ReviewPopover, {
    rootRef: { current: null }, span: passage('pending'), position: PLACE, canReview: true, focusRequest: null, ...handlers, ...props,
  }))
  return Object.assign(page, {
    calls,
    root: () => page.find('.review-popover'),
    buttons: () => page.all('button').map(({ text }) => text),
    action: () => page.find('.review-popover-action'),
  })
}

test('the popover tells whose words these are and how far they are reviewed', () => {
  const page = popover()
  assert.deepEqual([page.root().props.role, page.root().props['aria-label']], ['dialog', 'Review AI text'])
  for (const [state, label, explanation] of [
    ['pending', 'Unreviewed', /mark it reviewed/], ['reviewed', 'Reviewed', /Endorse it/], ['endorsed', 'Endorsed', /done here/],
    ['verbatim', 'AI text', /without a review state/],
  ]) {
    page.update({ span: passage(state) })
    assert.equal(page.root().props['aria-describedby'], page.find('.review-popover-explanation').props.id)
    assert.equal(page.find('.review-popover-author').text, 'Scout · AI')
    assert.equal(page.find('.review-popover-state').text, label)
    assert.match(page.find('.review-popover-explanation').text, explanation)
  }
  page.update({ span: passage('someday', '') })
  assert.equal(page.find('.review-popover-state').text, 'AI text')
  assert.equal(page.find('.review-popover-author').text, 'AI · AI')
})

test('each state offers its next step, and the last one only to be done', () => {
  const page = popover()
  for (const [state, buttons, call] of [
    ['pending', ['Mark reviewed', 'Close'], ['onAdvance', 'reviewed']], ['reviewed', ['Endorse', 'Close'], ['onAdvance', 'endorsed']],
    ['endorsed', ['Done'], ['onClose']], ['verbatim', ['Done'], ['onClose']],
  ]) {
    page.update({ span: passage(state) })
    assert.deepEqual(page.buttons(), buttons)
    page.press(page.action())
    assert.deepEqual(page.calls.splice(0).map(([name, ...rest]) => (name === 'onClose' ? [name] : [name, ...rest])), [call])
  }
})

test('Close closes without reviewing', () => {
  const page = popover()
  page.press(page.find('.review-popover-close'))
  assert.deepEqual(page.calls.map(([name]) => name), ['onClose'])
})

test('a reader who may not review is told so while there is a step left, and can only close', () => {
  const page = popover({ canReview: false })
  assert.deepEqual(page.buttons(), ['Done'])
  assert.ok(page.find('.review-popover-permission'))
  page.press(page.action())
  assert.deepEqual(page.calls.map(([name]) => name), ['onClose'])
  page.update({ span: passage('endorsed') })
  assert.equal(page.find('.review-popover-permission'), undefined)
  page.update({ span: passage('pending'), canReview: true })
  assert.equal(page.find('.review-popover-permission'), undefined)
})

test('opened by key, the popover takes the focus once it has its place, and once only', () => {
  const request = {}
  const page = popover({ position: null, focusRequest: request })
  assert.equal(page.focused, null)
  page.update({ position: PLACE })
  assert.deepEqual([page.focused, page.focusOptions], [page.action(), { preventScroll: true }])
  page.focused = null
  page.update({ span: passage('reviewed') })
  page.update({ position: null })
  page.update({ position: { x: 1, y: 2 } })
  assert.equal(page.focused, null)
  page.update({ focusRequest: {} })
  assert.equal(page.focused, page.action())
})

test('opened by a press, the popover leaves the focus alone', () => {
  const page = popover()
  page.update({ span: passage('reviewed') })
  assert.equal(page.focused, null)
})

test('the popover stands where it was measured to, and cannot be used before', () => {
  const rootRef = { current: null }
  const page = popover({ position: null, rootRef })
  assert.equal(rootRef.current, page.root())
  assert.deepEqual([page.root().props.inert, page.root().props.style, page.root().classes.includes('is-placed')], [true, undefined, false])
  page.update({ position: PLACE })
  assert.deepEqual([page.root().props.inert, page.root().props.style, page.root().classes.includes('is-placed')], [false, { left: 30, top: 40 }, true])
})

test('pressing the popover keeps the place in the text', () => {
  const page = popover()
  assert.ok(page.send(page.action(), 'onMouseDown').defaultPrevented)
})
