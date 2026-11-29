import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'
import path from 'node:path'
import test, { afterEach, beforeEach } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Schema } from '@milkdown/kit/prose/model'
import { EditorState, TextSelection } from '@milkdown/kit/prose/state'
import { applyAwarenessUpdate, Awareness, encodeAwarenessUpdate, removeAwarenessStates } from 'y-protocols/awareness'
import { initProseMirrorDoc, ySyncPlugin } from 'y-prosemirror'
import * as Y from 'yjs'

const stub = (source) => `data:text/javascript,${encodeURIComponent(source)}`
const STUBS = {
  '@milkdown/kit/core': stub('export const editorViewCtx = "view"'),
  '@milkdown/kit/utils': stub('export const $ctx = (value, key) => ({ key }); export const $prose = (make) => ({ make })'),
}
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (STUBS[specifier]) return { url: STUBS[specifier], shortCircuit: true }
    if (/^\.\.?\//.test(specifier) && context.parentURL?.startsWith('file:')) {
      const file = `${path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier)}.ts`
      if (existsSync(file)) return { url: pathToFileURL(file).href, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
})
const { bindReadPointerBroadcast, readPointers } = await import('../../app/frontend/editor/read_pointers.ts')
const { fromRelativePosition, toRelativePosition } = await import('../../app/frontend/editor/collab_positions.ts')

const schema = new Schema({
  nodes: { doc: { content: 'paragraph+' }, paragraph: { content: 'text*' }, text: {} },
})

let frames
let awarenesses
beforeEach(() => {
  frames = new Map()
  awarenesses = []
  let frame = 0
  globalThis.requestAnimationFrame = (callback) => { frames.set(++frame, callback); return frame }
  globalThis.cancelAnimationFrame = (id) => frames.delete(id)
  globalThis.window = new EventTarget()
})
afterEach(() => {
  awarenesses.forEach((awareness) => awareness.destroy())
  delete globalThis.window
  delete globalThis.document
})
function runFrame() {
  const due = [...frames.values()]
  frames.clear()
  due.forEach((callback) => callback())
}

function presence() {
  const awareness = new Awareness(new Y.Doc())
  awarenesses.push(awareness)
  return awareness
}
// One document, as its writer and its readers hold it.
function shared(text = 'The quick fox') {
  const fragment = new Y.Doc().getXmlFragment('prosemirror')
  const element = new Y.XmlElement('paragraph')
  fragment.insert(0, [element])
  element.insert(0, [new Y.XmlText(text)])
  const { doc, mapping } = initProseMirrorDoc(fragment, schema)
  const sync = ySyncPlugin(fragment, { mapping })
  return { doc, sync, anchorAt: (pos) => toRelativePosition(EditorState.create({ doc, plugins: [sync] }), pos) }
}

// The writer's editor, whose pointer plugin comes before the shared document's.
function write(page, awareness = presence()) {
  const slots = new Map([['readPointerAwareness', awareness]])
  const plugin = readPointers.find(({ make }) => make).make({ get: (key) => slots.get(key) })
  const view = {
    dispatched: 0,
    state: EditorState.create({ doc: page.doc, plugins: [plugin, page.sync] }),
    dispatch(tr) {
      view.dispatched += 1
      view.state = view.state.apply(tr)
      pluginView.update(view)
    },
  }
  const pluginView = plugin.spec.view(view)
  runFrame()
  const decorations = () => plugin.props.decorations(view.state).find()
  return {
    view, awareness,
    swap(next) {
      slots.set('readPointerAwareness', next)
      pluginView.update(view)
    },
    close: () => pluginView.destroy(),
    hear(peer) {
      applyAwarenessUpdate(awareness, encodeAwarenessUpdate(peer, [peer.clientID]), 'test')
    },
    show(peer) {
      this.hear(peer)
      runFrame()
    },
    decorations,
    /** The words after each pointer, in document order. */
    pointers: () => decorations().map(({ from }) => view.state.doc.textBetween(from, view.state.doc.content.size)),
  }
}
function reader(page, pos, user = { name: 'Ada', color: '#112233' }) {
  const awareness = presence()
  awareness.setLocalState({ user, readPointer: pos === null ? null : { anchor: page.anchorAt(pos) } })
  return awareness
}
// What a pointer draws, as much of the DOM as it uses.
function drawn(decoration) {
  const element = () => ({ style: {}, children: [], append(...children) { this.children.push(...children) } })
  globalThis.document = { createElement: element }
  const cursor = decoration.type.toDOM()
  const label = cursor.children.find((child) => child.style)
  return { text: label.textContent, label: label.style.backgroundColor, border: cursor.style.borderColor }
}

