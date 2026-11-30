// Which passages are offered for review, what accepting one leaves, and what
// the header says about who wrote the document.
import assert from 'node:assert/strict'
import test from 'node:test'
import { TextSelection } from '@milkdown/kit/prose/state'
import { initProseMirrorDoc, prosemirrorToYXmlFragment, ySyncPlugin } from 'y-prosemirror'
import * as Y from 'yjs'
import { buildEditor, rangeOf } from './editor_content_fixture.mjs'

const {
  aiSpanAt, applyReviewState, bindReviewTarget, collectSpans, nextProvenanceRange, nextReviewState, provenanceRanges,
  resolveReviewTarget, summarize,
} = await import('../../app/frontend/editor/provenance/index.ts')
const { parse, schema, serialize, createState } = await buildEditor()

const by = (kind, author, state, text) =>
  `<span data-provenance data-kind="${kind}" data-author="${author}" data-state="${state}">${text}</span>`
const ai = (text, state = 'pending', author = 'Bot') => by('ai', author, state, text)
const human = (text) => by('human', 'Ada', 'verbatim', text)
const added = (text) => `<ins data-suggestion-id="s1" data-author="Bo">${text}</ins>`
const removed = (text) => `<del data-suggestion-id="s2" data-author="Bo">${text}</del>`

function open(markdown, cursor) {
  const view = {
    state: createState(parse(markdown)),
    dispatched: 0,
    dispatch(tr) { view.dispatched += 1; view.state = view.state.apply(tr) },
    at: (text, end = 'to') => {
      const pos = text === null ? 1 : rangeOf(view.state.doc, text)[end]
      view.state = view.state.apply(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos)))
      return view
    },
    text: (range) => range && view.state.doc.textBetween(range.from, range.to, '|'),
    // Each passage with who wrote it and where its review stands.
    passages: () => provenanceRanges(view.state.doc).map((range) => {
      const { kind, author, state } = range.attrs
      return [view.text(range), kind, author, state].join(' / ')
    }),
    passage: (text) => provenanceRanges(view.state.doc).find((range) => view.text(range) === text),
  }
  return cursor === undefined ? view : view.at(cursor)
}

// --- Passages ---

test('a passage is all the touching text one writer left in one state, across formatting', () => {
  const { passages } = open(`Mine ${ai('one **two** three')}${ai(' four', 'reviewed')}${ai(' five', 'reviewed', 'Other')} end`)
  assert.deepEqual(passages(), [
    'Mine  / human /  / verbatim', 'one two three / ai / Bot / pending', ' four / ai / Bot / reviewed',
    ' five / ai / Other / reviewed', ' end / human /  / verbatim',
  ])
})

test('what a person wrote and what was generated under the same name are kept apart', () => {
  const { passages, state } = open(`${human('mine')}${ai(' generated', 'verbatim', 'Ada')}`)
  assert.deepEqual(passages(), ['mine / human / Ada / verbatim', ' generated / ai / Ada / verbatim'])
  assert.deepEqual(collectSpans(state.doc).map(({ kind, text }) => [kind, text]), [['human', 'mine'], ['ai', ' generated']])
})

test('a passage stops at the end of its block', () => {
  assert.deepEqual(open(`${ai('One')}\n\n${ai('Two')}`).passages(), ['One / ai / Bot / pending', 'Two / ai / Bot / pending'])
})

test('text that is only suggested is no passage, and splits the one around it', () => {
  const { passages } = open(`${ai(`one ${added('new')} two ${removed('old')}`)}`)
  assert.deepEqual(passages(), ['one  / ai / Bot / pending', ' two old / ai / Bot / pending'])
})

// --- Stepping through passages ---

const THREE = `${ai('First', 'reviewed')} mine ${ai('second')} then ${ai('third')} end`

test('stepping goes to the next passage of its kind after the cursor', () => {
  const next = (cursor, filter) => { const page = open(THREE, cursor); return page.text(nextProvenanceRange(page.state, filter)) }
  assert.deepEqual([next('mine', 'ai'), next('mine', 'human'), next('mine', 'unreviewed')], ['second', ' then ', 'second'])
  assert.equal(next('second', 'ai'), 'third')
})

test('stepping past the last passage starts over', () => {
  const page = open(THREE, 'end')
  assert.deepEqual(
    ['ai', 'unreviewed', 'human'].map((filter) => page.text(nextProvenanceRange(page.state, filter))),
    ['First', 'second', ' mine '],
  )
})

