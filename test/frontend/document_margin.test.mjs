import assert from 'node:assert/strict'
import test, { afterEach, beforeEach, mock } from 'node:test'
import { Schema } from '@milkdown/kit/prose/model'
import { EditorState } from '@milkdown/kit/prose/state'
import { fakeBrowser, loadApp, mount } from './component_page.mjs'

// The highlights the page would paint, by name, as the text they cover.
const painted = new Map()
globalThis.CSS = { highlights: painted }
globalThis.Highlight = class { constructor(...ranges) { this.ranges = ranges } }
const highlighted = (name) => painted.get(name)?.ranges.map(({ from, to }) => [from, to]) ?? []

const load = loadApp({
  '@ruby-native/react': 'export const nativeHaptic = () => ({})',
  '../lib/scroll_to_selection': 'export const dispatchIntoView = (view, tr) => view.dispatch(tr)',
})
const { MarginAnnotations } = await load('components/margin_annotations.tsx')
const { CommentsPanel } = await load('components/comments_panel.tsx')
const { ActivityPanel } = await load('components/activity_panel.tsx')

let browser
let mounted
beforeEach(() => {
  browser = fakeBrowser()
  mounted = []
  painted.clear()
  document.createRange = () => ({ setStart(_node, at) { this.from = at }, setEnd(_node, at) { this.to = at } })
  mock.timers.enable({ apis: ['setTimeout'] })
})
afterEach(() => {
  mounted.forEach((page) => page.unmount())
  mock.timers.reset()
})
const keep = (page) => { mounted.push(page); return page }
const recorder = (...names) => {
  const calls = []
  return { calls, handlers: Object.fromEntries(names.map((name) => [name, (...args) => calls.push([name, ...args])])) }
}

// --- The margin: text position n is n * 10 below the top of the margin. ---

const schema = new Schema({ nodes: { doc: { content: 'paragraph+' }, paragraph: { content: 'text*' }, text: {} } })
const DOC = schema.node('doc', null, [schema.node('paragraph', null, schema.text('x'.repeat(100)))])
const END = 1010
const MARGIN_TOP = 500

const suggestion = (name, at, rest = {}) => ({
  key: name, authorName: 'Ada', chipKind: 'ai', glyph: null, intent: null, oldText: null, newText: name,
  canResolve: true, inline: false, markerTitle: name, range: at === null ? null : { from: at, to: at + 2 }, ...rest,
})
const comment = (id, rest = {}) => ({
  id, author_name: 'Bo', author_kind: 'human', body: `comment ${id}`, anchor_text: 'quoted', resolved: false,
  created_at: '2026-01-01T00:00:00Z', ...rest,
})
const finding = (id, rest = {}) => ({
  id, reviewer_key: 'pack/hook', question_id: 'weak', scope: 'phrase', quote: `quote ${id}`, probability: 0.8, note: `note ${id}`, ...rest,
})

function margin({ suggestions = [], comments = {}, findings = {}, ...rest } = {}) {
  let state = EditorState.create({ doc: DOC })
  const editor = { gone: false, unmeasured: false, shift: 0, measures: 0, dom: { offsetWidth: 600, offsetHeight: 1000 } }
  const view = {
    dom: editor.dom,
    get state() { return state },
    dispatch: (tr) => { state = state.apply(tr) },
    domAtPos: (pos) => ({ node: null, offset: pos }),
    coordsAtPos(pos) {
      editor.measures += 1
      if (editor.unmeasured || pos > DOC.content.size) throw new RangeError('no such position')
      return { top: MARGIN_TOP + pos * 10 + editor.shift }
    },
  }
  const handle = { editor: { action(run) { if (editor.gone) throw new Error('gone'); return run({ get: () => view }) } } }
  const { calls, handlers } = recorder('onResolveComment', 'onJumpToComment', 'onHoverComment', 'onCommentMarkerSelect', 'onMarkerSelect')
  const found = recorder('onJumpTo', 'onHover', 'onDismiss', 'onMarkerSelect')
  const heights = {}
  const source = (extra = {}, byPos = findings) => ({
    paragraphs: Object.entries(byPos).map(([pos, list], index) => ({ pos: Number(pos), index, findings: list })),
    lenses: new Map([['pack/hook', { name: 'Strong hooks', color: 3 }]]), canWrite: true,
    onJumpTo: found.handlers.onJumpTo, onHover: found.handlers.onHover, onDismiss: found.handlers.onDismiss, ...extra,
  })
  const placed = (byId) => ({
    comments: Object.keys(byId).map((id) => comment(Number(id))),
    anchorRanges: new Map(Object.entries(byId).map(([id, from]) => [Number(id), { from, to: from + 1 }])),
  })
  const page = keep(mount(MarginAnnotations, {
    items: suggestions, ...placed(comments), handle, focusMode: false, ...handlers, onMarkerSelect: undefined,
    findings: Object.keys(findings).length ? source() : undefined, ...rest,
  }, {
    sizeOf: (element) => ({ top: MARGIN_TOP, width: 200, height: heights[nameOf(element)] ?? 40 }),
  }))
  return Object.assign(page, { calls, handlers, found, handle, heights, editor, source, placed, selected: () => [state.selection.from, state.selection.to] })
}
const NAME = /comment \d+|note \d+|suggestion [a-z]+|\d+ findings?/
const nameOf = ({ text, props }) => (text || props['aria-label'] || props.title)?.match(NAME)?.[0]
const cardsOf = (page) => page.all('.margin-annotations')[0].children
  .map((element) => {
    const { top } = element.props.style
    return { name: nameOf(element), top, bottom: top + element.offsetHeight, element }
  })
  .sort((a, b) => a.top - b.top)
