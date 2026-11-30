import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'
import path from 'node:path'
import test, { afterEach, beforeEach } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Schema } from '@milkdown/kit/prose/model'
import { EditorState } from '@milkdown/kit/prose/state'
import { applyAwarenessUpdate, Awareness, encodeAwarenessUpdate, removeAwarenessStates } from 'y-protocols/awareness'
import { initProseMirrorDoc, ySyncPlugin } from 'y-prosemirror'
import * as Y from 'yjs'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (/^\.\.?\//.test(specifier) && context.parentURL?.startsWith('file:')) {
      const file = `${path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier)}.ts`
      if (existsSync(file)) return { url: pathToFileURL(file).href, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
})
const { bindViewportBroadcast, bindViewportFollow } = await import('../../app/frontend/editor/viewport_follow.ts')

const HEIGHT = 800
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
})
afterEach(() => awarenesses.forEach((awareness) => awareness.destroy()))
function runFrame() {
  const due = [...frames.values()]
  frames.clear()
  due.forEach((callback) => callback())
}
// Binding asks for its first frame a moment later.
const bound = async (unbind) => {
  await null
  return unbind
}
function settle() {
  for (let count = 0; frames.size > 0; count += 1) {
    assert.ok(count < 100, 'the page never stops scrolling')
    runFrame()
  }
}

// One person's page: a shared document of equally tall paragraphs.
function person({ lineHeight = 100, scrollY = 0, ydoc = new Y.Doc() } = {}) {
  const fragment = ydoc.getXmlFragment('prosemirror')
  const awareness = new Awareness(ydoc)
  awarenesses.push(awareness)
  const listeners = new Map()
  const page = {
    ydoc, awareness, scrollY, lineHeight,
    above: 0, // height the blocks above gained since they were first laid out
    onScroll: () => {},
    remapping: false, // the document is being redrawn, and no position can be measured
    emit: (type) => [...listeners.get(type) ?? []].forEach((listener) => listener()),
    listening: () => [...listeners.values()].reduce((total, set) => total + set.size, 0),
    topOf: (index) => index * lineHeight + page.above - page.scrollY,
    window: {
      innerHeight: HEIGHT,
      scrollBy: ({ top }) => {
        page.scrollY += top
        page.onScroll()
      },
      addEventListener: (type, listener) => listeners.set(type, (listeners.get(type) ?? new Set()).add(listener)),
      removeEventListener: (type, listener) => listeners.get(type)?.delete(listener),
    },
  }
  const starts = (doc) => {
    const positions = []
    doc.forEach((_node, offset) => positions.push(offset + 1))
    return positions
  }
  const view = {
    get state() {
      const { doc, mapping } = initProseMirrorDoc(fragment, schema)
      return EditorState.create({ doc, plugins: [ySyncPlugin(fragment, { mapping })] })
    },
    dom: {
      getBoundingClientRect: () => ({ top: page.topOf(0), bottom: page.topOf(fragment.length), left: 0, width: 600 }),
    },
    posAtCoords: ({ top }) => {
      const pos = starts(view.state.doc)[Math.floor((top - page.topOf(0)) / lineHeight)]
      return pos === undefined ? null : { pos }
    },
    coordsAtPos: (pos) => {
      if (page.remapping) throw new RangeError('no such position')
      return { top: page.topOf(starts(view.state.doc).findLastIndex((start) => start <= pos)) }
    },
  }
  page.editor = { action: (run) => run({ get: () => view }) }
  page.show = () => { globalThis.window = page.window }
  page.show()
  return page
}
function addLines(ydoc, count, at = 0) {
  const fragment = ydoc.getXmlFragment('prosemirror')
  ydoc.transact(() => {
    for (let index = 0; index < count; index += 1) {
      const line = new Y.XmlElement('paragraph')
      line.insert(0, [new Y.XmlText('Words.')])
      fragment.insert(at, [line])
    }
  })
}
// What the leader published, and edited, reaches the follower.
function reach(leader, follower) {
  if (leader.ydoc !== follower.ydoc) Y.applyUpdate(follower.ydoc, Y.encodeStateAsUpdate(leader.ydoc))
  applyAwarenessUpdate(follower.awareness, encodeAwarenessUpdate(leader.awareness, [leader.awareness.clientID]), 'remote')
}

