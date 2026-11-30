// What the document page shows around the text, and what it leaves out when
// reading, on the other layout, or without write access.
import assert from 'node:assert/strict'
import test, { afterEach, beforeEach } from 'node:test'
import { fakeBrowser, loadApp, mount } from './component_page.mjs'

const load = loadApp({
  '@inertiajs/react': 'export const router = {}',
  '@ruby-native/react': 'export const nativeHaptic = () => ({})',
})
const { DocumentRail } = await load('pages/documents/document_rail.tsx')
const { MobileTools } = await load('pages/documents/mobile_tools.tsx')
const { TextPopovers } = await load('pages/documents/text_popovers.tsx')

let mounted
let calls
beforeEach(() => {
  fakeBrowser()
  document.body = { style: {} }
  mounted = []
  calls = []
})
afterEach(() => mounted.forEach((page) => page.unmount()))
const show = (part, props) => {
  const page = mount(part, props)
  mounted.push(page)
  return page
}
const handlers = (...names) => Object.fromEntries(names.map((name) => [name, (...args) => calls.push([name, ...args])]))
const called = (name) => calls.filter(([one]) => one === name)

const COMMENT = {
  id: 1, author_name: 'Bo', author_kind: 'human', body: 'Reword this', anchor_text: 'quoted', resolved: false,
  created_at: '2026-01-01T00:00:00Z',
}
const ACTIVITY = { activities: [], filter: 'all', expanded: false, ...handlers('onFilterChange', 'onExpandedChange') }
const comments = (...list) => ({
  comments: list, showResolved: false, resolvingComments: new Set(), anchoredIds: new Set([1]),
  ...handlers('onShowResolvedChange', 'onSubmit', 'onResolve', 'onJumpTo'),
})
const FINDING = {
  id: 9, reviewer_key: 'hook', question_id: 'weak', scope: 'phrase', quote: 'quoted words', probability: 0.8, note: 'Weak', dismissed: false,
}
const LENS = { key: 'hook', name: 'Hook', color: 0, enabled: true, origin: 'sidecar', questions: [] }
const reviewers = () => ({
  reviewers: [LENS], packs: [{ id: 1, display_name: 'Pack', source_locator: 'pack', source_sha: 'abc123', short_sha: 'abc', lenses: [LENS] }],
  pass: {
    status: 'finished', created_at: '2026-01-01T00:00:00Z', finished_at: '2026-01-01T00:00:00Z',
    reviewer_runs: { hook: { status: 'finished' } }, findings: [FINDING], lenses: [LENS],
  },
  enabled: true, canWrite: true, canRun: true, packBusy: false, packError: null, requesting: false, textChanged: false,
  error: null, notice: null, anchoredIds: new Set([9]), changedIds: new Set(),
  ...handlers('onToggleLens', 'onAddPack', 'onRemovePack', 'onDismissPackError', 'onRun', 'onDismissError', 'onHover', 'onDismiss'),
  onJumpTo: (finding) => calls.push(['onJumpToFinding', finding.id]),
})
const button = (page, text) => page.all('button').find((one) => one.text === text)

// --- The desktop rail ---

const GROUPS = [{ color: 'yellow', snippets: [{ text: 'a passage', from: 1, to: 9 }] }]
const rail = (props = {}) => show(DocumentRail, {
  isMobile: false, isReading: false, focusMode: false, reviewers: null, comments: comments(COMMENT),
  legend: { groups: GROUPS, names: {}, canWrite: true, slug: 'doc', ...handlers('onJumpTo') },
  activity: ACTIVITY, ...handlers('onCloseComposer', 'onHoverComment'), ...props,
})
const sections = (page) => page.all('section').map(({ props }) => props['aria-label'])
const locked = (page) => page.all('.highlight-legend-name').map(({ props }) => props.disabled)
const card = (page) => page.text().includes('Reword this')

test('the rail holds the panels in their order', () => {
  const page = rail({ reviewers: reviewers() })
  assert.deepEqual(sections(page), ['Writing reviewers', 'Pack Pack', 'Comments', 'Highlights', 'Activity'])
  assert.equal(page.all('.doc-rail').length, 1)
  assert.deepEqual(locked(page), [false])
  page.update({ reviewers: null })
  assert.deepEqual(sections(page), ['Comments', 'Highlights', 'Activity'])
})

test('reading keeps only the legend, with its names locked, and no rail without highlights', () => {
  const page = rail({ isReading: true })
  assert.deepEqual(sections(page), ['Highlights'])
  assert.deepEqual(locked(page), [true])
  page.update({ legend: { ...page.props.legend, groups: [] } })
  assert.equal(page.all('aside').length, 0)
  page.update({ isReading: false })
  assert.deepEqual(sections(page), ['Comments', 'Activity'])
})

