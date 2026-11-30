// The documents page: its lists, filters, pins and notices, as its parts work together.
import assert from 'node:assert/strict'
import test, { afterEach, beforeEach } from 'node:test'
import { fakeBrowser, FakeElement, loadApp, mount } from './component_page.mjs'

const runtime = globalThis.componentPage
const isClient = 'export const useIsClient = () => r.client'
const load = loadApp({
  '@inertiajs/react': `export const Head = () => null
    export const Link = ({ prefetch, ...props }) => ({ type: 'a', props })
    export const router = {
      reload: (options) => r.visit('reload', undefined, undefined, options),
      post: (url, data, options) => r.visit('post', url, data, options),
      patch: (url, data, options) => r.visit('patch', url, data, options),
      delete: (url, options) => r.visit('delete', url, undefined, options),
      replaceProp: (name, value) => r.replaceProp(name, value),
      optimistic: (change) => ({
        post: (url, data, options) => r.visit('post', url, data, options, change),
        delete: (url, options) => r.visit('delete', url, undefined, options, change),
      }),
    }
    export const useForm = () => ({ processing: r.creating, post: (url) => r.visit('post', url) })`,
  '@ruby-native/react': `export const nativeHaptic = () => ({})
    export const NativeNavbar = ({ children }) => children
    export const NativeButton = ({ children }) => children
    export const NativeMenuItem = (props) => ({ type: 'native-item', props })
    export const NativeFab = (props) => ({ type: 'native-fab', props })`,
  '../../components/feedback_button': `export const FeedbackButton = ({ automationEnabled }) => ({
    type: 'span', props: { className: 'feedback-button', children: { type: 'button', props: { children: automationEnabled ? 'Feedback, uploaded' : 'Feedback' } } },
  })`,
  '../../components/account_control': 'export const AccountControl = () => null',
  './swipe_row': "export const SwipeRow = (props) => ({ type: 'swipe', props })",
  '../../editor/identity': "export const userIdentity = (name) => ({ name: name ?? 'Guest' })",
  '../../lib/cookies': 'export const setCookie = (...cookie) => r.cookies.push(cookie)',
  '../../lib/use_is_client': isClient,
  './use_is_client': isClient,
  '../../lib/use_webmcp_tools': 'export const useWebmcpTools = (options) => { r.pageTools = options }',
  '../../lib/webmcp_execute': 'export const executeManifestTool = async (...call) => { r.calls.push(call); return r.answer }',
})
const { default: DocumentsIndex } = await load('pages/documents/index.tsx')

let mounted
let narrow
const navigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
const clipboard = (writeText) => Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText } } })
beforeEach(() => {
  fakeBrowser()
  mounted = []
  narrow = false
  document.body = new FakeElement()
  Object.defineProperty(document, 'activeElement', { get: () => mounted.at(-1)?.focused, configurable: true })
  Object.assign(window, {
    location: { origin: 'https://example.test' },
    confirm: () => true,
    matchMedia: (query) => ({
      get matches() { return narrow && query === '(max-width: 56rem)' }, addEventListener() {}, removeEventListener() {},
    }),
  })
  Object.assign(runtime, { client: true, creating: false, visits: [], cookies: [], calls: [], answer: undefined, pageTools: null })
})
afterEach(() => {
  mounted.forEach((page) => page.unmount())
  Object.defineProperty(globalThis, 'navigator', navigator)
})

const doc = (slug, rest = {}) => ({
  slug, title: `Page ${slug}`, tags: [], created_at: '2026-01-01T00:00:00Z', created_label: 'Jan 1', age_group: 'this_week',
  yours: true, claimable: false, owner_name: null, ...rest,
})
const earlier = (count, rest) => Array.from({ length: count }, (_, index) => doc(`old-${index + 1}`, { age_group: 'earlier', ...rest }))
const LISTS = ['pinned', 'yours', 'yours_count', 'archived_count', 'recent', 'continue_reading', 'errors']

