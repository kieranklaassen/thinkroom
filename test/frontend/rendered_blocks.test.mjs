// What a reader sees in place of some blocks: a drawing over a Mermaid source,
// code, broken lines, and the mark that lets a long document skip rendering.
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test, { afterEach, beforeEach, mock } from 'node:test'
import { DOMParser, DOMSerializer, Schema } from '@milkdown/kit/prose/model'
import { EditorState, TextSelection } from '@milkdown/kit/prose/state'
import { buildEditor, installDom, rangeOf } from './editor_content_fixture.mjs'

// Mermaid and the SVG cleaner need a browser; a test says what they answer.
const runtime = (globalThis.renderedBlocks = {})
const stub = (source) => `data:text/javascript,${encodeURIComponent(`const runtime = globalThis.renderedBlocks\n${source}`)}`
const STUBS = {
  mermaid: stub(`export default {
    initialize: () => {},
    parse: async (source) => runtime.parse(source),
    render: (id, source, host) => runtime.render(id, source, host),
  }`),
  dompurify: stub('export default { sanitize: (source) => runtime.clean(source) }'),
}
registerHooks({
  resolve: (specifier, context, nextResolve) =>
    STUBS[specifier] ? { url: STUBS[specifier], shortCircuit: true } : nextResolve(specifier, context),
})

const { bindMermaidHintPersistence, collectMermaidRenderHints, mermaidDiagrams, mermaidRenderHintsCtx } =
  await import('../../app/frontend/editor/mermaid.ts')
const { codeBlockView } = await import('../../app/frontend/editor/code_block_view.ts')
const { renderSoftBreaks } = await import('../../app/frontend/editor/line_breaks.ts')
const { longDocument } = await import('../../app/frontend/editor/long_document.ts')
const { hardbreakSchema } = await import('@milkdown/kit/preset/commonmark')
const { prosePluginsCtx } = await import('@milkdown/kit/core')

const { ctx, parse, schema, serialize, nodeView } = await buildEditor()
const added = async (plugins) => {
  const before = new Set(ctx.get(prosePluginsCtx))
  for (const plugin of plugins) await plugin(ctx)()
  return ctx.get(prosePluginsCtx).filter((plugin) => !before.has(plugin))
}
await import('mermaid') // Loaded before the first drawing asks for it.
const [diagramPlugin] = await added(mermaidDiagrams)
const [longDocumentPlugin] = await added(longDocument)
const document = installDom()

// The rest of the DOM a drawing uses.
const svgIn = (source) => {
  const match = /<svg([^>]*)>([^]*)<\/svg>/.exec(source)
  if (!match) return null
  const svg = document.createElement('svg')
  for (const [, name, value] of match[1].matchAll(/ ([\w-]+)="([^"]*)"/g)) svg.setAttribute(name, value)
  svg.append(match[2])
  return svg
}
Object.defineProperties(HTMLElement.prototype, {
  isConnected: { get() {
    for (let at = this; at; at = at.parentNode) {
      if (at === document.body) return true
      if (!at.parentNode?.childNodes.includes(at)) return false
    }
    return false
  } },
  remove: { value() {
    if (this.parentNode) this.parentNode.childNodes = this.parentNode.childNodes.filter((child) => child !== this)
    this.parentNode = null
  } },
  getBoundingClientRect: { value() { return { height: this.height ?? 0 } } },
  dispatchEvent: { value(event) {
    for (let at = this; at; at = event.bubbles ? at.parentNode : null) EventTarget.prototype.dispatchEvent.call(at, event)
    return true
  } },
})
const plainCreate = document.createElement
document.createElement = (tag) => {
  const element = plainCreate(tag)
  if (tag !== 'template') return element
  return Object.defineProperty(element, 'innerHTML', { set(source) {
    const svg = svgIn(source)
    element.content = { querySelector: (selector) => (selector === 'svg' ? svg : null) }
  } })
}

