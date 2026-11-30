import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'
import path from 'node:path'
import test, { afterEach, beforeEach, mock } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Schema } from '@milkdown/kit/prose/model'
import { EditorState, TextSelection } from '@milkdown/kit/prose/state'
import { applyAwarenessUpdate, Awareness, encodeAwarenessUpdate, removeAwarenessStates } from 'y-protocols/awareness'
import { initProseMirrorDoc, prosemirrorToYDoc, yCursorPlugin, yCursorPluginKey, ySyncPlugin } from 'y-prosemirror'
import * as Y from 'yjs'

// Milkdown's helpers hand back what they were given.
const stub = (source) => `data:text/javascript,${encodeURIComponent(source)}`
const STUBS = {
  '@milkdown/kit/core': stub('export const editorViewCtx = "view"'),
  '@milkdown/kit/utils': stub(`
    export const $ctx = (value, key) => ({ key, value })
    export const $prose = (make) => ({ make })
  `),
}
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (STUBS[specifier]) return { url: STUBS[specifier], shortCircuit: true }
    // Finding words is all an agent's cursor needs of the suggestions.
    if (specifier === './suggestions') return nextResolve('./suggestions/text_ranges.ts', context)
    if (/^\.\.?\//.test(specifier) && context.parentURL?.startsWith('file:')) {
      const base = path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier)
      const file = [`${base}.ts`, `${base}/index.ts`].find(existsSync)
      if (file) return { url: pathToFileURL(file).href, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
})

const EDITOR = '../../app/frontend/editor'
const { gatedCursorAwareness } = await import(`${EDITOR}/cursor_awareness.ts`)
const { agentCursors, agentCursorsCtx, refreshAgentCursors } = await import(`${EDITOR}/agent_cursors.ts`)
const { selectionCallbackCtx, selectionWatcher } = await import(`${EDITOR}/selection_watcher.ts`)
const { imageUploader, uploadImage } = await import(`${EDITOR}/upload.ts`)

const schema = new Schema({
  nodes: {
    doc: { content: 'paragraph+' },
    paragraph: { content: 'inline*' },
    text: { group: 'inline' },
    image: { group: 'inline', inline: true, attrs: { src: {}, alt: {} } },
  },
})
const docOf = (...texts) =>
  schema.node('doc', null, texts.map((text) => schema.node('paragraph', null, text ? [schema.text(text)] : [])))

let frames
let awarenesses
let requests
beforeEach(() => {
  frames = new Map()
  awarenesses = []
  requests = []
  let frame = 0
  globalThis.requestAnimationFrame = (callback) => { frames.set(++frame, callback); return frame }
  globalThis.cancelAnimationFrame = (id) => frames.delete(id)
  mock.timers.enable({ apis: ['setTimeout'] })
})
afterEach(() => {
  agentPages.splice(0).forEach((page) => page.announce([]))
  awarenesses.forEach((awareness) => awareness.destroy())
  mock.timers.reset()
  mock.restoreAll()
  for (const name of ['window', 'document']) delete globalThis[name]
})

// Every request a page makes.
function server(answer) {
  mock.method(globalThis, 'fetch', async (url, init) => {
    const file = init.body.get('file')
    requests.push({ url, method: init.method, headers: new Headers(init.headers), file })
    const { status = 200, body, wait } = answer(file)
    await wait
    return new Response(JSON.stringify(body), { status })
  })
}

function runFrame() {
  const due = [...frames.values()]
  frames.clear()
  due.forEach((callback) => callback())
  mock.timers.tick(0)
}

// --- Other people's cursors

function presence(ydoc = new Y.Doc()) {
  const awareness = new Awareness(ydoc)
  awarenesses.push(awareness)
  return awareness
}

