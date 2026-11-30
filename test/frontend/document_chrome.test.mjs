import assert from 'node:assert/strict'
import test, { afterEach, beforeEach } from 'node:test'
import { Schema } from '@milkdown/kit/prose/model'
import { EditorState } from '@milkdown/kit/prose/state'
import { applyAwarenessUpdate, Awareness, encodeAwarenessUpdate, removeAwarenessStates } from 'y-protocols/awareness'
import { initProseMirrorDoc, ySyncPlugin } from 'y-prosemirror'
import * as Y from 'yjs'
import { fakeBrowser, FakeElement, jsx, loadApp, mount } from './component_page.mjs'

const load = loadApp({
  // Where the passage under review is now; null once it is gone.
  '../../editor/provenance': 'export const resolveReviewTarget = (_state, target) => target.now',
})
const { useFloatingChrome } = await load('pages/documents/use_floating_chrome.ts')
const { useFollowPresence } = await load('pages/documents/use_follow_presence.ts')
const { DocumentWidthHandle } = await load('components/document_width_handle.tsx')

let browser
let mounted
let awarenesses
beforeEach(() => {
  browser = fakeBrowser()
  mounted = []
  awarenesses = []
})
afterEach(() => {
  mounted.forEach((page) => page.unmount())
  awarenesses.forEach((awareness) => awareness.destroy())
})
const keep = (page) => { mounted.push(page); return page }
const schema = new Schema({ nodes: { doc: { content: 'paragraph+' }, paragraph: { content: 'text*' }, text: {} } })
const elementWith = (className, type = 'div') => Object.assign(new FakeElement(), { type, props: { className } })

// --- Floating chrome: 10 letters of 20 wide to a line of 20 high. ---

const POPOVER = { width: 200, height: 100 }
const paragraph = (length) => schema.node('paragraph', null, schema.text('x'.repeat(length)))

function chrome(props = {}) {
  const text = { top: 300, selection: { empty: false, from: 2, to: 6, head: 6 }, doc: schema.node('doc', null, [paragraph(30), paragraph(10)]) }
  const line = (pos) => Math.floor((pos - 1) / 10)
  const view = {
    state: text,
    coordsAtPos: (pos) => {
      const top = text.top + line(pos) * 20
      return { left: ((pos - 1) % 10) * 20 + 300, top, bottom: top + 20 }
    },
  }
  let shown
  function Chrome(options) {
    shown = useFloatingChrome(options)
    return [
      shown.selectionToolbarActive && jsx('div', { key: 's', className: 'selection-toolbar', ref: shown.selectionPopover.ref }),
      shown.commentAffordanceActive && jsx('div', { key: 'c', className: 'selection-toolbar', ref: shown.commentAffordance.ref }),
      shown.reviewActive && jsx('div', { key: 'r', className: 'review-popover', ref: shown.reviewPopover.ref }),
      options.composerOpen && jsx('form', { key: 'f', className: 'comment-composer--anchored', ref: shown.composerPopover.ref }),
    ]
  }
  const page = keep(mount(Chrome, {
    viewRef: { current: view }, textTarget: null, composerAnchor: null, composerOpen: false, getComposerRange: () => null,
    chromeSuppressed: false, spans: [], docTick: 0, isMobile: false, ...props,
  }, { sizeOf: () => POPOVER }))
  const now = () => { page.all('div'); return shown }
  return Object.assign(page, {
    textAt: text, now,
    shown: () => {
      const state = now()
      return Object.entries({ selection: state.selectionToolbarActive, comment: state.commentAffordanceActive, review: state.reviewActive })
        .filter(([, active]) => active).map(([name]) => name)
    },
  })
}
const SELECTION = { kind: 'selection', text: 'words' }
const CLICKED = { kind: 'comment', text: 'block' }
const review = (from = 4, to = 25) => ({ kind: 'review', target: { now: { from, to } }, keyboard: false })
const pageText = elementWith('ProseMirror')

test('each target opens its own chrome and no other', () => {
  const page = chrome()
  assert.deepEqual(page.shown(), [])
  for (const [target, name] of [[SELECTION, 'selection'], [CLICKED, 'comment'], [review(), 'review']]) {
    page.update({ textTarget: target })
    assert.deepEqual(page.shown(), [name])
  }
  page.update({ textTarget: null })
  assert.deepEqual(page.shown(), [])
})

