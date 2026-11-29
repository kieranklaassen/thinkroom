import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'
import path from 'node:path'
import test, { afterEach, beforeEach, mock } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

// The drawing and export modules answer when a test says so; Milkdown's helpers
// hand back what they were given, so the node view is built as Milkdown would.
const runtime = (globalThis.sketchView = {})
const stub = (source) => `data:text/javascript,${encodeURIComponent(`const runtime = globalThis.sketchView\n${source}`)}`
const STUBS = {
  '@milkdown/kit/utils': stub(`
    export const $ctx = (value, key) => ({ key, value })
    export const $prose = (plugin) => ({ plugin })
    export const $view = (type, nodeView) => ({ nodeView })
    export const $remark = () => []
    export const $nodeSchema = () => ({ node: 'sketch' })
  `),
  './preview': stub(`
    const pending = (list, call) => new Promise((resolve, reject) => list.push({ ...call, resolve, reject }))
    export const renderSketchPreview = (scene) => runtime.light(scene)
    export const storedSketchViewport = (scene, width, height) => {
      runtime.measured.push({ scene, width, height })
      return runtime.stored
    }
    export const fitSketchViewport = () => ({ height: 320, scrollX: 5, scrollY: 6, zoom: 0.5 })
    export const renderExactSketchPreview = (scene, width, viewport) =>
      pending(runtime.exact, { scene, width, viewport })
  `),
  './export': stub(`
    export const downloadSketchSvg = (scene, name) => new Promise((resolve, reject) =>
      runtime.downloads.push({ scene, name, resolve, reject }))
  `),
  './excalidraw_loader': stub('export const warmSketchTools = () => { runtime.warmed += 1 }'),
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

// As much of the DOM as a sketch uses, with events that bubble.
class FakeElement {
  constructor(tag) {
    Object.assign(this, { tag, className: '', children: [], parent: null, attributes: {}, dataset: {}, listeners: [], value: '', hidden: false })
    this.style = { setProperty(name, value) { this[name] = value } }
    const names = () => this.className.split(' ').filter(Boolean)
    this.classList = {
      add: (name) => this.classList.toggle(name, true),
      remove: (name) => this.classList.toggle(name, false),
      contains: (name) => names().includes(name),
      toggle: (name, on) => {
        this.className = [...names().filter((other) => other !== name), ...(on ? [name] : [])].join(' ')
      },
    }
  }
  get isConnected() { return this === document.body || Boolean(this.parent?.isConnected) }
  append(...children) { children.forEach((child) => { child.parent = this; this.children.push(child) }) }
  replaceChildren(...children) {
    this.children.forEach((child) => { child.parent = null })
    this.children = []
    this.append(...children)
  }
  contains(other) { return other === this || Boolean(other?.parent && this.contains(other.parent)) }
  setAttribute(name, value) { this.attributes[name] = value }
  removeAttribute(name) {
    delete this.attributes[name]
    if (name === 'tabindex') delete this.tabIndex
    if (name === 'title') delete this.title
  }
  addEventListener(type, handler) { this.listeners.push({ type, handler }) }
  removeEventListener(type, handler) {
    this.listeners = this.listeners.filter((entry) => entry.type !== type || entry.handler !== handler)
  }
  querySelectorAll(selector) {
    const [, name, needsId] = selector.match(/^\.([\w-]+)(\[data-sketch-id\])?$/)
    const found = this.children.flatMap((child) => [child, ...child.all()])
    return found.filter((node) => node.classList.contains(name) && (!needsId || node.dataset.sketchId))
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null }
  all() { return this.children.flatMap((child) => [child, ...child.all()]) }
}
const { sketchNodeViewPlugins } = await import('../../app/frontend/editor/sketch/node_view.ts')
const { attrsFromSketchData, dataFromSketchNode } = await import('../../app/frontend/editor/sketch/schema.ts')

// Set after the imports: ProseMirror reads a document it finds while loading.
globalThis.Node = FakeElement
globalThis.document = { createElement: (tag) => new FakeElement(tag), activeElement: null, body: new FakeElement('body') }
globalThis.ResizeObserver = class {
  constructor(callback) { runtime.resize = { callback, observed: [], connected: true } }
  observe(target) { runtime.resize.observed.push(target) }
  disconnect() { runtime.resize.connected = false }
}

beforeEach(() => {
  Object.assign(runtime, {
    light: (scene) => Object.assign(new FakeElement('light'), { scene }),
    stored: null, measured: [], exact: [], downloads: [], warmed: 0, warnings: [],
  })
  document.activeElement = null
  document.body = new FakeElement('body')
  mock.timers.enable({ apis: ['setTimeout'] })
  mock.method(console, 'warn', (...args) => runtime.warnings.push(args))
})
afterEach(() => {
  mock.timers.reset()
  mock.restoreAll()
})

const TYPE = { name: 'thinkroomSketch' }
const STORED = { height: 400, scrollX: 1, scrollY: 2, zoom: 1 }
const sceneAt = (x) => ({
  type: 'excalidraw', version: 2, appState: { viewBackgroundColor: '#ffeeaa' }, files: {},
  elements: [{ id: 'box', type: 'rectangle', x, y: 0, width: 10, height: 10 }],
})
const sketch = ({ x = 0, ...data } = {}) => {
  const attrs = attrsFromSketchData({ id: 'a', formatVersion: 1, description: 'Flow', height: 400, scene: sceneAt(x), ...data })
  return { type: TYPE, attrs, data: dataFromSketchNode({ attrs }) }
}
const invalid = () => ({ type: TYPE, attrs: { ...sketch().attrs, scene: 'not json' } })

function start(node = sketch(), { enabled = true } = {}) {
  const calls = []
  const state = { enabled }
  const record = (name) => (...args) => { calls.push([name, ...args]) }
  // Looked up on every use, so a render that replaced the controls is seen.
  state.controls = {
    edit: record('edit'), save: record('save'), insert: record('insert'),
    delete: record('delete'), close: record('close'), enabled: () => state.enabled,
  }
  const ctx = { get: (key) => { assert.equal(key, 'sketchControls'); return state.controls } }
  const { nodeView } = sketchNodeViewPlugins.find((plugin) => plugin.nodeView)
  const view = nodeView(ctx)(node)
  document.body.append(view.dom)
  const [preview, mount, caption, download, remove] = view.dom.children
  Object.assign(preview, { clientWidth: 0 })
  const [title] = caption.children
  return { view, ctx, calls, state, record, dom: view.dom, preview, mount, caption, download, remove, title }
}

function fire(target, type, props = {}) {
  let stopped = false
  const event = {
    type, target, button: 0, defaultPrevented: false, ...props,
    preventDefault: () => { event.defaultPrevented = true },
    stopPropagation: () => { stopped = true },
  }
  for (let node = target; node && !stopped; node = node.parent) {
    node.listeners.filter((entry) => entry.type === type).forEach(({ handler }) => handler(event))
  }
  return event
}
const type = (title, value) => {
  title.value = value
  fire(title, 'input')
}
const settled = async () => { for (let i = 0; i < 5; i += 1) await null }
const names = (calls) => calls.map(([name]) => name)
const drawn = ({ preview }) => preview.children.map((child) => child.tag === 'light' ? child.scene.elements[0].x : child.tag)

test('a sketch is built from the same elements, in the same order', () => {
  const { dom, caption, preview, download, remove, title } = start()
  assert.deepEqual(dom.all().map((node) => [node.tag, node.className]), [
    ['div', 'thinkroom-sketch-preview'],
    ['light', ''],
    ['div', 'thinkroom-sketch-editor-mount'],
    ['figcaption', 'thinkroom-sketch-caption is-editable'],
    ['input', 'thinkroom-sketch-title'],
    ['button', 'sketch-download-button'],
    ['button', 'sketch-delete-tape'],
  ])
  assert.deepEqual([dom.tag, dom.className, dom.contentEditable], ['figure', 'thinkroom-sketch is-editable', 'false'])
  assert.deepEqual(dom.attributes, { role: 'button', 'aria-label': 'Flow' })
  assert.deepEqual([dom.tabIndex, dom.title, dom.dataset.sketchId], [0, 'Edit sketch', 'a'])
  assert.deepEqual([title.type, title.maxLength, title.value, title.attributes], ['text', 500, 'Flow', { 'aria-label': 'Sketch title' }])
  assert.deepEqual([title.readOnly, title.tabIndex, title.placeholder], [false, 0, 'Add a title…'])
  assert.deepEqual(
    [download.type, download.textContent, download.contentEditable, download.hidden, download.attributes],
    ['button', 'Download', 'false', false, { 'aria-label': 'Download sketch as SVG' }],
  )
  assert.deepEqual(
    [remove.type, remove.textContent, remove.contentEditable, remove.hidden, remove.attributes],
    ['button', '×', 'false', false, { 'aria-label': 'Delete sketch' }],
  )
  assert.equal(caption.classList.contains('is-empty'), false)
  assert.equal(preview.style.height, '400px')
  assert.equal(runtime.warmed, 1)
  assert.deepEqual(runtime.resize.observed, [preview])
})

test('the tape varies with the sketch id and follows it', () => {
  const { view, dom } = start()
  const tape = () => ['width', 'offset', 'angle'].map((name) => dom.style[`--sketch-tape-${name}`])
  assert.deepEqual(tape(), ['100px', '10px', '-1.1deg'])
  view.update(sketch({ id: 'b' }))
  assert.equal(dom.dataset.sketchId, 'b')
  assert.notDeepEqual(tape(), ['100px', '10px', '-1.1deg'])
})

test('the tape is the one the server drew for the same id', () => {
  const ids = ['sketch-Flow_42', '3f0c9a5e-7d1b-4e7f-9a31-5b2d8c6e4f10', 'Z'.repeat(100)]
  const drawn = execFileSync('ruby', [
    '-e', 'load ARGV.shift; ARGV.each { |id| puts SketchPreview.send(:tape_style, id) }',
    fileURLToPath(new URL('../../app/services/sketch_preview.rb', import.meta.url)), ...ids,
  ], { encoding: 'utf8' }).trim().split('\n')
  const tapes = ids.map((id) => {
    const { dom } = start(sketch({ id }))
    return ['width', 'offset', 'angle'].map((name) => `--sketch-tape-${name}: ${dom.style[`--sketch-tape-${name}`]}`).join('; ')
  })
  assert.deepEqual(tapes, drawn)
})

test('a sketch is announced by its title, or as a sketch, with the words in it', () => {
  const words = {
    ...sceneAt(0),
    elements: ['Start', ' End ', 'Start', ' '].map((text, i) => ({ id: `t${i}`, type: 'text', x: 0, y: 0, width: 10, height: 10, text })),
  }
  const label = (data) => start(sketch(data)).dom.attributes['aria-label']
  assert.equal(label({ scene: words }), 'Flow: Start, End')
  assert.equal(label({ scene: words, description: '' }), 'Sketch: Start, End')
  assert.equal(label({ description: '' }), 'Sketch')
})

test('a sketch that becomes read-only loses its role, tab stop and tooltip', () => {
  const { view, state, dom, title } = start()
  assert.deepEqual([dom.attributes.role, dom.tabIndex, dom.title], ['button', 0, 'Edit sketch'])
  state.enabled = false
  view.update(sketch())
  assert.deepEqual([dom.attributes.role, dom.tabIndex, dom.title], [undefined, undefined, undefined])
  assert.deepEqual([title.readOnly, title.tabIndex, title.placeholder], [true, -1, ''])
})

test('a reader gets a plain sketch, and each redraw asks again', () => {
  const { view, state, dom, caption, title, remove, download } = start(sketch(), { enabled: false })
  assert.deepEqual([dom.className, caption.className], ['thinkroom-sketch', 'thinkroom-sketch-caption'])
  assert.deepEqual([dom.attributes.role, dom.tabIndex, dom.title], [undefined, undefined, undefined])
  assert.deepEqual([title.readOnly, title.tabIndex, title.placeholder], [true, -1, ''])
  assert.deepEqual([remove.hidden, download.hidden], [true, false])
  state.enabled = true
  view.update(sketch())
  assert.equal(dom.attributes.role, 'button')
  assert.equal(remove.hidden, false)
})

test('turning editing off closes every sketch and makes each one plain', () => {
  const { ctx, calls, state, dom, remove } = start()
  const plugins = sketchNodeViewPlugins.filter((entry) => entry.plugin).map((entry) => entry.plugin(ctx))
  const interactivity = plugins.find((plugin) => plugin.spec.view)
  const warmed = runtime.warmed
  const { update } = interactivity.spec.view({ dom: document.body })
  assert.equal(runtime.warmed, warmed + 1)
  assert.deepEqual(calls, [])
  state.enabled = false
  update()
  assert.equal(runtime.warmed, warmed + 1)
  assert.deepEqual(calls, [['close', 'a']])
  assert.equal(dom.classList.contains('is-editable'), false)
  assert.equal(remove.hidden, true)
})

test('the light preview is there at once, the exact one is measured before paint', async () => {
  const view = start()
  assert.deepEqual(drawn(view), [0])
  assert.deepEqual(runtime.measured, [])
  view.preview.clientWidth = 700
  // One microtask, so before anything the page queues from here.
  await null
  assert.deepEqual(runtime.measured, [{ scene: sketch().data.scene, width: 700, height: 400 }])
  assert.deepEqual(drawn(view), [0])
  assert.equal(view.preview.style.height, '320px')
  runtime.exact[0].resolve(new FakeElement('exact'))
  await settled()
  assert.deepEqual(drawn(view), ['exact'])
  assert.deepEqual(runtime.exact[0].viewport, { height: 320, scrollX: 5, scrollY: 6, zoom: 0.5 })
})

test('the width falls back to the figure, then to a default', async () => {
  const { dom, view } = start()
  dom.clientWidth = 500
  await null
  dom.clientWidth = 0
  view.update(sketch({ x: 1 }))
  await null
  assert.deepEqual(runtime.measured.map(({ width }) => width), [500, 640])
})

test('a scene replaced before it was measured is never measured', async () => {
  const view = start()
  view.view.update(sketch({ x: 1 }))
  await settled()
  assert.deepEqual(runtime.measured.map(({ scene }) => scene.elements[0].x), [1])
  assert.deepEqual(drawn(view), [1])
})

test('a scene replaced while its exact preview was drawn keeps the newer one', async () => {
  const view = start()
  await null
  view.view.update(sketch({ x: 1 }))
  await null
  runtime.exact[0].resolve(new FakeElement('old'))
  await settled()
  assert.deepEqual(drawn(view), [1])
  runtime.exact[1].resolve(new FakeElement('new'))
  await settled()
  assert.deepEqual(drawn(view), ['new'])
})

test('a failed or empty exact preview leaves the light one', async () => {
  const view = start()
  await null
  runtime.exact[0].reject(new Error('no canvas'))
  await settled()
  assert.deepEqual(drawn(view), [0])
  view.view.update(sketch({ x: 1 }))
  await null
  runtime.exact[1].resolve(null)
  await settled()
  assert.deepEqual(drawn(view), [1])
})

test('only a changed scene is redrawn', async () => {
  const view = start()
  await null
  view.view.update(sketch({ description: 'Renamed' }))
  await settled()
  assert.equal(runtime.measured.length, 1)
  assert.equal(view.title.value, 'Renamed')
  assert.equal(view.dom.attributes['aria-label'], 'Renamed')
})

test('a new height alone resizes the preview without redrawing it', async () => {
  runtime.stored = STORED
  const view = start()
  await null
  runtime.exact[0].resolve(new FakeElement('exact'))
  await settled()
  const [shown] = view.preview.children
  view.view.update(sketch({ height: 500 }))
  await settled()
  assert.equal(view.preview.style.height, '500px')
  assert.deepEqual([view.preview.children.length, view.preview.children[0] === shown], [1, true])
  assert.deepEqual([runtime.measured.length, runtime.exact.length], [1, 1])
})

test('a new width redraws; the same width or none does not', async () => {
  const view = start()
  view.preview.clientWidth = 700
  await null
  runtime.resize.callback()
  view.preview.clientWidth = 0
  runtime.resize.callback()
  await null
  assert.equal(runtime.measured.length, 1)
  view.preview.clientWidth = 800
  runtime.resize.callback()
  assert.equal(runtime.measured.length, 1)
  await null
  assert.deepEqual(runtime.measured.map(({ width }) => width), [700, 800])
  runtime.exact[0].resolve(new FakeElement('narrow'))
  runtime.exact[1].resolve(new FakeElement('wide'))
  await settled()
  assert.deepEqual(drawn(view), ['wide'])
})

test('an invalid sketch is not redrawn when its width changes', async () => {
  const view = start()
  await null
  view.view.update(invalid())
  view.preview.clientWidth = 800
  runtime.resize.callback()
  await settled()
  assert.equal(runtime.measured.length, 1)
})

test('a fitted sketch opens as fitted, and the fit is saved first and once', async () => {
  const { dom, mount, calls } = start()
  await null
  const fitted = {
    ...sketch().data,
    height: 320,
    scene: { ...sketch().data.scene, appState: { ...sketch().data.scene.appState, scrollX: 5, scrollY: 6, zoom: { value: 0.5 } } },
  }
  fire(dom, 'click')
  assert.deepEqual(calls, [['save', fitted], ['edit', fitted, mount, dom]])
  calls.length = 0
  fire(dom, 'click')
  assert.deepEqual(calls, [['edit', fitted, mount, dom]])
})

test('a fit at the stored height is saved too', async () => {
  const { dom, calls } = start(sketch({ height: 320 }))
  await null
  fire(dom, 'click')
  assert.deepEqual(names(calls), ['save', 'edit'])
})

test('a new title keeps the fit', async () => {
  const { view, dom, calls } = start()
  await null
  view.update(sketch({ description: 'Renamed' }))
  fire(dom, 'click')
  assert.deepEqual(
    calls.map(([name, data]) => [name, data.height, data.description, data.scene.appState.zoom]),
    ['save', 'edit'].map((name) => [name, 320, 'Renamed', { value: 0.5 }]),
  )
})

test('what opens is the sketch as redrawn by the save that came first', async () => {
  const { view, state, dom, calls } = start()
  await null
  // The document normalizes what it stores and redraws before save returns.
  const stored = sketch({ x: 9, height: 500 })
  state.controls = { ...state.controls, save: () => { view.update(stored) } }
  fire(dom, 'click')
  assert.deepEqual(calls.map(([name, data]) => [name, data]), [['edit', stored.data]])
})

test('a sketch that fits as stored opens without a save', async () => {
  runtime.stored = STORED
  const { dom, mount, preview, calls } = start()
  await null
  assert.deepEqual(runtime.exact[0].viewport, STORED)
  assert.equal(preview.style.height, '400px')
  fire(dom, 'click')
  assert.deepEqual(calls, [['edit', sketch().data, mount, dom]])
})

test('a newer scene opens, not the fit of the one before', async () => {
  const { view, dom, calls } = start()
  await null
  runtime.stored = STORED
  view.update(sketch({ x: 1 }))
  fire(dom, 'click')
  assert.deepEqual(calls.map(([name, data]) => [name, data]), [['edit', sketch({ x: 1 }).data]])
})

test('nothing opens where the click or key is not the sketch\'s', async () => {
  const { dom, mount, caption, title, preview, state, calls } = start()
  const handle = new FakeElement('span')
  mount.append(handle)
  for (const target of [mount, handle, caption, title]) {
    fire(target, 'click')
    assert.equal(fire(target, 'keydown', { key: 'Enter' }).defaultPrevented, false)
  }
  fire(dom, 'click', { button: 2 })
  fire(dom, 'click', { target: new FakeElement('gone') })
  assert.equal(fire(dom, 'keydown', { key: 'a' }).defaultPrevented, false)
  state.enabled = false
  fire(preview, 'click')
  assert.deepEqual(calls, [])
})

test('a click on the drawing, Enter and Space open', () => {
  const { dom, preview, calls } = start()
  fire(preview, 'click')
  for (const key of ['Enter', ' ']) assert.equal(fire(dom, 'keydown', { key }).defaultPrevented, true)
  assert.deepEqual(names(calls), ['edit', 'edit', 'edit'])
})

test('a typed title is saved once, 300ms after the last key', () => {
  const { title, caption, calls } = start()
  type(title, 'A')
  mock.timers.tick(299)
  type(title, 'AB')
  mock.timers.tick(299)
  assert.deepEqual(calls, [])
  mock.timers.tick(1)
  assert.deepEqual(calls, [['save', { ...sketch().data, description: 'AB' }]])
  type(title, '')
  assert.equal(caption.classList.contains('is-empty'), true)
  type(title, 'C')
  assert.equal(caption.classList.contains('is-empty'), false)
})

test('leaving the title saves at once, and not again', () => {
  const { title, calls } = start()
  type(title, 'A')
  fire(title, 'blur')
  mock.timers.tick(300)
  assert.deepEqual(calls, [['save', { ...sketch().data, description: 'A' }]])
})

test('a title saves with the fit, and a fit keeps the title', async () => {
  const { title, preview, dom, calls } = start()
  await null
  type(title, 'A')
  fire(title, 'blur')
  assert.deepEqual([calls[0][1].description, calls[0][1].height], ['A', 320])
  type(title, 'B')
  preview.clientWidth = 800
  runtime.resize.callback()
  await null
  fire(dom, 'click')
  assert.deepEqual(calls.slice(1).map(([name, data]) => [name, data.description]), [['edit', 'B']])
})

test('typing is opened and downloaded before it is saved', () => {
  const { title, dom, download, calls } = start()
  type(title, 'A')
  fire(dom, 'click')
  fire(download, 'click')
  assert.deepEqual(calls.map(([name, data]) => [name, data.description]), [['edit', 'A']])
  assert.equal(runtime.downloads[0].name, 'A')
})

test('a refused title saves nothing, and its timer still asks again', () => {
  const { title, state, calls } = start()
  state.enabled = false
  type(title, 'A')
  mock.timers.tick(300)
  fire(title, 'blur')
  assert.deepEqual(calls, [])
  type(title, 'AB')
  fire(title, 'blur')
  state.enabled = true
  mock.timers.tick(300)
  assert.deepEqual(calls, [['save', { ...sketch().data, description: 'AB' }]])
})

test('a collaborator\'s title is shown unless this one is being typed', () => {
  const { view, title, caption, dom, calls } = start()
  document.activeElement = title
  title.value = 'typing'
  view.update(sketch({ description: 'theirs' }))
  assert.equal(title.value, 'typing')
  document.activeElement = null
  view.update(sketch({ description: '' }))
  assert.deepEqual([title.value, caption.classList.contains('is-empty')], ['', true])
  view.update(sketch({ description: 'last' }))
  assert.deepEqual([title.value, caption.classList.contains('is-empty')], ['last', false])
  fire(dom, 'click')
  assert.equal(calls.at(-1)[1].description, 'last')
})

for (const typed of ['mine', '']) test(`an unrelated update keeps the title being typed (${typed || 'emptied'})`, () => {
  const { view, title, caption, calls } = start()
  document.activeElement = title
  type(title, typed)
  view.update(sketch({ x: 1 }))
  assert.deepEqual([title.value, caption.classList.contains('is-empty')], [typed, typed === ''])
  mock.timers.tick(300)
  assert.deepEqual(calls, [['save', { ...sketch({ x: 1 }).data, description: typed }]])
})

test('delete reports the sketch, only when editing is on, and opens nothing', () => {
  const { remove, state, view, calls } = start()
  assert.equal(fire(remove, 'click').defaultPrevented, true)
  assert.deepEqual(calls, [['delete', 'a']])
  view.update(sketch({ id: 'b' }))
  state.enabled = false
  fire(remove, 'click')
  assert.equal(calls.length, 1)
  state.enabled = true
  fire(remove, 'click')
  assert.deepEqual(calls.at(-1), ['delete', 'b'])
})

const button = ({ download }) => [download.textContent, download.attributes['aria-label'], Boolean(download.disabled)]
const IDLE = ['Download', 'Download sketch as SVG', false]
const DONE = ['Downloaded', 'Sketch downloaded as SVG', true]

test('a download says how far it is, and takes one click at a time', async () => {
  const view = start(sketch(), { enabled: false })
  assert.equal(fire(view.download, 'click').defaultPrevented, true)
  fire(view.download, 'click')
  assert.equal(runtime.downloads.length, 1)
  assert.deepEqual([runtime.downloads[0].name, runtime.downloads[0].scene], ['Flow', sketch().data.scene])
  assert.deepEqual(button(view), ['Preparing…', 'Download sketch as SVG', true])
  runtime.downloads[0].resolve()
  await settled()
  assert.deepEqual(button(view), DONE)
  mock.timers.tick(1599)
  fire(view.download, 'click')
  assert.deepEqual(button(view), DONE)
  mock.timers.tick(1)
  assert.deepEqual(button(view), IDLE)
  fire(view.download, 'click')
  assert.equal(runtime.downloads.length, 2)
  assert.deepEqual(view.calls, [])
})

test('a failed download can be retried, and an untitled one has a name', async () => {
  const view = start(sketch({ description: '' }))
  const error = new Error('offline')
  fire(view.download, 'click')
  assert.equal(runtime.downloads[0].name, 'sketch')
  runtime.downloads[0].reject(error)
  await settled()
  assert.deepEqual(button(view), ['Retry', 'Sketch export failed. Retry download', false])
  assert.deepEqual(runtime.warnings, [['thinkroom: sketch export failed', error]])
  fire(view.download, 'click')
  runtime.downloads[1].resolve()
  await settled()
  assert.deepEqual(button(view), DONE)
})

test('an invalid sketch says so and offers nothing', async () => {
  const view = start(invalid())
  const { title, download, remove, dom, preview } = view
  assert.deepEqual([title.value, title.readOnly, download.hidden, preview.children], ['Invalid sketch', true, true, []])
  fire(dom, 'click')
  fire(remove, 'click')
  fire(download, 'click')
  await settled()
  assert.deepEqual([view.calls, runtime.downloads, runtime.measured], [[], [], []])
  view.view.destroy()
  assert.deepEqual(view.calls, [])
})

test('an invalid sketch that becomes valid is drawn', () => {
  const view = start(invalid())
  view.view.update(sketch())
  assert.deepEqual(drawn(view), [0])
  assert.deepEqual([view.title.value, view.title.readOnly, view.download.hidden], ['Flow', false, false])
  view.view.update(invalid())
  assert.deepEqual([drawn(view), view.title.value, view.download.hidden], [[], 'Invalid sketch', true])
})

test('a destroyed sketch lets go of everything, and reports the close last', async () => {
  const view = start()
  await null
  const { dom, title, remove, download, calls } = view
  type(title, 'A')
  fire(download, 'click')
  runtime.downloads[0].resolve()
  await settled()
  let connectedAtClose
  view.state.controls = { ...view.state.controls, close: (id) => {
    connectedAtClose = runtime.resize.connected
    calls.push(['close', id])
  } }
  view.view.destroy()
  assert.deepEqual(calls, [['close', 'a']])
  assert.equal(connectedAtClose, false)
  mock.timers.tick(5000)
  runtime.exact[0].resolve(new FakeElement('late'))
  await settled()
  assert.deepEqual(drawn(view), [0])
  assert.deepEqual(button(view), DONE)
  for (const target of [dom, title, remove, download]) {
    for (const event of ['click', 'input', 'blur']) fire(target, event)
    fire(target, 'keydown', { key: 'Enter' })
  }
  mock.timers.tick(5000)
  assert.deepEqual(calls, [['close', 'a']])
  assert.equal(runtime.downloads.length, 1)
})

test('the title and the download have let go before the close is reported', () => {
  const { view, state, title, download, calls } = start()
  type(title, 'A')
  state.controls = { ...state.controls, close: (id) => {
    // Closing can take the focus, or the sketch, off the page.
    fire(title, 'blur')
    fire(download, 'click')
    mock.timers.tick(300)
    calls.push(['close', id])
  } }
  view.destroy()
  assert.deepEqual(calls, [['close', 'a']])
  assert.deepEqual(runtime.downloads, [])
})

test('a collaborator\'s title does not replace one waiting to be saved', () => {
  const { view, title, caption, calls } = start()
  document.activeElement = title
  type(title, 'mine')
  view.update(sketch({ description: '' }))
  mock.timers.tick(300)
  assert.deepEqual(calls, [['save', { ...sketch().data, description: 'mine' }]])
  assert.equal(caption.classList.contains('is-empty'), false)
})

test('a sketch destroyed before it was measured is never measured or downloaded', async () => {
  const { view, download } = start()
  view.destroy()
  await settled()
  fire(download, 'click')
  assert.deepEqual([runtime.measured, runtime.downloads], [[], []])
})

for (const outcome of ['resolve', 'reject']) test(`a download that ends after the sketch is gone is left alone (${outcome})`, async () => {
  const view = start()
  fire(view.download, 'click')
  view.view.destroy()
  runtime.downloads[0][outcome](new Error('late'))
  await settled()
  mock.timers.tick(5000)
  assert.deepEqual(button(view), ['Preparing…', 'Download sketch as SVG', true])
  assert.deepEqual(runtime.warnings, [])
})

test('the editor is told what belongs to the sketch', () => {
  const { view, dom, title } = start()
  assert.equal(view.update({ ...sketch({ x: 1 }), type: { name: 'paragraph' } }), false)
  assert.equal(runtime.measured.length, 0)
  assert.equal(view.update(sketch()), true)
  assert.equal(view.stopEvent({ target: title }), true)
  assert.equal(view.stopEvent({ target: dom }), true)
  assert.equal(view.stopEvent({ target: new FakeElement('p') }), false)
  assert.equal(view.stopEvent({ target: {} }), false)
  assert.equal(view.ignoreMutation(), true)
  view.selectNode()
  assert.equal(dom.classList.contains('is-selected'), true)
  view.deselectNode()
  assert.equal(dom.classList.contains('is-selected'), false)
  assert.deepEqual(Object.keys(view).sort(), [
    'deselectNode', 'destroy', 'dom', 'ignoreMutation', 'selectNode', 'stopEvent', 'update',
  ])
})

test('the controls used are the ones set when they are used', () => {
  const { state, dom, calls, record } = start()
  state.controls = { ...state.controls, edit: record('later') }
  fire(dom, 'click')
  assert.deepEqual(names(calls), ['later'])
})
