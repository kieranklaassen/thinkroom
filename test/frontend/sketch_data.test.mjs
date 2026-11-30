import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'
import path from 'node:path'
import test, { afterEach, beforeEach, mock } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { enableSuggestChanges, suggestChanges, withSuggestChanges } from '@handlewithcare/prosemirror-suggest-changes'
import {
  commands, config, editorViewCtx, init, keymap, parser, parserCtx, pasteRule, schema as schemaPlugin, schemaCtx,
  serializer, serializerCtx,
} from '@milkdown/kit/core'
import { Clock, Container, Ctx } from '@milkdown/kit/ctx'
import { commonmark } from '@milkdown/kit/preset/commonmark'
import { Schema } from '@milkdown/kit/prose/model'
import { EditorState, TextSelection } from '@milkdown/kit/prose/state'
import { initProseMirrorDoc, prosemirrorToYDoc } from 'y-prosemirror'
import * as Y from 'yjs'

// Excalidraw itself needs a browser; it draws whatever a test says it draws.
const runtime = (globalThis.sketchData = {})
const LOADER = `data:text/javascript,${encodeURIComponent(`
  export const loadExcalidraw = async () => { throw new Error('not used here') }
  export const loadExcalidrawNow = async () => ({ exportToSvg: globalThis.sketchData.exportToSvg })
`)}`
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === './excalidraw_loader') return { url: LOADER, shortCircuit: true }
    if (/^\.\.?\//.test(specifier) && context.parentURL?.startsWith('file:')) {
      const base = path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier)
      const file = [`${base}.ts`, `${base}/index.ts`].find(existsSync)
      if (file) return { url: pathToFileURL(file).href, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
})

const SKETCH = '../../app/frontend/editor/sketch'
const scenes = await import(`${SKETCH}/scene.ts`)
const { attrsFromSketchData, dataFromSketchNode, sketchSchemaPlugins } = await import(`${SKETCH}/schema.ts`)
const portable = await import(`${SKETCH}/portable.ts`)
const { deleteSketchNode, focusAfterSketchNode, upsertSketchNode } = await import(`${SKETCH}/doc_ops.ts`)
const { downloadSketchSvg } = await import(`${SKETCH}/export.ts`)
const { suggestChangesMarks } = await import('../../app/frontend/editor/suggest_changes/index.ts')
const { normalizeSketchData, normalizeSketchScene, parseSketchData, serializeSketchData } = scenes

// Milkdown's own schema, parser and serializer, with no editor on a page.
const events = new EventTarget()
for (const name of ['addEventListener', 'removeEventListener', 'dispatchEvent']) {
  globalThis[name] = events[name].bind(events)
}
const ctx = new Ctx(new Container(), new Clock())
ctx.inject(editorViewCtx, {})
await Promise.all(
  [config(async () => {}), init({ ctx }), commands, keymap, pasteRule, schemaPlugin, parser, serializer,
    ...commonmark, ...suggestChangesMarks, ...sketchSchemaPlugins]
    .map((plugin) => plugin(ctx))
    .map((run) => run()),
)
const schema = ctx.get(schemaCtx)
const read = ctx.get(parserCtx)
const write = ctx.get(serializerCtx)

// As much of the DOM as a portable figure uses.
const escape = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
class FakeNode {
  constructor(tag, text = '') {
    Object.assign(this, { tag, nodeType: 1, text, attributes: new Map(), children: [], dataset: {}, classList: { add() {} }, ownerDocument: null })
  }
  set textContent(value) { this.children = [new FakeNode(null, value)] }
  get textContent() { return this.text + this.children.map((child) => child.textContent).join('') }
  setAttribute(name, value) { this.attributes.set(name, value) }
  getAttribute(name) { return this.attributes.get(name) ?? null }
  append(...children) { this.children.push(...children) }
  appendChild(child) {
    if (child.tag === '#fragment') this.children.push(...child.children)
    else this.children.push(child)
    return child
  }
  cloneNode() {
    const copy = new FakeNode(this.tag, this.text)
    copy.attributes = new Map(this.attributes)
    copy.children = this.children.map((child) => child.cloneNode(true))
    return copy
  }
  get outerHTML() {
    const inner = escape(this.text) + this.children.map((child) => child.outerHTML).join('')
    if (!this.tag || this.tag === '#fragment') return inner
    const attributes = [...this.attributes].map(([name, value]) => ` ${name}="${escape(value)}"`).join('')
    return `<${this.tag}${attributes}>${inner}</${this.tag}>`
  }
}
const fakeDocument = {
  createElement: (tag) => new FakeNode(tag),
  createElementNS: (_namespace, tag) => new FakeNode(tag),
  createTextNode: (text) => new FakeNode(null, text),
  createDocumentFragment: () => new FakeNode('#fragment'),
}
const svg = (text) => {
  const node = new FakeNode('svg')
  node.append(new FakeNode(null, text))
  return node
}