test('an open form suppresses the chrome until it closes', () => {
  const page = chrome()
  for (const [target, name] of [[SELECTION, 'selection'], [CLICKED, 'comment'], [review(), 'review']]) {
    page.update({ textTarget: target, chromeSuppressed: true })
    assert.deepEqual(page.shown(), [])
    page.update({ chromeSuppressed: false })
    assert.deepEqual(page.shown(), [name])
  }
})

test('chrome hides while the pointer is down on the page and shows on release', () => {
  const page = chrome()
  for (const [target, name] of [[SELECTION, 'selection'], [CLICKED, 'comment'], [review(), 'review']]) {
    page.update({ textTarget: target })
    for (const end of ['pointerup', 'pointercancel', 'blur']) {
      browser.emit('pointerdown', { button: 0, target: pageText })
      assert.deepEqual(page.shown(), [], `${name} before ${end}`)
      browser.emit(end)
      assert.deepEqual(page.shown(), [name], `${name} after ${end}`)
    }
  }
})

test('pressing the chrome itself, or another button, hides nothing', () => {
  const page = chrome({ textTarget: SELECTION })
  for (const className of ['selection-toolbar', 'review-popover', 'comment-composer--anchored']) {
    const inside = Object.assign(elementWith('', 'button'), { parent: elementWith(className) })
    browser.emit('pointerdown', { button: 0, target: inside })
    assert.deepEqual(page.shown(), ['selection'], className)
  }
  browser.emit('pointerdown', { button: 2, target: pageText })
  assert.deepEqual(page.shown(), ['selection'])
})

test('the toolbar stands over the selected words, and further off on a compact page', () => {
  const page = chrome({ textTarget: SELECTION })
  const { x, y } = page.now().selectionPopover.position
  assert.equal(x + POPOVER.width / 2, 360)
  assert.ok(y + POPOVER.height <= page.textAt.top)
  const compact = chrome({ textTarget: SELECTION, isMobile: true })
  assert.ok(compact.now().selectionPopover.position.y < y)
})

test('the toolbar has no place once nothing is selected', () => {
  const page = chrome({ textTarget: SELECTION })
  page.textAt.selection = { empty: true, from: 2, to: 2, head: 2 }
  page.update({ spans: [] })
  assert.equal(page.now().selectionPopover.position, null)
})

test('the comment button stands at the click, not over the last selection', () => {
  const page = chrome({ textTarget: CLICKED })
  page.textAt.selection = { empty: true, from: 2, to: 2, head: 9 }
  page.update({ spans: [] })
  assert.equal(page.now().commentAffordance.position.x + POPOVER.width / 2, 460)
})

test('the review popover stands at the start of a long passage and follows it through edits', () => {
  const target = review(4, 35)
  const page = chrome({ textTarget: target })
  const center = () => page.now().reviewPopover.position.x + POPOVER.width / 2
  assert.equal(center(), 360)
  assert.ok(page.now().reviewPopover.position.y + POPOVER.height <= page.textAt.top)
  target.target.now = { from: 6, to: 37 }
  page.update({ docTick: 1 })
  assert.equal(center(), 400)
  assert.deepEqual(page.now().liveReviewSpan, { from: 6, to: 37 })
})

test('chrome that is already open moves to what is selected or pressed next', () => {
  const page = chrome()
  const next = { selection: { empty: false, from: 12, to: 16, head: 16 }, comment: { empty: true, from: 18, to: 18, head: 18 } }
  for (const [target, name] of [[SELECTION, 'selectionPopover'], [CLICKED, 'commentAffordance']]) {
    page.textAt.selection = { empty: target.kind === 'comment', from: 2, to: 6, head: 6 }
    page.update({ textTarget: target })
    const { y } = page.now()[name].position
    page.textAt.selection = next[target.kind]
    page.update({ textTarget: { ...target, text: 'others' } })
    assert.deepEqual([page.shown(), page.now()[name].position.y], [[target.kind], y + 20], name)
  }
  page.update({ textTarget: review(4, 8) })
  const { y } = page.now().reviewPopover.position
  page.update({ textTarget: review(14, 18) })
  assert.equal(page.now().reviewPopover.position.y, y + 20)
})

