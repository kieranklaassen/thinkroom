import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'
import path from 'node:path'
import test, { mock } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Clock, Container, Ctx } from '@milkdown/kit/ctx'
import {
  commands,
  config,
  Editor,
  editorState,
  editorViewCtx,
  init,
  keymap,
  parser,
  parserCtx,
  ParserReady,
  pasteRule,
  schema,
  schemaCtx,
  serializer,
} from '@milkdown/kit/core'
import { EditorState } from '@milkdown/kit/prose/state'
import { $markSchema } from '@milkdown/kit/utils'

// Merging needs neither the HTML format nor the plugin that writes typed text's provenance.
// A parser here may name another one per format.
const stub = (source) => `data:text/javascript,${encodeURIComponent(source)}`
const STUBS = {
  provenance: stub('export const SKIP_PROVENANCE = "skip-provenance"'),
  document_format: stub('export const sourceParser = (format, parser) => parser.forFormat?.(format) ?? parser'),
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    const stubbed = /\/editor\/suggestions(\.ts$|\/)/.test(context.parentURL) && STUBS[path.basename(specifier)]
    if (stubbed) return { url: stubbed, shortCircuit: true }
    if (/^\.\.?\//.test(specifier) && context.parentURL?.startsWith('file:')) {
      const file = `${path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier)}.ts`
      if (existsSync(file)) return { url: pathToFileURL(file).href, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
})

// Milkdown's timers signal each other through window events.
const events = new EventTarget()
for (const name of ['addEventListener', 'removeEventListener', 'dispatchEvent']) {
  globalThis[name] ??= events[name].bind(events)
}

// The highlights module looks for the browser's registry when it loads.
globalThis.CSS = { highlights: new Map() }
globalThis.Highlight = class { constructor(...ranges) { this.ranges = ranges } }

const { markdownPresets } = await import('../../app/frontend/editor/schema_attributes.ts')
const { MAX_DOCUMENT_SIZE } = await import('../../app/frontend/editor/document_size_guard.ts')
const suggestions = await import('../../app/frontend/editor/suggestions.ts')
const { applySuggestion, findSuggestionTarget, findTextRange, findTextRanges, flashMergedRange, suggestionApplicability } = suggestions

const provenanceMark = $markSchema('provenance', () => ({
  attrs: { kind: {}, author: {}, state: {} },
  parseMarkdown: { match: () => false, runner: () => {} },
  toMarkdown: { match: () => false, runner: () => {} },
}))

// The editor's parser and schema, up to the parser; no view, so no DOM.
async function buildMarkdown() {
  const ctx = new Ctx(new Container(), new Clock())
  const editor = Editor.make()
  const core = [schema, parser, serializer, commands, keymap, pasteRule, editorState]
  const plugins = [...core, init(editor), config(async () => {}), ...markdownPresets, ...provenanceMark]
  plugins.map((plugin) => plugin(ctx)).forEach((runner) => void runner?.())
  await ctx.wait(ParserReady)
  return { parse: ctx.get(parserCtx), schema: ctx.get(schemaCtx) }
}
// Milkdown's own timeouts would keep the process open for seconds.
mock.timers.enable({ apis: ['setTimeout'] })
const markdown = await buildMarkdown()
mock.timers.reset()

function open(source, { limit = MAX_DOCUMENT_SIZE, parse = markdown.parse } = {}) {
  const sent = []
  const view = {
    state: EditorState.create({ doc: markdown.parse(source) }),
    dispatch(tr) { sent.push(tr); view.state = view.state.apply(tr) },
  }
  const slices = new Map([[editorViewCtx, view], [parserCtx, parse], [schemaCtx, markdown.schema]])
  const ctx = { get: (slice) => slices.get(slice) ?? { limit } }
  const editor = { action: (run) => run(ctx) }
  const full = (suggestion) => ({
    author_name: 'Scout', author_kind: 'agent', replaces: null, anchor_text: null, ...suggestion,
  })
  const accept = (suggestion, format) => applySuggestion(editor, full(suggestion), format)
  const judge = (suggestion, format = 'markdown') => suggestionApplicability(editor, full(suggestion), format)
  return { view, editor, accept, judge, sent }
}

const blocks = ({ state }) => state.doc.children.map((node) => [node.type.name, node.textContent])
const attributed = ({ state }) => {
  const runs = []
  state.doc.descendants((node) => {
    const mark = node.marks.find(({ type }) => type.name === 'provenance')
    if (mark) runs.push([node.text, { ...mark.attrs }])
  })
  return runs
}

// The document after a suggestion is accepted, by block.
function accepted(source, suggestion) {
  const { view, accept } = open(source)
  assert.notEqual(accept(suggestion), null, 'the suggestion was not merged')
  view.state.doc.check()
  return blocks(view)
}

test('a suggestion anchored to a passage goes right after its block', () => {
  assert.deepEqual(accepted('First one.\n\nSecond one.', { body: 'Added.', anchor_text: 'First' }), [
    ['paragraph', 'First one.'], ['paragraph', 'Added.'], ['paragraph', 'Second one.'],
  ])
  assert.deepEqual(accepted('- item one\n- item two\n\nAfter.', { body: 'Added.', anchor_text: 'item one' }), [
    ['bullet_list', 'item oneitem two'], ['paragraph', 'Added.'], ['paragraph', 'After.'],
  ])
})

test('a suggestion whose passage is gone, repeated or not given goes at the end', () => {
  const source = 'Same words.\n\nSame words.\n\nLast.'
  for (const anchor_text of ['Not here', 'Same words', null]) {
    assert.deepEqual(accepted(source, { body: 'Added.', anchor_text }).slice(2), [
      ['paragraph', 'Last.'], ['paragraph', 'Added.'],
    ])
  }
})

test('a replacement quoted as Markdown source finds its rendered text inside a paragraph', () => {
  assert.deepEqual(accepted('Ship it. **Date:** May 1. Then rest.', { body: 'Date: June 2', replaces: '**Date:** May 1' }), [
    ['paragraph', 'Ship it. Date: June 2. Then rest.'],
  ])
})

test('a replacement after a line break changes only the quoted words', () => {
  assert.deepEqual(accepted('First line\\\nsecond lien\\\nthird line', { body: 'second line', replaces: 'second lien' }), [
    ['paragraph', 'First line\nsecond line\nthird line'],
  ])
})

test('a section quoted as Markdown source is replaced whole by the suggested blocks', () => {
  assert.deepEqual(
    accepted('Intro.\n\n## Old plan\n\nOld steps.\n\nOutro.', {
      body: '## New plan\n\nNew steps.\n\nMore steps.', replaces: '## Old plan\n\nOld steps.',
    }),
    [
      ['paragraph', 'Intro.'], ['heading', 'New plan'], ['paragraph', 'New steps.'],
      ['paragraph', 'More steps.'], ['paragraph', 'Outro.'],
    ],
  )
})

test('a paragraph replaced by several blocks leaves its neighbours whole', () => {
  assert.deepEqual(accepted('Intro.\n\nOld text.\n\nOutro.', { body: '## Heading\n\nNew text.', replaces: 'Old text.' }), [
    ['paragraph', 'Intro.'], ['heading', 'Heading'], ['paragraph', 'New text.'], ['paragraph', 'Outro.'],
  ])
})

test('a paragraph replaced by a list becomes the list', () => {
  assert.deepEqual(accepted('Intro.\n\nOld text.\n\nOutro.', { body: '- x\n- y', replaces: 'Old text.' }), [
    ['paragraph', 'Intro.'], ['bullet_list', 'xy'], ['paragraph', 'Outro.'],
  ])
})

test('a replacement whose target is gone or repeated changes nothing', () => {
  for (const replaces of ['Not here', 'twice']) {
    const { view, accept } = open('Say it twice and twice again.')
    const before = view.state.doc
    assert.equal(accept({ body: 'New.', replaces, anchor_text: 'Say it' }), null)
    assert.ok(view.state.doc.eq(before))
  }
})

test('only the merged text is credited, to a person as written or to a machine as pending review', () => {
  const credit = (author_kind) => {
    const { view, accept } = open('Keep this teh same.')
    accept({ body: 'the', replaces: 'teh', author_kind })
    return attributed(view)
  }
  assert.deepEqual(credit('human'), [['the', { kind: 'human', author: 'Scout', state: 'verbatim' }]])
  for (const machine of ['agent', 'ai']) {
    assert.deepEqual(credit(machine), [['the', { kind: 'ai', author: 'Scout', state: 'pending' }]])
  }
})

test('a suggestion that would make the document too large is refused and changes nothing', () => {
  const { view, accept } = open('Short.', { limit: 20 })
  const before = view.state.doc
  assert.equal(accept({ body: 'Far more text than the document may hold.' }), null)
  assert.ok(view.state.doc.eq(before))
})

test('the module exports what the editor and the review page import', () => {
  assert.deepEqual(Object.keys(suggestions).sort(), [
    'applySuggestion', 'findSuggestionTarget', 'findTextRange', 'findTextRanges', 'flashMergedRange',
    'suggestionApplicability',
  ])
})

const docOf = (source) => markdown.parse(source)
const target = (source, search, parser = markdown.parse) => findSuggestionTarget(docOf(source), parser, search)

// A parser that remembers what it was asked to parse.
function countingParser(parse = markdown.parse) {
  const parsed = []
  return { parsed, parse: (source) => { parsed.push(source); return parse(source) } }
}

test('text is found within one block, in document order, across marks and after a line break', () => {
  assert.deepEqual(findTextRange(docOf('a **bold** c'), 'a bold'), { from: 1, to: 7 })
  assert.deepEqual(findTextRange(docOf('first\\\nsecond'), 'second'), { from: 7, to: 13 })
  assert.deepEqual(findTextRanges(docOf('# go\n\n- go'), 'go'), [{ from: 1, to: 3 }, { from: 7, to: 9 }])
  assert.deepEqual(findTextRange(docOf('# go\n\n- go'), 'go'), { from: 1, to: 3 })
  assert.equal(findTextRange(docOf('ab\n\ncd'), 'bc'), null)
  for (const search of ['', null]) {
    assert.equal(findTextRange(docOf('ab'), search), null)
    assert.deepEqual(findTextRanges(docOf('ab'), search), [])
  }
})

test('repeats that share text are found only when overlapping ones are asked for', () => {
  const [first, second, third] = [{ from: 1, to: 3 }, { from: 2, to: 4 }, { from: 3, to: 5 }]
  assert.deepEqual(findTextRanges(docOf('aaaa'), 'aa'), [first, third])
  assert.deepEqual(findTextRanges(docOf('aaaa'), 'aa', true), [first, second, third])
})

test('neighbouring list items match as items, and a whole list as one block', () => {
  assert.deepEqual(target('- a\n- b\n- c', 'b c'), { from: 6, to: 16 })
  assert.deepEqual(target('- a\n- b\n- c', 'a b c'), { from: 0, to: 17 })
  assert.deepEqual(target('P\n\n- a\n- b', 'a b'), { from: 3, to: 15 })
  assert.deepEqual(target('- top\n  - a\n  - b\n  - c\n- end', 'a b'), { from: 8, to: 18 })
})

test('blocks inside a quotation match as the whole quotation', () => {
  assert.deepEqual(target('> aa\n>\n> bb', 'aa bb'), { from: 0, to: 10 })
})

test('an empty block joins its neighbours but never starts or ends a match', () => {
  assert.deepEqual(target('---\n\nlone\n\n---', '**lone**'), { from: 1, to: 7 })
  assert.deepEqual(target('aa\n\n---\n\nbb', 'aa\n\n---\n\nbb'), { from: 0, to: 9 })
})

test('spacing and line breaks do not stop a quote from matching its rendered text', () => {
  assert.deepEqual(target('alpha beta\n\nEnd.', '**alpha**   beta'), { from: 0, to: 12 })
  assert.deepEqual(target('first\\\nsecond\n\nEnd.', '**first** second'), { from: 0, to: 14 })
  assert.deepEqual(target('first\\\nsecond\n\nEnd.', '**first second**'), { from: 0, to: 14 })
  assert.deepEqual(target('first\\\nsecond\n\nEnd.', 'first second'), { from: 0, to: 14 })
  assert.deepEqual(target('a![i](/i.png)b\n\nEnd.', '**a**![i](/i.png)b'), { from: 0, to: 5 })
  assert.deepEqual(target('On a![i](/i.png)b day', '**a**![i](/i.png)b'), { from: 4, to: 7 })
  assert.deepEqual(target('On alpha beta day', '**alpha**   beta'), { from: 4, to: 14 })
})

test('the first way of matching that finds anything decides, even when it finds too much', () => {
  const raw = countingParser()
  assert.deepEqual(target('Pick me once.', 'me', raw.parse), { from: 6, to: 8 })
  assert.equal(target('# Plan\n\nA Plan.', 'Plan', raw.parse), null)
  assert.deepEqual(raw.parsed, [])

  assert.deepEqual(target('Done\n\nIt is Done now.', '**Done**'), { from: 0, to: 6 })
  assert.equal(target('ax\n\nby\n\nax\n\nby\n\nsay ax by now', '**ax** by'), null)
  assert.equal(target('so Done and Done it is', '**Done**'), null)
  assert.equal(target('Words.', '**Absent**'), null)
  assert.equal(target('so aa it is', '**aa**\n\nbb'), null)
  assert.equal(target('so only it is', '- only'), null)
  assert.equal(target('Words.', null), null)
})

test('a quote is parsed once per format, also when parsing it fails', () => {
  const doc = docOf('Words.')
  const find = (parser, search, ...scope) => findSuggestionTarget(doc, parser, search, ...scope)
  const good = countingParser()
  for (const scope of [[], ['markdown'], ['html'], ['html']]) find(good.parse, '**once**', ...scope)
  assert.deepEqual(good.parsed, ['**once**', '**once**'])

  for (const failed of [() => { throw new Error('unparseable') }, () => undefined]) {
    const bad = countingParser(failed)
    const search = `**fails ${failed}**`
    assert.equal(find(bad.parse, search), null)
    assert.equal(find(bad.parse, search), null)
    assert.equal(bad.parsed.length, 1)
  }
})

test('judging and merging read the same parsed quotes as placement, by format', () => {
  const byFormat = { markdown: countingParser(), html: countingParser() }
  const parse = (source) => byFormat.markdown.parse(source)
  parse.forFormat = (format) => byFormat[format].parse
  const { accept, judge } = open('Words.', { parse })
  const suggestion = { body: 'New.', replaces: '**shared**' }

  judge(suggestion)
  accept(suggestion)
  findSuggestionTarget(docOf('Words.'), parse, '**shared**')
  assert.deepEqual(byFormat.markdown.parsed, ['New.', '**shared**', 'New.'])
  assert.deepEqual(byFormat.html.parsed, [])

  judge(suggestion, 'html')
  accept(suggestion, 'html')
  assert.deepEqual(byFormat.html.parsed, ['New.', '**shared**', 'New.'])
  assert.equal(byFormat.markdown.parsed.length, 3)
})

test('merging reads its own quote in the format of the document', () => {
  for (const quote of [{ replaces: '**own target**' }, { anchor_text: '**own anchor**' }]) {
    const byFormat = { markdown: countingParser(), html: countingParser() }
    const parse = (source) => byFormat.markdown.parse(source)
    parse.forFormat = (format) => byFormat[format].parse
    const { accept } = open('Words.', { parse })
    const suggestion = { body: 'New.', ...quote }
    accept(suggestion)
    accept(suggestion, 'html')
    assert.deepEqual(byFormat.html.parsed, ['New.', ...Object.values(quote)])
  }
})

test('the last two hundred parsed quotes are kept, dropping the earliest parsed', () => {
  const doc = docOf('Words.')
  const { parsed, parse } = countingParser()
  const find = (number) => findSuggestionTarget(doc, parse, `**kept ${number}**`)
  const parsedAgain = (number) => { const before = parsed.length; find(number); return parsed.length > before }

  for (let number = 0; number < 200; number += 1) find(number)
  assert.equal(parsedAgain(0), false)
  find(200)
  assert.equal(parsedAgain(1), false)
  assert.equal(parsedAgain(0), true)
})

test('a suggestion is judged by its body first and its target second', () => {
  const { judge } = open('Say it twice and twice again.\n\n- a\n- b\n- c')
  assert.deepEqual(judge({ body: 'New.', replaces: 'Say it' }), { ok: true })
  assert.deepEqual(judge({ body: 'New.', replaces: 'b c' }), { ok: true })
  assert.deepEqual(judge({ body: 'New.', anchor_text: 'Not here' }), { ok: true })
  assert.deepEqual(judge({ body: 'New.', replaces: 'twice' }), { ok: false, reason: 'ambiguous' })
  assert.deepEqual(judge({ body: 'New.', replaces: 'Not here' }), { ok: false, reason: 'missing' })

  const empty = markdown.schema.nodes.doc.create()
  for (const unusable of [() => { throw new Error('unparseable') }, () => undefined, () => empty]) {
    const { judge } = open('Words.', { parse: unusable })
    for (const replaces of [null, 'Not here']) {
      assert.deepEqual(judge({ body: 'x', replaces }), { ok: false, reason: 'empty' })
    }
  }
})

test('list items take the items of a list body, or any other body as one item', () => {
  const lists = (body) => {
    const { view, judge, accept } = open('- a\n- b\n- c')
    assert.deepEqual(judge({ body, replaces: 'b c' }), { ok: true })
    accept({ body, replaces: 'b c' })
    view.state.doc.check()
    return view.state.doc.children.map((list) => [list.type.name, list.children.map((item) => item.textContent)])
  }
  assert.deepEqual(lists('1. x\n2. y\n3. z'), [['bullet_list', ['a', 'x', 'y', 'z']]])
  assert.deepEqual(lists('New.\n\nMore.'), [['bullet_list', ['a', 'New.More.']]])
  assert.deepEqual(lists('- x\n\nMore.'), [['bullet_list', ['a', 'xMore.']]])
})

test('a list body needs no list item type, and any other body is refused without one', () => {
  const { view, judge } = open('- a\n- b\n- c')
  view.state = { doc: view.state.doc, schema: { nodes: {} } }
  assert.deepEqual(judge({ body: '- x', replaces: 'b c' }), { ok: true })
  assert.deepEqual(judge({ body: 'New.', replaces: 'b c' }), { ok: false, reason: 'empty' })
})

test('each way of merging reports its range and leaves the cursor after it, in one change', () => {
  const merged = (source, suggestion) => {
    const { accept, sent } = open(source)
    const range = accept(suggestion)
    assert.equal(sent.length, 1)
    const [tr] = sent
    assert.equal(tr.getMeta('skip-provenance'), true)
    assert.equal(tr.scrolledIntoView, true)
    return [range.from, range.to, tr.selection.from]
  }
  const list = '- a\n- b\n- c'
  // Inline, list items, a section, blocks in place of words, after an anchor, at the end.
  assert.deepEqual(merged('Say teh word.', { body: 'the', replaces: 'teh' }), [5, 8, 8])
  assert.deepEqual(merged(list, { body: 'x', replaces: 'b c' }), [6, 11, 9])
  assert.deepEqual(merged('Old a.\n\nOld b.\n\nEnd.', { body: 'New.', replaces: 'Old a. Old b.' }), [0, 6, 7])
  assert.deepEqual(merged('Old text.\n\nEnd.', { body: '## H\n\nP.', replaces: 'Old text.' }), [0, 7, 8])
  assert.deepEqual(merged('One.\n\nTwo.', { body: 'Add.', anchor_text: 'One.' }), [6, 12, 13])
  assert.deepEqual(merged('# A\n\nb\n\nc', { body: 'Add.', anchor_text: '# A\n\nb' }), [6, 12, 13])
  assert.deepEqual(merged(`${list}\n\nEnd.`, { body: 'Add.', anchor_text: 'a b' }), [17, 23, 24])
  assert.deepEqual(merged('One.', { body: 'Add.' }), [6, 12, 11])
})

test('blocks in place of words within a paragraph keep their own kind', () => {
  assert.deepEqual(accepted('Say old word.\n\nEnd.', { body: '## H\n\nP.', replaces: 'old' }), [
    ['paragraph', 'Say '], ['heading', 'H'], ['paragraph', 'P.'], ['paragraph', ' word.'], ['paragraph', 'End.'],
  ])
})

test('a target is preferred to an anchor, and an empty target counts as none', () => {
  assert.deepEqual(accepted('One.\n\nTwo.', { body: 'New.', replaces: 'Two.', anchor_text: 'One.' }), [
    ['paragraph', 'One.'], ['paragraph', 'New.'],
  ])
  assert.deepEqual(accepted('One.\n\nTwo.', { body: 'New.', replaces: '', anchor_text: 'One.' }), [
    ['paragraph', 'One.'], ['paragraph', 'New.'], ['paragraph', 'Two.'],
  ])
})

test('nothing is merged without a body, without credit, or into a list that cannot take it', () => {
  const refused = (suggestion, { parse, stateFrom } = {}) => {
    const { view, accept, sent } = open('- a\n- b\n- c', { parse })
    if (stateFrom) view.state = stateFrom(view.state)
    assert.equal(accept(suggestion), null)
    assert.equal(sent.length, 0)
  }
  refused({ body: 'x' }, { parse: () => undefined })
  refused({ body: 'x' }, { parse: () => markdown.schema.nodes.doc.create() })
  refused({ body: 'x' }, { stateFrom: ({ doc }) => ({ doc, schema: { marks: {}, nodes: {} } }) })
  refused({ body: 'x', replaces: 'b c' }, {
    stateFrom: ({ doc, tr, schema }) => ({ doc, tr, schema: { marks: schema.marks, nodes: {} } }),
  })
})

test('merged text is marked strongly, then softly, then not at all', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const ends = []
  globalThis.document = {
    documentElement: { dataset: {} },
    createRange: () => ({
      setStart: (_node, offset) => ends.push(offset), setEnd: (_node, offset) => ends.push(offset),
    }),
  }
  t.after(() => { delete globalThis.document; CSS.highlights.clear() })
  const shown = () => [...CSS.highlights.keys()]
  const { view, editor } = open('Merged.')

  view.domAtPos = () => { throw new RangeError('no such position') }
  flashMergedRange(editor, { from: 3, to: 7 })
  assert.deepEqual(shown(), [])
  t.mock.timers.tick(260)
  assert.deepEqual(shown(), [])

  view.domAtPos = (offset) => ({ node: {}, offset })
  flashMergedRange(editor, { from: 3, to: 7 })
  assert.deepEqual(ends, [3, 7])
  assert.deepEqual(shown(), ['sug-merged'])
  const [range] = CSS.highlights.get('sug-merged').ranges
  t.mock.timers.tick(259)
  assert.deepEqual(shown(), ['sug-merged'])
  t.mock.timers.tick(1)
  assert.deepEqual(shown(), ['sug-merged-soft'])
  assert.deepEqual(CSS.highlights.get('sug-merged-soft').ranges, [range])
  t.mock.timers.tick(359)
  assert.deepEqual(shown(), ['sug-merged-soft'])
  t.mock.timers.tick(1)
  assert.deepEqual(shown(), [])
})