function index({ yours = [], ...props } = {}) {
  const page = mount(DocumentsIndex, {
    yours, yours_count: yours.length, archived_count: 0, recent: [], pinned: [], continue_reading: null,
    today_label: 'Thursday, 1 January', day_part: 'morning', ui: { background: 'morning' },
    viewer: { name: 'Ada Lovelace', guest: false, account: null, feedback_automation_enabled: true },
    webmcp: { tools: [] }, nativeApp: false, ...props,
  })
  mounted.push(page)
  // A change shows at once where the page asked for that, and a refused answer takes it back.
  runtime.visit = (kind, url, data, options, change) => {
    const before = page.props
    runtime.visits.push({
      kind, url, data, options,
      refuse(errors) { if (change) page.update(before); options.onError(errors); options.onFinish?.() },
      succeed(answer) { page.update(answer); options.onSuccess?.(); options.onFinish?.() },
    })
    if (change) page.update(change(before))
  }
  runtime.replaceProp = (name, value) => {
    assert.equal(name, 'ui.background')
    page.update({ ui: { background: value } })
  }
  return Object.assign(page, {
    group: (heading) => page.find(`[aria-labelledby="${heading}"]`),
    titles: (heading) => page.group(heading)?.querySelectorAll('.document-row-title').map(({ text }) => text),
    listed: () => page.all('.document-row-title').map(({ text }) => text),
    pinnedTitles: () => page.all('.pinned-title').map(({ children }) => children[0].text),
    button: (text) => page.all('button').find((button) => button.text === text || button.props['aria-label'] === text),
    search: (value) => page.send(page.find('[type="search"]'), 'onChange', { target: { value } }),
    spoken: () => page.all('.notebook-sr-only').map(({ text }) => text),
    choose(row, action) {
      page.press(page.button(`More actions for Page ${row}`))
      page.press(page.all('.row-menu-item').find(({ text }) => text === action))
    },
  })
}
const lastVisit = () => runtime.visits.at(-1)
const settle = () => new Promise(setImmediate)

// --- Contents ---

test('pages are listed under when they were made, each part named, and a part with none is left out', () => {
  const page = index({ yours: [doc('b'), ...earlier(1), doc('a')] })
  assert.deepEqual(page.titles('contents-this-week'), ['Page b', 'Page a'])
  assert.deepEqual(page.titles('contents-earlier'), ['Page old-1'])
  assert.deepEqual([page.find('[id="contents-this-week"]').text, page.find('[id="contents-earlier"]').text], ['This week', 'Earlier'])
  page.update({ yours: [doc('a')] })
  assert.equal(page.group('contents-earlier'), undefined)
  page.update({ yours: earlier(1) })
  assert.equal(page.group('contents-this-week'), undefined)
})

test('the count under the list tells all pages there are, and how many are shown when not all are', () => {
  const page = index({ yours: [doc('a')] })
  assert.equal(page.find('.contents-footer').text, '1 page')
  page.update({ yours: [doc('a'), doc('b')], yours_count: 2 })
  assert.equal(page.find('.contents-footer').text, '2 pages')
  page.update({ yours_count: 60 })
  assert.equal(page.find('.contents-footer').text, '60 pages · showing the newest 2')
})

test('with no pages the list says how to start and counts nothing, unless some are archived', () => {
  const page = index()
  assert.match(page.find('.notebook-empty').text, /Your pages will be listed here/)
  assert.equal(page.find('.contents-footer'), undefined)
  page.update({ archived_count: 1 })
  assert.match(page.find('.contents-footer').text, /^0 pagesArchived \(1\)$/)
  assert.match(page.find('.notebook-empty').text, /Your pages will be listed here/)
})

test('earlier pages past the first eight wait for a press that says how many there are', () => {
  const page = index({ yours: earlier(10) })
  assert.equal(page.listed().length, 8)
  page.press(page.button('Turn the page, 2 more'))
  assert.equal(page.listed().length, 10)
  assert.equal(page.find('.document-reveal'), undefined)
})