test('the review popover and the comment form follow their words when the marks around them change', () => {
  const target = review(4, 8)
  const page = chrome({ textTarget: target, composerOpen: true, composerAnchor: 'words', getComposerRange: () => ({ from: 2, to: 4 }) })
  const places = () => [page.now().reviewPopover.position.y, page.now().composerPopover.position.y]
  const before = places()
  target.target.now = { from: 14, to: 18 }
  page.textAt.top += 5
  page.update({ spans: [] })
  assert.deepEqual(page.now().liveReviewSpan, { from: 14, to: 18 })
  assert.deepEqual(places(), [before[0] + 25, before[1] + 5])
})

test('a comment form opened on other words moves to them', () => {
  let range = { from: 2, to: 4 }
  const page = chrome({ composerOpen: true, composerAnchor: 'words', getComposerRange: () => range })
  const { y } = page.now().composerPopover.position
  range = { from: 34, to: 36 }
  page.update({ composerAnchor: 'others' })
  assert.equal(page.now().composerPopover.position.y, y + 20)
})

test('the review popover closes when its passage is gone', () => {
  const target = review()
  const page = chrome({ textTarget: target })
  target.target.now = null
  page.update({ docTick: 1 })
  assert.deepEqual([page.shown(), page.now().liveReviewSpan], [[], null])
})

test('the comment form stands below the whole paragraph it is about', () => {
  const page = chrome({ composerOpen: true, composerAnchor: 'words', getComposerRange: () => ({ from: 2, to: 4 }) })
  const lastLine = page.textAt.top + 3 * 20 + 20
  assert.ok(page.now().composerPopover.position.y >= lastLine)
})

test('the comment form stays where it was when its words are gone', () => {
  let range = { from: 2, to: 4 }
  const page = chrome({ composerOpen: true, composerAnchor: 'words', getComposerRange: () => range })
  const { x, y } = page.now().composerPopover.position
  range = null
  page.textAt.top += 50
  page.update({ docTick: 1 })
  assert.deepEqual(page.now().composerPopover.position, { x, y, detached: true })
})

test('open chrome moves with its text on the next frame after a scroll or resize', () => {
  const page = chrome()
  const open = [
    [{ textTarget: SELECTION }, 'selectionPopover'], [{ textTarget: CLICKED }, 'commentAffordance'], [{ textTarget: review() }, 'reviewPopover'],
    [{ textTarget: null, composerOpen: true, composerAnchor: '', getComposerRange: () => ({ from: 2, to: 4 }) }, 'composerPopover'],
  ]
  for (const [props, name] of open) {
    page.update(props)
    for (const type of ['scroll', 'resize']) {
      const { y } = page.now()[name].position
      page.textAt.top -= 5
      browser.emit(type)
      browser.emit(type)
      assert.equal(browser.frames.size, 1)
      assert.equal(page.now()[name].position.y, y)
      browser.runFrames()
      assert.equal(page.now()[name].position.y, y - 5, `${name} on ${type}`)
    }
  }
})

test('closed chrome does nothing on scroll, and a waiting move stops with it', () => {
  const page = chrome({ textTarget: SELECTION })
  browser.emit('scroll')
  page.update({ textTarget: null })
  assert.equal(browser.frames.size, 0)
  browser.emit('scroll')
  assert.equal(browser.frames.size, 0)
  page.unmount()
  assert.equal(browser.listening(), 0)
})

// --- Following: everyone's page has the same lines of 100 high. ---