test('stepping moves on from a selected passage, and stands still when it is the only one', () => {
  const page = open(THREE)
  const select = ({ from, to }) => {
    page.state = page.state.apply(page.state.tr.setSelection(TextSelection.create(page.state.doc, from, to)))
  }
  select(page.passage('second'))
  assert.equal(page.text(nextProvenanceRange(page.state, 'unreviewed')), 'third')
  const only = open(`Mine ${ai('one')} end`, 'one')
  assert.equal(only.text(nextProvenanceRange(only.state, 'ai')), 'one')
})

test('there is nothing to step to once every passage is reviewed, or none is generated', () => {
  const reviewed = open(`Mine ${ai('one', 'reviewed')} ${ai('two', 'endorsed')}`)
  assert.equal(nextProvenanceRange(reviewed.state, 'unreviewed'), null)
  assert.ok(nextProvenanceRange(reviewed.state, 'ai'))
  assert.equal(nextProvenanceRange(open(human('Mine')).state, 'ai'), null)
})

test('the human filter takes in signed and unsigned writing, and no generated text', () => {
  const page = open(`${ai('one')}${human(' Ada')} unsigned`, null)
  const first = nextProvenanceRange(page.state, 'human')
  assert.equal(page.text(first), ' Ada')
  page.at(' Ada')
  assert.equal(page.text(nextProvenanceRange(page.state, 'human')), ' unsigned')
})

test('what is suggested is not stepped to', () => {
  const page = open(`Mine ${ai(added('new'))} end`, null)
  assert.equal(nextProvenanceRange(page.state, 'unreviewed'), null)
})

// --- The passage at the cursor ---

test('the cursor anywhere in a generated passage offers all of it', () => {
  const markdown = `Mine ${ai('one **two** three')} end`
  for (const word of ['one', 'two', 'thre', 'three']) {
    const page = open(markdown, word)
    assert.equal(page.text(aiSpanAt(page.state)), 'one two three', word)
  }
})

test('the cursor in one of several passages like it offers that one', () => {
  for (const word of ['one', 'two', 'three']) {
    const page = open(`${ai('one')} and ${ai('two')} and ${ai('three')} end`, word)
    assert.equal(page.text(aiSpanAt(page.state)), word)
  }
})

test('the cursor in the writer\'s own text, or in text only suggested, offers nothing', () => {
  for (const [markdown, word] of [
    [`Mine ${ai('one')} end`, 'Mine'], [`${human('Signed')} ${ai('one')}`, 'Sign'], [`Mine ${ai(added('new'))} end`, 'ne'],
  ]) assert.equal(aiSpanAt(open(markdown, word).state), null, word)
})

test('between two generated passages the cursor offers the one it would type into', () => {
  const page = open(`${ai('one')}${ai(' two', 'reviewed')}`, 'one')
  const span = aiSpanAt(page.state)
  assert.deepEqual([page.text(span), { ...span.attrs }], ['one', { kind: 'ai', author: 'Bot', state: 'pending' }])
})

// --- Accepting ---

test('a passage is reviewed, then endorsed, then done; the writer\'s own text has no review', () => {
  assert.deepEqual(
    ['pending', 'reviewed', 'endorsed', 'verbatim'].map(nextReviewState), ['reviewed', 'endorsed', null, null],
  )
})

test('accepting a passage moves that passage alone one step, keeping its words, author and formatting', () => {
  const markdown = (state) => parse(`Mine ${ai('one **two** three', state)} and ${ai('other')} end`)
  const page = open(`Mine ${ai('one **two** three')} and ${ai('other')} end`)
  assert.equal(applyReviewState(page, page.passage('one two three'), 'reviewed'), true)
  assert.equal(serialize(page.state.doc), serialize(markdown('reviewed')))
  assert.ok(serialize(page.state.doc).includes('**two**'))
  assert.equal(applyReviewState(page, page.passage('one two three'), 'endorsed'), true)
  assert.equal(serialize(page.state.doc), serialize(markdown('endorsed')))
})

test('accepting part of a passage leaves the rest of it waiting', () => {
  const page = open(ai('one two three'))
  const { attrs } = page.passage('one two three')
  assert.equal(applyReviewState(page, { ...rangeOf(page.state.doc, 'two'), attrs }, 'reviewed'), true)
  assert.deepEqual(page.passages(), [
    'one  / ai / Bot / pending', 'two / ai / Bot / reviewed', ' three / ai / Bot / pending',
  ])
})