test('a reader shows at the words they are on, and moves with them as the writer edits', () => {
  const page = shared()
  const writer = write(page)
  const ada = reader(page, 5)
  writer.show(ada)
  assert.deepEqual(writer.pointers(), ['quick fox'])
  writer.view.dispatch(writer.view.state.tr.insertText('Oh. ', 1))
  assert.deepEqual(writer.pointers(), ['quick fox'])
  assert.deepEqual(drawn(writer.decorations()[0]), { text: '↗ Ada', label: '#112233', border: '#112233' })
})

test('a reader who moves on, or leaves, is not left behind', () => {
  const page = shared()
  const writer = write(page)
  const ada = reader(page, 5)
  writer.show(ada)
  ada.setLocalStateField('readPointer', { anchor: page.anchorAt(11) })
  writer.show(ada)
  assert.deepEqual(writer.pointers(), ['fox'])
  ada.setLocalStateField('readPointer', null)
  writer.show(ada)
  assert.deepEqual(writer.pointers(), [])
  ada.setLocalStateField('readPointer', { anchor: page.anchorAt(11) })
  writer.show(ada)
  removeAwarenessStates(writer.awareness, [ada.clientID], 'test')
  runFrame()
  assert.deepEqual(writer.pointers(), [])
})

test('nobody sees their own pointer', () => {
  const page = shared()
  const own = reader(page, 5)
  const writer = write(page, own)
  writer.show(reader(page, 11))
  assert.deepEqual(writer.pointers(), ['fox'])
})

test('a place that cannot be read hides that reader only', () => {
  const page = shared()
  const writer = write(page)
  const broken = presence()
  broken.setLocalState({ readPointer: { anchor: { type: 'nonsense' } } })
  writer.hear(broken)
  const gone = presence()
  gone.setLocalState({ readPointer: { anchor: shared().anchorAt(5) } })
  writer.hear(gone)
  writer.show(reader(page, 5))
  assert.deepEqual(writer.pointers(), ['quick fox'])
})