const PAUSE = 120
const settle = async () => {
  for (let turn = 0; turn < 5; turn += 1) await new Promise((resolve) => { setImmediate(resolve) })
}
const wait = async (ms = PAUSE) => {
  mock.timers.tick(ms)
  await settle()
}

beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout'] })
  document.body = plainCreate('body')
  ctx.set(mermaidRenderHintsCtx.key, {})
  Object.assign(runtime, {
    drawn: [],
    hosts: [],
    parse: () => ({ diagramType: 'flowchart' }),
    render: async (id, source, host) => {
      runtime.drawn.push(source)
      runtime.hosts.push(host.parentNode === document.body)
      return { svg: `<svg>${source}</svg>` }
    },
    clean: (source) => source,
  })
})
afterEach(() => mock.timers.reset())

const FLOW = 'graph TD; A'
const mermaid = (source = FLOW, language = 'mermaid') => `\`\`\`${language}\n${source}\n\`\`\``

// The diagrams of one open document, kept on the page as ProseMirror keeps
// widgets: one whose key is still wanted stays, every other is drawn anew.
function open(markdown, hints = {}) {
  ctx.set(mermaidRenderHintsCtx.key, hints)
  let state = EditorState.create({ doc: parse(markdown), plugins: [diagramPlugin] })
  let shown = []
  const draw = () => {
    const kept = new Map(shown.map((item) => [item.widget.spec.key, item]))
    const wanted = diagramPlugin.props.decorations(state).find()
    shown = wanted.map((widget) => kept.get(widget.spec.key) ?? { widget, figure: widget.type.toDOM() })
    for (const item of kept.values()) {
      if (shown.includes(item)) continue
      item.figure.remove()
      item.widget.spec.destroy()
    }
    shown.forEach(({ figure }) => { if (!figure.isConnected) document.body.append(figure) })
  }
  draw()
  const page = {
    get state() { return state },
    get figures() { return shown.map(({ figure }) => figure) },
    /** Where each diagram stands: the block that follows it. */
    get before() {
      return diagramPlugin.props.decorations(state).find().map(({ from }) => state.doc.nodeAt(from).textContent)
    },
    change: (make) => { state = state.apply(make(state.tr)); draw() },
    type: (text, at) => page.change((tr) => tr.insertText(text, rangeOf(tr.doc, at).to)),
    close: () => shown.splice(0).forEach(({ widget, figure }) => { figure.remove(); widget.spec.destroy() }),
  }
  return page
}
const shows = (figure) => [figure.dataset.state, figure.textContent]
const LOADING = ['loading', 'Rendering diagram…']
const FAILED = ['error', 'Couldn’t render this Mermaid diagram.']

test('a diagram is announced as loading, then drawn after a pause', async () => {
  const { figures: [figure] } = open(mermaid())
  assert.deepEqual(shows(figure), LOADING)
  assert.equal(figure.firstChild.getAttribute('role'), 'status')
  await wait(PAUSE - 1)
  assert.deepEqual([shows(figure), runtime.drawn], [LOADING, []])
  await wait(1)
  assert.deepEqual([shows(figure), runtime.drawn], [['ready', FLOW], [FLOW]])
})

test('only Mermaid code is drawn, above its own source, which stays', () => {
  const markdown = [mermaid('x = 1', 'ruby'), 'graph TD', mermaid('graph A'), mermaid('graph B', 'Mermaid'), mermaid('plain', '')]
  const page = open(markdown.join('\n\n'))
  assert.deepEqual(page.before, ['graph A', 'graph B'])
  assert.ok(serialize(page.state.doc).includes(mermaid('graph A')))
})

test('a drawing is an image with a name, keeping the one its author gave', async () => {
  const named = { plain: '<svg>a</svg>', label: '<svg aria-label="Flow">a</svg>', title: '<svg aria-labelledby="t">a</svg>' }
  runtime.render = async (id, source) => ({ svg: named[source.trim()] })
  const { figures } = open(Object.keys(named).map((source) => mermaid(source)).join('\n\n'))
  await wait()
  assert.deepEqual(
    figures.map(({ firstChild: svg }) => [svg.getAttribute('role'), svg.getAttribute('aria-label')]),
    [['img', 'Mermaid diagram'], ['img', 'Flow'], ['img', null]],
  )
})

