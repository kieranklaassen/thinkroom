// The index: each document's row, its menu and tags, and the background.
import assert from 'node:assert/strict'
import test, { afterEach, beforeEach } from 'node:test'
import { fakeBrowser, FakeElement, loadApp, mount } from './component_page.mjs'

const runtime = globalThis.componentPage
const load = loadApp({
  '@inertiajs/react': `export const Link = ({ prefetch, ...props }) => ({ type: 'a', props })
    export const router = { visit: (url) => r.visits.push(url) }
    export const useForm = (name, initial) => r.useForm(name, initial)`,
  './use_is_client': 'export const useIsClient = () => r.client',
  './swipe_row': "export const SwipeRow = (props) => ({ type: 'swipe', props })",
})
const { ContentsRow } = await load('components/contents_row.tsx')
const { RowMenu } = await load('components/row_menu.tsx')
const { BackgroundPicker } = await load('components/background_picker.tsx')

let browser
let mounted
let form
beforeEach(() => {
  browser = fakeBrowser()
  mounted = []
  form = { errors: {}, processing: false, sent: [] }
  Object.assign(runtime, { client: true, visits: [] })
  // A form as the server sees it: what is sent is what it was told to send.
  runtime.useForm = (_name, initial) => {
    const [data, setData] = runtime.hooks.useState(initial)
    const { current } = runtime.hooks.useRef({ transform: (value) => value })
    return {
      data, errors: form.errors, processing: form.processing,
      setData: (field, value) => setData((before) => ({ ...before, [field]: value })),
      transform: (change) => { current.transform = change },
      patch: (url, options) => form.sent.push({ url, data: current.transform(data), options }),
      clearErrors: () => { form.errors = {} },
    }
  }
  document.body = new FakeElement()
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  Object.defineProperty(document, 'activeElement', { get: () => mounted.at(-1)?.focused, configurable: true })
})
afterEach(() => mounted.forEach((page) => page.unmount()))
const keep = (page) => { mounted.push(page); return page }
const recorder = (...names) => {
  const calls = []
  return { calls, handlers: Object.fromEntries(names.map((name) => [name, (...args) => calls.push([name, ...args])])) }
}
const elsewhere = () => Object.assign(new FakeElement(), { type: 'main', props: {} })
const STILL = { preventScroll: true }

// --- A row's menu ---

const ITEMS = ['Open', 'Pin', 'Archive', 'Delete…']
function rowMenu(props = {}) {
  const { calls, handlers } = recorder('onClose')
  const items = ITEMS.map((label) => ({ label, onSelect: () => calls.push([label]), danger: label === 'Delete…' }))
  const page = keep(mount(RowMenu, { label: 'Actions', x: 100, y: 100, items, ...handlers, ...props }))
  return Object.assign(page, {
    calls,
    at: () => page.focused?.text,
    menu: () => page.find('.row-menu'),
    key: (key) => page.send(page.focused, 'onKeyDown', { key }),
  })
}

test('a row menu opens with its first action focused, and stays where the reader then goes', () => {
  const page = rowMenu()
  assert.deepEqual([page.at(), page.focusOptions], ['Open', STILL])
  page.key('ArrowDown')
  page.update({ label: 'Others' })
  assert.equal(page.at(), 'Pin')
})

test('a row menu moves by arrows, around the ends, and by Home and End', () => {
  const page = rowMenu()
  for (const [key, label] of [
    ['ArrowDown', 'Pin'], ['ArrowDown', 'Archive'], ['ArrowUp', 'Pin'], ['End', 'Delete…'], ['ArrowDown', 'Open'], ['ArrowUp', 'Delete…'], ['Home', 'Open'],
  ]) {
    assert.ok(page.key(key).defaultPrevented)
    assert.equal(page.at(), label, key)
  }
  assert.ok(!page.key('a').defaultPrevented)
  assert.deepEqual([page.at(), page.calls], ['Open', []])
})

test('choosing an action closes the menu, then does it', () => {
  const page = rowMenu()
  for (const [index, label] of ITEMS.entries()) {
    page.calls.length = 0
    page.press(page.all('.row-menu-item')[index])
    assert.deepEqual(page.calls, [['onClose', false], [label]])
  }
})

test('only an action that destroys looks like one', () => {
  const page = rowMenu()
  assert.deepEqual(page.all('.is-danger').map(({ text }) => text), ['Delete…'])
})

test('Escape closes a row menu with the focus to give back; Tab or a press elsewhere without', () => {
  const page = rowMenu()
  browser.emit('mousedown', { target: page.all('.row-menu-item')[1] })
  browser.emit('keydown', { key: 'a' })
  assert.deepEqual(page.calls, [])
  browser.emit('keydown', { key: 'Escape' })
  browser.emit('mousedown', { target: elsewhere() })
  assert.ok(!page.key('Tab').defaultPrevented)
  assert.deepEqual(page.calls, [['onClose', true], ['onClose', false], ['onClose', false]])
  page.unmount()
  assert.equal(browser.listening(), 0)
})