const LINES = 60
async function reader({ opened = true } = {}) {
  const ydoc = new Y.Doc()
  const fragment = ydoc.getXmlFragment('prosemirror')
  fragment.insert(0, Array.from({ length: LINES }, () => {
    const line = new Y.XmlElement('paragraph')
    line.insert(0, [new Y.XmlText('Words.')])
    return line
  }))
  const awareness = new Awareness(ydoc)
  awarenesses.push(awareness)
  const { doc, mapping } = initProseMirrorDoc(fragment, schema)
  const state = EditorState.create({ doc, plugins: [ySyncPlugin(fragment, { mapping })] })
  const line = doc.firstChild.nodeSize
  let scrollY = 0
  window.scrollBy = ({ top }) => { scrollY += top }
  const view = {
    state,
    dom: { getBoundingClientRect: () => ({ top: -scrollY, bottom: LINES * 100 - scrollY, left: 0, width: 600 }) },
    posAtCoords: ({ top }) => ({ pos: Math.floor((top + scrollY) / 100) * line + 1 }),
    coordsAtPos: (pos) => ({ top: Math.floor(pos / line) * 100 - scrollY }),
  }
  const handle = { editor: { action: (run) => run({ get: () => view }) }, provider: { awareness, doc: ydoc }, ydoc }
  let follow
  function Reader(props) { follow = useFollowPresence(props.handle); return null }
  const page = keep(mount(Reader, { handle: opened ? handle : null }))
  const at = async () => {
    page.all('div')
    await null
    for (let pass = 0; browser.frames.size > 0; pass += 1) {
      assert.ok(pass < 50, 'the page never stops scrolling')
      browser.runFrames()
    }
    return scrollY
  }
  await at()
  return Object.assign(page, {
    awareness, at, handle,
    now: () => { page.all('div'); return follow },
    follow: (clientId) => { page.now().toggleFollow(clientId); return page.now().followingClientId },
    following: () => page.now().followingClientId,
    names: () => page.now().peers.map(({ name }) => name),
    // Another person, whose presence is sent here whenever it changes.
    join(user) {
      const other = new Awareness(new Y.Doc())
      awarenesses.push(other)
      const { clientID } = other
      const send = () => applyAwarenessUpdate(awareness, encodeAwarenessUpdate(other, [clientID]), 'remote')
      const person = {
        id: clientID,
        is: (value) => { other.setLocalStateField('user', value); send() },
        // Reads line `index`, at the top tenth of the window.
        reads: (index) => {
          const anchor = Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(fragment.get(index), 0))
          other.setLocalStateField('viewport', { anchor, line: 0.1, offset: 0 })
          send()
        },
        leaves: () => removeAwarenessStates(awareness, [clientID], 'remote'),
      }
      if (user) person.is(user)
      else person.reads(0)
      return person
    },
  })
}
const ADA = { name: 'Ada', color: 'red' }
const BO = { name: 'Bo', color: 'blue' }
const placeOf = (line) => line * 100 - 80

test('the people here are the others who said who they are', async () => {
  const page = await reader()
  page.awareness.setLocalStateField('user', { name: 'Me', color: 'green' })
  const ada = page.join(ADA)
  const unnamed = page.join(null)
  assert.deepEqual(page.now().peers, [{ ...ADA, clientId: ada.id }])
  unnamed.is(BO)
  assert.deepEqual(page.names(), ['Ada', 'Bo'])
  ada.is({ ...ADA, name: 'Ada L.' })
  assert.deepEqual(page.names(), ['Ada L.', 'Bo'])
  unnamed.is({ ...BO, color: 'pink' })
  assert.equal(page.now().peers[1].color, 'pink')
  ada.leaves()
  assert.deepEqual(page.names(), ['Bo'])
})

test('people reading on do not change the list of who is here', async () => {
  const page = await reader()
  const ada = page.join(ADA)
  const { peers } = page.now()
  ada.reads(20)
  assert.equal(page.now().peers, peers)
})

test('people already here are listed when the document opens', async () => {
  const page = await reader()
  const { handle } = page.props
  page.update({ handle: null })
  page.join(ADA)
  assert.deepEqual(page.names(), [])
  page.update({ handle })
  assert.deepEqual(page.names(), ['Ada'])
})

test('following goes where the other person reads and stays with them', async () => {
  const page = await reader()
  const ada = page.join(ADA)
  ada.reads(20)
  assert.equal(await page.at(), 0)
  assert.equal(page.follow(ada.id), ada.id)
  assert.equal(await page.at(), placeOf(20))
  ada.reads(40)
  assert.equal(await page.at(), placeOf(40))
})

test('pressing the followed person again stops, and another person takes over', async () => {
  const page = await reader()
  const ada = page.join(ADA)
  const bo = page.join(BO)
  ada.reads(20)
  bo.reads(40)
  page.follow(ada.id)
  await page.at()
  assert.equal(page.follow(bo.id), bo.id)
  assert.equal(await page.at(), placeOf(40))
  ada.reads(30)
  assert.equal(await page.at(), placeOf(40))
  assert.equal(page.follow(bo.id), null)
  bo.reads(10)
  assert.equal(await page.at(), placeOf(40))
})

test('scrolling, pressing the page, or moving by key stops following', async () => {
  const page = await reader()
  const ada = page.join(ADA)
  const gestures = [
    ['wheel'], ['touchmove', { target: pageText }], ['touchstart', { target: pageText }], ['pointerdown', { target: pageText }],
    ...['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'].map((key) => ['keydown', { key }]),
  ]
  for (const [index, [type, event]] of gestures.entries()) {
    page.follow(ada.id)
    ada.reads(10 + index)
    const place = await page.at()
    assert.equal(place, placeOf(10 + index))
    browser.emit(type, event)
    assert.equal(page.following(), null, event?.key ?? type)
    ada.reads(50)
    assert.equal(await page.at(), place)
  }
})