test('typing in the search narrows the list and says how many pages match', () => {
  const page = index({ yours: [doc('a'), doc('b')] })
  assert.equal(page.spoken()[1], '')
  page.search('page')
  assert.equal(page.spoken()[1], '2 pages match')
  page.search('page b')
  assert.deepEqual([page.listed(), page.spoken()[1], page.find('[type="search"]').props.value], [['Page b'], '1 page match', 'page b'])
})

test('a search that finds nothing says so, not that there are no pages, and can be cleared', () => {
  const page = index({ yours: [doc('a'), doc('b')] })
  page.search('zebra')
  assert.deepEqual([page.listed(), page.spoken()[1]], [[], '0 pages match'])
  assert.match(page.find('.notebook-empty').text, /^No pages match\./)
  assert.equal(page.find('.contents-footer').text, '2 pages')
  page.press(page.button('Clear filters'))
  assert.deepEqual([page.listed(), page.find('[type="search"]').props.value], [['Page a', 'Page b'], ''])
})

test('only a search says it looks through the newest pages, and only when there are more', () => {
  const hint = /Searching your newest 50 of 51 pages\./
  const page = index({ yours: [doc('a', { tags: ['Work'] })], yours_count: 51 })
  assert.doesNotMatch(page.text(), hint)
  page.press(page.button('Work'))
  assert.doesNotMatch(page.text(), hint)
  page.search('page')
  assert.match(page.text(), hint)
  page.update({ yours_count: 50 })
  assert.doesNotMatch(page.text(), /Searching your newest/)
})

test('the tags there are filter the list; one is on at a time, and All takes it off', () => {
  const page = index({ yours: [doc('a', { tags: ['Work'] }), doc('b', { tags: ['Home'] })] })
  const state = () => page.find('.contents-filters').children.map(({ text, props }) => [text, props['aria-pressed']])
  assert.deepEqual(state(), [['All', true], ['Work', false], ['Home', false]])
  page.press(page.button('Home'))
  assert.deepEqual(state(), [['All', false], ['Work', false], ['Home', true]])
  assert.deepEqual([page.listed(), page.spoken()[1]], [['Page b'], '1 page match'])
  page.press(page.button('Work'))
  assert.deepEqual(page.listed(), ['Page a'])
  page.press(page.button('All'))
  assert.deepEqual([page.listed(), page.spoken()[1]], [['Page a', 'Page b'], ''])
  page.update({ yours: [doc('a')] })
  assert.equal(page.find('.contents-filters'), undefined)
})

test('on a narrow page each change of filter brings the list into view, but opening the page does not', () => {
  narrow = true
  const page = index({ yours: [doc('a', { tags: ['Work'] })] })
  assert.deepEqual(page.scrolls, [])
  const presses = [() => page.search('page'), () => page.press(page.button('Work')), () => page.press(page.button('All'))]
  for (const [times, change] of presses.entries()) {
    change()
    assert.equal(page.scrolls.length, times + 1)
    assert.equal(page.scrolls.at(-1)[0], page.find('[id="contents-heading"]'))
    assert.equal(page.scrolls.at(-1)[1].block, 'start')
  }
  page.update({ yours: [doc('a', { tags: ['Work'] }), doc('b')] })
  assert.equal(page.scrolls.length, 3, 'new pages do not move the reader')
})

test('on a narrow page a first press of a tag brings the list into view', () => {
  narrow = true
  const page = index({ yours: [doc('a', { tags: ['Work'] })] })
  page.press(page.button('Work'))
  assert.equal(page.scrolls.length, 1)
})

test('on a wide page a filter moves nothing', () => {
  const page = index({ yours: [doc('a', { tags: ['Work'] })] })
  page.search('page')
  page.press(page.button('Work'))
  assert.deepEqual(page.scrolls, [])
})

