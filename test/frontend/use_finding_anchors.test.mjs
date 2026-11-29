import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'
import path from 'node:path'
import test, { afterEach, beforeEach, mock } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Schema } from '@milkdown/kit/prose/model'

// A one-hook runtime: state lives in slots, so calling the hook again after a
// change is its next render. Effects run after it, when their deps changed.
const runtime = { slots: [], cursor: 0, effects: [] }
globalThis.findingAnchorsRuntime = runtime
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

const stub = (source) => `data:text/javascript,${encodeURIComponent(`const r = globalThis.findingAnchorsRuntime\n${source}`)}`
const STUBS = {
  react: stub(`
    export const { useState, useCallback, useEffect } = r
    export const useMemo = (make, deps) => useCallback(make(), deps)
    export const useLayoutEffect = useEffect
    export const useRef = (initial) => useState({ current: initial })[0]
  `),
  '@milkdown/kit/core': stub('export const editorViewCtx = "view"'),
  '../../lib/highlights': stub(`
    export const domRange = (view, from, to) => ({ text: view.state.doc.textBetween(from, to, '|', '\\n'), startContainer: { parentElement: r.element } })
    export const clearHighlight = (name) => { r.highlights.delete(name) }
    export const setHighlight = (name, ranges) => { r.highlights.set(name, ranges.map(({ text }) => text)) }
  `),
}
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('use_finding_anchors.ts') && STUBS[specifier]) return { url: STUBS[specifier], shortCircuit: true }
    if (/^\.\.?\//.test(specifier) && context.parentURL?.startsWith('file:')) {
      const file = `${path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier)}.ts`
      if (existsSync(file)) return { url: pathToFileURL(file).href, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
})
const { resolveFinding, useFindingAnchors } = await import('../../app/frontend/pages/documents/use_finding_anchors.ts')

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
  nodes: {
    doc: { content: 'paragraph+' }, paragraph: { content: 'inline*' },
    text: { group: 'inline' }, hard_break: { group: 'inline', inline: true },
  },
})
const docOf = (paragraphs) => schema.node('doc', null, paragraphs.map((text) => schema.node('paragraph', null,
  text.split('\n').flatMap((line, index) => [...(index ? [schema.node('hard_break')] : []), ...(line ? [schema.text(line)] : [])]))))

// What the server stores about a quote: it counts characters, not UTF-16 units.
const finding = (id, text, quote, rest = {}) => ({
  id, reviewer_key: 'hook', question_id: 'q', scope: 'phrase', paragraph_index: 0, paragraph_text: text, quote,
  quote_offset: [...text.slice(0, text.indexOf(quote))].length, probability: 0.5, note: null, ...rest,
})

// A page in the reviewers' mode, showing a document and the findings on it.
function open(paragraphs, findings) {
  const view = { state: { doc: docOf(paragraphs) } }
  const page = {
    findings, active: true, docTick: 0, visibleKeys: new Set(['hook', 'cut']), colorSlots: new Map([['hook', 1], ['cut', 2]]),
    handle: { editor: { action: (run) => run({ get: () => view }) } },
    render() {
      runtime.cursor = 0
      const result = useFindingAnchors(page)
      runtime.effects.splice(0).forEach((effect) => effect())
      return result
    },
    // What the reader sees once everything asked for has rendered.
    show() {
      page.render()
      return page.render()
    },
    edit(paragraphs) {
      view.state = { doc: docOf(paragraphs) }
      page.docTick += 1
      return page.show()
    },
    /** The paragraphs with cards: their text, and the findings on each. */
    cards: () => page.show().paragraphs.map(({ pos, findings: list }) => [view.state.doc.nodeAt(pos).textContent, list.map(({ id }) => id)]),
    changed: () => [...page.show().changedIds],
    /** The words a finding points at. */
    pointsAt(target) {
      page.show().hoverFinding(target)
      return highlight('cw-hot')[0] ?? null
    },
  }
  return page
}
const highlight = (name) => runtime.highlights.get(name) ?? []
const unmount = () => runtime.slots.forEach((slot) => slot?.cleanup?.())

test('a quote after an emoji points at its own words', () => {
  // Twice, so that only the stored place can tell which one it is.
  const text = '\u{1F389}\u{1F389} We use what we use'
  const one = finding(1, text, 'use')
  assert.equal(open([text], [one]).pointsAt(one), 'use')
})

test('the second of two equal words is the one that was judged', () => {
  const text = 'really, really\nreally good'
  const one = finding(1, text, 'really', { quote_offset: 8 })
  const page = open([text], [one])
  let range
  page.handle.editor.action((ctx) => {
    range = resolveFinding(ctx.get().state.doc, one).range
  })
  assert.deepEqual([range, page.pointsAt(one)], [{ from: 9, to: 15 }, 'really'])
})

test('a quote across a line break covers both lines', () => {
  const text = 'one two\nthree four'
  const one = finding(1, text, 'two\nthree')
  assert.equal(open([text], [one]).pointsAt(one), 'two\nthree')
})

