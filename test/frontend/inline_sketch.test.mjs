// What the sketch editor inside a document opens, saves and closes.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import path from 'node:path'
import test, { afterEach, beforeEach, mock } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import ts from 'typescript'

// A one-component runtime: hooks live in slots and effects run after a render.
const runtime = (globalThis.inlineSketch = {})
const stub = (source) => `data:text/javascript,${encodeURIComponent(`const runtime = globalThis.inlineSketch\n${source}`)}`
const STUBS = {
  react: stub(`
    const slot = (make) => {
      const at = runtime.cursor++
      return runtime.slots[at] ??= make()
    }
    const same = (a, b) => a.length === b.length && a.every((value, index) => Object.is(value, b[index]))
    export const useRef = (initial) => slot(() => ({ current: initial }))
    export const useState = (initial) => {
      const state = slot(() => ({ value: initial }))
      return [state.value, (value) => { state.value = value }]
    }
    export const useCallback = (run, deps) => {
      const held = slot(() => ({ run, deps }))
      if (!same(held.deps, deps)) Object.assign(held, { run, deps })
      return held.run
    }
    export const useEffect = (run, deps) => {
      const held = slot(() => ({}))
      if (held.deps && same(held.deps, deps)) return
      runtime.effects.push(() => { held.cleanup?.(); held.cleanup = run() })
      runtime.cleanups[runtime.slots.indexOf(held)] = () => held.cleanup?.()
      held.deps = deps
    }
    export class Component { constructor(props) { this.props = props } }
    export const lazy = (load) => ({ load })
    export const Suspense = 'suspense'
  `),
  'react/jsx-runtime': stub(`
    export const jsx = (type, props) => ({ type, props })
    export const jsxs = jsx
  `),
  './excalidraw_loader': stub('export const loadExcalidrawCanvas = "canvas"'),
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
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context)
    const source = ts.transpileModule(readFileSync(fileURLToPath(url), 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    }).outputText
    return { format: 'module', source, shortCircuit: true }
  },
})
const { InlineSketch } = await import('../../app/frontend/editor/sketch/sketch_inline.tsx')
const { MAX_SKETCH_DESCRIPTION, MAX_SKETCH_HEIGHT, MIN_SKETCH_HEIGHT } =
  await import('../../app/frontend/editor/sketch/scene.ts')

// A page element; `inside` is what a wrapper holds.
class FakeElement {
  constructor(properties = {}) { Object.assign(this, { inside: [], isContentEditable: false }, properties) }
  contains(other) { return other === this || this.inside.includes(other) }
  querySelector(selector) { return selector === '.thinkroom-sketch-title' ? this.title ?? null : null }
}
class FakeInput extends FakeElement {}
class FakeTextArea extends FakeElement {}

// A listener is known by its phase too. An event the page keeps to itself is
// heard only on its way down.
const listening = () => {
  const handlers = []
  const captures = (options) => options === true || Boolean(options?.capture)
  const remove = (type, handler, options) => {
    const at = handlers.findIndex((entry) => entry.type === type && entry.handler === handler && entry.capture === captures(options))
    if (at >= 0) handlers.splice(at, 1)
  }
  return {
    addEventListener: (type, handler, options) => handlers.push({ type, handler, capture: captures(options), once: Boolean(options?.once) }),
    removeEventListener: remove,
    fire: (type, event = {}, { kept = false } = {}) => handlers.filter((entry) => entry.type === type && (entry.capture || !kept))
      .forEach(({ handler, capture, once }) => {
        if (once) remove(type, handler, capture)
        handler(event)
      }),
    count: () => handlers.length,
  }
}

beforeEach(() => {
  Object.assign(runtime, { slots: [], cursor: 0, effects: [], cleanups: {} })
  Object.assign(globalThis, {
    Node: FakeElement, HTMLElement: FakeElement, HTMLInputElement: FakeInput, HTMLTextAreaElement: FakeTextArea,
    document: listening(), window: listening(),
  })
  mock.timers.enable({ apis: ['setTimeout'] })
})
afterEach(() => {
  mock.timers.reset()
  mock.restoreAll()
  for (const name of ['Node', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'document', 'window']) delete globalThis[name]
})

