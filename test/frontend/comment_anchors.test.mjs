import assert from 'node:assert/strict'
import test from 'node:test'
import { Schema } from '@milkdown/kit/prose/model'
import { EditorState } from '@milkdown/kit/prose/state'

const { findCommentAnchorRange } = await import('../../app/frontend/editor/comment_anchors.ts')

const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { group: 'block', content: 'inline*' },
    quote: { group: 'block', content: 'block+' },
    figure: { group: 'block', atom: true },
    labelled: { group: 'block', atom: true, leafText: () => 'Diagram' },
    text: { group: 'inline' },
    image: { group: 'inline', inline: true },
    break: { group: 'inline', inline: true, leafText: () => '\n' },
  },
  marks: { strong: {} },
})
const p = (...content) => schema.node('paragraph', null, content.map((part) => typeof part === 'string' ? schema.text(part) : part))
const bold = (text) => schema.text(text, [schema.mark('strong')])
const [image, br, figure, labelled] = ['image', 'break', 'figure', 'labelled'].map((name) => () => schema.node(name))
const quote = (...blocks) => schema.node('quote', null, blocks)
const doc = (...blocks) => schema.node('doc', null, blocks)
const range = (blocks, anchor) => {
  const found = findCommentAnchorRange(doc(...blocks), anchor)
  return found && [found.from, found.to]
}

test('a comment lands on the words it quotes, and only those', () => {
  assert.deepEqual(range([p('The quick fox')], 'quick'), [5, 10])
  assert.deepEqual(range([p('Before'), p('The quick fox')], 'The'), [9, 12])
  assert.deepEqual(range([p('The quick fox')], 'The quick fox'), [1, 14])
})

test('a quote is found across formatting, from inside one run to inside another', () => {
  assert.deepEqual(range([p('a qu', bold('ick'), ' fox')], 'quick f'), [3, 10])
  assert.deepEqual(range([p('a ', bold('quick'), ' fox')], 'quick'), [3, 8])
})

test('a quote is found across paragraphs, empty ones and nested ones', () => {
  assert.deepEqual(range([p('one two'), p('three four')], 'two\nthree'), [5, 15])
  assert.deepEqual(range([p('one'), p(), p('two')], 'one\n\ntwo'), [1, 11])
  assert.deepEqual(range([quote(p('one'), p('two')), p('three')], 'two\nthree'), [7, 18])
})

test('a quote is found across what stands between its words', () => {
  assert.deepEqual(range([p('one', br(), 'two')], 'one\ntwo'), [1, 8])
  assert.deepEqual(range([p('one', image(), 'two')], 'onetwo'), [1, 8])
  assert.deepEqual(range([p('one'), figure(), p('two')], 'one\ntwo'), [1, 10])
  assert.deepEqual(range([p('one'), labelled(), p('two')], 'one\nDiagram\ntwo'), [1, 10])
})

test('a comment without a quote, or whose words are gone, lands nowhere', () => {
  for (const anchor of ['', 'slow', 'fox\nThe']) assert.equal(range([p('The quick fox')], anchor), null)
  assert.equal(range([p('a null value')], null), null)
})

test('a comment whose words stand in more than one place lands nowhere', () => {
  assert.equal(range([p('same words'), p('same words')], 'same'), null)
  assert.equal(range([p('again and again')], 'again'), null)
  assert.equal(range([p('aaa')], 'aa'), null)
  assert.equal(range([p('one'), p('two'), p('one'), p('two')], 'one\ntwo'), null)
})

test('a comment lands nowhere when its quote starts or ends outside the text', () => {
  for (const anchor of ['one\n', '\ntwo']) assert.equal(range([p('one'), p('two')], anchor), null, JSON.stringify(anchor))
  const blocks = [p('one'), labelled(), p('two', br())]
  for (const anchor of ['\nDiagram', 'Diagram\ntwo', 'one\n', 'one\nDiagram', 'two\n']) {
    assert.equal(range(blocks, anchor), null, JSON.stringify(anchor))
  }
})

test('an edited document is searched as it now reads', () => {
  const state = EditorState.create({ doc: doc(p('The quick fox')) })
  assert.deepEqual(findCommentAnchorRange(state.doc, 'fox'), { from: 11, to: 14 })
  const moved = state.apply(state.tr.insertText('very ', 5))
  assert.deepEqual(findCommentAnchorRange(moved.doc, 'fox'), { from: 16, to: 19 })
  const repeated = state.apply(state.tr.insertText('fox ', 1))
  assert.equal(findCommentAnchorRange(repeated.doc, 'fox'), null)
})