test('without write access the legend names are locked', () => {
  const page = rail()
  page.update({ legend: { ...page.props.legend, canWrite: false } })
  assert.deepEqual(locked(page), [true])
  assert.deepEqual(sections(page), ['Comments', 'Highlights', 'Activity'])
})

test('there is no rail on the compact layout', () => {
  assert.equal(rail({ isMobile: true, reviewers: reviewers() }).text(), '')
})

test('a comment shown in the margin is listed in the rail only in focus mode', () => {
  const page = rail()
  assert.equal(card(page), false)
  page.update({ focusMode: true })
  assert.equal(card(page), true)
})

test('a comment card in the rail spotlights its text, and drops it when the rail goes', () => {
  const page = rail({ focusMode: true })
  page.hover(page.find('.comment-card'))
  assert.deepEqual(calls, [['onHoverComment', COMMENT]])
  page.update({ isMobile: true })
  assert.deepEqual(calls.at(-1), ['onHoverComment', null])
})

// --- The compact layout's dock and sheets ---

const suggestion = { key: 's1', authorName: 'Ada', chipKind: 'ai', glyph: null, intent: null, oldText: null, newText: 'new words', canResolve: true, inline: false, markerTitle: 's1', range: null }
const tools = (props = {}) => show(MobileTools, {
  isMobile: true, isReading: false, activeSheet: null, reviewers: null, findingCount: 4,
  suggestions: { items: [suggestion], focusKey: null, acceptingAll: false },
  comments: comments(COMMENT, { ...COMMENT, id: 2, resolved: true }), composerAnchor: null, activity: ACTIVITY,
  ...handlers('onToggleSheet', 'onCloseSheet', 'onClearSuggestionFocus', 'onCancelComposer'), ...props,
})
const dock = (page) => page.all('.dock-item').map(({ text }) => text)
const sheets = (page) => page.all('.sheet').map(({ props }) => props['aria-label'])
const SHEETS = ['suggestions', 'comments', 'reviewers', 'activity']

test('the dock counts what is open and offers reviewers only with them', () => {
  const page = tools()
  assert.deepEqual(dock(page), ['Suggestions1', 'Comments1', 'Activity'])
  assert.deepEqual(sheets(page), [])
  page.update({ reviewers: reviewers() })
  assert.deepEqual(dock(page), ['Suggestions1', 'Comments1', 'Reviewers4', 'Activity'])
  page.press(page.all('.dock-item')[1])
  assert.deepEqual(calls, [['onToggleSheet', 'comments']])
})

test('only the active sheet is open, and the reviewers only when there are any', () => {
  const page = tools({ reviewers: reviewers() })
  const titles = ['Suggestions · 1', 'Comments', 'Reviewers', 'Activity']
  SHEETS.forEach((activeSheet, index) => {
    page.update({ activeSheet })
    assert.deepEqual(sheets(page), [titles[index]])
  })
  // The page itself shows this one, on any layout and in any mode.
  page.update({ activeSheet: 'theme' })
  assert.deepEqual(sheets(page), [])
  page.update({ activeSheet: 'reviewers', reviewers: null })
  assert.deepEqual(sheets(page), [])
})

test('there is no dock and no sheet while reading or on a wide screen', () => {
  for (const activeSheet of [null, ...SHEETS]) {
    for (const hidden of [{ isReading: true }, { isMobile: false }]) {
      assert.equal(tools({ reviewers: reviewers(), activeSheet, ...hidden }).text(), '')
    }
  }
})

test('the suggestions sheet counts them, and closing it forgets the one it opened on', () => {
  const page = tools({ activeSheet: 'suggestions' })
  assert.equal(button(page, 'Accept all 1'), undefined)
  page.press(page.find('.sheet-close'))
  assert.deepEqual(calls, [['onCloseSheet'], ['onClearSuggestionFocus']])
  page.update({ suggestions: { ...page.props.suggestions, focusKey: 's1', ...handlers('onAcceptAll') } })
  assert.ok(page.find('.is-focused'))
  page.press(button(page, 'Accept all 1'))
  assert.equal(called('onAcceptAll').length, 1)
  page.update({ suggestions: { items: [], focusKey: null } })
  assert.deepEqual(sheets(page), ['Suggestions'])
})

test('the other sheets only close', () => {
  for (const activeSheet of ['comments', 'reviewers', 'activity']) {
    calls = []
    const page = tools({ reviewers: reviewers(), activeSheet })
    page.press(page.find('.sheet-close'))
    assert.deepEqual(calls.map(([name]) => name), ['onCloseSheet'])
  }
})

test('the comments sheet composes on the chosen text, and jumping to a comment closes it', () => {
  const page = tools({ activeSheet: 'comments', composerAnchor: 'chosen words' })
  assert.match(page.text(), /chosen words/)
  page.press(button(page, 'Cancel'))
  assert.equal(called('onCancelComposer').length, 1)
  page.press(page.find('.comment-jump'))
  assert.deepEqual(calls.slice(-2), [['onJumpTo', COMMENT], ['onCloseSheet']])
})