const FAILURES = {
  'has no source': { source: '' },
  'is not valid Mermaid': { setup: () => { runtime.parse = () => false } },
  'cannot be drawn': { setup: () => { runtime.render = async () => { throw new Error('no') } } },
  'has nothing left once cleaned': { setup: () => { runtime.clean = () => '' } },
}
for (const [name, { source, setup }] of Object.entries(FAILURES)) test(`a diagram that ${name} says so and gives up its reserved height`, async () => {
  setup?.()
  const hash = open(mermaid(source)).figures[0].dataset.sourceHash
  const { figures: [figure] } = open(mermaid(source), { [hash]: 300 })
  assert.equal(figure.style.minHeight, '300px')
  await wait()
  assert.deepEqual(shows(figure), FAILED)
  assert.equal(figure.style.minHeight, '')
})

test('one diagram failing leaves the others drawn', async () => {
  runtime.parse = (source) => !source.includes('bad')
  const { figures } = open([mermaid('bad'), mermaid('good')].join('\n\n'))
  await wait()
  assert.deepEqual(figures.map(shows), [FAILED, ['ready', 'good']])
})

test('drawing measures in the page and leaves nothing behind, drawn or not', async () => {
  open(mermaid())
  await wait()
  assert.deepEqual(runtime.hosts, [true])
  const { render } = runtime
  runtime.render = async (...args) => { await render(...args); throw new Error('no') }
  const { figures: [failed] } = open(mermaid('graph B'))
  await wait()
  assert.deepEqual(runtime.hosts, [true, true])
  assert.equal(failed.dataset.state, 'error')
  assert.ok(document.body.childNodes.every(({ localName }) => localName === 'figure'))
})

test('editing a source draws it again and leaves the diagram before it alone', async () => {
  const page = open([mermaid('graph A'), mermaid('graph B')].join('\n\n'))
  await wait()
  const [first, second] = page.figures
  page.type('; C', 'graph B')
  assert.equal(page.figures[0], first)
  assert.notEqual(page.figures[1], second)
  assert.deepEqual(shows(page.figures[1]), LOADING)
  await wait()
  assert.deepEqual(page.figures.map(shows), [['ready', 'graph A'], ['ready', 'graph B; C']])
  assert.deepEqual(runtime.drawn, ['graph A', 'graph B', 'graph B; C'])
})

test('typing after a diagram, or moving the cursor, does not draw it again', async () => {
  const page = open(`${mermaid()}\n\nAfter`)
  await wait()
  const [figure] = page.figures
  page.type(' it', 'After')
  page.change((tr) => tr.setSelection(TextSelection.create(tr.doc, 2)))
  assert.deepEqual(page.figures, [figure])
  await wait()
  assert.deepEqual([shows(figure), runtime.drawn], [['ready', FLOW], [FLOW]])
})

test('a diagram stays with its source when text is typed before it', async () => {
  const page = open(`Before\n\n${mermaid()}`)
  page.type(' and longer', 'Before')
  assert.deepEqual(page.before, [FLOW])
  await wait()
  assert.deepEqual(page.figures.map(shows), [['ready', FLOW]])
})

test('a diagram appears and goes as a code block becomes Mermaid and stops being it', () => {
  const page = open(mermaid(FLOW, 'ruby'))
  assert.equal(page.figures.length, 0)
  page.change((tr) => tr.setNodeAttribute(0, 'language', 'mermaid'))
  assert.equal(page.figures.length, 1)
  page.change((tr) => tr.setNodeAttribute(0, 'language', 'ruby'))
  assert.equal(page.figures.length, 0)
})

test('a source edited again before the pause is drawn once, as it ended', async () => {
  const page = open(mermaid('graph A'))
  page.type('B', 'graph A')
  await wait(PAUSE - 1)
  page.type('C', 'graph AB')
  await wait(1)
  assert.deepEqual(runtime.drawn, [])
  await wait()
  assert.deepEqual(runtime.drawn, ['graph ABC'])
})