const card = (page, name) => cardsOf(page).find((entry) => entry.name === name)
const tops = (page) => Object.fromEntries(cardsOf(page).map(({ name, top }) => [name, top]))
const names = (page) => cardsOf(page).map(({ name }) => name)
function assertApart(page) {
  const cards = cardsOf(page)
  cards.slice(1).forEach(({ name, top }, index) => assert.ok(top >= cards[index].bottom, `${name} covers ${cards[index].name}`))
}

test('cards of every kind share one stack in the order of their text', () => {
  const page = margin({
    suggestions: [suggestion('suggestion b', 80), suggestion('suggestion a', 4)],
    comments: { 1: 5, 2: 30 }, findings: { 5: [finding(1)] },
  })
  assert.deepEqual(names(page), ['suggestion a', 'comment 1', 'note 1', 'comment 2', 'suggestion b'])
  assertApart(page)
})

test('a card with room sits at its text, and a crowded one just below the card before it', () => {
  const page = margin({ suggestions: [suggestion('suggestion a', 3), suggestion('suggestion b', 90)], comments: { 1: 4 }, findings: { 49: [finding(1)] } })
  const { 'comment 1': crowded, ...roomy } = tops(page)
  assert.deepEqual(roomy, { 'suggestion a': 30, 'suggestion b': 900, 'note 1': 500 })
  assert.ok(crowded >= 70 && crowded <= 90, `at ${crowded}`)
})

test('a taller card pushes the next one further down', () => {
  const page = margin({ comments: { 1: 3, 2: 4 } })
  const before = tops(page)['comment 2']
  page.heights['comment 1'] = 140
  page.update({ ...page.placed({ 1: 3, 2: 4 }) })
  assert.equal(tops(page)['comment 2'], before + 100)
  assert.equal(tops(page)['comment 1'], 30)
})

test('a suggestion without its text, or with text that was cut off, waits at the end of the document', () => {
  const page = margin({ suggestions: [suggestion('suggestion lost', null), suggestion('suggestion cut', 400)], comments: { 1: 50 } })
  assert.deepEqual(names(page), ['comment 1', 'suggestion lost', 'suggestion cut'])
  assert.equal(tops(page)['suggestion lost'], END)
  assertApart(page)
})

test('text above the margin keeps its card inside it', () => {
  const page = margin({ suggestions: [suggestion('suggestion a', 1)], comments: { 1: 2 }, findings: { 3: [finding(1)] } })
  page.editor.shift = -300
  page.update({ items: [...page.props.items] })
  assert.ok(cardsOf(page).every(({ top }) => top >= 0))
  assertApart(page)
})

test('the margin is tall enough for its last card, and empty when there is none', () => {
  const height = (page) => page.find('.margin-annotations').props.style.minHeight
  const page = margin({ comments: { 1: 90, 2: 90 } })
  assert.ok(height(page) >= cardsOf(page).at(-1).bottom)
  page.update(page.placed({}))
  assert.equal(height(page), 0)
})

test('cards that cannot be measured still do not cover each other', () => {
  const page = margin({ suggestions: [suggestion('suggestion a', 20)], comments: { 1: 40 }, findings: { 60: [finding(1)] } })
  page.editor.unmeasured = true
  page.update({ items: [...page.props.items] })
  assert.equal(cardsOf(page).length, 3)
  assertApart(page)
})

test('cards keep their places while the editor is gone', () => {
  const page = margin({ suggestions: [suggestion('suggestion a', 20)], comments: { 1: 40 } })
  const before = tops(page)
  page.editor.gone = true
  page.update({ items: [...page.props.items] })
  assert.deepEqual(tops(page), before)
  page.press(card(page, 'suggestion a').element)
  assert.deepEqual(tops(page), before)
})

