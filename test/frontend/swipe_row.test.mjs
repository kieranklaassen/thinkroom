import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import test, { beforeEach } from 'node:test'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

// A hook runtime per row: state lives in the row's slots, so rendering it again
// is its next render. Effects run after it, when their deps changed.
const runtime = { row: null, cursor: 0 }
globalThis.swipeRowRuntime = runtime
runtime.useState = (initial) => {
  const { slots } = runtime.row
  const slot = runtime.cursor++
  if (!(slot in slots)) slots[slot] = initial
  return [slots[slot], (value) => { slots[slot] = value }]
}
runtime.useMemo = (make, deps) => {
  const { slots } = runtime.row
  const slot = runtime.cursor++
  if (!slots[slot] || !same(deps, slots[slot].deps)) slots[slot] = { deps, value: make() }
  return slots[slot].value
}
runtime.useEffect = (effect, deps) => {
  const { slots, effects } = runtime.row
  const slot = runtime.cursor++
  const previous = slots[slot]
  if (previous && same(deps, previous.deps)) return
  const entry = slots[slot] = { deps }
  effects.push(() => {
    previous?.cleanup?.()
    entry.cleanup = effect()
  })
}
const same = (a, b) => a.every((dep, index) => Object.is(dep, b[index]))

const stub = (source) => `data:text/javascript,${encodeURIComponent(`const r = globalThis.swipeRowRuntime\n${source}`)}`
const STUBS = {
  react: stub(`
    export const { useState, useEffect } = r
    export const useRef = (initial) => useState({ current: initial })[0]
    export const useCallback = (callback, deps) => r.useMemo(() => callback, deps)
  `),
  '@ruby-native/react': stub('export const nativeHaptic = () => ({})'),
  '../lib/use_dismissable': stub('export const useDismissable = (open, close, inside) => { Object.assign(r.row, { dismiss: open ? close : null, inside }) }'),
}
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('swipe_row.tsx') && STUBS[specifier]) return { url: STUBS[specifier], shortCircuit: true }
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
const { SwipeRow } = await import('../../app/frontend/components/swipe_row.tsx')

const rows = []
let capture
beforeEach(() => {
  capture = () => {}
  // Leaving the page runs every row's cleanups, so no row stays the open one.
  for (const { slots } of rows.splice(0)) for (const slot of slots) slot?.cleanup?.()
})

function mount(slug, props = {}) {
  const row = { slug, slots: [], effects: [], deletes: 0 }
  rows.push(row)
  const render = (next = props) => {
    Object.assign(runtime, { row, cursor: 0 })
    const tree = SwipeRow({ slug, deleting: false, onDelete: () => { row.deletes += 1 }, children: 'link', ...next })
    for (const effect of row.effects.splice(0)) effect()
    return tree
  }
  const content = () => render().props.children[1].props
  const drag = (...points) => {
    content().onPointerDown({ clientX: 200, clientY: 100, pointerId: 1, currentTarget: { setPointerCapture: (id) => capture(id) } })
    for (const [x, y] of points) content().onPointerMove({ clientX: 200 + x, clientY: 100 + y })
  }
  render()
  return {
    ...row,
    render,
    drag,
    swipe: (...points) => {
      drag(...points)
      content().onPointerUp()
      render()
    },
    isOpen: () => render().props.className.includes('is-open'),
    offset: () => content().style.transform,
    action: () => render().props.children[0].props.children.props,
    dismiss: () => row.dismiss('outside'),
    inside: () => row.inside,
    cancel: () => content().onPointerCancel(),
    // Whether a click reaches the link inside the row.
    click: () => {
      let stopped = 0
      content().onClickCapture({ preventDefault: () => { stopped += 1 }, stopPropagation: () => { stopped += 1 } })
      return stopped === 0
    },
    deletes: () => row.deletes,
  }
}

test('a swipe past halfway reveals Delete and deletes nothing by itself', () => {
  const row = mount('a')
  row.swipe([-20, 0], [-45, 0])
  assert.equal(row.isOpen(), true)
  assert.equal(row.offset(), 'translateX(-88px)')
  assert.equal(row.deletes(), 0)
  row.action().onClick()
  assert.equal(row.deletes(), 1)
})