test('an unchanged paragraph is followed wherever it moves', () => {
  const one = finding(1, 'We leverage this', 'leverage')
  const page = open(['We leverage this', 'Last'], [one])
  page.edit(['They leverage that', 'Last', 'We leverage this'])
  assert.deepEqual([page.cards(), page.changed()], [[['We leverage this', [1]]], []])
})

test('of repeated paragraphs, the one at the judged place is marked', () => {
  const one = finding(1, 'Same words', 'words', { paragraph_index: 2 })
  const page = open(['Same words', 'Between', 'Same words'], [one])
  assert.deepEqual(page.show().paragraphs.map(({ index }) => index), [2])
  // Neither copy is at the judged place any more: no guess.
  page.edit(['New', 'Same words', 'Between', 'Same words'])
  assert.deepEqual([page.cards(), page.changed()], [[], [1]])
})

test('in an edited paragraph a quote is found only while it occurs once', () => {
  const one = finding(1, 'We leverage this', 'leverage')
  const page = open(['We leverage this'], [one])
  page.edit(['Now and then, we leverage this'])
  assert.deepEqual([page.pointsAt(one), page.changed()], ['leverage', []])
  page.edit(['We leverage what we leverage'])
  assert.deepEqual([page.pointsAt(one), page.changed(), page.cards()], [null, [1], []])
  page.edit(['We use this'])
  assert.deepEqual(page.changed(), [1])
  page.edit(['We leverage this'])
  assert.deepEqual([page.pointsAt(one), page.changed()], ['leverage', []])
})

test('words rewritten in their paragraph do not mark the same words in the next one', () => {
  const one = finding(1, 'We leverage this', 'leverage')
  const page = open(['We leverage this', 'They leverage that'], [one])
  page.edit(['We use this', 'They leverage that'])
  assert.deepEqual([page.cards(), page.changed(), page.pointsAt(one)], [[], [1], null])
})

test('a stored place that no longer holds the quote is not trusted', () => {
  const one = finding(1, 'We leverage this', 'leverage', { quote_offset: 0 })
  assert.equal(open(['We leverage this'], [one]).pointsAt(one), 'leverage')
  const lost = finding(2, 'We leverage this', 'use', { quote_offset: 3 })
  assert.deepEqual(open(['We leverage this'], [lost]).changed(), [2])
})

test('a finding on the whole text has no place and is never called changed', () => {
  const whole = finding(1, '', '', { scope: 'text', paragraph_text: null, quote: null, quote_offset: null, paragraph_index: null })
  const page = open(['Any'], [whole])
  assert.deepEqual([page.changed(), page.cards(), [...page.show().anchoredIds]], [[], [], []])
})

test('findings replaced by as many others are anchored under their own ids', () => {
  const page = open(['We use this'], [finding(1, 'We use this', 'use')])
  assert.deepEqual([...page.show().anchoredIds], [1])
  page.findings = [finding(2, 'We use this', 'use')]
  assert.deepEqual([[...page.show().anchoredIds], page.changed()], [[2], []])
})

test('nothing is called changed before the editor is there or outside the mode', () => {
  const page = open(['We use this'], [finding(1, 'We leverage this', 'leverage'), finding(2, 'We use this', 'use')])
  const { handle } = page
  page.handle = null
  assert.deepEqual([page.show().anchoredIds, page.changed()], [null, []])
  page.handle = handle
  assert.deepEqual([page.changed(), page.cards()], [[1], [['We use this', [2]]]])
  page.active = false
  assert.deepEqual([page.show().anchoredIds, page.changed(), page.cards()], [null, [], []])
})

test('an editor torn down mid-navigation does not break the page', () => {
  const page = open(['We use this'], [finding(1, 'We use this', 'use')])
  page.handle = { editor: { action: () => { throw new Error('destroyed') } } }
  assert.deepEqual([page.show().anchoredIds, page.changed()], [null, []])
})

test('a reviewer switched off leaves the page without its findings being called changed', () => {
  const page = open(['We leverage this'], [finding(1, 'We leverage this', 'leverage'), finding(2, 'We leverage this', 'this', { reviewer_key: 'cut' })])
  assert.deepEqual(page.cards(), [['We leverage this', [1, 2]]])
  assert.deepEqual([highlight('cw-1-fill'), highlight('cw-2-fill')], [['leverage'], ['this']])
  page.visibleKeys = new Set(['cut'])
  assert.deepEqual([page.cards(), page.changed()], [[['We leverage this', [2]]], []])
  assert.deepEqual([highlight('cw-1-fill'), highlight('cw-2-fill')], [[], ['this']])
})

