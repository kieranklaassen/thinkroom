import assert from 'node:assert/strict'
import test from 'node:test'
import { DOMParser, DOMSerializer } from '@milkdown/kit/prose/model'
import { ySyncPluginKey } from 'y-prosemirror'
import { buildEditor, installDom } from './editor_content_fixture.mjs'

const { schema, parse, serialize, roundTrip, createState } = await buildEditor()
installDom()

const FRONTMATTER = '---\ntitle: "Trip: plan"\ntags: [a, b]\n# a comment\nnested:\n  deep: 1\n---\n'
const blocks = (doc) => doc.content.content.map((node) => node.type.name)
const rendered = (markdown) => DOMSerializer.fromSchema(schema).serializeFragment(parse(markdown).content)

test('frontmatter survives the Markdown round trip word for word', () => {
  for (const source of [
    `${FRONTMATTER}\n# Heading\n\nBody.\n`,
    '---\nkey: [unclosed\n---\n\nBody.\n',
    '---\n---\n\nBody.\n',
    '---\ntitle: Alone\n---\n',
  ]) {
    assert.equal(roundTrip(source), source)
    assert.equal(blocks(parse(source))[0], 'frontmatter')
  }
})

test('a rule further down a document is not frontmatter', () => {
  assert.deepEqual(blocks(parse('Intro.\n\n---\n\nkey: value\n\n---\n')), ['paragraph', 'hr', 'paragraph', 'hr'])
})

test('a map shows as a table of its keys and values', () => {
  const dom = rendered('---\ntitle: Plan\ntags: [a, 2]\nempty:\nblank: ""\ndone: false\nnested:\n  deep: 1\n---\n')
  const [block] = dom.childNodes
  const rows = block.querySelectorAll('tr').map((row) => row.childNodes.map((cell) => cell.textContent))
  assert.deepEqual(rows, [
    ['title', 'Plan'], ['tags', 'a2'], ['empty', '—'], ['blank', '—'], ['done', 'false'],
    ['nested', '{\n  "deep": 1\n}'],
  ])
  assert.deepEqual(block.querySelectorAll('.frontmatter-chip').map((chip) => chip.textContent), ['a', '2'])
  assert.equal(block.contentEditable, 'false')
})

test('frontmatter that is not a map shows as it was written', () => {
  for (const value of ['key: [unclosed', '- a\n- b', 'just text']) {
    const [block] = rendered(`---\n${value}\n---\n`).childNodes
    assert.deepEqual(block.querySelectorAll('pre').map((pre) => pre.textContent), [value])
    assert.equal(block.querySelector('table'), null)
  }
})

test('rendered frontmatter parses back to the same source', () => {
  const source = `${FRONTMATTER}\nBody.\n`
  assert.equal(serialize(DOMParser.fromSchema(schema).parse(rendered(source))), source)
})

test('text added above frontmatter ends up below it', () => {
  const source = `${FRONTMATTER}\nBody.\n`
  const state = createState(parse(source))
  const above = schema.node('paragraph', null, [schema.text('Above.')])
  const { doc } = state.apply(state.tr.insert(0, [above, above]))
  assert.deepEqual(blocks(doc), ['frontmatter', 'paragraph', 'paragraph', 'paragraph'])
  assert.equal(doc.textContent, 'Above.Above.Body.')
  assert.ok(serialize(doc).startsWith(FRONTMATTER))
})

test('a collaborator\'s edit above frontmatter is left for their editor to put right', () => {
  const state = createState(parse(`${FRONTMATTER}\nBody.\n`))
  const tr = state.tr.insert(0, schema.node('paragraph', null, [schema.text('Theirs.')]))
  const { doc } = state.apply(tr.setMeta(ySyncPluginKey, { isChangeOrigin: true }))
  assert.deepEqual(blocks(doc), ['paragraph', 'frontmatter', 'paragraph'])
})

test('deleting frontmatter does not bring it back', () => {
  const state = createState(parse(`${FRONTMATTER}\nBody.\n`))
  const { doc } = state.apply(state.tr.delete(0, state.doc.firstChild.nodeSize))
  assert.equal(serialize(doc), 'Body.\n')
})