test('a reader without a name or a plain colour still shows', () => {
  const page = shared()
  const writer = write(page)
  writer.show(reader(page, 5, { name: '', color: 'not a colour' }))
  const { text, label, border } = drawn(writer.decorations()[0])
  assert.equal(text, '↗ Reader')
  assert.match(label, /^#[0-9a-f]{6}$/)
  assert.equal(border, label)
})

test('presence that moves no pointer leaves the writer\'s editor alone', () => {
  const page = shared()
  const writer = write(page)
  const ada = reader(page, 5)
  writer.show(ada)
  const before = writer.view.dispatched
  ada.setLocalStateField('viewport', { top: 100 })
  writer.show(ada)
  writer.show(reader(page, null))
  // The writer's own movements are presence too.
  writer.awareness.setLocalStateField('readPointer', { anchor: page.anchorAt(3) })
  runFrame()
  assert.equal(writer.view.dispatched, before)
})

test('many movements in one frame are drawn once, and never while presence is being told', () => {
  const page = shared()
  const writer = write(page)
  const before = writer.view.dispatched
  const [ada, grace] = [reader(page, 5), reader(page, 11)]
  writer.hear(ada)
  writer.hear(grace)
  assert.equal(writer.view.dispatched, before)
  runFrame()
  assert.equal(writer.view.dispatched, before + 1)
  assert.deepEqual(writer.pointers().sort(), ['fox', 'quick fox'])
})

test('a pointer does not change the document or the writer\'s selection', () => {
  const page = shared()
  const writer = write(page)
  writer.view.dispatch(writer.view.state.tr.setSelection(TextSelection.create(writer.view.state.doc, 2, 6)))
  const { doc, selection } = writer.view.state
  writer.show(reader(page, 5))
  assert.equal(writer.view.state.doc, doc)
  assert.ok(writer.view.state.selection.eq(selection))
})

test('after reconnecting, readers come from the new connection only', () => {
  const page = shared()
  const writer = write(page)
  const ada = reader(page, 5)
  writer.show(ada)
  const next = presence()
  writer.swap(next)
  runFrame()
  assert.deepEqual(writer.pointers(), [])
  ada.setLocalStateField('readPointer', { anchor: page.anchorAt(11) })
  writer.hear(ada)
  assert.equal(frames.size, 0)
  applyAwarenessUpdate(next, encodeAwarenessUpdate(ada, [ada.clientID]), 'test')
  runFrame()
  assert.deepEqual(writer.pointers(), ['fox'])
})

test('a closed editor is not drawn in again', () => {
  const page = shared()
  const writer = write(page)
  writer.hear(reader(page, 5))
  const before = writer.view.dispatched
  writer.close()
  writer.hear(reader(page, 11))
  runFrame()
  assert.equal(writer.view.dispatched, before)
})

// A reader's page: where the pointer is decides the position under it.
function read(page = shared(), awareness = presence()) {
  const state = EditorState.create({ doc: page.doc, plugins: [page.sync] })
  const dom = Object.assign(new EventTarget(), { blurred: 0, blur() { dom.blurred += 1 } })
  const view = { state, dom, posAtCoords: ({ left, top }) => (top < 0 ? null : { pos: left }) }
  let published = 0
  awareness.setLocalStateField('cursor', { anchor: 1 })
  awareness.on('update', () => { published += 1 })
  const unbind = bindReadPointerBroadcast({ action: (run) => run({ get: () => view }) }, awareness)
  published = 0
  return {
    awareness, dom, unbind,
    count: () => published,
    point(pos, { pointerType = 'mouse', top = 0 } = {}) {
      dom.dispatchEvent(Object.assign(new Event('pointermove'), { pointerType, clientX: pos, clientY: top }))
    },
    shared() {
      const pointer = awareness.getLocalState().readPointer
      return pointer ? fromRelativePosition(state, JSON.parse(JSON.stringify(pointer.anchor))) : null
    },
  }
}

test('a reader\'s place is shared, and their editing caret is not', () => {
  const page = read()
  assert.deepEqual([page.awareness.getLocalState().cursor, page.dom.blurred], [null, 1])
  page.point(5)
  page.point(11)
  assert.equal(page.count(), 0)
  runFrame()
  assert.deepEqual([page.shared(), page.count()], [11, 1])
  page.point(11)
  runFrame()
  assert.equal(page.count(), 1)
})

test('a place goes on being shared after a move, and after leaving in the middle of one', () => {
  const page = read()
  page.point(5)
  runFrame()
  page.point(11)
  runFrame()
  assert.deepEqual([page.shared(), page.count()], [11, 2])

  page.point(5)
  page.dom.dispatchEvent(new Event('pointerleave'))
  page.point(11)
  runFrame()
  assert.equal(page.shared(), 11)
})

test('scrolling with a finger, or pointing beside the text, shares nothing new', () => {
  const page = read()
  page.point(5, { pointerType: 'touch' })
  runFrame()
  assert.equal(page.shared(), null)
  page.point(5)
  runFrame()
  page.point(11, { top: -1 })
  runFrame()
  assert.deepEqual([page.shared(), page.count()], [5, 1])
})

for (const [how, leave] of [
  ['the pointer leaves', (page) => page.dom.dispatchEvent(new Event('pointerleave'))],
  ['the pointer is taken away', (page) => page.dom.dispatchEvent(new Event('pointercancel'))],
  ['the window loses focus', () => window.dispatchEvent(new Event('blur'))],
  ['reading ends', (page) => page.unbind()],
]) {
  test(`a place is withdrawn, also one about to be shared, when ${how}`, () => {
    const page = read()
    page.point(5)
    runFrame()
    page.point(11)
    leave(page)
    assert.equal(page.shared(), null)
    runFrame()
    assert.equal(page.shared(), null)
  })
}

test('the same place is shared again after it was withdrawn', () => {
  const page = read()
  page.point(5)
  runFrame()
  page.dom.dispatchEvent(new Event('pointerleave'))
  page.point(5)
  runFrame()
  assert.equal(page.shared(), 5)
})

test('once reading ends nothing is shared', () => {
  const page = read()
  page.unbind()
  page.point(5)
  runFrame()
  assert.deepEqual([page.shared(), page.count()], [null, 0])
})