// A leader reading part of line 13, and a follower far from it.
async function pair() {
  const leader = person({ scrollY: 1000 })
  addLines(leader.ydoc, 60)
  await bound(bindViewportBroadcast(leader.editor, leader.awareness))
  runFrame()
  const follower = person({ lineHeight: 150 })
  reach(leader, follower)
  return { leader, follower }
}
async function follow(follower, leader) {
  const gone = []
  const unbind = await bound(bindViewportFollow(
    follower.editor, follower.awareness, leader.awareness.clientID, () => gone.push('gone'),
  ))
  return { gone, unbind }
}
// The leader moved, or sent something new.
function publish(leader, follower, viewport) {
  leader.awareness.setLocalStateField('viewport', viewport)
  reach(leader, follower)
}
// Whether line 13, or where it went, stands where the leader asked for it.
function assertAligned(page, { line, offset }, index = 13) {
  const off = page.topOf(index) + offset - page.window.innerHeight * line
  assert.ok(Math.abs(off) < 2, `the leader's line is ${off}px off`)
}
const viewportOf = ({ awareness }) => awareness.getLocalState()?.viewport

test('a follower keeps the leader\'s place at the leader\'s height, through edits above it', async () => {
  const { leader, follower } = await pair()
  assertAligned(leader, viewportOf(leader))
  await follow(follower, leader)
  settle()
  assertAligned(follower, viewportOf(leader))

  addLines(follower.ydoc, 5)
  publish(leader, follower, { ...viewportOf(leader), line: 0.5 })
  settle()
  assertAligned(follower, viewportOf(leader), 18)
})

test('a follower stays on screen whatever line or distance is sent', async () => {
  const { leader, follower } = await pair()
  await follow(follower, leader)
  const { anchor } = viewportOf(leader)
  for (const line of [-5, 5]) {
    publish(leader, follower, { anchor, line, offset: 0 })
    settle()
    const top = follower.topOf(13)
    assert.ok(top >= 0 && top < HEIGHT, `line ${line} left the anchor at ${top}`)
  }
  for (const offset of [-1e6, 1e6]) {
    publish(leader, follower, { anchor, line: 0.5, offset })
    settle()
    assert.ok(Math.abs(follower.topOf(13)) < HEIGHT * 5, `offset ${offset} left the anchor at ${follower.topOf(13)}`)
  }
})

test('a leader who left is reported; one with no place yet is waited for', async () => {
  const { leader, follower } = await pair()
  const { gone } = await follow(follower, leader)
  settle()
  const { scrollY } = follower
  publish(leader, follower, null)
  settle()
  assert.deepEqual([follower.scrollY, gone.length], [scrollY, 0])
  removeAwarenessStates(follower.awareness, [leader.awareness.clientID], 'remote')
  settle()
  assert.equal(follower.scrollY, scrollY)
  assert.ok(gone.length > 0)
})

test('the reader\'s own scrolling stops a waiting move and every later one', async () => {
  for (const gesture of ['wheel', 'touchmove']) {
    const { leader, follower } = await pair()
    await follow(follower, leader)
    follower.emit(gesture)
    settle()
    assert.equal(follower.scrollY, 0, gesture)
    publish(leader, follower, { ...viewportOf(leader), line: 0.5 })
    follower.emit('resize')
    settle()
    assert.equal(follower.scrollY, 0, gesture)
  }
})

test('stopping a follow drops a waiting move and listens to nothing', async () => {
  const { leader, follower } = await pair()
  const waiting = await follow(follower, leader)
  waiting.unbind()
  settle()
  assert.deepEqual([follower.scrollY, follower.listening()], [0, 0])

  const { unbind } = await follow(follower, leader)
  settle()
  const { scrollY } = follower
  assert.notEqual(scrollY, 0)
  unbind()
  publish(leader, follower, { ...viewportOf(leader), line: 0.5 })
  settle()
  assert.equal(follower.scrollY, scrollY)
})