test('a drawing that finishes after its diagram is gone is not put on the page or measured', async () => {
  let finish
  runtime.render = () => new Promise((resolve) => { finish = resolve })
  const page = open(mermaid())
  const [figure] = page.figures
  let announced = 0
  figure.addEventListener('thinkroom:mermaid-rendered', () => { announced += 1 })
  await wait()
  page.close()
  finish({ svg: '<svg>late</svg>' })
  await settle()
  assert.deepEqual([shows(figure), announced], [LOADING, 0])
})

// The server keys its stored heights with the same hash; its test has the same value.
test('a diagram is known by the hash the server keeps its height under', () => {
  const [figure] = open(mermaid('flowchart LR\n  A --> B')).figures
  assert.equal(figure.dataset.sourceHash, '1op0dzs')
  const [other] = open(mermaid('flowchart LR\n  A --> C')).figures
  assert.notEqual(other.dataset.sourceHash, '1op0dzs')
})

test('a known height is held from the first paint through the drawing, for its own source', async () => {
  const { figures } = open([mermaid('flowchart LR\n  A --> B'), mermaid('graph B')].join('\n\n'), { '1op0dzs': 421 })
  assert.deepEqual(figures.map(({ style }) => style.minHeight ?? ''), ['421px', ''])
  await wait()
  assert.equal(figures[0].style.minHeight, '421px')
})

for (const bad of [0, -5, '421', null]) test(`a stored height of ${JSON.stringify(bad)} reserves nothing`, () => {
  const { figures: [figure] } = open(mermaid('flowchart LR\n  A --> B'), { '1op0dzs': bad })
  assert.equal(figure.style.minHeight ?? '', '')
})

test('only drawn diagrams with a height are measured, to the pixel', async () => {
  runtime.parse = (source) => !source.includes('bad')
  const { figures } = open(['graph A', 'bad', 'graph hidden'].map((source) => mermaid(source)).join('\n\n'))
  figures.forEach((figure, index) => { figure.height = [120.6, 40, 0][index] })
  assert.deepEqual(collectMermaidRenderHints(document.body), {})
  await wait()
  assert.deepEqual(collectMermaidRenderHints(document.body), { [figures[0].dataset.sourceHash]: 121 })
})

test('a new height is saved once, and a height the server has is not sent again', async () => {
  let saves = 0
  const bind = (known) => bindMermaidHintPersistence(document.body, known, () => { saves += 1 })
  const unbind = bind({ '1op0dzs': 100 })
  const draw = async (height) => {
    const page = open(mermaid('flowchart LR\n  A --> B'))
    page.figures[0].height = height
    await wait()
    page.close()
    return saves
  }
  assert.equal(await draw(100), 0)
  assert.equal(await draw(130), 1)
  assert.equal(await draw(130), 1)
  assert.equal(await draw(100), 2)
  unbind()
  assert.equal(await draw(300), 2)
  bind(undefined)
  assert.equal(await draw(300), 3)
})

// --- Code blocks ---

await codeBlockView(ctx)()
const code = (text, language = '') => schema.nodes.code_block.create({ language }, text ? schema.text(text) : null)
function shownCode(node) {
  const view = nodeView('code_block')(node)
  new DOMSerializer(
    DOMSerializer.nodesFromSchema(schema), DOMSerializer.marksFromSchema(schema),
  ).serializeFragment(node.content, { document }, view.contentDOM)
  return view
}

for (const language of ['ruby', '']) test(`a code block ${language ? 'in a language' : 'in none'} is shown as it is copied`, () => {
  const node = code('a < b\n  c', language)
  const copied = DOMSerializer.fromSchema(schema).serializeNode(node, { document })
  const { dom, contentDOM } = shownCode(node)
  assert.equal(dom.localName, 'pre')
  assert.equal(contentDOM.textContent, 'a < b\n  c')
  assert.equal(dom.textContent, copied.textContent)
  assert.equal(dom.getAttribute('data-language') ?? '', language)
  assert.equal(copied.getAttribute('data-language') ?? '', language)
})