test('text typed before the page script ran stays in the search and narrows the list', (t) => {
  t.after(() => delete FakeElement.prototype.value)
  Object.defineProperty(FakeElement.prototype, 'value', {
    configurable: true, get() { return this.type === 'input' && this.props.type === 'search' ? 'page b' : undefined },
  })
  const page = index({ yours: [doc('a'), doc('b')] })
  assert.deepEqual([page.find('[type="search"]').props.value, page.listed()], ['page b', ['Page b']])
})

// --- Pins ---

test('a pinned page tells whose it is when another\'s, else its tags, else when it was made', () => {
  const page = index({
    pinned: [
      doc('a', { yours: false, owner_name: 'Bo', tags: ['Work'] }), doc('b', { owner_name: 'Ada', tags: ['Work', 'Home'] }),
      doc('c', { yours: false, owner_name: null }),
    ],
  })
  assert.deepEqual(page.all('.pinned-meta').map(({ text }) => text), ['Owned by Bo', 'Work, Home', 'Created Jan 1'])
  assert.deepEqual(page.all('.pinned-title').map(({ props }) => props.href), ['/d/a', '/d/b', '/d/c'])
  assert.deepEqual(page.all('.pin-star').map(({ props }) => props['aria-label']), ['Unpin Page a', 'Unpin Page b', 'Unpin Page c'])
  page.update({ pinned: [] })
  assert.match(page.group('pinned-heading').text, /Star any page in Contents/)
  assert.equal(page.find('.pinned-list'), undefined)
})

test('a star in Contents pins at once, above the others, and unpins from where it is pinned', () => {
  const page = index({ yours: [doc('a'), doc('b')], pinned: [doc('b')] })
  assert.deepEqual(page.group('contents-this-week').querySelectorAll('.pin-star').map(({ props }) => props['aria-pressed']), [false, true])
  page.press(page.button('Pin Page a'))
  assert.deepEqual(page.pinnedTitles(), ['Page a', 'Page b'])
  const { pinned } = page.props
  assert.ok(!Number.isNaN(Date.parse(pinned[0].pinned_at)))
  assert.equal(page.spoken().at(-1), 'Pinned Page a')
  const { kind, url, options } = lastVisit()
  assert.deepEqual([kind, url, options.only, options.preserveScroll, options.async], ['post', '/d/a/pin', LISTS, true, true])
  lastVisit().succeed({ pinned })
  page.press(page.group('contents-this-week').querySelectorAll('.pin-star')[0])
  assert.deepEqual([page.pinnedTitles(), lastVisit().kind, page.spoken().at(-1)], [['Page b'], 'delete', 'Unpinned Page a'])
  assert.deepEqual([lastVisit().options.only, lastVisit().options.preserveScroll, lastVisit().options.async], [LISTS, true, true])
})

test('a star is busy until its own answer comes, and a press meanwhile sends nothing more', () => {
  const page = index({ yours: [doc('a'), doc('b')], pinned: [doc('c')] })
  const busy = () => page.all('.pin-star').filter(({ props }) => props['aria-busy']).map(({ props }) => props['aria-label'])
  page.press(page.button('Pin Page a'))
  const first = lastVisit()
  page.press(page.button('Pin Page b'))
  assert.deepEqual(busy(), ['Unpin Page b', 'Unpin Page a', 'Unpin Page a', 'Unpin Page b'])
  page.press(page.group('contents-this-week').querySelectorAll('.pin-star')[0])
  assert.equal(runtime.visits.length, 2)
  first.options.onFinish()
  assert.deepEqual(busy(), ['Unpin Page b', 'Unpin Page b'])
  page.press(page.button('Unpin Page a'))
  assert.equal(runtime.visits.length, 3)
})