test('a card may slide only after its first place was shown, and again only once it came back', () => {
  const page = margin({ comments: { 1: 10 } })
  const slides = () => cardsOf(page).filter(({ element }) => element.classes.includes('is-placed')).map(({ name }) => name)
  assert.deepEqual(slides(), [])
  browser.runFrames()
  assert.deepEqual(slides(), ['comment 1'])
  page.update(page.placed({ 1: 10, 2: 30 }))
  assert.deepEqual(slides(), ['comment 1'])
  browser.runFrames()
  assert.deepEqual(slides(), ['comment 1', 'comment 2'])
  page.update(page.placed({ 2: 30 }))
  browser.runFrames()
  page.update(page.placed({ 1: 10, 2: 30 }))
  assert.deepEqual(slides(), ['comment 2'])
})

test('a card that grew pushes the next one down, and a size reported again measures nothing', () => {
  const page = margin({ comments: { 1: 3, 2: 4 } })
  browser.reportSizes()
  const before = tops(page)['comment 2']
  page.heights['comment 1'] = 100
  browser.reportSizes()
  assert.equal(tops(page)['comment 2'], before + 60)
  const { measures } = page.editor
  browser.reportSizes()
  cardsOf(page)
  assert.equal(page.editor.measures, measures)
})

test('a card that arrives later is watched for its size too', () => {
  const page = margin({ comments: { 1: 3 } })
  page.update(page.placed({ 1: 3, 2: 4, 3: 5 }))
  browser.reportSizes()
  const before = tops(page)['comment 3']
  page.heights['comment 2'] = 90
  browser.reportSizes()
  assert.equal(tops(page)['comment 3'], before + 50)
})

test('cards move with their text when the document itself reflows', () => {
  const page = margin({ comments: { 1: 10 } })
  browser.reportSizes()
  assert.equal(tops(page)['comment 1'], 100)
  page.editor.shift = 80
  page.editor.dom.offsetHeight += 80
  browser.reportSizes()
  assert.equal(tops(page)['comment 1'], 180)
})

// The app delivers each of these on its own, so each has to place the cards by itself.
test('findings that arrive late are placed at their text', () => {
  const page = margin({ comments: { 1: 10 } })
  page.update({ findings: page.source({}, { 49: [finding(1)], 79: [finding(2)] }) })
  assert.deepEqual(tops(page), { 'comment 1': 100, 'note 1': 500, 'note 2': 800 })
})

test('a comment that arrives late is placed at its text', () => {
  const page = margin({ anchorRanges: new Map([[1, { from: 10, to: 11 }], [2, { from: 30, to: 31 }]]), comments: { 1: 10 } })
  page.update({ comments: [...page.props.comments, comment(2)] })
  assert.deepEqual(tops(page), { 'comment 1': 100, 'comment 2': 300 })
})

test('a comment whose text moved follows it', () => {
  const page = margin({ comments: { 1: 10, 2: 30 } })
  page.update({ anchorRanges: page.placed({ 1: 10, 2: 60 }).anchorRanges })
  assert.deepEqual(tops(page), { 'comment 1': 100, 'comment 2': 600 })
})

test('cards are stacked again when focus mode makes them smaller', () => {
  const page = margin({ comments: { 1: 3, 2: 4 } })
  const before = tops(page)['comment 2']
  page.heights['comment 1'] = 20
  page.update({ focusMode: true })
  assert.equal(tops(page)['comment 2'], before - 20)
})

test('once the editor is ready, cards are placed and a press selects in it', () => {
  const page = margin({ suggestions: [suggestion('suggestion a', 10)], comments: { 1: 40 }, handle: null })
  page.update({ handle: page.handle })
  assert.deepEqual(tops(page), { 'suggestion a': 100, 'comment 1': 400 })
  page.press(card(page, 'suggestion a').element)
  assert.deepEqual(page.selected(), [10, 12])
})

test('a resized window and a loaded image move the cards once it is quiet, and other loads do not', () => {
  const page = margin({ comments: { 1: 10 } })
  const top = () => tops(page)['comment 1']
  const changes = (type, event) => {
    page.editor.shift += 50
    browser.emit(type, event)
    mock.timers.tick(100)
    browser.emit(type, event)
    mock.timers.tick(100)
    const during = top()
    mock.timers.tick(1000)
    return [during, top()]
  }
  assert.deepEqual(changes('resize'), [100, 150])
  assert.deepEqual(changes('load', { target: { tagName: 'IMG' } }), [150, 200])
  assert.deepEqual(changes('load', { target: { tagName: 'SCRIPT' } }), [200, 200])
})

test('leaving the margin stops every watch and clears its highlights', () => {
  const page = margin({ suggestions: [suggestion('suggestion a', 20)] })
  page.hover(card(page, 'suggestion a').element)
  assert.deepEqual([...painted.keys()].sort(), ['sug-anchor', 'sug-anchor-hot'])
  page.unmount()
  assert.deepEqual([browser.listening(), browser.observers.size, browser.frames.size, painted.size], [0, 0, 0, 0])
})