let frames
beforeEach(() => {
  frames = []
  globalThis.document = fakeDocument
  globalThis.requestAnimationFrame = (callback) => frames.push(callback)
})
afterEach(() => {
  delete globalThis.document
  mock.restoreAll()
})
const runFrame = () => frames.splice(0).forEach((callback) => callback())

const rectangle = { type: 'rectangle', x: 1, y: 2, width: 30, height: 40, strokeColor: '#112233', backgroundColor: 'transparent' }
const label = (text) => ({ type: 'text', x: 5, y: 6, text, fontSize: 20 })
const sceneOf = (elements = [rectangle], rest = {}) => ({
  type: 'excalidraw', version: 2, elements, appState: { viewBackgroundColor: '#fffef9' }, files: {}, ...rest,
})
const sketch = (id, changes = {}) => ({
  id, formatVersion: 1, description: 'The flow', height: 300, scene: sceneOf([rectangle, label('Start')]), ...changes,
})
const fence = (data) => `\`\`\`excalidraw\n${JSON.stringify(data)}\n\`\`\`\n`
const node = (data) => schema.nodes.thinkroomSketch.create(attrsFromSketchData(data))
const para = (text) => schema.node('paragraph', null, text ? [schema.text(text)] : [])
const docOf = (...children) => schema.node('doc', null, children)
const sketchesIn = (doc) => {
  const found = []
  doc.descendants((child) => { if (child.type.name === 'thinkroomSketch') found.push(dataFromSketchNode(child)) })
  return found
}

// --- Stored and read

test('a sketch comes back from storage exactly as it was saved', () => {
  const full = sketch('a-1_B', {
    scene: sceneOf([
      rectangle, label('Quotes " and ``` fences\nand a second line'),
      { type: 'arrow', x: 0, y: 0, points: [[0, 0], [10.5, -20]], strokeColor: '#abc' },
    ], {
      appState: {
        viewBackgroundColor: '#ffffff', theme: 'dark', gridSize: null, gridStep: 5, gridModeEnabled: true,
        objectsSnapModeEnabled: false, zenModeEnabled: true, scrollX: -10.5, scrollY: 20, zoom: { value: 1.5 },
      },
    }),
  })
  assert.deepEqual(parseSketchData(serializeSketchData(full)), full)
})

test('a sketch survives the document being written as Markdown and read again', () => {
  const data = sketch('kept', {
    description: 'Flow ✏️ with `code`', scene: sceneOf([rectangle, label('```\n# not a heading\n```')]),
  })
  const markdown = write(docOf(para('Before'), node(data), para('After')))
  const again = read(markdown)
  assert.deepEqual(sketchesIn(again), [data])
  assert.deepEqual(
    again.content.content.map(({ type, textContent }) => [type.name, textContent]),
    [['paragraph', 'Before'], ['thinkroomSketch', ''], ['paragraph', 'After']],
  )
  assert.equal(write(again), markdown)
})

test('a sketch is found wherever Markdown can hold a code block, in either letter case', () => {
  const data = sketch('nested')
  const quoted = fence(data).trimEnd().split('\n').map((line) => `> ${line}`).join('\n')
  assert.deepEqual(sketchesIn(read(quoted)), [data])
  assert.deepEqual(sketchesIn(read(fence(data).replace('excalidraw', 'Excalidraw'))), [data])
})

test('a code block that is not a sketch stays the code the writer typed', () => {
  const broken = JSON.stringify(sketch('x', { formatVersion: 2 }))
  for (const [lang, body] of [['excalidraw', '{"half": '], ['excalidraw', broken], ['json', JSON.stringify(sketch('x'))]]) {
    const doc = read(`\`\`\`${lang}\n${body}\n\`\`\`\n`)
    assert.equal(doc.child(0).type.name, 'code_block')
    assert.equal(doc.textContent, body)
  }
})