test('a refused pin says why beside the pins and can be tried again, which takes the message away', () => {
  const page = index({ yours: [doc('a')] })
  const alert = () => page.group('pinned-heading').querySelector('[role="alert"]')?.text
  for (const [errors, message] of [
    [{ pin: 'Too many pins' }, 'Too many pins'], [{ pin: ['First', 'Second'] }, 'First'], [{}, 'Pinning failed — try again'],
  ]) {
    page.press(page.button('Pin Page a'))
    assert.equal(alert(), undefined)
    lastVisit().refuse(errors)
    assert.deepEqual([alert(), page.pinnedTitles()], [message, []])
    assert.equal(page.button('Pin Page a').props['aria-busy'], undefined)
  }
})

test('unpinning in the Pinned list moves the focus to the next page, then the one before, then the heading', () => {
  const page = index({ pinned: [doc('a'), doc('b'), doc('c')] })
  for (const [slug, next] of [['b', 'Unpin Page c'], ['c', 'Unpin Page a']]) {
    page.press(page.button(`Unpin Page ${slug}`))
    page.text()
    assert.equal(page.focused.props['aria-label'], next)
    assert.deepEqual(page.focusOptions, { preventScroll: true })
  }
  page.press(page.button('Unpin Page a'))
  assert.equal(page.focused, page.find('[id="pinned-heading"]'))
  assert.equal(page.focused.props.tabIndex, -1)
})

test('unpinning the same place twice moves the focus twice', () => {
  const page = index({ pinned: [doc('a'), doc('b'), doc('c')] })
  page.press(page.button('Unpin Page a'))
  page.focused = null
  page.update({ pinned: [doc('b'), doc('c')] })
  assert.equal(page.focused, null, 'the answer does not take the focus again')
  page.press(page.button('Unpin Page b'))
  assert.equal(page.focused.props['aria-label'], 'Unpin Page c')
})

// --- Continue reading and shared pages ---

test('the page last read is offered first, and not again among the shared ones', () => {
  const last = doc('a', { yours: false, owner_name: 'Bo' })
  const page = index({ recent: [last, doc('b', { yours: false, owner_name: 'Cy' }), doc('c', { yours: false })], continue_reading: last })
  const card = page.find('.continue-card')
  assert.deepEqual([card.props.href, card.querySelector('.continue-title').text, card.querySelector('.continue-meta').text], ['/d/a', 'Page a', 'Owned by Bo'])
  const shared = page.all('.shared-row')
  assert.deepEqual(shared.map((row) => row.querySelector('.shared-title').text), ['Page b', 'Page c'])
  assert.deepEqual(shared.map((row) => row.querySelector('.shared-title').props.href), ['/d/b', '/d/c'])
  assert.deepEqual(shared.map((row) => row.querySelector('.shared-owner')?.text), ['Cy', undefined])
  page.update({ continue_reading: doc('a', { owner_name: 'Ada' }) })
  assert.equal(page.find('.continue-meta').text, 'Created Jan 1')
  page.update({ continue_reading: doc('a', { yours: false }) })
  assert.equal(page.find('.continue-meta').text, 'Created Jan 1')
  page.update({ continue_reading: null, recent: [] })
  assert.deepEqual([page.group('continue-heading'), page.group('shared-heading')], [undefined, undefined])
})

test('a shared page nobody owns can be claimed, and says so when that fails', () => {
  const page = index({ recent: [doc('a', { yours: false, claimable: true, owner_name: 'Bo' })] })
  const button = () => page.find('.notebook-claim')
  assert.deepEqual([button().text, button().props.title, page.find('.shared-owner')], ['Claim', 'Make this document yours', undefined])
  page.press(button())
  assert.deepEqual([lastVisit().url, lastVisit().data, lastVisit().options.only], ['/d/a/claim', { name: 'Ada Lovelace' }, LISTS])
  assert.deepEqual([button().text, button().props.disabled], ['Claiming…', true])
  lastVisit().refuse({ claim: 'taken' })
  assert.deepEqual([button().text, button().props.disabled], ['Try again', false])
})