const scene = (x, extra = {}) => ({
  type: 'excalidraw', version: 2, appState: { viewBackgroundColor: '#fffef9' }, files: {},
  elements: [{ type: 'rectangle', x }], ...extra,
})
const sketch = (properties = {}) => ({
  id: 'flow', formatVersion: 1, description: 'A flow', height: 400, scene: scene(1), ...properties,
})
const UNSAVEABLE = scene(1, { elements: [{ type: 'image', x: 1 }] })
const PAUSE = 350

function open({ data = sketch(), title } = {}) {
  const inside = new FakeElement()
  const wrapper = new FakeElement({ inside: [inside], title: title === undefined ? undefined : { value: title } })
  const calls = []
  const props = {
    data,
    wrapper,
    onChange: (next) => calls.push(['save', next]),
    onDelete: (id) => calls.push(['delete', id]),
    onDone: (focusAfter) => calls.push(['close', focusAfter]),
  }
  let tree
  const render = (next = {}) => {
    runtime.cursor = 0
    tree = InlineSketch(Object.assign(props, next))
    runtime.effects.splice(0).forEach((run) => run())
  }
  const all = (node) => {
    if (Array.isArray(node)) return node.flatMap(all)
    return node?.props ? [node, ...all(node.props.children)] : []
  }
  const find = (match) => { render(); return all(tree).find(match) }
  render()
  const sheet = {
    inside,
    wrapper,
    render,
    find,
    /** What happened since last asked; a save is told by its scene, height and title. */
    happened: () => calls.splice(0).map(([name, value]) => (
      name === 'save' ? [name, value.scene.elements[0].x, value.height, value.description] : [name, value]
    )),
    canvas: () => find(({ props: { onSceneChange } }) => onSceneChange),
    draw: (next) => sheet.canvas().props.onSceneChange(next),
    handle: () => find(({ props: { role } }) => role === 'separator'),
    height: () => find(({ props: { className } }) => className === 'sketch-inline-canvas').props.style.height,
    error: () => find(({ props: { className } }) => className === 'sketch-error')?.props.children,
    press: (key) => {
      const event = { key, preventDefault: () => { event.prevented = true } }
      sheet.handle().props.onKeyDown(event)
      return event.prevented ?? false
    },
    erase: (key, target = new FakeElement()) => {
      const event = { key, target, done: [], preventDefault: () => event.done.push('prevent'), stopPropagation: () => event.done.push('stop') }
      find(({ props: { onKeyDownCapture } }) => onKeyDownCapture).props.onKeyDownCapture(event)
      return event.done
    },
    grab: (clientY) => sheet.handle().props.onPointerDown({ clientY, preventDefault: () => {} }),
    unmount: () => Object.values(runtime.cleanups).forEach((cleanup) => cleanup()),
  }
  return sheet
}
const wait = (ms = PAUSE) => mock.timers.tick(ms)
const clickOn = (target) => document.fire('pointerdown', { target })

// --- Opening ---

test('a sketch opens with its own drawing and height, saving nothing', () => {
  const data = sketch()
  const sheet = open({ data })
  assert.equal(sheet.canvas().props.scene, data.scene)
  assert.equal(sheet.height(), 400)
  wait()
  assert.deepEqual(sheet.happened(), [])
})

test('a newer stored drawing does not replace the one being drawn on', () => {
  const data = sketch()
  const sheet = open({ data })
  sheet.render({ data: sketch({ scene: scene(9) }) })
  assert.equal(sheet.canvas().props.scene, data.scene)
})