test('jumping to a finding closes its sheet', () => {
  const page = tools({ reviewers: reviewers(), activeSheet: 'reviewers' })
  page.press(page.find('.compound-reviewer-main'))
  page.press(page.find('.compound-finding-main'))
  assert.deepEqual(calls.slice(-2), [['onJumpToFinding', 9], ['onCloseSheet']])
})

// --- The popovers over the text ---

const popover = (x) => ({ ref: { current: null }, position: { x, y: 10, detached: false } })
const span = { from: 1, to: 5, attrs: { author: 'Scout', state: 'pending' } }
const chrome = (props) => ({
  selectionToolbarActive: false, selectionPopover: popover(1), commentAffordanceActive: false, commentAffordance: popover(2),
  liveReviewSpan: null, reviewActive: false, reviewPopover: popover(3), composerPopover: popover(4), ...props,
})
const CASES = {
  selection: { textTarget: { kind: 'selection', text: 'words' }, chrome: chrome({ selectionToolbarActive: true }) },
  comment: { textTarget: { kind: 'comment', text: 'block' }, chrome: chrome({ commentAffordanceActive: true }) },
  review: { textTarget: { kind: 'review', target: {}, keyboard: false }, chrome: chrome({ liveReviewSpan: span, reviewActive: true }) },
}
const popovers = (props) => show(TextPopovers, {
  mode: 'edit', canWrite: true, textTarget: null, chrome: chrome(), swatches: undefined,
  ...handlers('onComment', 'onAdvanceReview', 'onCloseReview'), ...props,
})
const SWATCHES = [{ id: 'yellow', label: 'Urgent', color: 'gold', active: false, onClick: () => {} }]

test('a selection offers a comment and the swatches there are', () => {
  const page = popovers({ ...CASES.selection, swatches: SWATCHES })
  const toolbar = page.find('.selection-toolbar')
  assert.deepEqual(toolbar.props.style, { left: 1, top: 10 })
  assert.equal(page.props.chrome.selectionPopover.ref.current, toolbar)
  assert.ok(page.find('.selection-toolbar-swatches'))
  page.press(button(page, 'Comment'))
  assert.deepEqual(calls, [['onComment', 'words']])
  page.update({ swatches: undefined })
  assert.equal(page.find('.selection-toolbar-swatches'), undefined)
})

test('a clicked block offers a comment on it and no swatches', () => {
  const page = popovers({ ...CASES.comment, swatches: SWATCHES })
  const toolbar = page.find('.selection-toolbar')
  assert.deepEqual(toolbar.props.style, { left: 2, top: 10 })
  assert.equal(page.props.chrome.commentAffordance.ref.current, toolbar)
  assert.equal(page.find('.selection-toolbar-swatches'), undefined)
  page.press(button(page, 'Comment on this paragraph'))
  assert.deepEqual(calls, [['onComment', 'block']])
})

test('AI text can be reviewed in Edit mode with write access only', () => {
  const page = popovers(CASES.review)
  const review = page.find('.review-popover')
  assert.deepEqual(review.props.style, { left: 3, top: 10 })
  assert.equal(page.props.chrome.reviewPopover.ref.current, review)
  assert.equal(page.find('.review-popover-permission'), undefined)
  page.press(page.find('.review-popover-action'))
  assert.deepEqual(calls, [['onAdvanceReview', 'reviewed']])
  for (const locked of [{ canWrite: false }, { mode: 'suggest' }, { mode: 'comment' }]) {
    page.update({ mode: 'edit', canWrite: true, ...locked })
    assert.ok(page.find('.review-popover-permission'))
  }
})

test('a review opened from the keyboard takes the focus', () => {
  const page = popovers(CASES.review)
  assert.equal(page.focused, null)
  page.update({ textTarget: { ...CASES.review.textTarget, keyboard: true } })
  assert.equal(page.focused, page.find('.review-popover-action'))
})

test('nothing opens over the text while reading, held back, or with another target', () => {
  for (const [kind, open] of Object.entries(CASES)) {
    assert.equal(popovers({ ...open, mode: 'read' }).text(), '')
    assert.equal(popovers({ ...open, chrome: chrome() }).text(), '')
    const other = kind === 'selection' ? CASES.comment : CASES.selection
    if (kind !== 'review') assert.equal(popovers({ ...open, textTarget: other.textTarget }).text(), '')
  }
  assert.equal(popovers({ ...CASES.review, chrome: chrome({ reviewActive: true }) }).text(), '')
  assert.equal(popovers({ ...CASES.review, chrome: chrome({ liveReviewSpan: span }) }).text(), '')
})