// The writer's editor: the shared document, and its cursors through the gate.
function edit(ydoc = prosemirrorToYDoc(docOf('The quick fox')), present = []) {
  const fragment = ydoc.getXmlFragment('prosemirror')
  const { doc, mapping } = initProseMirrorDoc(fragment, schema)
  const awareness = presence(ydoc)
  present.forEach((peer) => applyAwarenessUpdate(awareness, encodeAwarenessUpdate(peer, [peer.clientID]), 'test'))
  const gated = gatedCursorAwareness(awareness)
  const cursors = yCursorPlugin(gated)
  const writer = {
    awareness, gated,
    redraws: 0,
    docView: {},
    dom: new EventTarget(),
    focused: false,
    hasFocus: () => writer.focused,
    state: EditorState.create({ doc, plugins: [ySyncPlugin(fragment, { mapping }), cursors] }),
    dispatch(tr) {
      writer.redraws += 1
      writer.state = writer.state.apply(tr)
      pluginView.update(writer)
    },
    select: (from, to) =>
      writer.dispatch(writer.state.tr.setSelection(TextSelection.create(writer.state.doc, from, to))),
    close: () => pluginView.destroy(),
    /** A peer's presence arrives, as far as the socket is concerned. */
    hear: (peer) => applyAwarenessUpdate(awareness, encodeAwarenessUpdate(peer, [peer.clientID]), 'test'),
    show: (peer) => { writer.hear(peer); runFrame() },
    /** The words after each caret, and each selection's own words. */
    cursors: () => {
      const found = yCursorPluginKey.getState(writer.state).find()
      return found.filter(({ from, to, type }) => type.toDOM && from === to).map(({ from }) =>
        writer.state.doc.textBetween(from, writer.state.doc.content.size))
    },
    selections: () => yCursorPluginKey.getState(writer.state).find()
      .filter(({ from, to }) => from < to).map(({ from, to }) => writer.state.doc.textBetween(from, to)),
    /** A peer whose selection is the one an editor of this document would publish. */
    peer(from, to = from) {
      const other = presence()
      other.setLocalState({ user: { name: 'Ada', color: '#112233' }, cursor: published(ydoc, from, to) })
      return other
    },
  }
  const pluginView = cursors.spec.view(writer)
  return writer
}
// A collaborator's editor publishes its selection into presence.
function published(ydoc, from, to = from) {
  if (from === null) return null
  const copy = new Y.Doc()
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(ydoc))
  const fragment = copy.getXmlFragment('prosemirror')
  const { doc, mapping } = initProseMirrorDoc(fragment, schema)
  const awareness = presence(copy)
  const cursors = yCursorPlugin(awareness)
  const state = EditorState.create({
    doc, selection: TextSelection.create(doc, from, to), plugins: [ySyncPlugin(fragment, { mapping }), cursors],
  })
  cursors.spec.view({ state, dom: new EventTarget(), hasFocus: () => true, dispatch() {} })
    .update({ state })
  return JSON.parse(JSON.stringify(awareness.getLocalState().cursor))
}

test('another person\'s cursor and selection show at their words, and move when they move', () => {
  const writer = edit()
  const ada = writer.peer(5, 10)
  writer.show(ada)
  assert.deepEqual(writer.cursors(), [' fox'])
  assert.deepEqual(writer.selections(), ['quick'])
  ada.setLocalStateField('cursor', published(writer.awareness.doc, 11))
  writer.show(ada)
  assert.deepEqual(writer.cursors(), ['fox'])
  assert.deepEqual(writer.selections(), [])
})

test('another person\'s cursor goes away when they leave the text, and when they leave the document', () => {
  const writer = edit()
  const [ada, grace] = [writer.peer(5), writer.peer(11)]
  writer.show(ada)
  writer.show(grace)
  assert.deepEqual(writer.cursors().sort(), ['fox', 'quick fox'])
  ada.setLocalStateField('cursor', null)
  writer.show(ada)
  assert.deepEqual(writer.cursors(), ['fox'])
  removeAwarenessStates(writer.awareness, [grace.clientID], 'test')
  runFrame()
  assert.deepEqual(writer.cursors(), [])
})

test('a person already in the document shows as soon as the editor opens', () => {
  const writer = edit()
  const ada = writer.peer(5)
  assert.deepEqual(edit(writer.awareness.doc, [ada]).cursors(), ['quick fox'])
})