test('a shared page can be pinned and shows that it is', () => {
  const page = index({ recent: [doc('a', { yours: false })] })
  const star = () => page.find('.shared-row').querySelector('.pin-star')
  page.press(star())
  assert.deepEqual([star().props['aria-pressed'], star().props['aria-busy'], page.pinnedTitles()], [true, true, ['Page a']])
  lastVisit().options.onFinish()
  page.press(star())
  assert.deepEqual([star().props['aria-pressed'], page.pinnedTitles(), lastVisit().kind], [false, [], 'delete'])
})

// --- Archiving and deleting ---

test('archiving from a row says so, and Undo takes the notice away and restores the page', () => {
  const page = index({ yours: [doc('a'), doc('b')] })
  page.choose('b', 'Archive')
  assert.deepEqual([lastVisit().url, lastVisit().data], ['/d/b/archive', { archived: true }])
  assert.equal(page.find('.contents-notice').text, '')
  lastVisit().succeed({ yours: [doc('a')] })
  assert.equal(page.find('[role="status"]').text, 'Archived “Page b”.Undo')
  page.press(page.button('Undo'))
  assert.equal(page.find('.contents-notice').text, '')
  assert.deepEqual([lastVisit().url, lastVisit().data], ['/d/b/archive', { archived: false }])
  lastVisit().succeed({})
  assert.equal(page.find('[role="status"]').text, 'Restored “Page b”.')
})

test('a refused delete says why, even when the list is empty by then', () => {
  const page = index({ yours: [doc('a')] })
  page.choose('a', 'Delete…')
  assert.deepEqual([lastVisit().kind, lastVisit().url], ['delete', '/d/a'])
  page.update({ yours: [], yours_count: 0 })
  lastVisit().refuse({ document: 'It is in use' })
  assert.equal(page.find('.document-delete-error').text, 'It is in use')
  assert.equal(page.find('.document-delete-error').props.role, 'alert')
})

test('archived pages are asked for when opened, and show once they come', () => {
  const page = index({ yours: [doc('a')], archived_count: 2 })
  const toggle = () => page.button('Archived (2)')
  assert.deepEqual([toggle().props['aria-expanded'], page.group('archived-heading')], [false, undefined])
  page.press(toggle())
  assert.deepEqual([lastVisit().kind, lastVisit().options.only], ['reload', ['archived']])
  assert.equal(page.find(`[id="${toggle().props['aria-controls']}"]`).text, 'ArchivedLoading…')
  assert.equal(toggle().props['aria-expanded'], true)
  page.update({ archived: [doc('x'), doc('y')] })
  assert.deepEqual(page.titles('archived-heading'), ['Page x', 'Page y'])
  assert.equal(page.group('archived-heading').querySelector('a').props.href, '/d/x')
  assert.doesNotMatch(page.text(), /Loading/)
  page.press(toggle())
  assert.equal(page.group('archived-heading'), undefined)
  page.press(toggle())
  page.update({ archived_count: 0, archived: [] })
  assert.deepEqual([page.find('.contents-archived-toggle'), page.group('archived-heading')], [undefined, undefined])
})

test('an archived page can be restored or deleted by its name', () => {
  const page = index({ yours: [doc('a')], archived_count: 2, archived: [doc('x'), doc('y')] })
  page.press(page.button('Archived (2)'))
  page.press(page.button('Restore Page y'))
  assert.deepEqual([lastVisit().url, lastVisit().data], ['/d/y/archive', { archived: false }])
  page.press(page.button('Delete Page x'))
  assert.deepEqual([lastVisit().kind, lastVisit().url], ['delete', '/d/x'])
})