test('a row menu opens at its place and keeps inside the window', () => {
  for (const [x, y, left, top] of [[100, 120, 100, 120], [-50, -50, 8, 8], [5000, 5000, 784, 616], [990, 120, 784, 120], [100, 790, 100, 616]]) {
    const { style } = rowMenu({ x, y }).menu().props
    assert.deepEqual([style.left, style.top], [left, top])
    assert.ok(style.left + style.width <= window.innerWidth)
  }
  const short = rowMenu({ y: 5000, items: [{ label: 'Open', onSelect() {} }] })
  assert.ok(short.menu().props.style.top > 616)
})

test('the browser\'s own menu does not open over a row menu', () => {
  const page = rowMenu()
  assert.ok(page.send(page.menu(), 'onContextMenu').defaultPrevented)
})

// --- A row ---

const DOCUMENT = { title: 'Flow', slug: 'flow', tags: [], created_at: '2026-01-02', created_label: '2 Jan', age_group: 'earlier' }
function row({ document: details = {}, ...props } = {}) {
  const { calls, handlers } = recorder('onTogglePin', 'onArchive', 'onDelete')
  const page = keep(mount(ContentsRow, { document: { ...DOCUMENT, ...details }, pinned: false, pending: false, ...handlers, ...props }, {
    sizeOf: ({ classes }) => (classes.includes('row-menu-button') ? { left: 600, top: 300, width: 24, height: 20 } : { width: 0, height: 0 }),
  }))
  const item = (label) => page.all('.row-menu-item').find(({ text }) => text === label)
  return Object.assign(page, {
    calls,
    openMenu: () => page.press(page.find('.row-menu-button')),
    items: () => page.all('.row-menu-item').map(({ text }) => text),
    choose: (label) => { page.openMenu(); page.press(item(label)) },
    place: () => { const { left, top } = page.find('.row-menu').props.style; return [left, top] },
    editor: () => page.find('.document-tag-editor'),
    openTags: () => page.press(page.find('.document-tag-edit')),
    type: (value) => page.send(page.find('input'), 'onChange', { target: { value } }),
    save: () => page.send(page.editor(), 'onSubmit'),
  })
}

test('a row shows its document, when it was made and its tags', () => {
  const page = row({ document: { tags: ['Research', 'Plan'] } })
  const title = page.find('.document-row-title')
  assert.deepEqual([title.text, title.props.href], ['Flow', '/d/flow'])
  assert.deepEqual([page.find('time').text, page.find('time').props.dateTime], ['2 Jan', '2026-01-02'])
  assert.deepEqual(page.all('.document-tag').map(({ text }) => text), ['Research', 'Plan'])
  page.update({ document: DOCUMENT })
  assert.equal(page.find('.contents-row-meta'), undefined)
})

test('a row menu offers what fits the document, and each action acts on it', () => {
  const page = row()
  page.openMenu()
  assert.deepEqual(page.items(), ['Open', 'Pin', 'Add tag', 'Archive', 'Delete…'])
  assert.deepEqual(page.all('.is-danger').map(({ text }) => text), ['Delete…'])
  page.update({ pinned: true, document: { ...DOCUMENT, tags: ['Plan'] } })
  assert.deepEqual(page.items(), ['Open', 'Unpin', 'Edit tags', 'Archive', 'Delete…'])
  for (const label of ['Unpin', 'Archive', 'Delete…', 'Open', 'Edit tags']) {
    page.choose(label)
    assert.equal(page.find('.row-menu'), undefined)
  }
  assert.deepEqual(page.calls.map(([name]) => name), ['onTogglePin', 'onArchive', 'onDelete'])
  assert.deepEqual(runtime.visits, ['/d/flow'])
  assert.ok(page.editor())
})

test('a row menu and its button are named for its document', () => {
  const page = row()
  page.openMenu()
  const [button, menu] = [page.find('.row-menu-button'), page.find('.row-menu')]
  assert.deepEqual([button.props['aria-label'], button.props['aria-haspopup']], ['More actions for Flow', 'menu'])
  assert.deepEqual([menu.props['aria-label'], menu.props.role], ['Actions for Flow', 'menu'])
})

test('the star pins the row and shows its state', () => {
  const page = row()
  const star = () => page.find('.pin-star')
  assert.deepEqual([star().props['aria-label'], star().props['aria-pressed'], star().props['aria-busy']], ['Pin Flow', false, undefined])
  page.press(star())
  page.update({ pinned: true, pending: true })
  assert.deepEqual([star().props['aria-label'], star().props['aria-pressed'], star().props['aria-busy']], ['Unpin Flow', true, true])
  assert.deepEqual(page.calls.map(([name]) => name), ['onTogglePin'])
})

