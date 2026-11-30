import assert from 'node:assert/strict'
import test from 'node:test'
import { editorViewCtx } from '@milkdown/kit/core'
import { EditorState } from '@milkdown/kit/prose/state'
import { buildEditor, installDom, setSketchRenderer, textRuns } from './editor_content_fixture.mjs'

const { downloadDocumentMarkdown, exportedDocumentMarkdown } = await import('../../app/frontend/editor/document_export.ts')
const { sourceParser } = await import('../../app/frontend/editor/document_format.ts')
const { ctx, editor, schema, parse, serialize } = await buildEditor()
const document = installDom()

function open(markdown) {
  const doc = parse(markdown)
  ctx.set(editorViewCtx, { state: { doc } })
  return doc
}

const sketch = (id, description) => {
  const scene = {
    type: 'excalidraw', version: 2, appState: { viewBackgroundColor: '#fffef9' }, files: {},
    elements: [{ id: `private-${id}`, type: 'rectangle', x: 0, y: 0, width: 100, height: 40 }],
  }
  return `\`\`\`excalidraw\n${JSON.stringify({ id, formatVersion: 1, description, height: 260, scene })}\n\`\`\`\n`
}
/** What Excalidraw draws: here an SVG that names the scene's shapes, on two lines. */
setSketchRenderer(async (scene) => {
  const svg = document.createElement('svg')
  const shape = document.createElement('title')
  shape.append(`drawn ${scene.elements[0].id.replace('private-', '')}\n`)
  svg.append(shape)
  return svg
})

test('a Markdown export holds the whole document and nothing about who wrote it', async () => {
  const provenance = '<span data-provenance data-kind="ai" data-author="Ada" data-state="pending">'
  const highlight = '<span data-highlighter data-color="blue">'
  const doc = open([
    '---\ntitle: Plan\ntags: [a, b]\n---\n',
    `# A ${provenance}heading</span>\n`,
    `One ${highlight}**bold**</span> <ins data-suggestion-id="s1" data-author="Ada">added</ins> end.\n`,
    `* [x] ${provenance}done ${highlight}task</span></span>\n`,
    '```ruby\nputs 1\n```\n',
    '| a |\n| - |\n| b |\n',
  ].join('\n'))
  const marked = textRuns(doc)
  assert.equal(await exportedDocumentMarkdown(editor), [
    '---\ntitle: Plan\ntags: [a, b]\n---\n',
    '# A heading\n',
    'One **bold** added end.\n',
    '* [x] done task\n',
    '```ruby\nputs 1\n```\n',
    '| a |\n| - |\n| b |\n',
  ].join('\n'))
  assert.deepEqual(textRuns(doc), marked, 'the document itself keeps its marks')
})

test('each sketch is exported as its drawing, in place and on one line', async () => {
  open(`First.\n\n${sketch('one', 'Login')}\nMiddle.\n\n${sketch('two', '')}\nLast.\n`)
  const exported = await exportedDocumentMarkdown(editor)
  const lines = exported.trim().split('\n\n')
  assert.deepEqual(lines.map((line) => line.replace(/<svg[^>]*>/, '<svg>')), [
    'First.',
    '<figure><svg><title>drawn one </title></svg><figcaption>Login</figcaption></figure>',
    'Middle.',
    '<figure><svg><title>drawn two </title></svg><figcaption>Sketch</figcaption></figure>',
    'Last.',
  ])
  assert.match(lines[1], /role="img" aria-label="Login"/)
  assert.doesNotMatch(exported, /private-|excalidraw|THINKROOM-SKETCH/)
})

test('a sketch whose data cannot be read does not stop the rest from being exported', async () => {
  const doc = open(`First.\n\n${sketch('broken', 'Lost')}\nMiddle.\n\n${sketch('two', 'Kept')}\nLast.\n`)
  let pos
  doc.descendants((node, at) => { if (node.attrs.id === 'broken') pos = at })
  const { tr } = EditorState.create({ doc })
  ctx.set(editorViewCtx, { state: { doc: tr.setNodeAttribute(pos, 'scene', '{').doc } })
  const exported = await exportedDocumentMarkdown(editor)
  for (const part of ['First.', 'Middle.', '<title>drawn two </title>', 'Last.']) assert.ok(exported.includes(part), part)
  assert.doesNotMatch(exported, /THINKROOM-SKETCH/)
})

test('a sketch that cannot be drawn fails the export instead of leaving a gap', async () => {
  open(sketch('one', 'Login'))
  setSketchRenderer(async () => { throw new Error('no canvas') })
  await assert.rejects(exportedDocumentMarkdown(editor), /no canvas/)
})

test('a download is a Markdown file named after the document', async (t) => {
  const saved = []
  t.mock.method(URL, 'createObjectURL', (blob) => `blob:export-${saved.push({ blob })}`)
  const released = []
  t.mock.method(URL, 'revokeObjectURL', (url) => released.push(url))
  t.mock.method(document, 'createElement', () => ({
    click() { Object.assign(saved.at(-1), { href: this.href, name: this.download, live: !released.includes(this.href) }) },
  }))
  for (const [title, name] of [
    ['Trip plan', 'trip-plan.md'],
    ['  Q3: budget / costs (v2)! ', 'q3-budget-costs-v2.md'],
    ['../../notes', 'notes.md'],
    ['   ', 'thinkroom-document.md'],
  ]) {
    const doc = open('# Title\n\nCafé.\n')
    await downloadDocumentMarkdown(editor, title)
    const { blob, ...link } = saved.at(-1)
    const href = `blob:export-${saved.length}`
    assert.deepEqual(link, { href, name, live: true })
    await new Promise(setImmediate)
    assert.deepEqual(released, saved.map((file) => file.href), 'each file is released once it has been handed over')
    assert.equal(blob.type, 'text/markdown;charset=utf-8')
    assert.equal(await blob.text(), serialize(doc))
  }
})

test('a Markdown document\'s source is read as Markdown, and an HTML document\'s is not', () => {
  const read = sourceParser('markdown', parse, schema)
  assert.deepEqual(textRuns(read('**bold** <b>')), [['bold', 'strong'], [' ']])
  const readHtml = sourceParser('html', parse, schema)
  assert.equal(typeof readHtml, 'function')
  assert.notEqual(readHtml, parse)
})
