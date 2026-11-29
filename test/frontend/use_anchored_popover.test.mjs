import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test, { afterEach, beforeEach } from 'node:test'

// A one-hook runtime: state lives in slots, so calling the hook again is its
// next render. Its layout effect runs after it, when its deps changed.
const runtime = { slots: [], cursor: 0, effects: [] }
globalThis.anchoredPopoverRuntime = runtime
runtime.useState = (initial) => {
  const slot = runtime.cursor++
  if (!(slot in runtime.slots)) runtime.slots[slot] = initial
  return [runtime.slots[slot], (value) => { runtime.slots[slot] = value(runtime.slots[slot]) }]
}
runtime.useLayoutEffect = (effect, deps) => {
  const slot = runtime.cursor++
  if (runtime.slots[slot]?.every((dep, index) => Object.is(dep, deps[index]))) return
  runtime.slots[slot] = deps
  runtime.effects.push(effect)
}

const react = `data:text/javascript,${encodeURIComponent(`
  export const { useState, useLayoutEffect } = globalThis.anchoredPopoverRuntime
  export const useRef = (initial) => useState({ current: initial })[0]
`)}`
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'react' && context.parentURL?.endsWith('use_anchored_popover.ts')) return { url: react, shortCircuit: true }
    return nextResolve(specifier, context)
  },
})
const { useAnchoredPopover } = await import('../../app/frontend/lib/use_anchored_popover.ts')

// A 1000 by 800 window with a 200 by 100 popover, whose text is on one line
// at `line`: position 1 is at x 400 and position 2 at x 600.
let line, range, tick
beforeEach(() => {
  Object.assign(runtime, { slots: [], effects: [] })
  Object.assign(globalThis, { window: { innerWidth: 1000, innerHeight: 800 } })
  ;[line, range, tick] = [300, { from: 1, to: 2 }, 0]
})
afterEach(() => { delete globalThis.window })

const view = { coordsAtPos: (pos) => ({ left: 200 + pos * 200, top: line, bottom: line + 20 }) }

function render(options = {}) {
  const pass = () => {
    runtime.cursor = 0
    return useAnchoredPopover({ active: true, getView: () => view, getRange: () => range, deps: [tick], ...options })
  }
  tick += 1
  pass().ref.current = { offsetWidth: 200, offsetHeight: 100 }
  for (const effect of runtime.effects.splice(0)) effect()
  const { position } = pass()
  return position
}

const COMPOSER = { persistent: true, preferBelow: true }

test('a popover sits above its text, and a composer below it', () => {
  assert.deepEqual(render(), { x: 400, y: 192, detached: false })
  assert.deepEqual(render(COMPOSER), { x: 400, y: 328, detached: false })
})

test('a popover never covers its own text at the edges of the window', () => {
  line = 60
  assert.equal(render().y, 88)
  line = 750
  assert.equal(render(COMPOSER).y, 642)
})

test('a popover follows its text out of view and hides when the text is gone', () => {
  for (const top of [-25, 825]) {
    line = top
    assert.equal(render(), null)
  }
  line = 300
  assert.notEqual(render(), null)
  range = null
  assert.equal(render(), null)
})

test('a composer stays on screen when its text is scrolled away', () => {
  for (const [top, y] of [[-500, 52], [2000, 692]]) {
    line = top
    assert.deepEqual(render(COMPOSER), { x: 400, y, detached: false })
  }
})

test('a composer whose text is gone stays where it was, marked as detached', () => {
  render(COMPOSER)
  range = null
  assert.deepEqual(render(COMPOSER), { x: 400, y: 328, detached: true })
  range = { from: 1, to: 2 }
  line = 400
  assert.deepEqual(render(COMPOSER), { x: 400, y: 428, detached: false })
})

test('a composer whose text was never found is still shown', () => {
  range = null
  assert.deepEqual(render(COMPOSER), { x: 400, y: 692, detached: true })
})

test('a closed composer does not reopen where the last one was', () => {
  render(COMPOSER)
  assert.equal(render({ ...COMPOSER, active: false }), null)
  range = null
  assert.deepEqual(render(COMPOSER), { x: 400, y: 692, detached: true })
})
