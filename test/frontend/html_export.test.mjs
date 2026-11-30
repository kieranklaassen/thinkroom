// A document downloaded as a web page of its own, or printed. How HTML is cleaned is not looked at here.
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test, { beforeEach } from 'node:test'
import { DOMSerializer } from '@milkdown/kit/prose/model'
import { editorViewCtx } from '@milkdown/kit/core'
import { buildEditor, installDom, setSketchRenderer, textRuns } from './editor_content_fixture.mjs'

// The document's own markup, before anything is cleaned.
globalThis.htmlExport = {
  serialize(doc, schema) {
    const container = document.createElement('div')
    DOMSerializer.fromSchema(schema).serializeFragment(doc.content, {}, container)
    return container.innerHTML
  },
}
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === './document_format' && context.parentURL?.endsWith('/document_export.ts')) {
      const source = 'export const serializeHtml = (doc, schema) => globalThis.htmlExport.serialize(doc, schema)'
      return { url: `data:text/javascript,${source}`, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
})
const { downloadDocumentHtml, exportedDocumentHtml, printDocument } = await import('../../app/frontend/editor/document_export.ts')
const { ctx, editor, parse } = await buildEditor()
const document = installDom()
// The page the document is read on; what is exported must stand without it.
window.location = { origin: 'https://example.test' }

// The rest of the DOM that building a page takes.
const { prototype } = document.createElement('p').constructor
const readEscapes = (text) => text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&')
Object.defineProperties(prototype, {
  innerHTML: {
    get() { return this.childNodes.map((child) => child.outerHTML).join('') },
    set(html) {
      this.replaceChildren()
      let at = this
      for (const [, closing, tag, attributes, text] of html.matchAll(/<(\/?)([\w-]+)([^>]*)>|([^<]+)/g)) {
        if (text) at.append(readEscapes(text))
        else if (closing) at = at.parentNode
        else {
          const element = document.createElement(tag)
          for (const [, name, value] of attributes.matchAll(/([\w-]+)="([^"]*)"/g)) element.setAttribute(name, readEscapes(value))
          at.append(element)
          at = element
        }
      }
      assert.equal(at, this, 'every element is closed')
    },
  },
  attributes: { get() { return [...this.attributeMap].map(([name, value]) => ({ name, value })) } },
})
prototype.prepend = function prepend(...children) { this.replaceChildren(...children, ...this.childNodes) }
for (const name of ['name', 'content', 'lang']) {
  Object.defineProperty(prototype, name, {
    get() { return this.getAttribute(name) ?? '' }, set(value) { this.setAttribute(name, value) },
  })
}
document.implementation = {
  createHTMLDocument(title) {
    const [documentElement, head, body, heading] = ['html', 'head', 'body', 'title'].map((tag) => document.createElement(tag))
    heading.append(title)
    head.append(heading)
    documentElement.append(head, body)
    return {
      documentElement, head, body, createElement: (tag) => document.createElement(tag), importNode: (node, deep) => node.cloneNode(deep),
    }
  },
}

function open(markdown) {
  const doc = parse(markdown)
  ctx.set(editorViewCtx, { state: { doc } })
  return doc
}
const body = (html) => html.match(/<body>(.*)<\/body>/s)[1]
const sketch = (id, description) => {
  const scene = {
    type: 'excalidraw', version: 2, appState: { viewBackgroundColor: '#fffef9' }, files: {},
    elements: [{ id: `private-${id}`, type: 'rectangle', x: 0, y: 0, width: 100, height: 40 }],
  }
  return `\`\`\`excalidraw\n${JSON.stringify({ id, formatVersion: 1, description, height: 260, scene })}\n\`\`\`\n`
}
const drawing = async (scene) => {
  const svg = document.createElement('svg')
  svg.textContent = `drawn ${scene.elements[0].id.replace('private-', '')}`
  return svg
}
beforeEach(() => setSketchRenderer(drawing))

