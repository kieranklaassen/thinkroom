import assert from 'node:assert/strict'
import test from 'node:test'
import { editorViewCtx, editorViewOptionsCtx } from '@milkdown/kit/core'
import { DOMParser, Slice } from '@milkdown/kit/prose/model'
import { buildEditor, installDom, rangeOf, textRuns } from './editor_content_fixture.mjs'

const { bindReadModeCopy, configureCleanClipboard } = await import('../../app/frontend/editor/clipboard.ts')
const { ctx, editor, schema, parse, serialize } = await buildEditor()
const document = installDom()

const ACTIVITY = {
  provenance: '<span data-provenance data-kind="ai" data-author="Ada" data-state="pending">',
  highlighter: '<span data-highlighter data-color="blue">',
}
const MARKED = [
  `# A ${ACTIVITY.provenance}heading</span>`,
  '',
  `One ${ACTIVITY.highlighter}**bold**</span> ${ACTIVITY.provenance}[link](/there) *em* \`code\` ~~gone~~</span> end.`,
  '',
  'An <ins data-suggestion-id="s1" data-author="Ada">added</ins> and <del data-suggestion-id="s2" data-author="Ada">removed</del> word.',
  '',
  `> * [x] ${ACTIVITY.provenance}quoted ${ACTIVITY.highlighter}task</span></span>`,
  '',
  '| a |',
  '| - |',
  `| ${ACTIVITY.highlighter}cell</span> |`,
].join('\n')
const CLEAN = [
  '# A heading', '', 'One **bold** [link](/there) *em* `code` ~~gone~~ end.', '', 'An added and removed word.', '',
  '> * [x] quoted task', '', '| a    |', '| ---- |', '| cell |', '',
].join('\n')
const SKETCH = {
  id: 'flow', formatVersion: 1, description: 'A flow', height: 260,
  scene: {
    type: 'excalidraw', version: 2, appState: { viewBackgroundColor: '#fffef9' }, files: {},
    elements: [{ id: 'private-id', type: 'rectangle', x: 0, y: 0, width: 100, height: 40 }],
  },
}
const WITH_SKETCH = `Before.\n\n\`\`\`excalidraw\n${JSON.stringify(SKETCH)}\n\`\`\`\n\nAfter **it**.\n`

function clipboardProps(defaults = {}) {
  ctx.set(editorViewOptionsCtx, defaults)
  configureCleanClipboard(ctx)
  return ctx.get(editorViewOptionsCtx)
}

/** Both flavors ProseMirror puts on the clipboard for a selection; everything when none is given. */
function copy(doc, { from, to } = { from: 0, to: doc.content.size }, props = clipboardProps()) {
  const slice = props.transformCopied(doc.slice(from, to, true))
  const container = document.createElement('div')
  props.clipboardSerializer.serializeFragment(slice.content, { document }, container)
  return { slice, container, html: container.innerHTML, text: props.clipboardTextSerializer(slice) }
}

test('a copy drops who wrote what, highlights and suggestions, and keeps the formatting', () => {
  const doc = parse(MARKED)
  const before = textRuns(doc)
  assert.deepEqual(
    [...new Set(before.flatMap(([, ...marks]) => marks))].sort(),
    ['deletion', 'emphasis', 'highlighter', 'inlineCode', 'insertion', 'link', 'provenance', 'strike_through', 'strong'],
  )
  const { slice, html, text } = copy(doc)
  assert.equal(text, CLEAN)
  assert.ok(slice.content.eq(parse(CLEAN).content))
  assert.doesNotMatch(html, /data-provenance|data-highlighter|data-suggestion-id|data-author|<ins|<del data-/)
  assert.match(html, /<strong>bold<\/strong>/)
  assert.deepEqual(textRuns(doc), before)
})