test('typing, and pressing a person in the presence bar, keeps following', async () => {
  const page = await reader()
  const ada = page.join(ADA)
  page.follow(ada.id)
  const avatar = Object.assign(elementWith('', 'span'), { parent: elementWith('presence-avatar--human', 'button') })
  for (const type of ['pointerdown', 'touchstart']) browser.emit(type, { target: avatar })
  for (const key of ['a', 'Enter', 'ArrowLeft', 'Escape']) browser.emit('keydown', { key })
  assert.equal(page.following(), ada.id)
})

test('following stops when that person leaves, not when another does, and cannot start on someone absent', async () => {
  const page = await reader()
  const ada = page.join(ADA)
  const bo = page.join(BO)
  page.follow(ada.id)
  bo.leaves()
  assert.equal(page.following(), ada.id)
  ada.leaves()
  assert.equal(page.following(), null)
  assert.equal(page.follow(12345), null)
})

test('your own place is shared while the document is open and withdrawn after', async () => {
  const page = await reader()
  assert.ok(page.awareness.getLocalState().viewport.anchor)
  const ada = page.join(ADA)
  page.follow(ada.id)
  page.unmount()
  assert.equal(page.awareness.getLocalState().viewport, null)
  assert.equal(browser.listening(), 0)
  const { peers } = page.now()
  ada.is(BO)
  assert.equal(page.now().peers, peers)
})

test('your own place is shared once the editor is there, and not before', async () => {
  const page = await reader({ opened: false })
  assert.equal(page.awareness.getLocalState().viewport, undefined)
  page.update({ handle: page.handle })
  await page.at()
  assert.ok(page.awareness.getLocalState().viewport.anchor)
})

// --- The width handle: a page that shows the saved width as far as it fits. ---

function widthPage({ saved = null, body = 2000, rail = 300, gutter = 100, railHidden = false } = {}) {
  const page = { saved: [], resets: 0 }
  const layout = { saved, body }
  const room = () => layout.body - (railHidden ? 0 : rail) - gutter
  const visible = () => Math.min(layout.saved ?? 704, room())
  function Page({ width }) {
    return jsx('div', { className: 'doc-body' },
      jsx('main', {}, jsx('article', { className: 'doc-main' }),
        jsx(DocumentWidthHandle, {
          width,
          onChange: (next) => { layout.saved = next; mountedPage.update({ width: next }) },
          onCommit: (next) => page.saved.push(next),
          onReset: () => { page.resets += 1 },
        }),
        jsx('div', { className: 'margin-gutter' })),
      jsx('aside', { className: 'doc-rail', hidden: railHidden }))
  }
  const sizes = { 'doc-body': () => layout.body, 'doc-main': visible, 'margin-gutter': () => gutter, 'doc-rail': () => rail }
  const mountedPage = keep(mount(Page, { width: saved }, { sizeOf: (element) => ({ height: 0, width: sizes[element.classes[0]]?.() ?? 0 }) }))
  const handle = () => mountedPage.find('.document-width-handle')
  const pointer = (handler, x, rest = {}) => mountedPage.send(handle(), handler, { pointerId: 1, clientX: x, ...rest })
  return Object.assign(page, {
    mounted: mountedPage, handle, visible, layout,
    down: (x, rest) => pointer('onPointerDown', x, rest),
    move: (x, rest) => pointer('onPointerMove', x, rest),
    up: (x, rest) => pointer('onPointerUp', x, rest),
    cancel: (x) => pointer('onPointerCancel', x),
    key: (key, rest) => mountedPage.send(handle(), 'onKeyDown', { key, shiftKey: false, ...rest }),
  })
}

test('dragging the edge resizes the text as it goes and keeps the width on release, once', () => {
  const page = widthPage()
  page.down(1000)
  assert.ok(page.handle().classes.includes('is-dragging'))
  assert.equal(page.handle().captured, 1)
  page.move(1050)
  assert.equal(page.visible(), 754)
  page.move(1020.4)
  assert.equal(page.visible(), 724)
  assert.deepEqual(page.saved, [])
  page.up(1020)
  assert.deepEqual(page.saved, [724])
  assert.ok(!page.handle().classes.includes('is-dragging'))
  page.move(1300)
  page.up(1300)
  assert.deepEqual([page.visible(), page.saved], [724, [724]])
})