test('a canvas that cannot load says so and can be closed, saving nothing', () => {
  const sheet = open()
  const { type: Boundary, props } = sheet.find(({ type }) => typeof type === 'function')
  const boundary = new Boundary(props)
  assert.equal(boundary.render(), props.children)
  boundary.state = Boundary.getDerivedStateFromError(new Error('offline'))
  const shown = boundary.render()
  assert.equal(shown.props.role, 'alert')
  const button = shown.props.children.find(({ type }) => type === 'button')
  assert.equal(button.props.children, 'Close')
  button.props.onClick()
  assert.deepEqual(sheet.happened(), [['close', true]])
})

// --- Saving ---

test('drawing is saved once it pauses, as it then is', () => {
  const sheet = open()
  sheet.draw(scene(2))
  wait(PAUSE - 1)
  sheet.draw(scene(3))
  wait(PAUSE - 1)
  assert.deepEqual(sheet.happened(), [])
  wait(1)
  assert.deepEqual(sheet.happened(), [['save', 3, 400, 'A flow']])
  wait()
  assert.deepEqual(sheet.happened(), [])
})

test('a title being typed is saved with the drawing', () => {
  const sheet = open({ title: 'Typed ' })
  sheet.draw(scene(2))
  sheet.wrapper.title.value = 'Typed just now'
  wait()
  assert.deepEqual(sheet.happened(), [['save', 2, 400, 'Typed just now']])
})

test('a title cleared by its writer is saved as cleared', () => {
  const sheet = open({ title: '' })
  sheet.draw(scene(2))
  wait()
  assert.deepEqual(sheet.happened(), [['save', 2, 400, '']])
})

const REFUSALS = {
  'a drawing': (sheet, good) => sheet.draw(good ? scene(5) : UNSAVEABLE),
  'a title': (sheet, good) => {
    sheet.wrapper.title.value = good ? 'Short' : 'x'.repeat(MAX_SKETCH_DESCRIPTION + 1)
    sheet.draw(scene(5))
  },
}
for (const [name, set] of Object.entries(REFUSALS)) test(`${name} that cannot be stored is not saved or closed on, until it can be`, () => {
  const sheet = open({ title: 'A flow' })
  set(sheet, false)
  wait()
  assert.match(sheet.error(), /too large or contains unsupported data/)
  clickOn(new FakeElement())
  document.fire('keydown', { key: 'Escape' })
  assert.deepEqual(sheet.happened(), [])
  set(sheet, true)
  wait()
  assert.equal(sheet.error(), undefined)
  assert.equal(sheet.happened().length, 1)
})

// --- Closing ---

test('clicking elsewhere saves at once and closes, leaving the focus where it was clicked', () => {
  const sheet = open()
  sheet.draw(scene(2))
  clickOn(new FakeElement())
  assert.deepEqual(sheet.happened(), [['save', 2, 400, 'A flow'], ['close', false]])
  wait()
  assert.deepEqual(sheet.happened(), [])
})

test('clicking in the sketch, its caption included, keeps it open', () => {
  const sheet = open()
  clickOn(sheet.inside)
  clickOn(sheet.wrapper)
  assert.deepEqual(sheet.happened(), [])
})

test('Escape saves at once and closes, going on after the sketch; other keys do not', () => {
  const sheet = open()
  sheet.draw(scene(2))
  document.fire('keydown', { key: 'Enter' })
  assert.deepEqual(sheet.happened(), [])
  document.fire('keydown', { key: 'Escape' })
  assert.deepEqual(sheet.happened(), [['save', 2, 400, 'A flow'], ['close', true]])
})

test('a click or an Escape that the page keeps to itself still closes the sketch', () => {
  const sheet = open()
  for (const [type, event, focusAfter] of [['pointerdown', { target: new FakeElement() }, false], ['keydown', { key: 'Escape' }, true]]) {
    document.fire(type, event, { kept: true })
    assert.deepEqual(sheet.happened().at(-1), ['close', focusAfter], type)
  }
})

test('a closed sketch hears nothing more from the page', () => {
  const sheet = open()
  assert.ok(document.count() > 0)
  sheet.unmount()
  assert.equal(document.count(), 0)
  clickOn(new FakeElement())
  assert.deepEqual(sheet.happened(), [])
})