test('a sketch reaches a collaborator through the shared document unchanged', () => {
  const data = sketch('shared', { description: 'Ünïcode "flow"', height: 720 })
  const mine = prosemirrorToYDoc(docOf(para('Before'), node(data)))
  const theirs = new Y.Doc()
  Y.applyUpdate(theirs, Y.encodeStateAsUpdate(mine))
  const { doc } = initProseMirrorDoc(theirs.getXmlFragment('prosemirror'), schema)
  assert.deepEqual(sketchesIn(doc), [data])
  mine.destroy()
  theirs.destroy()
})

test('a sketch written to the page as HTML is read back whole, and a damaged one is not read', () => {
  const { toDOM, parseDOM } = schema.nodes.thinkroomSketch.spec
  const data = sketch('html')
  const [tag, attributes] = toDOM(node(data))
  // What the parse rule looks for is what is written.
  assert.equal(parseDOM[0].tag, 'figure[data-thinkroom-sketch]')
  assert.equal(tag, 'figure')
  assert.ok('data-thinkroom-sketch' in attributes)
  const dataset = Object.fromEntries(Object.entries(attributes).map(([name, value]) =>
    [name.replace(/^data-/, '').replace(/-([a-z])/g, (_, letter) => letter.toUpperCase()), value]))
  assert.deepEqual(parseDOM[0].getAttrs({ dataset }), attrsFromSketchData(data))
  assert.equal(parseDOM[0].getAttrs({ dataset: { ...dataset, scene: '{' } }), false)
  assert.deepEqual(toDOM(schema.nodes.thinkroomSketch.create()), ['p', 'Invalid sketch'])
})

test('a new sketch can be stored at once, has an id of its own, and starts empty', () => {
  const [first, second] = [scenes.newSketchData(), scenes.newSketchData()]
  assert.deepEqual(parseSketchData(serializeSketchData(first)), first)
  assert.notEqual(first.id, second.id)
  first.scene.elements.push(rectangle)
  first.scene.appState.theme = 'dark'
  assert.deepEqual(second.scene.elements, [])
  assert.deepEqual(scenes.newSketchData().scene, second.scene)
})

// --- Refused, or brought into shape

test('data that is not a sketch is refused', () => {
  assert.ok(normalizeSketchData(sketch('ok')))
  const refused = {
    'no data': null, 'a list': [], 'text': 'sketch',
    'another format version': sketch('ok', { formatVersion: 2 }),
    'no id': sketch(''), 'an id with a space': sketch('a b'), 'an id too long': sketch('a'.repeat(101)),
    'a numeric id': sketch(7), 'no scene': sketch('ok', { scene: undefined }),
    'a description too long': sketch('ok', { description: 'd'.repeat(501) }),
  }
  for (const [why, data] of Object.entries(refused)) assert.equal(normalizeSketchData(data), null, why)
  for (const source of ['', 'null', '{"half": ']) assert.equal(parseSketchData(source), null, source)
  assert.ok(normalizeSketchData(sketch('a'.repeat(100))))
})

test('a scene holds drawn shapes and nothing else', () => {
  for (const type of ['rectangle', 'diamond', 'ellipse', 'line', 'arrow', 'freedraw', 'text', 'frame']) {
    assert.equal(normalizeSketchScene(sceneOf([{ type }]))?.elements[0].type, type)
  }
  const refused = {
    'no scene': null, 'another type': { ...sceneOf(), type: 'other' }, 'no elements': { ...sceneOf(), elements: null },
    'an unknown shape': sceneOf([{ type: 'image' }]), 'a shape without a type': sceneOf([{}]),
    'a shape that is a list': sceneOf([[]]), 'a shape with a file': sceneOf([{ ...rectangle, fileId: 'f' }]),
    'a shape with a link': sceneOf([{ ...rectangle, link: 'x' }]), 'a file': sceneOf([], { files: { f: {} } }),
    'files in a list': sceneOf([], { files: [] }), 'view settings in a list': sceneOf([], { appState: [] }),
  }
  for (const [why, scene] of Object.entries(refused)) assert.equal(normalizeSketchScene(scene), null, why)
})