test('text with a suggestion is tinted, a tracked edit tints itself, and pointing at a card singles its text out', () => {
  const page = margin({ suggestions: [suggestion('suggestion a', 10), suggestion('suggestion b', 30), suggestion('suggestion t', 50, { inline: true })] })
  assert.deepEqual(highlighted('sug-anchor'), [[10, 12], [30, 32]])
  page.hover(card(page, 'suggestion b').element)
  assert.deepEqual(highlighted('sug-anchor-hot'), [[30, 32]])
  page.unhover(card(page, 'suggestion b').element)
  assert.deepEqual(highlighted('sug-anchor-hot'), [])
  page.update({ items: [page.props.items[1]] })
  assert.deepEqual(highlighted('sug-anchor'), [[30, 32]])
})

test('pressing a suggestion selects its text; one without text selects nothing', () => {
  const page = margin({ suggestions: [suggestion('suggestion a', 10), suggestion('suggestion lost', null)] })
  const before = page.selected()
  page.press(card(page, 'suggestion lost').element)
  assert.deepEqual(page.selected(), before)
  page.press(card(page, 'suggestion a').element)
  assert.deepEqual(page.selected(), [10, 12])
})

test('accepting or rejecting happens once, does not jump, and waits for that card alone', () => {
  const { calls, handlers } = recorder('acceptA', 'rejectA', 'rejectB')
  const a = suggestion('suggestion a', 10, { accept: handlers.acceptA, reject: handlers.rejectA })
  const b = suggestion('suggestion b', 30, { accept: assert.fail, reject: handlers.rejectB })
  const page = margin({ suggestions: [a, b] })
  const before = page.selected()
  const button = (name, kind) => card(page, name).element.querySelector(`.btn-${kind}`)
  const accept = button('suggestion a', 'accept')
  page.press(accept)
  page.press(button('suggestion a', 'accept'))
  page.press(button('suggestion a', 'reject'))
  page.send(accept, 'onClick') // a press that lands although the button is disabled
  assert.deepEqual(calls, [['acceptA']])
  assert.ok(button('suggestion a', 'accept').props.disabled)
  page.press(button('suggestion b', 'reject'))
  assert.deepEqual(calls, [['acceptA'], ['rejectB']])
  assert.deepEqual(page.selected(), before)

  page.update({ items: [b] })
  page.update({ items: [a, b] })
  assert.deepEqual([button('suggestion a', 'reject').props.disabled, button('suggestion b', 'reject').props.disabled], [false, true])
  page.press(button('suggestion a', 'reject'))
  assert.deepEqual(calls.at(-1), ['rejectA'])
})

test('a suggestion shows who, why and what changes, and cannot be decided until it was saved', () => {
  const page = margin({
    suggestions: [
      suggestion('suggestion a', 10, { glyph: '✦', intent: 'Shorter', oldText: 'o'.repeat(121) }),
      suggestion('suggestion new', 40, { newText: `suggestion new${'n'.repeat(300)}`, canResolve: false }),
    ],
  })
  const { element } = card(page, 'suggestion a')
  assert.equal(element.querySelector('.suggestion-meta').text, '✦ AdaShorter')
  assert.equal(element.querySelector('.margin-old').text, `${'o'.repeat(120)}…`)
  assert.equal(element.querySelector('.margin-new').text, 'suggestion a')
  const unsaved = cardsOf(page)[1].element
  assert.equal(unsaved.within('button').length, 0)
  assert.equal(unsaved.querySelector('.margin-old'), null)
  assert.ok(unsaved.querySelector('.margin-new').text.endsWith('n…'))
})

test('a comment card jumps and resolves with its own buttons and spotlights its text', () => {
  const page = margin({ comments: { 1: 10, 2: 40 }, resolvingComments: new Set([2]) })
  const { element } = card(page, 'comment 1')
  const article = element.querySelector('article')
  page.press(element.querySelector('.comment-jump'))
  page.press(element.querySelector('.comment-resolve'))
  page.hover(article)
  page.unhover(article)
  page.press(element.querySelector('.comment-body'))
  const [one] = page.props.comments
  assert.deepEqual(page.calls, [
    ['onJumpToComment', one], ['onResolveComment', one], ['onHoverComment', one], ['onHoverComment', null], ['onJumpToComment', one],
  ])
  assert.equal(card(page, 'comment 2').element.querySelector('.comment-resolve'), null)
  assert.match(card(page, 'comment 2').element.text, /Resolving/)
})