test('a sketch given new callbacks closes through those, once', () => {
  const sheet = open()
  const closed = []
  sheet.render({ onDone: (focusAfter) => closed.push(focusAfter) })
  document.fire('keydown', { key: 'Escape' })
  assert.deepEqual([closed, sheet.happened().map(([name]) => name)], [[true], ['save']])
})

// --- Height ---

test('dragging the paper\'s edge resizes it as it moves, and saves when let go', () => {
  const sheet = open()
  sheet.grab(100)
  window.fire('pointermove', { clientY: 150 })
  assert.equal(sheet.height(), 450)
  assert.deepEqual(sheet.happened(), [])
  window.fire('pointermove', { clientY: 80 })
  window.fire('pointerup')
  assert.equal(sheet.height(), 380)
  assert.deepEqual(sheet.happened(), [['save', 1, 380, 'A flow']])
  assert.equal(window.count(), 0)
  sheet.grab(0)
  window.fire('pointermove', { clientY: 10 })
  window.fire('pointercancel')
  assert.deepEqual(sheet.happened(), [['save', 1, 390, 'A flow']])
  assert.equal(window.count(), 0)
})

test('the paper stays between its smallest and largest height, dragged or stepped', () => {
  for (const [from, toY, key, limit] of [
    [200, -5000, 'ArrowUp', MIN_SKETCH_HEIGHT], [1190, 5000, 'ArrowDown', MAX_SKETCH_HEIGHT],
  ]) {
    Object.assign(runtime, { slots: [], cleanups: {} })
    const dragged = open({ data: sketch({ height: from }) })
    dragged.grab(0)
    window.fire('pointermove', { clientY: toY })
    window.fire('pointerup')
    assert.equal(dragged.height(), limit)
    dragged.unmount()
    Object.assign(runtime, { slots: [], cleanups: {} })
    const stepped = open({ data: sketch({ height: from }) })
    stepped.press(key)
    assert.equal(stepped.height(), limit)
    stepped.unmount()
  }
})

test('arrow keys step the height, told to assistive technology and saved after the pause', () => {
  const sheet = open()
  assert.deepEqual([sheet.press('ArrowDown'), sheet.press('ArrowDown'), sheet.press('ArrowUp')], [true, true, true])
  assert.deepEqual([sheet.height(), sheet.handle().props['aria-valuenow']], [440, 440])
  assert.deepEqual(sheet.happened(), [])
  wait()
  assert.deepEqual(sheet.happened(), [['save', 1, 440, 'A flow']])
  assert.equal(sheet.press('ArrowLeft'), false)
  assert.equal(sheet.height(), 440)
})

// --- Deleting ---

for (const key of ['Backspace', 'Delete']) test(`${key} with nothing selected deletes the sketch and nothing else`, () => {
  const sheet = open()
  assert.deepEqual(sheet.erase(key), ['prevent', 'stop'])
  assert.deepEqual(sheet.happened(), [['delete', 'flow']])
})

test('Backspace with something selected is left to the drawing, until nothing is', () => {
  const sheet = open()
  const selecting = (ids) => scene(1, { appState: { selectedElementIds: ids } })
  sheet.draw(selecting({ a: true }))
  assert.deepEqual([sheet.erase('Backspace'), sheet.happened()], [[], []])
  sheet.draw(selecting({}))
  sheet.erase('Backspace')
  assert.deepEqual(sheet.happened(), [['delete', 'flow']])
})

test('Backspace while typing, and any other key, deletes nothing', () => {
  const sheet = open()
  for (const target of [new FakeInput(), new FakeTextArea(), new FakeElement({ isContentEditable: true })]) {
    assert.deepEqual(sheet.erase('Backspace', target), [])
  }
  assert.deepEqual(sheet.erase('a'), [])
  assert.deepEqual(sheet.happened(), [])
})