test('a colour, point or view setting that cannot be drawn is refused', () => {
  const app = (appState) => sceneOf([], { appState })
  const line = (points) => sceneOf([{ type: 'line', points }])
  const accepted = [
    app({ viewBackgroundColor: '#FFF' }), app({ viewBackgroundColor: 'transparent' }), app({ theme: 'light' }),
    app({ gridSize: 20 }), app({ zoom: { value: 0.1 } }), app({ zoom: { value: 30 } }), line([[0, 0, 0.5]]),
  ]
  for (const scene of accepted) assert.ok(normalizeSketchScene(scene), JSON.stringify(scene))
  const refused = [
    app({ viewBackgroundColor: 'red' }), app({ viewBackgroundColor: 5 }), app({ theme: 'blue' }),
    app({ gridSize: '20' }), app({ gridStep: null }), app({ gridModeEnabled: 1 }),
    app({ objectsSnapModeEnabled: 'no' }), app({ zenModeEnabled: 0 }), app({ scrollX: NaN }),
    app({ scrollY: Infinity }), app({ zoom: 1 }), app({ zoom: { value: 0.09 } }), app({ zoom: { value: 31 } }),
    sceneOf([{ ...rectangle, strokeColor: 'red' }]), sceneOf([{ ...rectangle, backgroundColor: 3 }]),
    line('0,0'), line([[0]]), line([['0', 0]]), line([[0, NaN]]),
  ]
  for (const scene of refused) assert.equal(normalizeSketchScene(scene), null, JSON.stringify(scene))
})

test('a sketch may be as large as the limits and no larger', () => {
  const many = (count) => sceneOf(Array.from({ length: count }, () => ({ type: 'rectangle' })))
  assert.equal(normalizeSketchScene(many(500)).elements.length, 500)
  assert.equal(normalizeSketchScene(many(501)), null)

  const points = (count) => ({ type: 'line', points: Array.from({ length: count }, () => [0, 0]) })
  assert.ok(normalizeSketchScene(sceneOf([points(10_000), points(10_000)])))
  assert.equal(normalizeSketchScene(sceneOf([points(10_000), points(10_001)])), null)

  // Counted as stored: these characters take three bytes each.
  const empty = JSON.stringify(normalizeSketchScene(sceneOf([label('')]))).length
  const fits = Math.floor((512 * 1024 - empty) / 3)
  assert.ok(normalizeSketchScene(sceneOf([label('漢'.repeat(fits))])))
  assert.equal(normalizeSketchScene(sceneOf([label('漢'.repeat(fits + 1))])), null)

  // The largest scene can still be read with its description around it.
  const largest = sketch('a'.repeat(100), {
    description: '✏'.repeat(500), scene: sceneOf([label('漢'.repeat(fits))]),
  })
  assert.deepEqual(parseSketchData(serializeSketchData(largest)), largest)
  assert.equal(parseSketchData(serializeSketchData(sketch('ok')) + ' '.repeat(512 * 1024 + 4096)), null)
})

test('a description is trimmed and may hold 500 characters, however they are encoded', () => {
  assert.equal(normalizeSketchData(sketch('a', { description: '  The flow \n' })).description, 'The flow')
  assert.equal(normalizeSketchData(sketch('a', { description: 7 })).description, '')
  const longest = '🖊'.repeat(500)
  assert.equal(normalizeSketchData(sketch('a', { description: longest })).description, longest)
})

test('a height out of range is brought into range instead of losing the drawing', () => {
  const heights = [
    [300, 300], [300.6, 301], [180, 180], [1, 180], [1200, 1200], [9000, 1200],
    [0, 448], [-5, 448], [NaN, 448], ['300', 448], [null, 448], [undefined, 448],
  ]
  for (const [given, kept] of heights) {
    assert.equal(normalizeSketchData(sketch('a', { height: given }))?.height, kept, String(given))
  }
})

test('what a drawing tool adds beyond the drawing is left out', () => {
  const scene = normalizeSketchScene(sceneOf(
    [{ ...rectangle, link: null, fileId: null, customData: { note: 1 } }],
    { appState: { theme: 'dark', selectedElementIds: { a: true } }, source: 'elsewhere' },
  ))
  assert.deepEqual(scene, sceneOf([rectangle], { appState: { theme: 'dark' } }))
  assert.deepEqual(
    normalizeSketchScene({ type: 'excalidraw', version: 'x', elements: [] }),
    sceneOf([], { appState: {} }),
  )
})