test('presence that moves no cursor leaves the writer\'s editor, and their own selecting, alone', () => {
  const writer = edit()
  const ada = writer.peer(5)
  writer.show(ada)
  const before = writer.redraws
  ada.setLocalStateField('viewport', { top: 100 })
  writer.show(ada)
  writer.show(writer.peer(null))
  writer.awareness.setLocalStateField('viewport', { top: 5 })
  writer.awareness.setLocalStateField('cursor', published(writer.awareness.doc, 2))
  runFrame()
  assert.equal(writer.redraws, before)
})

test('a new name or colour is redrawn', () => {
  const writer = edit()
  const ada = writer.peer(5)
  writer.show(ada)
  for (const user of [{ name: 'Ada L', color: '#112233' }, { name: 'Ada L', color: '#445566' }]) {
    const before = writer.redraws
    ada.setLocalStateField('user', user)
    writer.show(ada)
    assert.equal(writer.redraws, before + 1)
  }
})

test('many movements in one frame are drawn once', () => {
  const writer = edit()
  const notified = []
  writer.gated.on('change', () => notified.push('change'))
  writer.hear(writer.peer(5))
  writer.hear(writer.peer(11))
  assert.deepEqual(notified, [])
  runFrame()
  assert.deepEqual(notified, ['change'])
  assert.equal(writer.redraws, 1)
  assert.equal(writer.cursors().length, 2)
})

test('a closed editor is not drawn in again, even for a movement already waiting', () => {
  const writer = edit()
  writer.hear(writer.peer(5))
  writer.close()
  writer.hear(writer.peer(11))
  assert.equal(frames.size, 0)
  runFrame()
  assert.equal(writer.redraws, 0)
})

test('the writer\'s own cursor is published, and withdrawn when they leave the text', () => {
  const writer = edit()
  writer.focused = true
  writer.select(5, 10)
  const watching = edit()
  const told = encodeAwarenessUpdate(writer.awareness, [writer.awareness.clientID])
  applyAwarenessUpdate(watching.awareness, told, 'test')
  const { cursor } = watching.awareness.getStates().get(writer.awareness.clientID)
  assert.deepEqual(cursor, published(writer.awareness.doc, 5, 10))
  writer.focused = false
  writer.select(5, 5)
  assert.equal(writer.awareness.getLocalState().cursor, null)
})

test('listeners to anything else in presence hear it at once, until they stop', () => {
  const awareness = presence()
  const gated = gatedCursorAwareness(awareness)
  const heard = []
  const listener = () => heard.push('update')
  gated.on('update', listener)
  awareness.setLocalStateField('viewport', { top: 1 })
  assert.deepEqual(heard, ['update'])
  gated.off('update', listener)
  awareness.setLocalStateField('viewport', { top: 2 })
  assert.deepEqual(heard, ['update'])
})

// --- Agents' cursors

