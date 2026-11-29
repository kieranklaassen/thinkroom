import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'
import path from 'node:path'
import test, { afterEach, beforeEach, mock } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Schema } from '@milkdown/kit/prose/model'
import { EditorState } from '@milkdown/kit/prose/state'
import { initProseMirrorDoc, ySyncPlugin } from 'y-prosemirror'
import * as Y from 'yjs'

// A one-hook runtime: state lives in slots, so calling the hook again after a
// change is its next render. Effects run after it, when their deps changed.
const runtime = { slots: [], cursor: 0, effects: [] }
globalThis.commentAnchorsRuntime = runtime
const same = (a, b) => a.every((dep, index) => Object.is(dep, b[index]))
runtime.useState = (initial) => {
  const slot = runtime.cursor++
  if (!(slot in runtime.slots)) runtime.slots[slot] = initial
  return [runtime.slots[slot], (value) => {
    runtime.slots[slot] = typeof value === 'function' ? value(runtime.slots[slot]) : value
  }]
}
runtime.useCallback = (callback, deps) => {
  const slot = runtime.cursor++
  const previous = runtime.slots[slot]
  if (!previous || !same(deps, previous.deps)) runtime.slots[slot] = { deps, callback }
  return runtime.slots[slot].callback
}
runtime.useEffect = (effect, deps) => {
  const slot = runtime.cursor++
  const previous = runtime.slots[slot]
  if (previous && same(deps, previous.deps)) return
  const entry = { deps }
  runtime.slots[slot] = entry
  runtime.effects.push(() => {
    previous?.cleanup?.()
    entry.cleanup = effect()
  })
}

const stub = (source) => `data:text/javascript,${encodeURIComponent(`const r = globalThis.commentAnchorsRuntime\n${source}`)}`
const STUBS = {
  react: stub(`
    export const { useState, useCallback, useEffect } = r
    export const useLayoutEffect = useEffect
    export const useRef = (initial) => useState({ current: initial })[0]
  `),
  '@milkdown/kit/core': stub('export const editorViewCtx = "view"'),
  '../../lib/highlights': stub(`
    export const domRange = (view, from, to) => ({ text: view.state.doc.textBetween(from, to, '\\n'), startContainer: { parentElement: r.element } })
    export const clearHighlight = (name) => { r.highlights.delete(name) }
    export const setHighlight = (name, ranges) => {
      if (ranges.length === 0) clearHighlight(name)
      else r.highlights.set(name, ranges.map(({ text }) => text))
    }
  `),
}
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('use_comment_anchors.ts') && STUBS[specifier]) return { url: STUBS[specifier], shortCircuit: true }
    if (/^\.\.?\//.test(specifier) && context.parentURL?.startsWith('file:')) {
      const file = `${path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier)}.ts`
      if (existsSync(file)) return { url: pathToFileURL(file).href, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
})
const { useCommentAnchors } = await import('../../app/frontend/pages/documents/use_comment_anchors.ts')

// Set after the imports: ProseMirror reads a document it finds while loading.
globalThis.Element = class {}
let reducedMotion
globalThis.window = { matchMedia: () => ({ matches: reducedMotion }) }

let scrolls
beforeEach(() => {
  scrolls = []
  reducedMotion = false
  Object.assign(runtime, {
    slots: [], effects: [], highlights: new Map(),
    element: { scrollIntoView: (options) => scrolls.push(options) },
  })
  mock.timers.enable({ apis: ['setTimeout'] })
})
afterEach(() => mock.timers.reset())

const schema = new Schema({
  nodes: { doc: { content: 'paragraph*' }, paragraph: { content: 'text*' }, text: {} },
})
const comment = (id, anchor_text, rest = {}) => ({
  id, author_name: 'Ada', author_kind: 'human', body: 'Note', anchor_text, resolved: false, created_at: '', ...rest,
})

// A page showing one shared document of paragraphs, and the comments on it.
function open(paragraphs, comments, { tintAll = false } = {}) {
  const fragment = new Y.Doc().getXmlFragment('prosemirror')
  const write = (index, text) => {
    const element = new Y.XmlElement('paragraph')
    fragment.insert(index, [element])
    element.insert(0, [new Y.XmlText(text)])
  }
  paragraphs.forEach((text, index) => write(index, text))
  const view = {
    get state() {
      const { doc, mapping } = initProseMirrorDoc(fragment, schema)
      return EditorState.create({ doc, plugins: [ySyncPlugin(fragment, { mapping })] })
    },
  }
  const page = {
    write, text: (index) => fragment.get(index).get(0), comments, tintAll, docTick: 0,
    handle: { editor: { action: (run) => run({ get: () => view }) } },
    render() {
      runtime.cursor = 0
      const result = useCommentAnchors({ comments: page.comments, handle: page.handle, docTick: page.docTick, tintAll: page.tintAll })
      runtime.effects.splice(0).forEach((effect) => effect())
      return result
    },
    // What the reader sees once everything asked for has rendered.
    show() {
      page.render()
      return page.render()
    },
    edited() {
      page.docTick += 1
      return page.show()
    },
    reopen() {
      page.handle = { ...page.handle }
      return page.show()
    },
    wordsOf: (id) => {
      const range = page.show().anchorRanges.get(id)
      return range ? view.state.doc.textBetween(range.from, range.to, '\n') : null
    },
  }
  return page
}
const anchored = (page) => [...page.show().anchoredIds]
const highlight = (name) => runtime.highlights.get(`comment-anchor${name}`) ?? []
// Lets time pass until a highlight is gone, and says how long that took.
function outlast(name) {
  let passed = 0
  for (; highlight(name).length > 0; passed += 10) {
    assert.ok(passed < 10_000, `${name} never ends`)
    mock.timers.tick(10)
  }
  return passed
}
const unmount = () => runtime.slots.forEach((slot) => slot?.cleanup?.())