test('drawing on after a save does not change what was saved', () => {
  const drawing = sceneOf([{ type: 'line', points: [[0, 0]] }], { appState: { zoom: { value: 2 } } })
  const saved = normalizeSketchScene(drawing)
  drawing.elements[0].points[0][0] = 99
  drawing.appState.zoom.value = 9
  assert.deepEqual(saved.elements[0].points, [[0, 0]])
  assert.equal(saved.appState.zoom.value, 2)
})

test('a sketch is named by its description and the words drawn in it, each once', () => {
  const scene = sceneOf([label(' Start '), label('End'), label('Start'), label('  '), rectangle, { type: 'text' }])
  assert.equal(scenes.sketchAccessibleLabel(sketch('a', { scene })), 'The flow: Start, End')
  assert.equal(scenes.sketchAccessibleLabel(sketch('a', { description: '', scene: sceneOf() })), 'Sketch')
  const crowded = sceneOf(Array.from({ length: 60 }, (_, index) => label(`word ${index}`)))
  assert.equal(scenes.sketchLabels(crowded).length, 50)
})

// --- Copied out

test('copied Markdown shows each sketch as a picture in its own place', () => {
  const data = Array.from({ length: 12 }, (_, index) => sketch(`s${index}`, { description: `Figure ${index}.` }))
  const doc = docOf(...data.flatMap((one, index) => [para(`Text ${index}`), node(one)]))
  const markdown = portable.serializePortableMarkdownSync(doc, schema, write, (one) => svg(`drawn ${one.id}`))
  const blocks = markdown.trim().split('\n\n')
  assert.equal(blocks.length, 24)
  data.forEach((one, index) => {
    assert.equal(blocks[index * 2], `Text ${index}`)
    const figure = blocks[index * 2 + 1]
    assert.match(figure, /^<figure><svg .*<\/svg><figcaption>.*<\/figcaption><\/figure>$/)
    assert.ok(figure.includes(`>drawn s${index}<`))
    assert.ok(figure.includes(`<figcaption>Figure ${index}.</figcaption>`))
  })
  assert.deepEqual(sketchesIn(doc), data)
})

test('exported Markdown keeps its pictures in order when they are drawn out of order', async () => {
  const waiting = []
  const doc = docOf(node(sketch('first')), schema.node('blockquote', null, [para('Quoted'), node(sketch('second'))]))
  const exported = portable.serializePortableMarkdown(doc, schema, write, (data) =>
    new Promise((resolve) => waiting.push(() => resolve(svg(`drawn ${data.id}`)))))
  waiting.reverse().forEach((finish) => finish())
  const lines = (await exported).trim().split('\n').filter((line) => line.replace('>', '').trim())
  assert.equal(lines.length, 3)
  assert.match(lines[0], /^<figure>.*drawn first/)
  assert.match(lines[1], /^> Quoted$/)
  assert.match(lines[2], /^> <figure>.*drawn second/)
})

test('an export whose picture cannot be drawn fails instead of losing the sketch', async () => {
  const exported = portable.serializePortableMarkdown(docOf(node(sketch('a'))), schema, write, async () => {
    throw new Error('cannot draw')
  })
  await assert.rejects(exported, /cannot draw/)
})

test('a copied picture stays on one line, so the Markdown around it still reads', () => {
  const markdown = portable.serializePortableMarkdownSync(
    docOf(node(sketch('a', { description: 'Two\nlines' }))), schema, write, () => svg('one\r\n\r\ntwo'),
  )
  assert.equal(markdown.trim().split('\n').length, 1)
  assert.ok(markdown.includes('one two'))
})

test('a portable figure is a described picture, and the picture on the page is left as it was', () => {
  const drawn = svg('drawn')
  const figure = portable.portableSketchFigure(sketch('a'), drawn)
  const [copy, caption] = figure.children
  assert.equal(copy.getAttribute('role'), 'img')
  assert.equal(copy.getAttribute('aria-label'), 'The flow')
  assert.equal(copy.getAttribute('xmlns'), 'http://www.w3.org/2000/svg')
  assert.equal(caption.textContent, 'The flow')
  assert.equal(drawn.outerHTML, '<svg>drawn</svg>')
  const unnamed = portable.portableSketchFigure(sketch('a', { description: '' }), drawn)
  assert.equal(unnamed.children[0].getAttribute('aria-label'), 'Sketch')
  assert.equal(unnamed.children[1].textContent, 'Sketch')
})