test('in the app a row can be swiped, shows its own deletion and closes when it is refused', () => {
  const page = index({ yours: [doc('a'), doc('b')], nativeApp: true })
  const swipes = (name) => page.all('swipe').map(({ props }) => props[name])
  assert.deepEqual(swipes('closeSignal'), [0, 0])
  page.all('swipe')[1].props.onDelete()
  assert.equal(lastVisit().url, '/d/b')
  lastVisit().options.onStart()
  assert.deepEqual(swipes('deleting'), [false, true])
  lastVisit().refuse({})
  assert.deepEqual([swipes('deleting'), swipes('closeSignal')], [[false, false], [1, 1]])
  page.update({ nativeApp: false })
  assert.equal(page.find('swipe'), undefined)
})

// --- The top of the page ---

test('a chosen background shows and is kept for the next visit', () => {
  const page = index()
  assert.equal(page.find('.landing').props['data-background'], 'morning')
  page.press(page.button('Background'))
  page.press(page.all('[role="radio"]').find(({ text }) => text.startsWith('Night')))
  assert.equal(page.find('.landing').props['data-background'], 'night')
  assert.deepEqual(runtime.cookies.at(-1), ['pruf_background', 'night'])
  page.press(page.button('Background'))
  assert.equal(page.find('[aria-checked="true"]').text.startsWith('Night'), true)
})

test('opening the page keeps the reader\'s time zone once, and nothing when the browser has none', (t) => {
  let timeZone = 'Europe/Amsterdam'
  t.mock.method(Intl, 'DateTimeFormat', function format() { return { resolvedOptions: () => ({ timeZone }) } })
  const page = index()
  page.update({ day_part: 'evening' })
  assert.deepEqual(runtime.cookies, [['pruf_tz', 'Europe/Amsterdam']])
  timeZone = ''
  index()
  assert.equal(runtime.cookies.length, 1)
})

test('the greeting follows the time of day and uses a first name when there is one', () => {
  const page = index()
  const greeting = (props) => page.update(props).find('.notebook-greeting').text
  assert.equal(greeting({}), 'Good morning, Ada.')
  assert.equal(greeting({ day_part: 'evening', viewer: { name: '  Bo ' } }), 'Good evening, Bo.')
  assert.equal(greeting({ viewer: { name: null } }), 'Good evening.')
  assert.equal(page.find('.notebook-date').text, 'Thursday, 1 January')
})

test('New page asks for one without leaving the page, and cannot be pressed again meanwhile', () => {
  const page = index()
  const button = () => page.find('[id="new-document-button"]')
  assert.ok(page.send(page.find('form'), 'onSubmit').defaultPrevented)
  assert.deepEqual(runtime.visits.map(({ kind, url }) => [kind, url]), [['post', '/documents']])
  page.press(button())
  assert.equal(runtime.visits.length, 2)
  runtime.creating = true
  page.update()
  assert.deepEqual([button().text, button().props.disabled], ['Creating…', true])
})

test('New page works as a plain form before the page script runs', () => {
  const page = index({ csrf_token: 'token', viewer: { name: null, guest_name: 'Guest Fox', guest: true, account: null } })
  const form = page.find('form')
  assert.deepEqual([form.props.action, form.props.method], ['/documents', 'post'])
  const fields = () => form.querySelectorAll('input').map(({ props }) => [props.type, props.name, props.value])
  assert.deepEqual(fields(), [['hidden', 'authenticity_token', 'token'], ['hidden', 'name', 'Guest Fox']])
  page.update({ viewer: { name: 'Ada', guest_name: 'Guest Fox', guest: true, account: null } })
  assert.deepEqual(fields()[1], ['hidden', 'name', 'Ada'])
})

test('the agent prompt is copied and said to be; a refused copy shows the text to copy by hand', async () => {
  let copied
  clipboard(async (text) => { copied = text })
  const page = index()
  const button = () => page.find('[id="agent-start-trigger"]')
  page.press(button())
  await settle()
  assert.match(copied, /POST https:\/\/example\.test\/api\/docs/)
  assert.deepEqual([button().text, page.spoken()[0]], ['Copied', 'Agent prompt copied to clipboard'])
  assert.deepEqual([button().props['aria-controls'], page.find('.landing-agent-block')], [undefined, undefined])

  clipboard(() => Promise.reject(new Error('denied')))
  page.press(button())
  await settle()
  assert.deepEqual([button().text, page.spoken()[0]], ['Copy agent prompt', ''])
  assert.equal(page.find(`[id="${button().props['aria-controls']}"]`).querySelector('code').text, copied)
})