test('a document is exported as a whole page with its title and its own styles', async () => {
  open('# Plan\n\nText.\n')
  const html = await exportedDocumentHtml(editor, '  Trip & plan ')
  assert.match(html, /^<!doctype html>\n<html lang="en"><head><meta charset="utf-8">/)
  assert.match(html, /<meta name="viewport" content="width=device-width, initial-scale=1">/)
  assert.match(html, /<title>Trip &amp; plan<\/title>/)
  assert.equal(html.match(/<style>/g).length, 1)
  assert.match(html, /<style>[^<]*body \{[^<]*<\/style><\/head>/)
  assert.doesNotMatch(html, /<link|<script/)
  assert.match(body(html), /^<main><h1[^>]*>Plan<\/h1><p>Text\.<\/p><\/main>$/)
})

test('a document without a title is exported under the name of the app', async () => {
  open('Text.\n')
  assert.match(await exportedDocumentHtml(editor, '   '), /<title>Thinkroom document<\/title>/)
})

test('an exported page holds the whole text and nothing about who wrote it', async () => {
  const provenance = '<span data-provenance data-kind="ai" data-author="Ada" data-state="pending">'
  const doc = open([
    `# A ${provenance}heading</span>\n`,
    'One <span data-highlighter data-color="blue">**bold**</span> <ins data-suggestion-id="s1" data-author="Ada">added</ins> end.\n',
  ].join('\n'))
  const marked = textRuns(doc)
  for (const mark of ['provenance', 'highlighter', 'insertion']) assert.ok(marked.some((run) => run.includes(mark)), mark)
  const html = body(await exportedDocumentHtml(editor, 'Plan'))
  assert.match(html, />A heading<\/h1><p>One <strong>bold<\/strong> added end\.<\/p>/)
  assert.doesNotMatch(html, /Ada|data-provenance|data-highlighter|suggestion/)
  assert.deepEqual(textRuns(ctx.get(editorViewCtx).state.doc), marked, 'the document itself keeps its marks')
})

test('each sketch is exported as its drawing, in place, with its caption and none of its data', async () => {
  open(`First.\n\n${sketch('one', 'A & B')}\nMiddle.\n\n${sketch('two', '')}\nLast.\n`)
  const html = body(await exportedDocumentHtml(editor, 'Plan'))
  assert.deepEqual(html.match(/drawn \w+|First|Middle|Last|<figcaption>[^<]*/g), [
    'First', 'drawn one', '<figcaption>A &amp; B', 'Middle', 'drawn two', '<figcaption>Sketch', 'Last',
  ])
  assert.equal(html.match(/<figure/g).length, 2)
  for (const [figure] of html.matchAll(/<figure[^>]*>/g)) assert.doesNotMatch(figure, /data-|aria-label/)
  assert.match(html, /<svg [^>]*aria-label="A &amp; B"/)
  assert.doesNotMatch(html, /private-|excalidraw/)
})

test('a sketch whose data cannot be read is left as it was, and the rest is exported', async (t) => {
  const doc = open(`${sketch('broken', 'Lost')}\nMiddle.\n\n${sketch('two', 'Kept')}\n`)
  const { serialize } = globalThis.htmlExport
  const written = () => globalThis.htmlExport.serialize(doc, doc.type.schema)
  let scene
  t.mock.method(globalThis.htmlExport, 'serialize', (...args) => serialize(...args).replace(/data-scene="[^"]*"/, `data-scene="${scene}"`))
  for (scene of ['{', '{}', '']) {
    const html = body(await exportedDocumentHtml(editor, 'Plan'))
    const [figure] = written().match(/^<figure.*?<\/figure>/)
    assert.match(figure, /data-sketch-id="broken"/)
    assert.ok(html.startsWith(`<main>${figure}`))
    assert.match(html, /<p>Middle\.<\/p><figure[^>]*><svg[^>]*>drawn two<\/svg><figcaption>Kept<\/figcaption><\/figure><\/main>$/)
  }
})

test('a sketch that cannot be drawn fails the export instead of leaving a gap', async () => {
  open(sketch('one', 'Map'))
  setSketchRenderer(async () => { throw new Error('no canvas') })
  await assert.rejects(exportedDocumentHtml(editor, 'Plan'), /no canvas/)
})

test('links and pictures of the site still lead there from a file; others are kept as written', async (t) => {
  const page = [
    ['a', 'href', '/d/other', 'https://example.test/d/other'],
    ['img', 'src', '/rails/picture.png', 'https://example.test/rails/picture.png'],
    ['a', 'href', 'https://elsewhere.test/a?b=1', 'https://elsewhere.test/a?b=1'],
    ['a', 'href', '#part', '#part'],
    ['img', 'src', 'data:image/png;base64,AA', 'data:image/png;base64,AA'],
    ['a', 'href', '', ''],
    ['a', 'href', 'https://[', 'https://['],
    ['a', 'href', '/d/last', 'https://example.test/d/last'],
  ]
  open('Text.\n')
  t.mock.method(globalThis.htmlExport, 'serialize', () => page.map(([tag, name, from]) => `<${tag} ${name}="${from}"></${tag}>`).join(''))
  const html = body(await exportedDocumentHtml(editor, 'Plan'))
  assert.deepEqual([...html.matchAll(/(?:href|src)="([^"]*)"/g)].map(([, url]) => url), page.map(([, , , to]) => to))
})

test('a download is an HTML file named after the document', async (t) => {
  const saved = []
  t.mock.method(URL, 'createObjectURL', (blob) => `blob:export-${saved.push({ blob })}`)
  t.mock.method(URL, 'revokeObjectURL', () => {})
  const { createElement } = document
  t.mock.method(document, 'createElement', (tag) => Object.assign(createElement(tag), tag === 'a' && {
    click() { Object.assign(saved.at(-1), { href: this.href, name: this.download }) },
  }))
  open('Café.\n')
  for (const [title, name] of [['Trip plan', 'trip-plan.html'], ['   ', 'thinkroom-document.html']]) {
    await downloadDocumentHtml(editor, title)
    const { blob, ...link } = saved.at(-1)
    assert.deepEqual(link, { href: `blob:export-${saved.length}`, name })
    assert.equal(blob.type, 'text/html;charset=utf-8')
    assert.equal(await blob.text(), await exportedDocumentHtml(editor, title))
    assert.match(await blob.text(), /<p>Café\.<\/p>/)
  }
})

test('printing opens the browser\'s own print', () => {
  let printed = 0
  window.print = () => { printed += 1 }
  printDocument()
  assert.equal(printed, 1)
})
