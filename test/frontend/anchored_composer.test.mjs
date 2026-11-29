import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import test, { afterEach, beforeEach } from 'node:test'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

// A one-component hook runtime: state lives in slots, so calling the composer
// again is its next render. Effects run after it, when their deps changed.
const runtime = { slots: [], cursor: 0, effects: [] }
globalThis.anchoredComposerRuntime = runtime
runtime.useState = (initial) => {
  const slot = runtime.cursor++
  if (!(slot in runtime.slots)) runtime.slots[slot] = initial
  return [runtime.slots[slot], (value) => { runtime.slots[slot] = value }]
}
runtime.useEffect = (effect, deps) => {
  const slot = runtime.cursor++
  const previous = runtime.slots[slot]
  if (previous && deps.every((dep, index) => Object.is(dep, previous.deps[index]))) return
  const entry = runtime.slots[slot] = { deps }
  runtime.effects.push(() => {
    previous?.cleanup?.()
    entry.cleanup = effect()
  })
}

const stub = (source) => `data:text/javascript,${encodeURIComponent(`const r = globalThis.anchoredComposerRuntime\n${source}`)}`
const STUBS = {
  react: stub(`
    export const { useState, useEffect } = r
    export const useRef = (initial) => useState({ current: initial })[0]
  `),
  '../lib/truncate': stub('export const truncate = (text) => text'),
}
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('anchored_composer.tsx') && STUBS[specifier]) return { url: STUBS[specifier], shortCircuit: true }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context)
    const { outputText } = ts.transpileModule(readFileSync(fileURLToPath(url), 'utf8'), {
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext },
    })
    return { format: 'module', source: outputText, shortCircuit: true }
  },
})
const { AnchoredComposer } = await import('../../app/frontend/components/anchored_composer.tsx')

// Browsers match a listener's capture flag given as a boolean; Node 22's
// removeEventListener reads it only from an options object.
class BrowserWindow extends EventTarget {
  captures = []
  addEventListener(type, listener, capture) {
    this.captures.push([type, capture])
    super.addEventListener(type, listener, { capture })
  }
  removeEventListener(type, listener, capture) { super.removeEventListener(type, listener, { capture }) }
}

const PLACED = { x: 10, y: 20, detached: false }
const INSIDE = {}
let events
const props = {
  anchor: 'Quoted',
  position: PLACED,
  rootRef: { current: { contains: (target) => target === INSIDE } },
  onSubmit: (body) => events.push(['submit', body]),
  onCancel: () => events.push('cancel'),
}

beforeEach(() => {
  Object.assign(runtime, { slots: [], effects: [] })
  events = []
  globalThis.window = new BrowserWindow()
})
afterEach(() => {
  for (const slot of runtime.slots) slot?.cleanup?.()
  delete globalThis.window
})

function render(changes = {}) {
  runtime.cursor = 0
  const form = AnchoredComposer({ ...props, ...changes })
  for (const effect of runtime.effects.splice(0)) effect()
  return form
}
const nodes = (node) => {
  if (Array.isArray(node)) return node.flatMap(nodes)
  if (!node || typeof node !== 'object') return []
  return [node, ...nodes(node.props.children)]
}
const find = (form, type) => nodes(form).find((node) => node.type === type)
const type = (value) => {
  find(render(), 'textarea').props.onChange({ target: { value } })
  render()
}
const press = (target) => {
  const event = new Event('pointerdown')
  Object.defineProperty(event, 'target', { value: target })
  window.dispatchEvent(event)
}
const key = (key, held = {}) => find(render(), 'textarea').props.onKeyDown({ key, preventDefault() {}, ...held })

test('a click outside dismisses the composer only while nothing is typed', () => {
  render()
  // Seen before anything on the page can stop it.
  assert.deepEqual(window.captures, [['pointerdown', true]])
  press(INSIDE)
  assert.deepEqual(events, [])
  type('Half a thought')
  press({})
  assert.deepEqual(events, [])
  type('  ')
  press({})
  assert.deepEqual(events, ['cancel'])
})

test('a composer that closed no longer listens for clicks', () => {
  render()
  for (const slot of runtime.slots) slot?.cleanup?.()
  press({})
  assert.deepEqual(events, [])
})

test('a comment is sent trimmed, once per submit, and never blank', () => {
  let prevented = 0
  const submit = () => render().props.onSubmit({ preventDefault: () => { prevented += 1 } })
  type(' \n')
  submit()
  assert.deepEqual(events, [])
  type('  Check this \n')
  submit()
  assert.deepEqual(events, [['submit', 'Check this']])
  assert.equal(prevented, 2)
})

test('Enter makes a line, Cmd or Ctrl+Enter sends, and Escape or Cancel cancels', () => {
  type('Note')
  key('Enter')
  assert.deepEqual(events, [])
  key('Enter', { metaKey: true })
  key('Enter', { ctrlKey: true })
  assert.deepEqual(events, [['submit', 'Note'], ['submit', 'Note']])
  events = []
  key('Escape')
  assert.deepEqual(events, ['cancel'])
  const cancel = nodes(render()).find(({ props }) => props.children === 'Cancel')
  // Any other type would submit the form.
  assert.equal(cancel.props.type, 'button')
  cancel.props.onClick()
  assert.deepEqual(events, ['cancel', 'cancel'])
})

test('losing the quoted text keeps the draft and says so', () => {
  type('Half a thought')
  const note = (form) => find(form, 'p')
  assert.equal(note(render()), undefined)
  const detached = render({ position: { ...PLACED, detached: true } })
  assert.match(note(detached).props.children, /comment still posts/)
  assert.equal(find(detached, 'textarea').props.value, 'Half a thought')
  assert.equal(find(detached, 'button').props.disabled, false)
})

test('the composer takes the focus once, when it is first placed', () => {
  let focused = 0
  const hidden = render({ position: null })
  assert.equal(hidden.props.inert, true)
  find(hidden, 'textarea').props.ref.current = { focus: () => { focused += 1 } }
  assert.equal(focused, 0)
  assert.equal(render().props.inert, false)
  assert.equal(focused, 1)
  render({ position: null })
  render()
  assert.equal(focused, 1)
})
