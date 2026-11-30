import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { DOMParser, DOMSerializer } from '@milkdown/kit/prose/model'
import { TextSelection } from '@milkdown/kit/prose/state'
import { buildEditor, installDom, rangeOf, textRuns } from './editor_content_fixture.mjs'

const {
  applyHighlight, collectHighlights, HIGHLIGHT_COLORS, removeHighlight, selectionHighlightColor,
} = await import('../../app/frontend/editor/text_highlighter/index.ts')
const { useHighlighter } = await import('../../app/frontend/pages/documents/use_highlighter.ts')
const { schema, parse, serialize, roundTrip, createState } = await buildEditor()
const document = installDom()

const hl = (color, text) => `<span data-highlighter data-color="${color}">${text}</span>`
const BY = '<span data-provenance data-kind="human" data-author="Ada" data-state="verbatim">'
const highlights = (doc) => collectHighlights(doc).map(({ color, snippets }) => [color, snippets.map(({ text }) => text)])

function viewOf(markdown, first, last) {
  const state = createState(parse(markdown), [])
  const { from, to } = rangeOf(state.doc, first, last)
  const view = {
    dispatched: 0,
    state: state.apply(state.tr.setSelection(TextSelection.create(state.doc, from, to))),
    dispatch(tr) { view.dispatched += 1; view.state = view.state.apply(tr) },
  }
  return view
}
const collapse = (view) => {
  view.state = view.state.apply(view.state.tr.setSelection(TextSelection.create(view.state.doc, 2)))
}

test('every color survives the Markdown round trip', () => {
  for (const { id } of HIGHLIGHT_COLORS) {
    const source = `Before ${hl(id, 'marked')} after.\n`
    assert.equal(roundTrip(source), source)
    assert.deepEqual(highlights(parse(source)), [[id, ['marked']]])
  }
})

test('a highlight survives the round trip wherever it sits', () => {
  for (const source of [
    `# ${hl('blue', 'Whole heading')}\n`,
    `A ${hl('blue', 'one **bold** two')}${hl('red', 'next')} end.\n`,
    `A **bold ${hl('blue', 'and marked')} run** end.\n`,
    `A ${hl('blue', '`code`')} end.\n`,
    `* ${hl('blue', 'item')}\n`,
    `A ${BY}written ${hl('blue', 'and marked')} by</span> end.\n`,
    `A ${BY}${hl('blue', 'all of it')}</span> end.\n`,
  ]) {
    assert.equal(roundTrip(source), source)
    assert.equal(highlights(parse(source))[0][0], 'blue', source)
  }
})

test('a highlight holds exactly the text between its own tags', () => {
  assert.deepEqual(textRuns(parse(`A ${BY}x ${hl('blue', 'y')} z</span> end.`)), [
    ['A '], ['x ', 'provenance'], ['y', 'provenance', 'highlighter'], [' z', 'provenance'], [' end.'],
  ])
  assert.deepEqual(textRuns(parse(`A ${hl('blue', 'x <span class="other">y</span> z')} end.`)), [
    ['A '], ['x ', 'highlighter'], ['y', 'highlighter'], [' z', 'highlighter'], [' end.'],
  ])
})

test('a span that is no highlight marks nothing and keeps its source', () => {
  for (const source of [
    `A ${hl('mauve', 'unknown')} end.\n`,
    'A <span data-highlighter>colorless</span> end.\n',
    'A <span data-highlighter data-color="blue">unclosed end.\n',
    'A <span data-color="blue">plain span</span> end.\n',
  ]) {
    assert.deepEqual(highlights(parse(source)), [])
    assert.equal(roundTrip(source), source)
  }
})

test('rendered highlights parse back, but not ones in a color outside the palette', () => {
  const doc = parse(`A ${hl('teal', 'marked')} end.`)
  const dom = DOMSerializer.fromSchema(schema).serializeFragment(doc.content)
  assert.equal(serialize(DOMParser.fromSchema(schema).parse(dom)), serialize(doc))
  dom.childNodes[0].querySelector('span').dataset.color = 'mauve'
  assert.equal(serialize(DOMParser.fromSchema(schema).parse(dom)), 'A marked end.\n')
})

test('a highlight in HTML that names no color marks nothing', () => {
  const span = document.createElement('span')
  span.setAttribute('data-highlighter', '')
  span.append('marked')
  const page = document.createElement('div')
  page.append(span)
  assert.deepEqual(highlights(DOMParser.fromSchema(schema).parse(page)), [])
})

test('the palette is the server\'s', () => {
  const ruby = readFileSync(new URL('../../app/services/highlight_palette.rb', import.meta.url), 'utf8')
  const [, ids] = /COLOR_IDS = %w\[([^\]]*)\]/.exec(ruby)
  assert.deepEqual(HIGHLIGHT_COLORS.map(({ id }) => id), ids.split(' '))
})

test('highlighting marks the selection, formatting included', () => {
  const view = viewOf('One **two** three.', 'e', 'three')
  applyHighlight(view, 'green')
  assert.deepEqual(highlights(view.state.doc), [['green', ['e two three']]])
  assert.deepEqual(textRuns(view.state.doc)[2], ['two', 'strong', 'highlighter'])
})