const agentPages = []
// `naturally` is where a label would stand by itself; the shift its style asks for moves it from there.
function agentPage(...texts) {
  const watching = new Set()
  class Observer {
    constructor() { this.elements = new Set() }
    observe(element) { this.elements.add(element); watching.add(this) }
    unobserve(element) { this.elements.delete(element) }
    disconnect() { watching.delete(this) }
  }
  for (const name of ['ResizeObserver', 'IntersectionObserver', 'MutationObserver']) globalThis[name] = Observer
  const listening = (target) => {
    const heard = new Set()
    target.addEventListener = (type, listener) => { heard.add(type); page.listeners.set(type, listener) }
    target.removeEventListener = (type) => heard.delete(type)
    return heard
  }
  const element = () => {
    const styles = new Map()
    return {
      className: '', children: [],
      style: { setProperty: (name, value) => styles.set(name, value), removeProperty: (name) => styles.delete(name) },
      appendChild(child) { this.children.push(child) },
      getBoundingClientRect() {
        const { left, width } = page.naturally
        const shifted = left + Number.parseFloat(styles.get('--agent-cursor-shift') ?? '0px')
        return { left: shifted, right: shifted + width, width }
      },
    }
  }
  globalThis.window = { innerWidth: 100 }
  globalThis.document = { createElement: element, getElementById: () => null, body: {} }

  const slots = new Map([[agentCursorsCtx.key, agentCursorsCtx.value]])
  const ctx = { get: (key) => slots.get(key), set: (key, value) => slots.set(key, value) }
  const plugin = agentCursors.find(({ make }) => make).make(ctx)
  const page = {
    naturally: { left: 10, width: 10 },
    listeners: new Map(),
    dispatched: 0,
    drawn: new Map(),
    state: EditorState.create({ doc: docOf(...texts), plugins: [plugin] }),
    // As ProseMirror does: a widget is drawn once per key, and destroyed when it is gone.
    dispatch(tr) {
      page.dispatched += 1
      page.state = page.state.apply(tr)
      const next = plugin.props.decorations(page.state).find()
      const keys = new Set(next.map(({ spec }) => spec.key))
      for (const [key, { spec, node }] of page.drawn) {
        if (keys.has(key)) continue
        page.drawn.delete(key)
        spec.destroy(node)
      }
      for (const { spec, type } of next) {
        if (!page.drawn.has(spec.key)) page.drawn.set(spec.key, { spec, node: type.toDOM() })
      }
    },
    announce: (list) => refreshAgentCursors({ action: (run) => run(ctx) }, list),
    /** Each cursor's label, and the words after it. */
    cursors: () => plugin.props.decorations(page.state).find().map(({ from, spec }) => [
      page.drawn.get(spec.key).node.children[0].textContent,
      page.state.doc.textBetween(from, page.state.doc.content.size, '|'),
    ]),
    /** Where the first label stands. */
    labelSpan: () => {
      const { left, right } = [...page.drawn.values()][0].node.children[0].getBoundingClientRect()
      return [left, right]
    },
    watched: () => watching.size + heard[0].size + heard[1].size,
    /** The labels still being watched, once for each observer that watches them. */
    labels: () => [...watching].flatMap((observer) => [...observer.elements])
      .filter((one) => one.textContent).map((one) => one.textContent),
  }
  const heard = (page.heard = [listening(window), listening(document)])
  slots.set('view', page)
  agentPages.push(page)
  return page
}

test('an agent\'s cursor shows its name after the words it is working on', () => {
  const page = agentPage('The quick fox', 'The lazy dog')
  page.announce([{ name: 'Scout', location: 'quick' }, { name: 'Editor', location: 'lazy' }])
  assert.deepEqual(page.cursors(), [['✦ Scout', ' fox|The lazy dog'], ['✦ Editor', ' dog']])
})

test('an agent whose words are gone, or who gave none, shows at the end of the document', () => {
  const page = agentPage('The quick fox', 'The lazy dog')
  page.announce([{ name: 'Scout', location: 'not here' }, { name: 'Editor', location: null }])
  assert.deepEqual(page.cursors(), [['✦ Scout', ''], ['✦ Editor', '']])
})

test('an agent\'s cursor follows its words as the document is edited', () => {
  const page = agentPage('The quick fox')
  page.announce([{ name: 'Scout', location: 'quick' }])
  page.dispatch(page.state.tr.insertText('Oh. ', 1))
  assert.deepEqual(page.cursors(), [['✦ Scout', ' fox']])
})

test('agents who arrive, move on and leave are redrawn without changing the document', () => {
  const page = agentPage('The quick fox')
  const { doc } = page.state
  assert.deepEqual(page.cursors(), [])
  page.announce([{ name: 'Scout', location: 'quick' }])
  page.announce([{ name: 'Scout', location: 'fox' }])
  assert.deepEqual(page.cursors(), [['✦ Scout', '']])
  assert.equal(page.drawn.size, 1)
  page.announce([])
  assert.deepEqual(page.cursors(), [])
  assert.equal(page.drawn.size, 0)
  assert.equal(page.state.doc, doc)
  assert.equal(page.dispatched, 3)
})