test('a drag that is interrupted keeps the width it showed', () => {
  const page = widthPage()
  page.down(1000)
  page.move(1100)
  page.cancel(1100)
  assert.deepEqual(page.saved, [804])
})

test('only the pointer that started the drag, with its main button, moves the edge', () => {
  const page = widthPage()
  page.down(1000, { button: 2 })
  page.move(1100)
  page.up(1100)
  assert.deepEqual([page.visible(), page.saved], [704, []])
  page.down(1000)
  page.move(1100, { pointerId: 2 })
  page.up(1100, { pointerId: 2 })
  assert.deepEqual([page.visible(), page.saved], [704, []])
  page.move(1010)
  page.up(1010)
  assert.deepEqual(page.saved, [714])
})

test('the edge stops at the narrowest and widest text, and at the room there is', () => {
  const dragTo = (x, options) => {
    const page = widthPage(options)
    page.down(1000)
    page.move(x)
    page.up(x)
    return page.saved[0]
  }
  assert.equal(dragTo(0), 576)
  assert.equal(dragTo(5000), 1120)
  assert.equal(dragTo(5000, { body: 1300 }), 900)
  assert.equal(dragTo(5000, { body: 1300, railHidden: true }), 1120)
  assert.equal(dragTo(5000, { body: 1300, gutter: 250, railHidden: true }), 1050)
  assert.equal(dragTo(5000, { body: 800 }), 576)
})

test('pressing the edge without moving it keeps what was saved', () => {
  const untouched = widthPage()
  untouched.down(1000)
  untouched.up(1000)
  assert.deepEqual(untouched.saved, [])
  const wide = widthPage({ saved: 1120, body: 1300 })
  wide.down(1000)
  wide.up(1000)
  assert.ok(wide.saved.every((width) => width === 1120))
})

test('a saved width wider than the screen resizes from the edge that is seen', () => {
  const keyed = widthPage({ saved: 1120, body: 1300 })
  keyed.key('ArrowLeft')
  assert.deepEqual(keyed.saved, [884])
  const dragged = widthPage({ saved: 1120, body: 1300 })
  dragged.down(1000)
  dragged.move(990)
  assert.equal(dragged.visible(), 890)
})

test('arrow keys resize and keep the width, in larger steps with Shift, within the limits', () => {
  const page = widthPage()
  assert.ok(page.key('ArrowRight').defaultPrevented)
  page.key('ArrowLeft')
  page.key('ArrowRight', { shiftKey: true })
  assert.deepEqual(page.saved, [720, 704, 768])
  assert.equal(page.visible(), 768)
  for (let press = 0; press < 10; press += 1) page.key('ArrowRight', { shiftKey: true })
  assert.equal(page.saved.at(-1), 1120)
  for (let press = 0; press < 10; press += 1) page.key('ArrowLeft', { shiftKey: true })
  assert.equal(page.saved.at(-1), 576)
})

test('arrow keys stop at the room there is', () => {
  const page = widthPage({ saved: 890, body: 1300 })
  page.key('ArrowRight')
  assert.deepEqual(page.saved, [900])
})

test('Home or a double press resets, and any other key is left alone', () => {
  const page = widthPage({ saved: 800 })
  assert.ok(page.key('Home').defaultPrevented)
  assert.equal(page.resets, 1)
  page.mounted.send(page.handle(), 'onDoubleClick')
  assert.equal(page.resets, 2)
  for (const key of ['End', 'ArrowUp', 'Tab', 'a']) assert.ok(!page.key(key).defaultPrevented)
  assert.deepEqual([page.resets, page.saved], [2, []])
})

test('the handle tells its width as shown, and when the page changes size', () => {
  const page = widthPage({ saved: 1120, body: 1300 })
  const told = () => [page.handle().props['aria-valuenow'], page.handle().props['aria-valuetext'].split('.')[0]]
  assert.deepEqual(told(), [900, '900 pixels'])
  page.layout.body = 1200
  browser.reportSizes()
  assert.deepEqual(told(), [800, '800 pixels'])
  assert.deepEqual([page.handle().props['aria-valuemin'], page.handle().props['aria-valuemax']], [576, 1120])
  page.mounted.unmount()
  assert.equal(browser.observers.size, 0)
})