test('a new color replaces the old one under the selection only', () => {
  const view = viewOf(`A ${hl('blue', 'first second')} end.`, 'second')
  applyHighlight(view, 'pink')
  assert.deepEqual(highlights(view.state.doc), [['blue', ['first ']], ['pink', ['second']]])
  assert.equal(serialize(view.state.doc), `A ${hl('blue', 'first')} ${hl('pink', 'second')} end.\n`)
})

test('removing a highlight keeps the text and its formatting', () => {
  const view = viewOf(`A ${hl('blue', 'one **two** three')} end.`, 'one', 'two')
  removeHighlight(view)
  assert.deepEqual(highlights(view.state.doc), [['blue', [' three']]])
  assert.match(serialize(view.state.doc), /^A one \*\*two\*\*/)
})

test('a bare cursor highlights and removes nothing', () => {
  const view = viewOf(`A ${hl('blue', 'marked')} end.`, 'marked')
  collapse(view)
  applyHighlight(view, 'red')
  removeHighlight(view)
  assert.equal(view.dispatched, 0)
})

test('the selection has a color only when all of it has that one', () => {
  const source = `Plain ${hl('blue', 'one **two**')} ${hl('red', 'three')} end.`
  const colorOf = (...texts) => selectionHighlightColor(viewOf(source, ...texts).state)
  assert.equal(colorOf('one', 'two'), 'blue')
  assert.equal(colorOf('three'), 'red')
  assert.equal(colorOf('Plain', 'one'), null)
  assert.equal(colorOf('two', 'end'), null)
  assert.equal(colorOf('Plain'), null)
  assert.equal(selectionHighlightColor(viewOf(`${hl('blue', 'a')}${hl('red', 'b')}`, 'a', 'b').state), null)
  const bare = viewOf(source, 'one')
  collapse(bare)
  assert.equal(selectionHighlightColor(bare.state), null)
})

test('highlights are listed by color in palette order, one entry per run and block', () => {
  const doc = parse([
    `A ${hl('red', 'late color')} and ${hl('yellow', 'one **two** three')} then ${hl('yellow', 'again')}.`,
    `${hl('yellow', 'next block')}`,
  ].join('\n\n'))
  const groups = collectHighlights(doc)
  assert.deepEqual(highlights(doc), [['yellow', ['one two three', 'again', 'next block']], ['red', ['late color']]])
  for (const { snippets } of groups) {
    for (const { text, from, to } of snippets) assert.equal(doc.textBetween(from, to), text)
  }
})

// --- The toolbar's swatches, as a selection in the editor shows them.

function swatches(view, options = {}) {
  let result
  const Toolbar = () => {
    result = useHighlighter({
      handle: null, viewRef: { current: view }, docTick: 0, textTarget: { kind: 'selection' }, names: {}, canWrite: true,
      effectiveMode: 'edit', ...options,
    })
    return null
  }
  renderToString(createElement(Toolbar))
  return result.highlightSwatches
}
const focusable = (view) => Object.assign(view, { focused: 0, focus() { view.focused += 1 } })
const swatch = (all, color) => all.find(({ id }) => id === color)
const active = (...args) => swatches(...args).filter((one) => one.active).map(({ id }) => id)

test('the toolbar offers every color by its own name or the one it was given', () => {
  const offered = swatches(viewOf('Words', 'Words'), { names: { blue: 'To check' } })
  assert.deepEqual(offered.map(({ id, color }) => [id, color]), HIGHLIGHT_COLORS.map(({ id, swatch: color }) => [id, color]))
  assert.equal(swatch(offered, 'blue').label, 'To check')
  assert.equal(swatch(offered, 'red').label, HIGHLIGHT_COLORS.find(({ id }) => id === 'red').label)
})

test('the swatches are only for who may write, while editing', () => {
  const view = viewOf('Words', 'Words')
  assert.equal(swatches(view, { canWrite: false }), undefined)
  for (const effectiveMode of ['suggest', 'comment', 'read']) assert.equal(swatches(view, { effectiveMode }), undefined)
})

test('the selection\'s own color is the active swatch, while it is a selection that is shown', () => {
  const view = viewOf(`Plain ${hl('blue', 'one')} end.`, 'one')
  assert.deepEqual(active(view), ['blue'])
  assert.deepEqual(active(view, { textTarget: { kind: 'comment' } }), [])
  assert.deepEqual(active(view, { textTarget: null }), [])
  assert.deepEqual(active(null), [])
  assert.deepEqual(active(viewOf('Plain words', 'Plain')), [])
})

test('a swatch colors the selection, recolors it, and takes its own color off again', () => {
  const view = focusable(viewOf('Plain words', 'Plain'))
  // The same toolbar: a press can land before it is drawn again.
  const all = swatches(view)
  const press = (color) => { swatch(all, color).onClick(); return highlights(view.state.doc) }
  assert.deepEqual(press('blue'), [['blue', ['Plain']]])
  assert.deepEqual(press('red'), [['red', ['Plain']]])
  assert.deepEqual(press('red'), [])
  assert.equal(view.focused, 3)
})

test('a swatch does nothing once the editor is gone', () => {
  const view = focusable(viewOf('Plain words', 'Plain'))
  const viewRef = { current: view }
  const [first] = swatches(view, { viewRef })
  viewRef.current = null
  assert.doesNotThrow(() => first.onClick())
  assert.deepEqual([view.dispatched, view.focused], [0, 0])
})