test('the page is watched while an agent\'s cursor is shown, and not after the last one leaves', () => {
  const page = agentPage('The quick fox')
  assert.equal(page.watched(), 0)
  page.announce([{ name: 'Scout', location: 'quick' }, { name: 'Editor', location: 'fox' }])
  assert.deepEqual(page.heard.map((types) => [...types].sort()), [['resize'], ['scroll', 'transitionend']])
  // Their size and whether they are in view.
  assert.deepEqual(page.labels().sort(), ['✦ Editor', '✦ Editor', '✦ Scout', '✦ Scout'])
  assert.equal(frames.size, 1)
  page.announce([{ name: 'Editor', location: 'fox' }])
  assert.deepEqual(page.labels(), ['✦ Editor', '✦ Editor'])
  page.announce([])
  assert.equal(page.watched(), 0)
  assert.equal(frames.size, 0)
})

// The window is 100 wide, and a label keeps 8 from either side.
function labelled(naturally) {
  const page = agentPage('The quick fox')
  page.naturally = naturally
  page.announce([{ name: 'Scout', location: 'quick' }])
  return page
}

test('an agent\'s label is moved inside the window from either side, and left alone when it fits', () => {
  for (const [left, width, span] of [
    [40, 20, [40, 60]], [8, 84, [8, 92]], [85, 30, [62, 92]], [-15, 30, [8, 38]],
  ]) {
    const page = labelled({ left, width })
    runFrame()
    assert.deepEqual(page.labelSpan(), span)
  }
})

test('a label wider than the window keeps its start in view', () => {
  const page = labelled({ left: 30, width: 200 })
  runFrame()
  assert.equal(page.labelSpan()[0], 8)
})

test('a label that was moved stays there, and goes back to its own place once that is inside', () => {
  const page = labelled({ left: 85, width: 30 })
  runFrame()
  page.listeners.get('scroll')()
  runFrame()
  assert.deepEqual(page.labelSpan(), [62, 92])
  page.naturally = { left: 40, width: 30 }
  page.listeners.get('scroll')()
  runFrame()
  assert.deepEqual(page.labelSpan(), [40, 70])
})

test('a label placed while the page was still changing is placed once more on the next frame', () => {
  for (const [change, span] of [
    [() => { window.innerWidth = 60 }, [22, 52]], [(page) => { page.naturally = { left: -20, width: 30 } }, [8, 38]],
  ]) {
    const page = labelled({ left: 40, width: 30 })
    runFrame()
    change(page)
    runFrame()
    assert.deepEqual(page.labelSpan(), span)
    assert.equal(frames.size, 0)
    page.announce([])
  }
})

test('a label wider than the window does not keep the page busy', () => {
  labelled({ left: 30, width: 200 })
  runFrame()
  runFrame()
  assert.equal(frames.size, 0)
})

test('a resize while a label\'s place is being checked has that place checked again', () => {
  const page = labelled({ left: 40, width: 30 })
  runFrame()
  page.listeners.get('resize')()
  page.listeners.get('resize')()
  assert.equal(frames.size, 1)
  runFrame()
  window.innerWidth = 60
  runFrame()
  assert.deepEqual(page.labelSpan(), [22, 52])
})

// --- The writer's selection

function watchSelection(text = 'The quick fox') {
  const slots = new Map([[selectionCallbackCtx.key, selectionCallbackCtx.value]])
  const plugin = selectionWatcher.find(({ make }) => make).make({ get: (key) => slots.get(key) })
  const view = { state: EditorState.create({ doc: docOf(text) }) }
  const pluginView = plugin.spec.view(view)
  const told = []
  return {
    view, told,
    listen: () => slots.set(selectionCallbackCtx.key, { fn: (seen, cause) => told.push([seen, cause]) }),
    apply(change) {
      const before = view.state
      view.state = before.apply(change(before.tr))
      pluginView.update(view, before)
    },
  }
}
const selectText = (from, to) => (tr) => tr.setSelection(TextSelection.create(tr.doc, from, to))