test('in focus mode every card becomes a marker at the same text', () => {
  const page = margin({
    suggestions: [suggestion('suggestion a', 10), suggestion('suggestion t', 80, { inline: true })],
    comments: { 1: 30 }, findings: { 49: [finding(1), finding(2)] }, focusMode: true,
  })
  assert.deepEqual(tops(page), { 'suggestion a': 100, 'comment 1': 300, '2 findings': 500, 'suggestion t': 800 })
  assert.ok(cardsOf(page).every(({ element }) => element.type === 'button' && element.text === ''))
  page.press(card(page, 'suggestion t').element)
  assert.deepEqual(page.selected(), [80, 82])
  page.press(card(page, 'comment 1').element)
  page.press(card(page, '2 findings').element)
  assert.deepEqual(page.calls, [['onCommentMarkerSelect', page.props.comments[0]]])
  assert.deepEqual(page.found.calls, [['onJumpTo', finding(1)]])
  page.hover(card(page, 'suggestion a').element)
  assert.deepEqual(highlighted('sug-anchor-hot'), [[10, 12]])
  page.unhover(card(page, 'suggestion a').element)
  assert.deepEqual(highlighted('sug-anchor-hot'), [])
})

test('on a compact page a marker opens the sheet, but a tracked edit still jumps to its text', () => {
  const page = margin({ suggestions: [suggestion('suggestion a', 10), suggestion('suggestion t', 80, { inline: true })], focusMode: true })
  const findings = page.source({ onMarkerSelect: page.found.handlers.onMarkerSelect }, { 49: [finding(1)] })
  page.update({ onMarkerSelect: page.handlers.onMarkerSelect, findings })
  page.press(card(page, 'suggestion a').element)
  page.press(card(page, '1 finding').element)
  assert.deepEqual(page.calls, [['onMarkerSelect', page.props.items[0]]])
  assert.deepEqual(page.found.calls, [['onMarkerSelect', findings.paragraphs[0]]])
  page.press(card(page, 'suggestion t').element)
  assert.deepEqual([page.calls.length, page.selected()], [1, [80, 82]])
})

test('a finding row names its reviewer, jumps, spotlights and dismisses its own finding', () => {
  const two = finding(2, { reviewer_key: 'pack/gone', scope: 'paragraph', note: null, probability: 0.456 })
  const page = margin({ findings: { 10: [finding(1), two] } })
  const [first, second] = page.all('.compound-card-row')
  assert.match(first.text, /Strong hooks.*note 1.*quote 1.*80%/)
  assert.match(second.text, /gone.*weak.*46%/)
  assert.doesNotMatch(second.text, /pack\/|quote 2/)
  assert.deepEqual([first, second].map(({ props }) => props.style['--cw-color']), ['var(--cw-3)', 'var(--cw-0)'])
  page.press(second.querySelector('.compound-card-main'))
  page.press(second.querySelector('.compound-finding-dismiss'))
  page.hover(second)
  page.unhover(second)
  assert.deepEqual(page.found.calls, [['onJumpTo', two], ['onDismiss', two], ['onHover', two], ['onHover', null]])
})

test('a reader who may not write is offered no Dismiss', () => {
  const page = margin({ findings: { 10: [finding(1), finding(2)] } })
  assert.equal(page.all('.compound-finding-dismiss').length, 2)
  page.update({ findings: page.source({ canWrite: false }) })
  assert.equal(page.all('.compound-card-row').length, 2)
  assert.equal(page.all('.compound-finding-dismiss').length, 0)
})

test('a card folds findings past the third, and unfolds only itself', () => {
  const list = (from, count) => Array.from({ length: count }, (_, index) => finding(from + index))
  const page = margin({ findings: { 10: list(1, 5), 60: list(11, 4), 90: list(21, 3) } })
  const rows = () => page.all('.compound-card').map((element) => element.within('.compound-card-row').length)
  const more = () => page.all('.compound-card-more')
  assert.deepEqual(rows(), [3, 3, 3])
  assert.deepEqual(more().map(({ text }) => text), ['Show 2 more', 'Show 1 more'])
  assert.match(page.all('.compound-card-row')[2].text, /note 3/)
  page.press(more()[0])
  assert.deepEqual(rows(), [5, 3, 3])
  assert.deepEqual(more().map(({ text, props }) => [text, props['aria-expanded']]), [['Show fewer', true], ['Show 1 more', false]])
  page.press(more()[0])
  assert.deepEqual(rows(), [3, 3, 3])
})

// --- The comments panel ---