test('a formatting suggestion is not copied either', () => {
  const doc = schema.node('doc', null, [schema.node('paragraph', null, [
    schema.text('styled', [schema.marks.modification.create({ id: 's1', type: 'mark', previousValue: null, newValue: null })]),
  ])])
  assert.deepEqual(textRuns(copy(doc).slice.content.firstChild), [['styled']])
})

test('what is copied pastes back as the same document, from either flavor', () => {
  // A table is left out: in HTML a cell always names its alignment, in Markdown it need not.
  const [content] = MARKED.split('\n\n| a |')
  const doc = parse(`---\ntitle: Plan\n---\n\n${content}\n\n1. first\n2. second\n\n\`\`\`ruby\nputs "**not bold**"\n\`\`\`\n`)
  const { container, text } = copy(doc)
  const pasted = DOMParser.fromSchema(schema).parse(container)
  assert.equal(serialize(pasted), text)
  assert.equal(serialize(parse(text)), text)
  assert.match(text, /^---\ntitle: Plan\n---\n\n# A heading/)
  assert.match(text, /\* \[x\] quoted task/)
})

test('words copied from within a paragraph stay as they read, with nothing escaped', () => {
  const doc = parse('Use 2 \\* 3 and snake\\_case here, *or* not.')
  assert.equal(copy(doc, rangeOf(doc, '2 *', 'snake_case')).text, '2 * 3 and snake_case')
})

test('a selection with formatting is copied as Markdown', () => {
  const doc = parse('Some **bold** words.\n\nMore.')
  assert.equal(copy(doc, rangeOf(doc, 'me', 'words')).text, 'me **bold** words\n')
  assert.equal(copy(doc, rangeOf(doc, 'words', 'More')).text, 'words.\n\nMore\n')
  assert.equal(copy(parse('![Alt](/image.png)')).text, '![Alt](/image.png)\n')
})

test('a copied part of a paragraph joins the text it is pasted into', () => {
  const doc = parse('First line.\n\nSecond line.')
  const { slice } = copy(doc, rangeOf(doc, 'line.', 'Second'))
  const target = parse('AB')
  assert.equal(serialize(target.replace(2, 2, slice)), 'Aline.\n\nSecondB\n')
})

test('a copied sketch is a drawing with its description, never its source', () => {
  for (const source of [WITH_SKETCH, `> Quoted.\n>\n${WITH_SKETCH.replace(/^(?=.)/gm, '> ')}`]) {
    const { html, text } = copy(parse(source))
    for (const flavor of [html, text]) {
      assert.match(flavor, /<figure><svg[^>]* aria-label="A flow">.*<rect .*<\/svg><figcaption>A flow<\/figcaption><\/figure>/)
      assert.doesNotMatch(flavor, /private-id|data-scene|excalidraw|THINKROOM-SKETCH/)
    }
    assert.match(text, /Before\.[^]*After \*\*it\*\*\./)
    assert.equal(text.trim().split('\n').filter((line) => line.includes('<figure>')).length, 1)
  }
})

test('handlers and options configured before still apply', () => {
  const doc = parse('One **two** three.')
  const attributes = { class: 'editor' }
  const props = clipboardProps({
    attributes,
    transformCopied: (slice) => new Slice(slice.content.cut(0, 5), slice.openStart, slice.openEnd),
    clipboardTextSerializer: (slice) => `earlier: ${slice.content.textBetween(0, slice.content.size)}`,
  })
  assert.equal(copy(doc, undefined, props).text, 'earlier: One ')
  assert.equal(props.attributes, attributes)
  // Sketches come first: an earlier handler would copy their source.
  assert.match(copy(parse(WITH_SKETCH), undefined, clipboardProps({ clipboardTextSerializer: () => 'source' })).text, /<svg/)
})

// Reading: the browser owns the selection, so a copy starts from it.
function reading(markdown, { editable = false } = {}) {
  const doc = parse(markdown)
  const props = clipboardProps()
  const dom = document.createElement('div')
  const outside = document.createElement('aside')
  const view = {
    dom, editable, state: { doc, schema },
    posAtDOM(container, offset) {
      if (container !== dom) throw new RangeError('no position')
      return offset
    },
    someProp: (name, run) => (run ? run(props[name]) : props[name]),
  }
  ctx.set(editorViewCtx, view)
  const unbind = bindReadModeCopy(editor)
  const copyFrom = (start, end, { intersects = true, collapsed = false, clipboard = true } = {}) => {
    const range = {
      startContainer: start?.[0], startOffset: start?.[1], endContainer: end?.[0], endOffset: end?.[1],
      intersectsNode: (node) => node === dom && intersects,
    }
    window.getSelection = () => ({ rangeCount: start ? 1 : 0, isCollapsed: collapsed, getRangeAt: () => range })
    const event = new Event('copy', { cancelable: true })
    const copied = {}
    event.clipboardData = clipboard ? { setData: (type, text) => { copied[type] = text } } : null
    document.dispatchEvent(event)
    return { copied, native: !event.defaultPrevented }
  }
  return { doc, dom, outside, unbind, copyFrom }
}

test('copying while reading gives the same clean flavors as while editing', () => {
  const page = reading(`${MARKED}\n\n${WITH_SKETCH}`)
  const { from, to } = rangeOf(page.doc, 'bold', 'it')
  const { html, text } = copy(page.doc, { from, to })
  for (const ends of [[from, to], [to, from]]) {
    const { copied, native } = page.copyFrom([page.dom, ends[0]], [page.dom, ends[1]])
    assert.deepEqual(copied, { 'text/html': html, 'text/plain': text })
    assert.equal(native, false)
  }
  page.unbind()
})

test('words copied from one paragraph while reading keep their formatting in the rich flavor', () => {
  const page = reading(`Some ${ACTIVITY.provenance}words **in bold**</span> here.`)
  const { from, to } = rangeOf(page.doc, 'words', 'in')
  assert.equal(page.copyFrom([page.dom, from], [page.dom, to]).copied['text/html'], 'words <strong>in</strong>')
  page.unbind()
})

test('a selection that reaches past the document while reading copies only up to its edge', () => {
  const page = reading('First.\n\nMiddle **one**.\n\nLast.')
  const { from, to } = rangeOf(page.doc, 'Middle')
  assert.equal(page.copyFrom([page.outside, 0], [page.dom, to]).copied['text/plain'], 'First.\n\nMiddle\n')
  assert.equal(page.copyFrom([page.dom, from], [page.outside, 9]).copied['text/plain'], 'Middle **one**.\n\nLast.\n')
  // A place inside the document that stands for no position counts as its edge too.
  const unmapped = document.createElement('button')
  page.dom.append(unmapped)
  assert.equal(page.copyFrom([unmapped, 0], [page.dom, to]).copied['text/plain'], 'First.\n\nMiddle\n')
  assert.equal(page.copyFrom([page.dom, from], [unmapped, 0]).copied['text/plain'], 'Middle **one**.\n\nLast.\n')
  page.unbind()
})

test('other copies are left to the browser', () => {
  const page = reading('Some text.')
  const all = [[page.dom, 1], [page.dom, 5]]
  const NATIVE = { copied: {}, native: true }
  assert.deepEqual(page.copyFrom(...all, { intersects: false }), NATIVE)
  assert.deepEqual(page.copyFrom(...all, { collapsed: true }), NATIVE)
  assert.deepEqual(page.copyFrom(...all, { clipboard: false }), NATIVE)
  assert.deepEqual(page.copyFrom(), NATIVE)
  assert.deepEqual(page.copyFrom([page.dom, 3], [page.dom, 3]), NATIVE)
  assert.equal(page.copyFrom(...all).native, false)
  page.unbind()
  assert.deepEqual(page.copyFrom(...all), NATIVE)
  const editing = reading('Some text.', { editable: true })
  assert.deepEqual(editing.copyFrom(...[[editing.dom, 1], [editing.dom, 5]]), NATIVE)
  editing.unbind()
})