test('a swipe that stops at halfway or goes right settles shut', () => {
  for (const points of [[[-44, 0]], [[-80, 0], [-30, 0]], [[60, 0]]]) {
    const row = mount('a')
    row.swipe(...points)
    assert.equal(row.isOpen(), false)
    assert.equal(row.offset(), undefined)
  }
})

test('a release right after the last move settles where the finger was', () => {
  const row = mount('a')
  row.drag([-20, 0])
  // Both handlers of one render: the move is not on screen before the release.
  const { onPointerMove, onPointerUp } = row.render().props.children[1].props
  onPointerMove({ clientX: 110, clientY: 100 })
  onPointerUp()
  assert.equal(row.isOpen(), true)
})

test('a gesture that starts as a scroll never arms the row', () => {
  const row = mount('a')
  row.swipe([-13, 20], [-80, 20])
  assert.equal(row.isOpen(), false)
  assert.equal(row.offset(), undefined)
  assert.equal(row.click(), true)
})

test('the click that ends a swipe does not follow the link, and the next tap does', () => {
  const row = mount('a')
  row.swipe([-30, 0])
  assert.equal(row.click(), false)
  assert.equal(row.isOpen(), false)
  // A key press follows the link without a new gesture.
  assert.equal(row.click(), true)
  row.swipe([-5, 0])
  assert.equal(row.click(), true)
})

test('a tap on an open row closes it instead of following the link', () => {
  const row = mount('a')
  row.swipe([-80, 0])
  assert.equal(row.click(), false)
  assert.equal(row.isOpen(), true)
  row.swipe()
  assert.equal(row.click(), false)
  assert.equal(row.isOpen(), false)
  assert.equal(row.click(), true)
})

test('an open row follows the finger from where it is, and closes from halfway', () => {
  const row = mount('a')
  row.swipe([-80, 0])
  for (const [x, offset] of [[30, -58], [-30, -88], [43, -45]]) {
    row.drag([x, 0])
    assert.equal(row.offset(), `translateX(${offset}px)`)
    row.swipe([x, 0])
    assert.equal(row.isOpen(), true)
    assert.equal(row.offset(), 'translateX(-88px)')
  }
  row.swipe([44, 0])
  assert.equal(row.isOpen(), false)
  assert.equal(row.offset(), undefined)
})

test('a swipe captures its pointer, and goes on where it cannot', () => {
  const captured = []
  capture = (id) => captured.push(id)
  const row = mount('a')
  row.swipe([-80, 0])
  assert.deepEqual(captured, [1])
  capture = () => { throw new Error('no such pointer') }
  row.swipe([80, 0])
  assert.equal(row.isOpen(), false)
})

test('opening a row closes the one that was open', () => {
  const first = mount('a')
  const second = mount('b')
  first.swipe([-80, 0])
  second.swipe([-80, 0])
  assert.equal(first.isOpen(), false)
  assert.equal(second.isOpen(), true)
  first.swipe([-80, 0])
  assert.equal(second.isOpen(), false)
  assert.equal(first.isOpen(), true)
})

test('a failed delete and a tap outside disarm the row', () => {
  const row = mount('a')
  row.swipe([-80, 0])
  row.render({ closeSignal: 1 })
  assert.equal(row.isOpen(), false)
  row.swipe([-80, 0])
  // Outside is outside the whole row, so its Delete button still counts as inside.
  assert.equal(row.inside().length, 1)
  assert.equal(row.inside()[0], row.render().props.ref)
  row.dismiss()
  assert.equal(row.isOpen(), false)
  assert.equal(row.offset(), undefined)
})

test('a delete on its way cannot be sent again', () => {
  const row = mount('a')
  assert.equal(row.action().disabled, false)
  const { disabled } = row.render({ deleting: true }).props.children[0].props.children.props
  assert.equal(disabled, true)
})

test('a cancelled swipe leaves nothing dragging', () => {
  const row = mount('a')
  row.drag([-30, 0])
  row.cancel()
  assert.equal(row.offset(), undefined)
  row.render().props.children[1].props.onPointerMove({ clientX: 0, clientY: 100 })
  assert.equal(row.offset(), undefined)
})