test('of overlapping phrases the likelier one is filled, whatever their order', () => {
  const text = 'We leverage this'
  const weak = finding(1, text, 'We leverage', { probability: 0.6 })
  const strong = finding(2, text, 'leverage this', { probability: 0.9, reviewer_key: 'cut' })
  for (const order of [[weak, strong], [strong, weak]]) {
    runtime.slots = []
    runtime.highlights.clear()
    open([text], order).show()
    assert.deepEqual(Object.fromEntries(runtime.highlights), { 'cw-2-fill': ['leverage this'], 'cw-1-under': ['We leverage'] })
  }
})

test('phrases side by side are both filled, a sentence is underlined, a paragraph is not marked', () => {
  const text = 'We leverage this'
  open([text], [
    finding(1, text, 'We '), finding(2, text, 'leverage'),
    finding(3, text, 'this', { scope: 'sentence' }), finding(4, text, text, { scope: 'paragraph' }),
  ]).show()
  assert.deepEqual(Object.fromEntries(runtime.highlights), { 'cw-1-fill': ['We ', 'leverage'], 'cw-1-under': ['this'] })
})

test('one reviewer\'s verdict on two copies of a paragraph shows once when one copy goes', () => {
  const both = [0, 1].map((index) => finding(index + 1, 'Same words', 'words', { paragraph_index: index }))
  const page = open(['Same words', 'Same words'], both)
  assert.deepEqual(page.cards(), [['Same words', [1]], ['Same words', [2]]])
  page.edit(['Same words'])
  assert.deepEqual([page.cards(), page.changed(), highlight('cw-1-fill')], [[['Same words', [1]]], [], ['words']])
  // Another question about the same words is another verdict.
  page.findings = [both[0], { ...both[1], question_id: 'other' }]
  assert.deepEqual(page.cards(), [['Same words', [1, 2]]])
  // So is another reviewer's.
  page.findings = [both[0], { ...both[1], reviewer_key: 'cut' }]
  assert.deepEqual(page.cards(), [['Same words', [1, 2]]])
})

test('cards follow the document, not the order the findings came in', () => {
  const page = open(['First words', 'Second words'], [
    finding(1, 'Second words', 'words', { paragraph_index: 1 }), finding(2, 'First words', 'words'),
  ])
  assert.deepEqual(page.cards(), [['First words', [2]], ['Second words', [1]]])
})

test('the hovered finding stays lit through edits until it is left or loses its words', () => {
  const one = finding(1, 'We leverage this', 'leverage')
  const page = open(['We leverage this'], [one])
  assert.equal(page.pointsAt(one), 'leverage')
  page.edit(['Oh', 'We leverage this'])
  assert.deepEqual(highlight('cw-hot'), ['leverage'])
  page.edit(['Oh', 'We use this'])
  assert.deepEqual(highlight('cw-hot'), [])
  page.edit(['We leverage this'])
  assert.deepEqual(highlight('cw-hot'), ['leverage'])
  page.show().hoverFinding(null)
  assert.deepEqual(highlight('cw-hot'), [])
  page.edit(['Oh', 'We leverage this'])
  assert.deepEqual(highlight('cw-hot'), [])
})

test('a jump scrolls to the words and lights them for a moment', () => {
  const one = finding(1, 'We leverage this', 'leverage')
  const page = open(['We leverage this'], [one])
  page.show().jumpToFinding(one)
  assert.deepEqual([scrolls.map(({ behavior }) => behavior), highlight('cw-hot')], [['smooth'], ['leverage']])
  mock.timers.runAll()
  assert.deepEqual(highlight('cw-hot'), [])
  reducedMotion = true
  page.show().hoverFinding(one)
  page.show().jumpToFinding(one)
  mock.timers.runAll()
  // Still under the pointer.
  assert.deepEqual([scrolls[1].behavior, highlight('cw-hot')], ['instant', ['leverage']])
})

test('a second jump gets its whole moment', () => {
  const text = 'We leverage this'
  const [one, two] = [finding(1, text, 'leverage'), finding(2, text, 'this')]
  const { jumpToFinding } = open([text], [one, two]).show()
  jumpToFinding(one)
  let moment = 0
  for (; highlight('cw-hot').length > 0; moment += 10) {
    assert.ok(moment < 10_000, 'the moment never ends')
    mock.timers.tick(10)
  }
  jumpToFinding(one)
  mock.timers.tick(moment - 10)
  jumpToFinding(two)
  mock.timers.tick(20)
  assert.deepEqual(highlight('cw-hot'), ['this'])
})

test('a finding whose words changed does not jump anywhere', () => {
  const one = finding(1, 'We leverage this', 'leverage')
  const page = open(['We leverage this'], [one])
  page.show()
  page.edit(['We use this'])
  page.show().jumpToFinding(one)
  assert.deepEqual([scrolls, runtime.highlights.size], [[], 0])
})

test('leaving the page takes every mark and pulse with it', () => {
  const one = finding(1, 'We leverage this', 'leverage')
  open([one.paragraph_text], [one]).show().jumpToFinding(one)
  unmount()
  mock.timers.runAll()
  assert.equal(runtime.highlights.size, 0)
})