function commentsPanel(props = {}) {
  const { calls, handlers } = recorder('onShowResolvedChange', 'onSubmit', 'onCancelComposer', 'onResolve', 'onJumpTo', 'onHover')
  const page = keep(mount(CommentsPanel, {
    comments: [], marginIds: null, showResolved: false, resolvingComments: new Set(), composerAnchor: null, anchoredIds: new Set(), ...handlers, ...props,
  }))
  return Object.assign(page, {
    calls,
    bodies: () => page.all('.comment-body').map(({ text }) => text),
    type: (value) => page.send(page.find('textarea'), 'onChange', { target: { value } }),
    key: (key, rest = {}) => page.send(page.find('textarea'), 'onKeyDown', { key, ...rest }),
    typed: () => page.find('textarea').props.value,
  })
}

test('the panel lists open comments in order, leaving out those beside the text but counting them', () => {
  const comments = [comment(1), comment(2), comment(3, { resolved: true }), comment(4)]
  const page = commentsPanel({ comments })
  assert.deepEqual(page.bodies(), ['comment 1', 'comment 2', 'comment 4'])
  assert.equal(page.find('.rail-count').text, '3')
  assert.doesNotMatch(page.text(), /beside the text|Other comments/)
  page.update({ marginIds: new Set([2]) })
  assert.deepEqual(page.bodies(), ['comment 1', 'comment 4'])
  assert.equal(page.find('.rail-count').text, '3')
  assert.match(page.text(), /1 beside the text.*Other comments/)
  page.update({ marginIds: new Set([1, 2, 4]) })
  assert.match(page.text(), /3 beside the text/)
  assert.doesNotMatch(page.text(), /Other comments/)
})

test('resolved comments stay folded until asked for and can no longer be acted on', () => {
  const page = commentsPanel({ comments: [comment(1, { resolved: true }), comment(2, { resolved: true })], anchoredIds: new Set([1]) })
  const toggle = () => page.find('.comment-resolved-toggle')
  assert.deepEqual([page.bodies(), toggle().text, toggle().props['aria-expanded']], [[], 'Show 2 resolved', false])
  page.press(toggle())
  page.update({ showResolved: true })
  assert.deepEqual([page.bodies(), toggle().text, toggle().props['aria-expanded']], [['comment 1', 'comment 2'], 'Hide 2 resolved', true])
  page.press(toggle())
  page.press(page.find('article'))
  assert.equal(page.find('.comment-jump'), undefined)
  assert.equal(page.find('.comment-resolve'), undefined)
  assert.deepEqual(page.calls, [['onShowResolvedChange', true], ['onShowResolvedChange', false]])
})

test('only a comment whose text is found can be jumped to, and one that lost it says so', () => {
  const page = commentsPanel({ comments: [comment(1), comment(2), comment(3, { anchor_text: null })], anchoredIds: new Set([1]), resolvingComments: new Set([3]) })
  const lost = () => page.all('article').map(({ text }) => /Quoted text changed/.test(text))
  assert.deepEqual(page.all('article').map((element) => Boolean(element.querySelector('.comment-jump'))), [true, false, false])
  assert.deepEqual(lost(), [false, true, false])
  page.press(page.find('.comment-jump'))
  page.press(page.all('.comment-body')[1])
  page.press(page.all('.comment-resolve')[1])
  assert.deepEqual(page.calls, [['onJumpTo', comment(1)], ['onResolve', comment(2)]])
  assert.match(page.all('article')[2].text, /On the whole document.*Resolving/)
})

test('until the text was measured no comment is called lost', () => {
  const page = commentsPanel({ comments: [comment(1)], anchoredIds: null })
  assert.doesNotMatch(page.text(), /Quoted text changed/)
  assert.equal(page.find('.comment-jump'), undefined)
})

test('a panel that closes under the pointer clears the spotlight', () => {
  const page = commentsPanel({ comments: [comment(1)], anchoredIds: new Set([1]) })
  page.hover(page.find('article'))
  page.unmount()
  assert.deepEqual(page.calls, [['onHover', comment(1)], ['onHover', null]])
})

test('a new comment opens on its quote, ready to type', () => {
  const page = commentsPanel()
  assert.match(page.text(), /Select any text/)
  assert.equal(page.find('textarea'), undefined)
  page.update({ composerAnchor: 'q'.repeat(130) })
  assert.equal(page.find('.comment-composer').querySelector('blockquote').text, `${'q'.repeat(120)}…`)
  assert.equal(page.focused, page.find('textarea'))
  assert.doesNotMatch(page.text(), /Select any text/)
  page.update({ composerAnchor: '' })
  assert.ok(page.find('textarea'))
  assert.equal(page.find('blockquote'), undefined)
})

test('a comment is sent once, trimmed and with its quote; a blank one is not', () => {
  const page = commentsPanel({ composerAnchor: 'quoted' })
  assert.ok(page.find('.btn-accept').props.disabled)
  page.type('   ')
  assert.ok(page.find('.btn-accept').props.disabled)
  page.key('Enter', { metaKey: true })
  assert.deepEqual(page.calls, [])
  page.type('  Too long.  ')
  page.press(page.find('.btn-accept'))
  assert.deepEqual(page.calls, [['onSubmit', 'Too long.', 'quoted']])
  assert.equal(page.typed(), '')
})