test('what accepting leaves is out of the unreviewed passages and still generated', () => {
  const page = open(`${ai('one')} and ${ai('two')}`, null)
  applyReviewState(page, page.passage('one'), 'reviewed')
  assert.equal(page.text(nextProvenanceRange(page.state, 'unreviewed')), 'two')
  assert.deepEqual(summarize(collectSpans(page.state.doc)), { total: 11, humanPct: 45, aiPct: 55, unreviewedPct: 27 })
})

const REFUSED = {
  'was accepted meanwhile': (page, span) => {
    applyReviewState(page, span, 'reviewed')
    return [span, 'reviewed']
  },
  'skips a step': (page, span) => [span, 'endorsed'],
  'goes backward': (page, span) => [span, 'pending'],
  'names another author': (page, span) => [{ ...span, attrs: { ...span.attrs, author: 'Other' } }, 'reviewed'],
  'is the writer\'s own text': (page) => [page.passage('Mine '), 'reviewed'],
  'runs into other text': (page, span) => [{ ...span, to: span.to + 2 }, 'reviewed'],
}
for (const [name, ask] of Object.entries(REFUSED)) test(`accepting a passage that ${name} changes nothing`, () => {
  const page = open(`Mine ${ai('one')} end`)
  const [span, state] = ask(page, page.passage('one'))
  const before = { doc: page.state.doc, dispatched: page.dispatched }
  assert.equal(applyReviewState(page, span, state), false)
  assert.deepEqual({ doc: page.state.doc, dispatched: page.dispatched }, before)
})

// --- A passage held open while others write ---

function shared(markdown) {
  const ydoc = new Y.Doc()
  const fragment = ydoc.getXmlFragment('prosemirror')
  prosemirrorToYXmlFragment(parse(markdown), fragment)
  return {
    ydoc,
    text: (index = 0) => fragment.get(index).get(0),
    get state() {
      const { doc, mapping } = initProseMirrorDoc(fragment, schema)
      return createState(doc, [ySyncPlugin(fragment, { mapping })])
    },
    bind(text) {
      const { state } = this
      const span = provenanceRanges(state.doc).find(({ from, to }) => state.doc.textBetween(from, to) === text)
      return bindReviewTarget(state, span)
    },
    found(target) {
      const { state } = this
      const span = resolveReviewTarget(state, target)
      return span && [state.doc.textBetween(span.from, span.to), { ...span.attrs }]
    },
    mark(text, attrs) {
      const at = this.text().toDelta().reduce((found, { insert }) => found + insert, '').indexOf(text)
      this.text().format(at, text.length, { provenance: attrs })
    },
  }
}
const PENDING = { kind: 'ai', author: 'Bot', state: 'pending' }
const SHARED = `Mine ${ai('one two')} end`

test('an open passage follows its text through edits around it', () => {
  const document = shared(`Before\n\n${SHARED}`)
  const target = document.bind('one two')
  document.text(0).insert(0, 'Long ')
  document.text(1).insert(0, 'All ')
  document.text(1).insert(document.text(1).length, '!')
  assert.deepEqual(document.found(target), ['one two', PENDING])
})

test('an open passage whose words change is dropped, and stays dropped when they come back', () => {
  for (const change of ['insert', 'delete']) {
    const document = shared(SHARED)
    const target = document.bind('one two')
    if (change === 'insert') document.text().insert(8, 'x')
    else document.text().delete(6, 1)
    assert.equal(document.found(target), null, change)
    if (change === 'insert') document.text().delete(8, 1)
    else document.text().insert(6, 'n', { provenance: PENDING })
    assert.equal(document.state.doc.textContent, 'Mine one two end', change)
    assert.equal(document.found(target), null, change)
  }
})

test('a deleted passage is not taken over by the same words beside it', () => {
  const document = shared(`${ai('one two')} and ${ai('one two')} end`)
  const target = document.bind('one two')
  document.text().delete(0, 'one two'.length)
  assert.ok(document.bind('one two'))
  assert.equal(document.found(target), null)
})

test('an open passage someone else reviewed is found as it now stands', () => {
  const document = shared(SHARED)
  const target = document.bind('one two')
  document.mark('one two', { ...PENDING, state: 'reviewed' })
  assert.deepEqual(document.found(target), ['one two', { ...PENDING, state: 'reviewed' }])
})