test('a moved selection and a changed document are told apart, and nothing else is told', () => {
  const watcher = watchSelection()
  watcher.listen()
  watcher.apply(selectText(2, 5))
  watcher.apply((tr) => tr.insertText('x', 2, 5))
  assert.deepEqual(watcher.told, [[watcher.view, 'selection'], [watcher.view, 'document']])
  watcher.apply((tr) => tr.setMeta('redraw', true))
  watcher.apply((tr) => tr.setSelection(tr.selection))
  assert.equal(watcher.told.length, 2)
})

test('an edit after the caret is told even though the selection stays', () => {
  const watcher = watchSelection()
  watcher.listen()
  watcher.apply((tr) => tr.insertText('!', 14))
  assert.deepEqual(watcher.told.map(([, cause]) => cause), ['document'])
})

test('a selection nobody is listening to is let go', () => {
  const watcher = watchSelection()
  watcher.apply(selectText(2, 5))
  watcher.listen()
  watcher.apply(selectText(3, 5))
  assert.equal(watcher.told.length, 1)
})

// --- Uploads

const image = (name, type = 'image/png') => new File(['pixels'], name, { type })
const list = (...files) => ({ length: files.length, item: (index) => files[index] ?? null })
test('an upload sends the file and who it is from, and gives back where it was kept', async () => {
  server(() => ({ body: { src: '/kept/a.png' } }))
  assert.equal(await uploadImage(image('a.png'), 'Ada'), '/kept/a.png')
  const [{ url, method, headers, file }] = requests
  assert.equal(url, '/api/uploads')
  assert.equal(method, 'POST')
  assert.equal(headers.get('X-Agent-Name'), 'Ada')
  assert.equal(headers.get('Content-Type'), null)
  assert.deepEqual([file.name, file.type, await file.text()], ['a.png', 'image/png', 'pixels'])
})

test('a refused upload fails with the server\'s reason, or else its status', async () => {
  const answers = [
    [{ status: 422, body: { error: 'Too large' } }, 'Too large'],
    [{ status: 500, body: {} }, 'upload failed (500)'],
    [{ status: 422, body: { src: '/kept/a.png', error: 'Not kept' } }, 'Not kept'],
    [{ status: 200, body: {} }, 'upload failed (200)'],
  ]
  let next
  server(() => next)
  for (const [answer, message] of answers) {
    next = answer
    await assert.rejects(uploadImage(image('a.png'), 'Ada'), { message })
  }
})

test('pasted images go into the text in the order they were pasted, described by their names', async () => {
  let finishFirst
  const wait = new Promise((resolve) => { finishFirst = resolve })
  server((file) => ({ body: { src: `/kept/${file.name}` }, wait: file.name === 'a.png' ? wait : null }))
  const uploading = imageUploader('Ada')(list(image('a.png'), image('b.gif', 'image/gif')), schema)
  finishFirst()
  const nodes = await uploading
  assert.deepEqual(nodes.map(({ type, attrs }) => [type.name, attrs.src, attrs.alt]), [
    ['image', '/kept/a.png', 'a.png'], ['image', '/kept/b.gif', 'b.gif'],
  ])
  assert.deepEqual(requests.map(({ headers }) => headers.get('X-Agent-Name')), ['Ada', 'Ada'])
})

test('a pasted file that is not an image is not uploaded', async () => {
  server((file) => ({ body: { src: `/kept/${file.name}` } }))
  const upload = imageUploader('Ada')
  assert.deepEqual(await upload(list(image('notes.txt', 'text/plain')), schema), [])
  assert.deepEqual(await upload(list(), schema), [])
  assert.deepEqual(requests, [])
  const mixed = await upload(list(image('notes.txt', 'text/plain'), image('a.png')), schema)
  assert.deepEqual(mixed.map(({ attrs }) => attrs.alt), ['a.png'])
  assert.equal(requests.length, 1)
})

test('a refused pasted image puts nothing in the text and says why', async () => {
  server(() => ({ status: 422, body: { error: 'Too large' } }))
  await assert.rejects(imageUploader('Ada')(list(image('a.png')), schema), { message: 'Too large' })
})