test('sending a comment keeps the browser from submitting the form itself', () => {
  const page = commentsPanel({ composerAnchor: 'quoted' })
  page.type('One')
  assert.ok(page.send(page.find('form'), 'onSubmit').defaultPrevented)
  page.type('Two')
  assert.ok(page.key('Enter', { metaKey: true }).defaultPrevented)
  assert.equal(page.calls.length, 2)
  assert.ok(!page.key('Enter').defaultPrevented)
})

test('Enter makes a new line unless it is held with Command or Control, and Escape cancels', () => {
  const page = commentsPanel({ composerAnchor: 'quoted' })
  page.type('One')
  page.key('Enter')
  assert.deepEqual([page.calls, page.typed()], [[], 'One'])
  page.key('Enter', { metaKey: true })
  page.type('Two')
  page.key('Enter', { ctrlKey: true })
  page.type('Three')
  page.key('Escape')
  page.press(page.find('.btn-reject'))
  const sent = [['onSubmit', 'One', 'quoted'], ['onSubmit', 'Two', 'quoted']]
  assert.deepEqual(page.calls.slice(0, 2), sent)
  assert.deepEqual(page.calls.slice(2).map(([name]) => name), ['onCancelComposer', 'onCancelComposer'])
})

// --- The activity panel, newest first ---

let seconds
const NOW = Date.parse('2026-01-01T12:00:00Z')
// Each event is `ago` seconds older than the one before it.
const activity = (id, ago, rest = {}) => {
  seconds += ago
  return {
    id, actor_name: 'Scout', actor_kind: 'agent', action: 'suggested', detail: `detail ${id}`,
    created_at: new Date(NOW - seconds * 1000).toISOString(), ...rest,
  }
}
beforeEach(() => { seconds = 0 })
function activityPanel(activities, props = {}) {
  const { calls, handlers } = recorder('onFilterChange', 'onExpandedChange')
  const page = keep(mount(ActivityPanel, { activities, filter: 'all', expanded: false, ...handlers, ...props }))
  return Object.assign(page, { calls, rows: () => page.all('.activity-text').map(({ text }) => text) })
}

test('the same thing done again within a minute is one row, however long the run', () => {
  const page = activityPanel([activity(4, 0), activity(3, 60), activity(2, 60), activity(1, 61)])
  assert.deepEqual(page.rows(), ['Scout · agent proposed 3 edits', 'Scout · agent proposed an edit — detail 1'])
  assert.equal(page.find('.activity-time').props.dateTime, new Date(NOW).toISOString())
})

test('another actor, kind, or action starts its own row', () => {
  const page = activityPanel([
    activity(5, 0), activity(4, 1, { actor_name: 'Bo' }), activity(3, 1, { actor_name: 'Bo', actor_kind: 'human' }),
    activity(2, 1, { actor_name: 'Bo', actor_kind: 'human', action: 'commented', detail: null }), activity(1, 1),
  ])
  assert.deepEqual(page.rows(), [
    'Scout · agent proposed an edit — detail 5', 'Bo · agent proposed an edit — detail 4', 'Bo · human proposed an edit — detail 3',
    'Bo · human commented', 'Scout · agent proposed an edit — detail 1',
  ])
})

test('a row without wording for several, or for its action, still says what happened', () => {
  const page = activityPanel([
    activity(4, 0, { action: 'joined', actor_kind: 'ai' }), activity(3, 1, { action: 'joined', actor_kind: 'ai' }),
    activity(2, 1, { action: 'renamed', detail: null }),
  ])
  assert.deepEqual(page.rows(), ['Scout · agent joined the document ×2', 'Scout · agent renamed'])
})

test('a row that a new event joins stays the same row', () => {
  const older = [activity(2, 10), activity(1, 10)]
  const page = activityPanel(older)
  const [row] = page.all('.activity-row')
  page.update({ activities: [{ ...older[0], id: 3, created_at: new Date(NOW).toISOString() }, ...older] })
  assert.deepEqual(page.rows(), ['Scout · agent proposed 3 edits'])
  assert.equal(page.all('.activity-row')[0], row)
})