test('copied rich text carries the sketch as a picture without its source, and everything else as before', () => {
  const copied = (doc) => portable.portableClipboardSerializer(schema)
    .serializeFragment(doc.content, { document: fakeDocument }).outerHTML
  const bold = schema.text('bold', [schema.marks.strong.create()])
  const before = schema.node('paragraph', null, [schema.text('Before '), bold])
  const html = copied(docOf(before, node(sketch('own-id'))))
  assert.match(html, /^<p[^>]*>Before <strong[^>]*>bold<\/strong><\/p><figure><svg /)
  assert.ok(html.includes('Start'))
  assert.ok(html.includes('<figcaption>The flow</figcaption>'))
  for (const source of ['own-id', 'excalidraw', 'data-scene', 'elements']) assert.ok(!html.includes(source), source)
  assert.equal(copied(docOf(schema.nodes.thinkroomSketch.create())), '<p>Invalid sketch</p>')
})

test('a document is known to hold a sketch at any depth', () => {
  assert.equal(portable.containsSketch(docOf(para('None'), para('Here'))), false)
  assert.equal(portable.containsSketch(node(sketch('a'))), true)
  assert.equal(portable.containsSketch(docOf(schema.node('blockquote', null, [node(sketch('a'))]), para('After'))), true)
})

// --- Changed

function open(...children) {
  const view = {
    dispatched: 0,
    clicked: [],
    focused: 0,
    state: EditorState.create({ doc: docOf(...children), plugins: [suggestChanges()] }),
    dom: { querySelector: (selector) => ({ click: () => view.clicked.push(selector) }) },
    focus: () => { view.focused += 1 },
    updateState(state) { view.state = state },
  }
  // The editor's own dispatch, which records a suggestion while suggesting.
  const dispatch = withSuggestChanges(undefined, () => 'suggestion')
  view.dispatch = (tr) => { view.dispatched += 1; dispatch.call(view, tr) }
  return view
}
const caret = (view, pos) => view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos)))
const shape = (view) => view.state.doc.content.content.map((child) =>
  child.type.name === 'thinkroomSketch' ? `[${child.attrs.id}]` : child.textContent)

test('a new sketch goes in at the caret and splits the paragraph it is in', () => {
  const view = open(para('Before after'))
  caret(view, 8)
  assert.equal(upsertSketchNode(view, sketch('new')), true)
  assert.deepEqual(shape(view), ['Before ', '[new]', 'after'])
  assert.deepEqual(sketchesIn(view.state.doc), [sketch('new')])
  view.state.doc.check()
})

test('changing a sketch changes that one only, where it stands', () => {
  const view = open(para('Top'), node(sketch('a')), node(sketch('b')), node(sketch('c')), para('End'))
  caret(view, 1)
  const changed = sketch('b', { description: 'Changed', height: 500, scene: sceneOf([label('New')]) })
  assert.equal(upsertSketchNode(view, changed), true)
  assert.deepEqual(shape(view), ['Top', '[a]', '[b]', '[c]', 'End'])
  assert.deepEqual(sketchesIn(view.state.doc), [sketch('a'), changed, sketch('c')])
})

test('deleting a sketch takes only that one, and says when there was none', () => {
  const view = open(para('Top'), node(sketch('a')), node(sketch('b')), node(sketch('c')))
  assert.equal(deleteSketchNode(view, 'b'), true)
  assert.deepEqual(shape(view), ['Top', '[a]', '[c]'])
  const before = view.dispatched
  assert.equal(deleteSketchNode(view, 'b'), false)
  assert.equal(view.dispatched, before)
})

test('deleting the only thing in a document leaves a document to write in', () => {
  const view = open(node(sketch('a')))
  deleteSketchNode(view, 'a')
  assert.deepEqual(shape(view), [''])
  view.state.doc.check()
})