test('the menu opens under its button, or at the pointer for a right-click', () => {
  const page = row()
  page.openMenu()
  assert.deepEqual(page.place(), [416, 324])
  assert.equal(page.find('.row-menu-button').props['aria-expanded'], true)
  assert.ok(page.send(page.find('.contents-row'), 'onContextMenu', { clientX: 70, clientY: 90 }).defaultPrevented)
  assert.deepEqual(page.place(), [70, 90])
})

test('Escape gives the focus back to the menu button; a press elsewhere does not', () => {
  const page = row()
  page.openMenu()
  browser.emit('mousedown', { target: elsewhere() })
  assert.deepEqual([page.find('.row-menu'), page.focused.text], [undefined, 'Open'])
  page.openMenu()
  page.focusOptions = null
  browser.emit('keydown', { key: 'Escape' })
  assert.equal(page.find('.row-menu'), undefined)
  assert.deepEqual([page.focused, page.focusOptions], [page.find('.row-menu-button'), STILL])
  assert.equal(page.find('.row-menu-button').props['aria-expanded'], false)
})

test('until the page script runs, a row\'s controls say they are not ready but can be reached', () => {
  const states = (page) => ['.pin-star', '.document-tag-edit', '.row-menu-button'].map((name) => page.find(name).props['aria-disabled'])
  runtime.client = false
  const page = row()
  assert.deepEqual(states(page), [true, true, true])
  assert.ok(page.all('button').every(({ props }) => !props.disabled))
  runtime.client = true
  page.update()
  assert.deepEqual(states(page), [undefined, undefined, undefined])
})

test('a row that can be swiped still has its menu, and passes on its own deletion', () => {
  const deleted = []
  const page = row({ swipe: { deleting: true, onDelete: () => deleted.push('swiped'), closeSignal: 4 } })
  const { slug, deleting, onDelete, closeSignal } = page.find('swipe').props
  onDelete()
  assert.deepEqual([slug, deleting, closeSignal, deleted, page.calls], ['flow', true, 4, ['swiped'], []])
  assert.ok(page.send(page.find('.document-row-title'), 'onContextMenu', { clientX: 70, clientY: 90 }).defaultPrevented)
  assert.deepEqual([page.place(), page.items().length], [[70, 90], 5])
  assert.equal(row().find('swipe'), undefined)
})

// --- Tags ---

test('the tag button opens and closes the editor, on the tags there are', () => {
  const page = row({ document: { tags: ['Research', 'Plan'] } })
  const button = () => page.find('.document-tag-edit')
  assert.deepEqual([page.editor(), button().text, button().props['aria-expanded']], [undefined, 'Edit tags', false])
  page.openTags()
  const input = page.find('input')
  assert.deepEqual([input.props.value, input.props.autoFocus, button().props['aria-expanded']], ['Research, Plan', true, true])
  assert.equal(page.find('label').props.htmlFor, input.props.id)
  assert.equal(page.find('.document-tag-help').props.id, input.props['aria-describedby'])
  page.openTags()
  assert.equal(page.editor(), undefined)
  page.update({ document: DOCUMENT })
  assert.equal(button().text, '+ Add tag')
})

test('saving sends the tags as typed, trimmed, for this document, keeping the place and reloading every list', () => {
  const page = row({ document: { tags: ['Plan'] } })
  page.openTags()
  page.type(' Research ,Deep work')
  assert.equal(page.find('input').props.value, ' Research ,Deep work')
  assert.ok(page.save().defaultPrevented)
  const [{ url, data, options }] = form.sent
  assert.deepEqual([url, data, options.preserveScroll], ['/d/flow/tags', { tags: ['Research', 'Deep work'] }, true])
  for (const list of ['pinned', 'yours', 'recent', 'errors']) assert.ok(options.only.includes(list), list)
})

test('the Save button sends the form, and the editor closes only once it is saved', () => {
  const page = row()
  page.openTags()
  page.type('Plan')
  page.press(page.find('.document-tag-save'))
  assert.equal(form.sent.length, 1)
  assert.ok(page.editor())
  form.sent[0].options.onSuccess()
  assert.equal(page.editor(), undefined)
})

test('while tags are being saved they cannot be saved again', () => {
  const page = row()
  page.openTags()
  const button = () => page.find('.document-tag-save')
  assert.deepEqual([button().text, button().props.disabled], ['Save', false])
  form.processing = true
  page.update()
  assert.deepEqual([button().text, button().props.disabled], ['Saving…', true])
})