test('a follower aligns again while the blocks above are still being drawn', async () => {
  const { leader, follower } = await pair()
  let blocks = [200, 90]
  follower.onScroll = () => { follower.above += blocks.shift() ?? 0 }
  await follow(follower, leader)
  settle()
  assertAligned(follower, viewportOf(leader))

  // A page that never holds still is left alone, until the leader moves.
  follower.onScroll = () => { follower.above += 50 }
  publish(leader, follower, { ...viewportOf(leader), line: 0.5 })
  settle()
  blocks = [200, 90]
  follower.onScroll = () => { follower.above += blocks.shift() ?? 0 }
  publish(leader, follower, { ...viewportOf(leader), line: 0.6 })
  settle()
  assertAligned(follower, viewportOf(leader))
})

test('a follower aligns again when its window is resized', async () => {
  const { leader, follower } = await pair()
  await follow(follower, leader)
  settle()
  follower.window.innerHeight = 400
  follower.emit('resize')
  settle()
  assertAligned(follower, viewportOf(leader))
})

async function broadcast(options) {
  const leader = person(options)
  addLines(leader.ydoc, 60)
  const sent = []
  leader.awareness.on('update', () => sent.push(viewportOf(leader)))
  const unbind = await bound(bindViewportBroadcast(leader.editor, leader.awareness))
  return { leader, sent, unbind }
}

test('scrolling publishes once a frame, and only a place that changed', async () => {
  const { leader, sent } = await broadcast({ scrollY: 1000 })
  runFrame()
  assert.equal(sent.length, 1)
  leader.emit('scroll')
  leader.emit('resize')
  runFrame()
  assert.equal(sent.length, 1)
  for (const moved of [30, 60, 300]) {
    leader.scrollY = 1000 + moved
    leader.emit('scroll')
    leader.emit('scroll')
  }
  assert.equal(sent.length, 1)
  runFrame()
  assert.equal(sent.length, 2)
  assert.notDeepEqual(sent[1].anchor, sent[0].anchor)
  // A move within the same paragraph counts.
  leader.scrollY += 10
  leader.emit('scroll')
  runFrame()
  assert.deepEqual([sent.length, sent[2].offset], [3, sent[1].offset + 10])
})

test('a document below the middle of the window is published from its first line', async () => {
  const { leader, sent } = await broadcast({ scrollY: -500 })
  runFrame()
  assert.equal(sent.length, 1)
  assert.ok(Math.abs(sent[0].line * HEIGHT - leader.topOf(0)) < 2)
})

test('nothing is published while the document is out of view', async () => {
  const { leader, sent } = await broadcast({ scrollY: 1000 })
  leader.scrollY = 10_000
  runFrame()
  assert.deepEqual(sent, [])
})

test('leaving withdraws the place, and no waiting frame puts it back', async () => {
  const { leader, unbind } = await broadcast({ scrollY: 1000 })
  runFrame()
  assert.notEqual(viewportOf(leader), null)
  leader.scrollY = 2000
  leader.emit('scroll')
  unbind()
  settle()
  assert.deepEqual([viewportOf(leader), leader.listening()], [null, 0])
})

test('a place whose height cannot be measured is still published, and refined on the next scroll', async () => {
  const { leader, sent } = await broadcast({ scrollY: 1000 })
  leader.remapping = true
  runFrame()
  assert.deepEqual([sent.length, sent[0].offset], [1, 0])
  leader.remapping = false
  leader.emit('scroll')
  runFrame()
  assert.equal(sent.length, 2)
  assert.notEqual(sent[1].offset, 0)
  assert.deepEqual(sent[1].anchor, sent[0].anchor)
  assertAligned(leader, sent[1])
})

test('a place that cannot be measured leaves the follower where it is, until the leader\'s next one', async () => {
  const { leader, follower } = await pair()
  const { gone } = await follow(follower, leader)
  settle()
  const { scrollY } = follower
  follower.remapping = true
  publish(leader, follower, { ...viewportOf(leader), line: 0.5 })
  settle()
  assert.deepEqual([follower.scrollY, gone], [scrollY, []])
  follower.remapping = false
  publish(leader, follower, { ...viewportOf(leader), line: 0.6 })
  settle()
  assert.notEqual(follower.scrollY, scrollY)
  assertAligned(follower, viewportOf(leader))
})
