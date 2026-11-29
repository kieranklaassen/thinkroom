import assert from 'node:assert/strict'
import test from 'node:test'
import { Schema } from '@milkdown/kit/prose/model'
import { EditorState } from '@milkdown/kit/prose/state'
import { initProseMirrorDoc, ySyncPlugin } from 'y-prosemirror'
import * as Y from 'yjs'

const { collabSyncState, fromRelativePosition, toRelativePosition } = await import(
  '../../app/frontend/editor/collab_positions.ts'
)

const schema = new Schema({
  nodes: { doc: { content: 'paragraph*' }, paragraph: { content: 'text*' }, text: {} },
})

// A document as one writer has it open; `state` is what the editor shows now.
function open(...paragraphs) {
  const ydoc = new Y.Doc()
  const fragment = ydoc.getXmlFragment('prosemirror')
  paragraphs.forEach((text, index) => addParagraph(fragment, index, text))
  return writer(ydoc)
}
function addParagraph(fragment, index, text) {
  const element = new Y.XmlElement('paragraph')
  fragment.insert(index, [element])
  element.insert(0, [new Y.XmlText(text)])
}
function writer(ydoc) {
  const fragment = ydoc.getXmlFragment('prosemirror')
  return {
    ydoc,
    fragment,
    text: (index) => fragment.get(index).get(0),
    get state() {
      const { doc, mapping } = initProseMirrorDoc(fragment, schema)
      return EditorState.create({ doc, plugins: [ySyncPlugin(fragment, { mapping })] })
    },
  }
}
// Stored and sent as JSON, like a comment's or a collaborator's position.
const stored = (position) => JSON.parse(JSON.stringify(position))
const positionOf = ({ state }, text) => {
  let found
  state.doc.descendants((node, pos) => {
    if (node.isText && node.text.includes(text)) found = pos + node.text.indexOf(text)
  })
  return found
}

test('a position follows its text through edits before it', () => {
  const document = open('First', 'The quick fox')
  const at = stored(toRelativePosition(document.state, positionOf(document, 'fox')))
  document.text(1).insert(4, 'very ')
  document.text(0).delete(0, 3)
  assert.equal(fromRelativePosition(document.state, at), positionOf(document, 'fox'))
  addParagraph(document.fragment, 0, 'New')
  assert.equal(fromRelativePosition(document.state, at), positionOf(document, 'fox'))
})

test('a position means the same place to another writer', () => {
  const mine = open('First', 'The quick fox')
  const theirs = writer(new Y.Doc())
  Y.applyUpdate(theirs.ydoc, Y.encodeStateAsUpdate(mine.ydoc))
  theirs.text(0).insert(0, 'The very ')
  const at = stored(toRelativePosition(theirs.state, positionOf(theirs, 'fox')))
  assert.equal(fromRelativePosition(mine.state, at), positionOf(mine, 'fox'))
})

test('a range does not take in what is typed right before or after it', () => {
  const document = open('The quick fox')
  const from = positionOf(document, 'quick')
  const start = stored(toRelativePosition(document.state, from))
  const end = stored(toRelativePosition(document.state, from + 'quick'.length, -1))
  document.text(0).insert(9, 'est')
  document.text(0).insert(4, 'very ')
  const { state } = document
  assert.equal(
    state.doc.textBetween(fromRelativePosition(state, start), fromRelativePosition(state, end)),
    'quick',
  )
})

test('a range whose words are deleted is left empty', () => {
  const document = open('The quick fox')
  const from = positionOf(document, 'quick')
  const start = stored(toRelativePosition(document.state, from))
  const end = stored(toRelativePosition(document.state, from + 'quick'.length, -1))
  document.text(0).delete(4, 5)
  const { state } = document
  assert.deepEqual([fromRelativePosition(state, start), fromRelativePosition(state, end)], [from, from])
})

test('there is no position before the document is shared or drawn', () => {
  const document = open('The quick fox')
  const at = stored(toRelativePosition(document.state, 5))
  const alone = EditorState.create({ doc: document.state.doc })
  const undrawn = EditorState.create({ doc: document.state.doc, plugins: [ySyncPlugin(document.fragment)] })
  for (const state of [alone, undrawn]) {
    assert.equal(toRelativePosition(state, 5), null)
    assert.equal(toRelativePosition(state, 5, -1), null)
    assert.equal(fromRelativePosition(state, at), null)
  }
})

test('a stored position that cannot be read is no position', () => {
  const { state } = open('The quick fox')
  for (const broken of [null, undefined, { type: 'nowhere' }]) {
    assert.equal(fromRelativePosition(state, broken), null)
  }
})

test('a position can be read against the document it was taken in', () => {
  const document = open('The quick fox')
  const { state } = document
  const at = stored(toRelativePosition(state, 5))
  const alone = EditorState.create({ doc: state.doc })
  assert.equal(fromRelativePosition(alone, at, collabSyncState(state)), 5)
})