test('a filter keeps agents or decisions, and groups what is left', () => {
  const human = { actor_name: 'Bo', actor_kind: 'human' }
  const list = [
    activity(6, 0), activity(5, 1, { ...human, action: 'joined', detail: null }), activity(4, 1),
    activity(3, 1, { action: 'left', actor_kind: 'ai', detail: null }),
    activity(2, 1, { ...human, action: 'accepted_suggestion' }), activity(1, 1, { ...human, action: 'resolved_comment', detail: null }),
  ]
  const page = activityPanel(list, { filter: 'agents' })
  assert.deepEqual(page.rows(), ['Scout · agent proposed 2 edits', 'Scout · agent signed off'])
  assert.match(page.text(), /3 of 6 recent events/)
  page.update({ filter: 'decisions' })
  assert.deepEqual(page.rows(), ['Bo · human accepted a suggestion — detail 2', 'Bo · human resolved a comment'])
  const buttons = page.find('.activity-filters').children
  assert.deepEqual(buttons.map(({ props }) => props['aria-pressed']), [false, false, true])
  buttons.forEach(page.press)
  assert.deepEqual(page.calls, [['onFilterChange', 'all'], ['onFilterChange', 'agents'], ['onFilterChange', 'decisions']])
})

test('a rejected suggestion is a decision, whoever rejected it', () => {
  const page = activityPanel([
    activity(3, 0), activity(2, 1, { actor_name: 'Bo', actor_kind: 'human', action: 'rejected_suggestion' }),
    activity(1, 1, { action: 'auto_rejected_suggestion' }),
  ], { filter: 'decisions' })
  assert.equal(page.rows().length, 2)
  assert.match(page.rows()[0], /^Bo · human .*detail 2/)
  assert.match(page.rows()[1], /^Scout · agent .*detail 1/)
})

test('an empty panel says whether nothing happened or nothing matches', () => {
  const page = activityPanel([])
  assert.match(page.text(), /Quiet so far/)
  assert.doesNotMatch(page.text(), /recent events/)
  page.update({ activities: [activity(1, 0, { actor_kind: 'human' })], filter: 'agents' })
  assert.match(page.text(), /No agent activity in the 1 most recent/)
  assert.doesNotMatch(page.text(), /Quiet so far/)
  page.update({ filter: 'decisions' })
  assert.match(page.text(), /No decisions in/)
})

test('the panel shows six rows until it is expanded', () => {
  const list = Array.from({ length: 7 }, (_, index) => activity(7 - index, 61))
  const page = activityPanel(list.slice(0, 6))
  assert.equal(page.rows().length, 6)
  assert.equal(page.find('.activity-expander'), undefined)
  page.update({ activities: list })
  assert.equal(page.rows().length, 6)
  assert.match(page.rows()[0], /detail 7/)
  assert.equal(page.find('.activity-expander').text, 'Show all 7 groups')
  page.press(page.find('.activity-expander'))
  page.update({ expanded: true })
  assert.equal(page.rows().length, 7)
  assert.equal(page.find('.activity-expander').text, 'Show fewer')
  page.press(page.find('.activity-expander'))
  assert.deepEqual(page.calls, [['onExpandedChange', true], ['onExpandedChange', false]])
})

test('a row tells how long ago it last happened, and what kind of actor did it', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW })
  const page = activityPanel([activity(3, 120), activity(2, 30), activity(1, 7200, { actor_kind: 'human', actor_name: 'Bo' })])
  assert.deepEqual(page.all('.activity-time').map(({ text }) => text), ['2m ago', '2h ago'])
  assert.deepEqual(page.all('.activity-row').map(({ classes }) => classes[1]), ['activity-row--agent', 'activity-row--human'])
})

test('each action is worded for one and, where it can be, for several', () => {
  const worded = (action, count) => activityPanel(Array.from({ length: count }, (_, index) => activity(count - index, 1, { action, detail: null })))
    .rows()[0].replace('Scout · agent ', '')
  for (const [action, one, two] of [
    ['suggested', 'proposed an edit', 'proposed 2 edits'],
    ['commented', 'commented', 'left 2 comments'],
    ['accepted_suggestion', 'accepted a suggestion', 'accepted 2 suggestions'],
    ['rejected_suggestion', 'rejected a suggestion', 'rejected 2 suggestions'],
    ['auto_rejected_suggestion', 'auto-rejected a suggestion', 'auto-rejected 2 suggestions'],
    ['resolved_comment', 'resolved a comment', 'resolved 2 comments'],
    ['created_document', 'created the document', 'created the document ×2'],
    ['ran_writing_reviewers', 'ran the writing reviewers', 'ran the writing reviewers ×2'],
  ]) assert.deepEqual([worded(action, 1), worded(action, 2)], [one, two])
  assert.equal(worded('renamed', 2), 'renamed ×2')
})

test('the button for the rest of the rows says whether they are shown', () => {
  const page = activityPanel(Array.from({ length: 7 }, (_, index) => activity(7 - index, 61)))
  assert.equal(page.find('.activity-expander').props['aria-expanded'], false)
  page.update({ expanded: true })
  assert.equal(page.find('.activity-expander').props['aria-expanded'], true)
})