test('while suggesting, adding, changing and deleting a sketch take effect at once', () => {
  const marked = (view) => {
    let marks = 0
    view.state.doc.descendants((child) => { marks += child.marks.length })
    return marks
  }
  const view = open(para('Before after'))
  enableSuggestChanges(view.state, view.dispatch)
  // Typing is recorded as a suggestion, so suggesting is really on.
  view.dispatch(view.state.tr.insertText('x', 1))
  assert.equal(marked(view), 1)

  view.dispatch(view.state.tr.setSelection(TextSelection.atEnd(view.state.doc)))
  upsertSketchNode(view, sketch('a'))
  upsertSketchNode(view, sketch('a', { description: 'Changed' }))
  assert.deepEqual(sketchesIn(view.state.doc), [sketch('a', { description: 'Changed' })])
  assert.equal(marked(view), 1)
  deleteSketchNode(view, 'a')
  assert.deepEqual(sketchesIn(view.state.doc), [])
  assert.equal(marked(view), 1)
})

test('a sketch opens for drawing only when asked to', () => {
  const view = open(para('Text'))
  upsertSketchNode(view, sketch('quiet'))
  runFrame()
  assert.deepEqual(view.clicked, [])
  upsertSketchNode(view, sketch('opened'), true)
  runFrame()
  assert.equal(view.clicked.length, 1)
  assert.match(view.clicked[0], /data-sketch-id="opened"/)
})

test('leaving a sketch puts the caret at the start of the text after it', () => {
  const view = open(para('Top'), node(sketch('a')), para('Next'), node(sketch('b')), para('Last'))
  focusAfterSketchNode(view, 'a')
  runFrame()
  const { $from, empty } = view.state.selection
  assert.equal($from.parent.textContent, 'Next')
  assert.equal($from.parentOffset, 0)
  assert.equal(empty, true)
  assert.equal(view.focused, 1)

  const { selection } = view.state
  focusAfterSketchNode(view, 'gone')
  runFrame()
  assert.ok(view.state.selection.eq(selection))
  assert.equal(view.focused, 1)
})

test('an editor without sketches leaves its document alone', () => {
  const plain = new Schema({
    nodes: { doc: { content: 'paragraph+' }, paragraph: { content: 'text*' }, text: {} },
  })
  const view = open(para())
  view.state = EditorState.create({ schema: plain })
  assert.equal(upsertSketchNode(view, sketch('a')), false)
  assert.equal(deleteSketchNode(view, 'a'), false)
  focusAfterSketchNode(view, 'a')
  assert.equal(view.dispatched, 0)
})

// --- Downloaded

function downloads() {
  const saved = []
  globalThis.XMLSerializer = class { serializeToString(drawn) { return drawn.outerHTML } }
  mock.method(URL, 'createObjectURL', (blob) => { saved.push({ blob }); return 'blob:sketch' })
  mock.method(URL, 'revokeObjectURL', () => {})
  globalThis.document = {
    ...fakeDocument,
    createElement: () => ({ click() { saved.at(-1).name = this.download; saved.at(-1).href = this.href } }),
  }
  return saved
}

test('a downloaded sketch is a picture on its background, without the editable source', async () => {
  const saved = downloads()
  let asked
  runtime.exportToSvg = async (options) => { asked = options; return svg('drawn') }
  const scene = sketch('a').scene
  await downloadSketchSvg(scene, 'Plan')
  assert.equal(await saved[0].blob.text(), '<svg>drawn</svg>')
  assert.equal(saved[0].blob.type, 'image/svg+xml')
  assert.equal(saved[0].href, 'blob:sketch')
  assert.deepEqual(asked.elements, scene.elements)
  assert.deepEqual(asked.files, {})
  assert.equal(asked.appState.viewBackgroundColor, '#fffef9')
  assert.equal(asked.appState.exportBackground, true)
  assert.equal(asked.appState.exportEmbedScene, false)
})

test('a downloaded sketch is named after its title, or plainly when that leaves nothing', async () => {
  const saved = downloads()
  runtime.exportToSvg = async () => svg('drawn')
  for (const name of [' Plan: Q3 / flow! ', 'simple', '???', '']) await downloadSketchSvg(sceneOf(), name)
  assert.deepEqual(saved.map(({ name }) => name), ['Plan-Q3-flow.svg', 'simple.svg', 'sketch.svg', 'sketch.svg'])
})

test('a sketch that cannot be drawn is not downloaded', async () => {
  const saved = downloads()
  runtime.exportToSvg = async () => { throw new Error('cannot draw') }
  await assert.rejects(downloadSketchSvg(sceneOf(), 'Plan'), /cannot draw/)
  assert.deepEqual(saved, [])
})