test('leaving the page soon after a copy leaves no timer behind', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const pending = new Set()
  const { setTimeout, clearTimeout } = globalThis
  t.mock.method(globalThis, 'setTimeout', (...args) => { const id = setTimeout(...args); pending.add(id); return id })
  t.mock.method(globalThis, 'clearTimeout', (id) => { pending.delete(id); clearTimeout(id) })
  clipboard(async () => {})
  const page = index()
  page.press(page.find('[id="agent-start-trigger"]'))
  await settle()
  assert.equal(pending.size, 1)
  mounted = []
  page.unmount()
  assert.equal(pending.size, 0)
})

test('what the app\'s own menu and button press is on the page', () => {
  const page = index({ recent: [doc('demo')] })
  const items = () => Object.fromEntries(page.all('native-item').map(({ props }) => [props.title, props.click ?? props.href]))
  assert.equal(items()['Copy agent prompt'], `#${page.button('Copy agent prompt').props.id}`)
  assert.equal(page.find('native-fab').props.click, `#${page.button('New page').props.id}`)
  assert.equal(items()['Open the demo'], '/d/demo')
  assert.equal(items()['Send feedback'], '.feedback-button button')
  assert.equal(page.find('.feedback-button').querySelector('button').text, 'Feedback, uploaded')
  runtime.client = false
  page.update()
  assert.deepEqual([items()['Send feedback'], page.find('.feedback-button')], [undefined, undefined])
})

test('the wordmark leads home, and the footer to the source and its author', () => {
  const page = index()
  const links = (place) => page.find(place).querySelectorAll('a').map(({ text, props }) => [text, props.href, props.target, props.rel])
  assert.deepEqual(links('.notebook-bar'), [['Thinkroom', '/', undefined, undefined]])
  assert.deepEqual(links('.landing-footer'), [
    ['Open source on GitHub★', 'https://github.com/kieranklaassen/thinkroom', '_blank', 'noreferrer'],
    ['Kieran Klaassen', 'https://github.com/kieranklaassen', '_blank', 'noreferrer'],
  ])
})

test('the demo is offered only to those who have it among their recent pages', () => {
  const page = index({ recent: [doc('demo')] })
  assert.equal(page.find('.landing-demo-link').props.href, '/d/demo')
  page.update({ recent: [doc('other')] })
  assert.equal(page.find('.landing-demo-link'), undefined)
  assert.ok(!page.all('native-item').some(({ props }) => props.title === 'Open the demo'))
})

// --- Tools for an agent in the browser ---

test('the page offers its tools, runs a request, and refuses a tool that needs an editor', async () => {
  const tools = [{ kind: 'request', name: 'create_document' }]
  index({ webmcp: { tools } })
  const { key, tools: offered, execute } = runtime.pageTools
  assert.deepEqual([key, offered], ['index', tools])
  runtime.answer = { content: [] }
  const { signal } = new AbortController()
  assert.equal(await execute(tools[0], { title: 'T' }, signal), runtime.answer)
  const [[tool, args, options]] = runtime.calls
  assert.deepEqual([tool, args, options.signal === signal], [tools[0], { title: 'T' }, true])
  assert.equal(options.viewerContext.viewer.name, 'Ada Lovelace')
  assert.match(options.viewerContext.note, /documents index/)

  const refused = await execute({ kind: 'editor', name: 'replace_content' }, {}, signal)
  assert.equal(refused.isError, true)
  assert.match(refused.content[0].text, /replace_content is only available on a document page/)
  assert.equal(runtime.calls.length, 1)
})