test('no comment is called missing before the editor is there', () => {
  const page = open(['The quick fox'], [comment(1, 'quick')])
  const { handle } = page
  page.handle = null
  assert.equal(page.show().anchoredIds, null)
  page.handle = handle
  assert.deepEqual(anchored(page), [1])
  page.handle = null
  assert.deepEqual([page.show().anchoredIds, page.show().anchorRanges.size], [null, 0])
})

test('only open comments that quote something are anchored and tinted', () => {
  const page = open(['The quick fox'], [
    comment(1, 'quick'), comment(2, 'fox', { resolved: true }), comment(3, null),
  ], { tintAll: true })
  assert.deepEqual(anchored(page), [1])
  assert.deepEqual(highlight(''), ['quick'])
  page.comments = [comment(1, 'quick', { resolved: true }), comment(2, 'fox')]
  assert.deepEqual([anchored(page), highlight('')], [[2], ['fox']])
  page.tintAll = false
  assert.deepEqual([anchored(page), highlight('')], [[2], []])
})

test('a quote that arrives after its comment is found', () => {
  const page = open(['First'], [comment(1, 'late words')])
  assert.deepEqual(anchored(page), [])
  page.write(1, 'The late words')
  page.edited()
  assert.equal(page.wordsOf(1), 'late words')
})

test('words that changed leave their comment behind, even when they come back', () => {
  const page = open(['The quick fox'], [comment(1, 'quick')])
  assert.deepEqual(anchored(page), [1])
  page.text(0).insert(6, 'X')
  page.edited()
  assert.deepEqual(anchored(page), [])
  page.text(0).delete(6, 1)
  page.edited()
  assert.deepEqual(anchored(page), [])
  // A new editor starts over.
  page.reopen()
  assert.deepEqual(anchored(page), [1])
})

test('the reported place moves with the text', () => {
  const page = open(['The quick fox'], [comment(1, 'quick')])
  const { from } = page.show().anchorRanges.get(1)
  page.text(0).insert(0, 'Oh. ')
  page.edited()
  assert.equal(page.wordsOf(1), 'quick')
  assert.equal(page.show().anchorRanges.get(1).from, from + 4)
})

test('the hovered comment is lit until it is left, resolved or loses its words', () => {
  const first = comment(1, 'quick')
  const page = open(['The quick fox'], [first, comment(2, 'fox')])
  page.show().hoverAnchor(first)
  assert.deepEqual(highlight('-hot'), ['quick'])
  page.text(0).insert(0, 'Oh. ')
  page.edited()
  assert.deepEqual(highlight('-hot'), ['quick'])
  page.show().hoverAnchor(null)
  assert.deepEqual(highlight('-hot'), [])
  page.edited()
  assert.deepEqual(highlight('-hot'), [])

  page.show().hoverAnchor(first)
  page.comments = [{ ...first, resolved: true }, comment(2, 'fox')]
  page.show()
  assert.deepEqual(highlight('-hot'), [])
  page.show().hoverAnchor(page.comments[1])
  page.text(0).delete(page.text(0).length - 1, 1)
  page.edited()
  assert.deepEqual(highlight('-hot'), [])
})

test('a jump pulses the quote where it is now, and ends', () => {
  const page = open(['The quick fox'], [comment(1, 'quick')])
  const { jumpToComment } = page.show()
  page.text(0).insert(0, 'Oh. ')
  jumpToComment(page.comments[0])
  assert.deepEqual([scrolls.length, scrolls[0].behavior], [1, 'smooth'])
  assert.deepEqual([highlight('-flash'), highlight('-flash-soft')], [['quick'], []])
  outlast('-flash')
  assert.deepEqual(highlight('-flash-soft'), ['quick'])
  outlast('-flash-soft')
  assert.equal(runtime.highlights.size, 0)
})

test('a jump does not animate for a reader who asked for less motion', () => {
  reducedMotion = true
  const page = open(['The quick fox'], [comment(1, 'quick')])
  page.show().jumpToComment(page.comments[0])
  assert.equal(scrolls[0].behavior, 'instant')
})

test('a resolved comment, or one whose words changed since it was shown, does not jump', () => {
  const page = open(['The quick fox'], [comment(1, 'quick'), comment(2, 'fox', { resolved: true })])
  const { jumpToComment } = page.show()
  jumpToComment(page.comments[1])
  page.text(0).insert(6, 'X')
  jumpToComment(page.comments[0])
  assert.deepEqual([scrolls, runtime.highlights.size], [[], 0])
})

test('a second jump gets its whole pulse', () => {
  const page = open(['The quick fox'], [comment(1, 'quick'), comment(2, 'fox')])
  const { jumpToComment } = page.show()
  jumpToComment(page.comments[0])
  const whole = outlast('-flash')
  outlast('-flash-soft')
  jumpToComment(page.comments[0])
  mock.timers.tick(whole - 10)
  jumpToComment(page.comments[1])
  assert.deepEqual(highlight('-flash'), ['fox'])
  assert.equal(outlast('-flash'), whole)
})

test('an edit or leaving the page ends a pulse, and no timer brings it back', () => {
  const page = open(['The quick fox'], [comment(1, 'quick')], { tintAll: true })
  const stays = (...names) => {
    for (let passed = 0; passed < 5000; passed += 10) {
      assert.deepEqual([...runtime.highlights.keys()], names)
      mock.timers.tick(10)
    }
  }
  page.show().jumpToComment(page.comments[0])
  page.edited()
  stays('comment-anchor')

  page.show().hoverAnchor(page.comments[0])
  page.show().jumpToComment(page.comments[0])
  unmount()
  stays()
})