test('a code block follows its language, in the same element', () => {
  const view = shownCode(code('x = 1', 'ruby'))
  assert.equal(view.update(code('x = 1', 'json')), true)
  assert.equal(view.dom.dataset.language, 'json')
  assert.equal(view.update(code('x = 1')), true)
  assert.equal(view.dom.hasAttribute('data-language'), false)
  assert.equal(view.update(schema.nodes.paragraph.create()), false)
})

test('typing in a code block changes none of its attributes', () => {
  const view = shownCode(code('x', 'ruby'))
  const writes = []
  for (const element of [view.dom, view.contentDOM]) {
    for (const name of ['setAttribute', 'removeAttribute']) element[name] = (...args) => writes.push([name, ...args])
  }
  view.update(code('xy', 'ruby'))
  assert.deepEqual(writes, [])
  view.update(code('xy', 'json'))
  assert.deepEqual(writes, [['setAttribute', 'data-language', 'json']])
})

test('changes to code and the selection are read as edits, controls drawn over it are not', () => {
  const { dom, contentDOM, ignoreMutation } = shownCode(code('x = 1', 'ruby'))
  const handle = document.createElement('div')
  dom.append(handle)
  const ignored = (type, target) => ignoreMutation({ type, target })
  assert.equal(ignored('characterData', contentDOM.firstChild), false)
  assert.equal(ignored('childList', contentDOM), false)
  assert.equal(ignored('selection', handle), false)
  assert.equal(ignored('childList', dom), true)
  assert.equal(ignored('attributes', handle), true)
})

// --- Line breaks ---

renderSoftBreaks(ctx)
// The schema the editor would have built with the change in place.
const broken = new Schema({
  nodes: schema.spec.nodes.update('hardbreak', ctx.get(hardbreakSchema.key)(ctx)), marks: schema.spec.marks,
})
const toDom = (markdown) => {
  const container = document.createElement('div')
  const doc = broken.nodeFromJSON(parse(markdown).toJSON())
  DOMSerializer.fromSchema(broken).serializeFragment(doc.content, { document }, container)
  return container
}

test('a line in the source is a line on the page, soft or hard', () => {
  for (const markdown of ['Date: May\nSource: me', 'Date: May\\\nSource: me']) {
    const [paragraph] = toDom(markdown).childNodes
    assert.deepEqual(
      paragraph.childNodes.map((node) => node.localName ?? node.textContent), ['Date: May', 'br', 'Source: me'], markdown,
    )
  }
})

for (const markdown of ['Date: May\nSource: me\n', 'Date: May\\\nSource: me\n']) {
  test(`${markdown.includes('\\') ? 'a hard' : 'a soft'} break copied from the page is the same break where it is pasted`, () => {
    const pasted = DOMParser.fromSchema(broken).parse(toDom(markdown))
    assert.equal(serialize(schema.nodeFromJSON(pasted.toJSON())), markdown)
  })
}

// --- Long documents ---

test('a document is marked long from 150 blocks on, and only while it has them', () => {
  const classes = (state) => longDocumentPlugin.props.attributes(state).class
  const state = EditorState.create({ doc: parse(Array(150).fill('Text').join('\n\n')), plugins: [longDocumentPlugin] })
  assert.equal(classes(state), 'is-long-document')
  const shorter = state.apply(state.tr.delete(0, state.doc.firstChild.nodeSize))
  assert.equal(shorter.doc.childCount, 149)
  assert.equal(classes(shorter), undefined)
})

test('a document is long by its own blocks, not by what is inside them', () => {
  const list = Array(200).fill('- item').join('\n')
  const state = EditorState.create({ doc: parse(list), plugins: [longDocumentPlugin] })
  assert.deepEqual(longDocumentPlugin.props.attributes(state), {})
})