test('an open passage is dropped when another writer, or a person, takes it or part of it', () => {
  for (const [text, attrs] of [
    ['one two', { ...PENDING, author: 'Other' }],
    ['one two', { kind: 'human', author: 'Bot', state: 'verbatim' }],
    ['two', { ...PENDING, state: 'reviewed' }],
  ]) {
    const document = shared(SHARED)
    const target = document.bind('one two')
    document.mark(text, attrs)
    assert.equal(document.found(target), null, JSON.stringify([text, attrs]))
  }
})

test('an open passage stays its own words when text like it lands beside it', () => {
  const document = shared(SHARED)
  const target = document.bind('one two')
  document.text().insert('Mine one two'.length, ' three', { provenance: PENDING })
  assert.deepEqual(document.found(target), ['one two', PENDING])
})

test('an open passage means nothing in another copy of the document', () => {
  const document = shared(SHARED)
  const target = document.bind('one two')
  const other = new Y.Doc()
  Y.applyUpdate(other, Y.encodeStateAsUpdate(document.ydoc))
  const fragment = other.getXmlFragment('prosemirror')
  const { doc, mapping } = initProseMirrorDoc(fragment, schema)
  const state = createState(doc, [ySyncPlugin(fragment, { mapping })])
  assert.equal(state.doc.textContent, 'Mine one two end')
  assert.equal(resolveReviewTarget(state, target), null)
})

test('a passage cannot be held open before the document is shared', () => {
  const page = open(SHARED)
  assert.equal(bindReviewTarget(page.state, page.passage('one two')), null)
})

// --- Who wrote what ---

test('the record lists runs of text by writer and state, in order, joined across blocks and formatting', () => {
  const { doc } = open(`Mine ${ai('one **two**')}\n\n${ai('three')}${ai(' four', 'endorsed')}${ai(' five', 'endorsed', 'Other')}${human(' six')}`).state
  assert.deepEqual(
    collectSpans(doc).map(({ kind, author, state, chars, text }) => [kind, author, state, chars, text]),
    [
      ['human', '', 'verbatim', 5, 'Mine '], ['ai', 'Bot', 'pending', 12, 'one twothree'], ['ai', 'Bot', 'endorsed', 5, ' four'],
      ['ai', 'Other', 'endorsed', 5, ' five'], ['human', 'Ada', 'verbatim', 4, ' six'],
    ],
  )
})

test('a long run is counted in full and quoted up to 280 characters, however it is split', () => {
  const quoted = (markdown) => collectSpans(parse(markdown)).map(({ chars, text }) => [chars, text])
  const a = 'a'.repeat(300)
  assert.deepEqual(quoted(a), [[300, 'a'.repeat(280)]])
  assert.deepEqual(quoted(`${'a'.repeat(200)}**${'b'.repeat(100)}**`), [[300, 'a'.repeat(200) + 'b'.repeat(80)]])
  assert.deepEqual(quoted(`${a}**b**`), [[301, 'a'.repeat(280)]])
})

test('the record counts suggested text; the header leaves additions out and keeps what is marked for removal', () => {
  const { doc } = open(`one ${added('brand new')} ${removed('old')}`).state
  const chars = (options) => collectSpans(doc, options).reduce((sum, span) => sum + span.chars, 0)
  assert.equal(chars(), 'one brand new old'.length)
  assert.equal(chars({ excludePendingInsertions: true }), 'one  old'.length)
})

test('shares are whole percentages of the text, and unreviewed counts only generated text that waits', () => {
  const span = (kind, state, chars) => ({ kind, author: '', state, chars, text: '' })
  assert.deepEqual(
    summarize([
      span('human', 'verbatim', 40), span('human', 'pending', 10), span('ai', 'pending', 20), span('ai', 'reviewed', 15),
      span('ai', 'endorsed', 15),
    ]),
    { total: 100, humanPct: 50, aiPct: 50, unreviewedPct: 20 },
  )
  assert.deepEqual(
    summarize([span('human', 'verbatim', 1), span('ai', 'pending', 2)]), { total: 3, humanPct: 33, aiPct: 67, unreviewedPct: 67 },
  )
})

test('an empty document has no shares', () => {
  assert.deepEqual(summarize(collectSpans(parse(''))), { total: 0, humanPct: 0, aiPct: 0, unreviewedPct: 0 })
})