test('refused tags say why, and the reason is gone once the editor is cancelled', () => {
  const page = row()
  page.openTags()
  assert.deepEqual([page.find('.document-tag-error'), page.find('input').props['aria-invalid']], [undefined, false])
  for (const errors of ['Too many tags', ['Too many tags', 'Other'], [null, 'Too many tags']]) {
    form.errors = { tags: errors }
    page.update()
    const told = page.find('.document-tag-error')
    assert.deepEqual([told.text, told.props.role, page.find('input').props['aria-invalid']], ['Too many tags', 'alert', true])
  }
  for (const errors of [[], [4], 4]) {
    form.errors = { tags: errors }
    page.update()
    assert.equal(page.find('.document-tag-error'), undefined)
  }
  form.errors = { tags: 'Too many tags' }
  page.update()
  page.press(page.find('.document-tag-cancel'))
  assert.equal(page.editor(), undefined)
  page.openTags()
  assert.equal(page.find('.document-tag-error'), undefined)
  assert.deepEqual(form.sent, [])
})

// --- The background ---

const NAMES = ['morning', 'terracotta', 'paper', 'night']
function background(value = 'morning') {
  const calls = []
  const page = keep(mount(BackgroundPicker, { value, onChange: (next) => { calls.push(next); page.update({ value: next }) } }))
  const options = () => page.all('.background-option')
  return Object.assign(page, {
    calls, options,
    trigger: () => page.find('.notebook-bar-button'),
    open: () => { page.press(page.trigger()); return page },
    is: () => Boolean(page.find('.background-popover')),
  })
}

test('the background menu opens on the one in use, without moving the page', () => {
  const page = background('paper')
  assert.equal(page.trigger().props['aria-haspopup'], 'dialog')
  assert.deepEqual([page.is(), page.trigger().props['aria-expanded']], [false, false])
  page.open()
  assert.deepEqual([page.is(), page.trigger().props['aria-expanded']], [true, true])
  assert.deepEqual(['.background-popover', '.background-picker'].map((name) => [page.find(name).props.role, page.find(name).props['aria-label']]), [
    ['dialog', 'Background'], ['radiogroup', 'Background'],
  ])
  assert.deepEqual([page.focused, page.focusOptions], [page.options()[2], STILL])
  assert.deepEqual(page.options().map((option) => option.querySelector('.background-label').text), ['Morning', 'Terracotta', 'Paper', 'Night'])
})

test('one background is checked and reached by Tab, and the focus stays where it is', () => {
  const page = background().open()
  page.focused = null
  for (const value of NAMES) {
    page.update({ value })
    const checked = NAMES.map((name) => name === value)
    assert.deepEqual(page.options().map(({ props }) => props['aria-checked']), checked)
    assert.deepEqual(page.options().map(({ props }) => props.tabIndex === 0), checked)
    assert.deepEqual(page.options().map((option) => option.querySelector('.background-check').text), checked.map((on) => (on ? '✓' : '')))
    assert.deepEqual(page.options().map(({ classes }) => classes.includes('is-active')), checked)
  }
  assert.equal(page.focused, null)
})

test('a press chooses a background, closes the menu and gives the focus back', () => {
  for (const [index, name] of NAMES.entries()) {
    const page = background().open()
    page.press(page.options()[index])
    assert.deepEqual([page.calls, page.is(), page.focused], [[name], false, page.trigger()])
  }
})

test('arrows, Home and End choose a background and move to it, leaving the menu open', () => {
  const page = background().open()
  for (const [from, key, to] of [
    [0, 'ArrowDown', 1], [1, 'ArrowRight', 2], [3, 'ArrowDown', 0], [3, 'ArrowRight', 0], [2, 'ArrowUp', 1], [2, 'ArrowLeft', 1],
    [0, 'ArrowUp', 3], [0, 'ArrowLeft', 3], [1, 'End', 3], [2, 'Home', 0],
  ]) {
    page.focusOptions = null
    assert.ok(page.send(page.options()[from], 'onKeyDown', { key }).defaultPrevented)
    assert.deepEqual([page.calls.at(-1), page.focused, page.focusOptions], [NAMES[to], page.options()[to], STILL], `${key} from ${from}`)
  }
  assert.ok(page.is())
  const chosen = page.calls.length
  for (const key of ['Enter', ' ', 'Tab', 'a']) assert.ok(!page.send(page.options()[0], 'onKeyDown', { key }).defaultPrevented)
  assert.equal(page.calls.length, chosen)
})

test('Escape closes the background menu and gives the focus back, changing nothing', () => {
  const page = background().open()
  browser.emit('keydown', { key: 'Escape' })
  assert.deepEqual([page.is(), page.focused, page.calls], [false, page.trigger(), []])
})

test('until the page script runs, the background button says it is not ready but can be reached', () => {
  runtime.client = false
  const page = background()
  assert.deepEqual([page.trigger().props['aria-disabled'], page.trigger().props.disabled], [true, undefined])
  runtime.client = true
  page.update()
  assert.equal(page.trigger().props['aria-disabled'], undefined)
})
