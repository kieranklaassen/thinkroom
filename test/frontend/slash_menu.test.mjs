import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import test, { afterEach, beforeEach, mock } from 'node:test'
import { fileURLToPath } from 'node:url'
import { Schema } from '@milkdown/kit/prose/model'
import { EditorState, TextSelection } from '@milkdown/kit/prose/state'
import ts from 'typescript'

const runtime = (globalThis.slashMenu = {})
const stub = (source) => `data:text/javascript,${encodeURIComponent(`const runtime = globalThis.slashMenu\n${source}`)}`
// Milkdown's own provider decides when the menu shows; only placement is left out.
const STUBS = {
  './sketch': stub('export const sketchControlsCtx = { key: "sketch" }'),
  '@floating-ui/dom': stub(`
    export const computePosition = async () => ({ x: 0, y: 0 })
    export const flip = () => ({})
    export const offset = flip
  `),
}
registerHooks({
  resolve: (specifier, context, nextResolve) => (STUBS[specifier]
    ? { url: STUBS[specifier], shortCircuit: true }
    : nextResolve(specifier, context)),
  // Node cannot strip the types of a class whose constructor declares its fields.
  load(url, context, nextLoad) {
    if (!url.endsWith('slash_menu.ts')) return nextLoad(url, context)
    const { outputText } = ts.transpileModule(readFileSync(fileURLToPath(url), 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    })
    return { format: 'module', source: outputText, shortCircuit: true }
  },
})
const { configureSlashMenu } = await import('../../app/frontend/editor/slash_menu.ts')

// As much of the DOM as the menu uses.
class FakeElement {
  constructor() {
    Object.assign(this, { className: '', children: [], attributes: {}, dataset: {}, style: {}, listeners: {}, textContent: '' })
    this.classList = { add: (name) => { this.className += ` ${name}` } }
  }
  append(...children) { this.children.push(...children) }
  appendChild(child) { this.append(child) }
  replaceChildren(...children) { this.children = children }
  contains() { return false }
  remove() { runtime.removed += 1 }
  setAttribute(name, value) { this.attributes[name] = value }
  removeAttribute(name) { delete this.attributes[name] }
  addEventListener(type, handler) { this.listeners[type] = handler }
  querySelector() { return { scrollIntoView() {} } }
}
beforeEach(() => {
  Object.assign(runtime, { removed: 0, sketches: 0, canSketch: true })
  // Set after the imports: ProseMirror reads a document it finds while loading.
  globalThis.document = { createElement: () => new FakeElement(), activeElement: null }
  mock.timers.enable({ apis: ['setTimeout', 'Date'] })
})
afterEach(() => mock.timers.reset())

const NODES = {
  doc: { content: 'block+' },
  paragraph: { group: 'block', content: 'text*' },
  heading: { group: 'block', content: 'text*', attrs: { level: { default: 1 } } },
  blockquote: { group: 'block', content: 'block+' },
  bullet_list: { group: 'block', content: 'list_item+' },
  ordered_list: { group: 'block', content: 'list_item+', attrs: { order: { default: 1 } } },
  list_item: { content: 'paragraph block*', attrs: { checked: { default: null } } },
  code_block: { group: 'block', content: 'text*', attrs: { language: { default: '' } } },
  hr: { group: 'block' },
  text: {},
}
const fullSchema = new Schema({ nodes: NODES })

// An editor with a paragraph above, the block being written, and one below.
function open({ schema = fullSchema } = {}) {
  let spec
  document.body = new FakeElement()
  configureSlashMenu({
    set: (_key, value) => { spec = value },
    get: () => ({ insert: () => { runtime.sketches += 1 }, enabled: () => runtime.canSketch }),
  })
  const block = (type, text) => schema.node(type, null, text ? schema.text(text) : null)
  const view = {
    state: EditorState.create({
      doc: schema.node('doc', null, [block('paragraph', 'Above'), block('paragraph'), block('paragraph', 'Below')]),
    }),
    editable: true, composing: false, focused: 0,
    hasFocus: () => true,
    focus: () => { view.focused += 1 },
    dispatch(tr) {
      view.state = view.state.apply(tr)
      pluginView.update(view)
    },
  }
  const pluginView = spec.view(view)
  const menu = () => document.body.children[0]
  const caret = (pos) => view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos)))
  caret(8)
  const editor = {
    view,
    menu,
    settle: () => mock.timers.tick(1),
    type(text) {
      view.dispatch(view.state.tr.insertText(text))
      editor.settle()
    },
    select(from, to) {
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from, to)))
      editor.settle()
    },
    /** Presses a key and says whether the menu took it. */
    press: (key) => spec.props.handleKeyDown(view, { key }),
    shown: () => menu()?.attributes['data-visible'] === 'true',
    rows: () => menu().children.filter((row) => row.attributes.role === 'option'),
    row: (label) => editor.rows().find((row) => editor.labelOf(row) === label),
    labelOf: (row) => row.children[1].children[0].textContent,
    labels: () => editor.rows().map(editor.labelOf),
    highlighted: () => editor.rows().filter((row) => row.attributes['aria-selected'] === 'true').map(editor.labelOf),
    pick(label) {
      editor.type('/')
      assert.equal(editor.shown(), true, label)
      let prevented = false
      editor.row(label).listeners.pointerdown({ preventDefault: () => { prevented = true } })
      editor.settle()
      return prevented
    },
    blocks: () => JSON.parse(JSON.stringify(view.state.doc)).content,
    leave: () => pluginView.destroy(),
  }
  return editor
}
const paragraph = (text) => ({ type: 'paragraph', ...(text && { content: [{ type: 'text', text }] }) })
const around = (...blocks) => [paragraph('Above'), ...blocks, paragraph('Below')]
const item = (checked) => ({ type: 'list_item', attrs: { checked }, content: [paragraph()] })

const RESULTS = [
  ['Text', paragraph()],
  ['Heading 1', { type: 'heading', attrs: { level: 1 } }],
  ['Heading 2', { type: 'heading', attrs: { level: 2 } }],
  ['Heading 3', { type: 'heading', attrs: { level: 3 } }],
  ['Bulleted list', { type: 'bullet_list', content: [item(null)] }],
  ['Numbered list', { type: 'ordered_list', attrs: { order: 1 }, content: [item(null)] }],
  ['To-do list', { type: 'bullet_list', content: [item(false)] }],
  ['Quote', { type: 'blockquote', content: [paragraph()] }],
  ['Code block', { type: 'code_block', attrs: { language: '' } }],
  ['Mermaid diagram', { type: 'code_block', attrs: { language: 'mermaid' } }],
]
test('each choice replaces the command, and only the command, with its block', () => {
  for (const [label, block] of RESULTS) {
    const editor = open()
    editor.pick(label)
    assert.deepEqual(editor.blocks(), around(block), label)
    editor.type('next')
    assert.equal(editor.view.state.doc.textBetween(0, editor.view.state.doc.content.size, '|', '-'), 'Above|next|Below', label)
  }
})

test('a divider leaves a paragraph to go on writing in', () => {
  const editor = open()
  editor.pick('Divider')
  editor.type('next')
  assert.deepEqual(editor.blocks(), around({ type: 'hr' }, paragraph('next')))
})

test('a heading turns into a list item rather than staying a heading', () => {
  const editor = open()
  editor.pick('Heading 2')
  editor.pick('Bulleted list')
  assert.deepEqual(editor.blocks(), around({ type: 'bullet_list', content: [item(null)] }))
})

test('Enter takes the filtered choice together with everything typed to find it', () => {
  const editor = open()
  editor.type('/Todo ')
  assert.deepEqual(editor.labels(), ['To-do list'])
  assert.equal(editor.press('Enter'), true)
  assert.deepEqual(editor.blocks(), around({ type: 'bullet_list', content: [item(false)] }))
  assert.equal(editor.view.focused, 1)
})

test('a sketch takes the place of its command, and is offered only where it can be drawn', () => {
  const editor = open()
  editor.pick('Sketch')
  assert.deepEqual([runtime.sketches, editor.blocks()], [1, around(paragraph())])
  runtime.canSketch = false
  editor.type('/')
  assert.equal(editor.row('Sketch'), undefined)
  assert.ok(editor.row('Text'))
})

test('a block the schema lacks is not offered', () => {
  const { hr, blockquote, ...nodes } = NODES
  assert.ok(hr && blockquote)
  const editor = open({ schema: new Schema({ nodes }) })
  editor.type('/')
  assert.deepEqual([editor.row('Divider'), editor.row('Quote')], [undefined, undefined])
  assert.ok(editor.row('Code block'))
})

test('writing that only contains a slash keeps the menu shut and the keys for the editor', () => {
  const untouched = (editor) => {
    const before = editor.blocks()
    assert.equal(editor.shown(), false)
    for (const key of ['Enter', 'ArrowDown', 'ArrowUp', 'Escape']) assert.equal(editor.press(key), false, key)
    assert.deepEqual(editor.blocks(), before)
  }
  const inside = open()
  inside.type('and/or')
  untouched(inside)

  const code = open()
  code.pick('Code block')
  code.type('/h')
  untouched(code)

  const selected = open()
  selected.type('/quote')
  assert.equal(selected.shown(), true)
  selected.select(8, 14)
  untouched(selected)

  const beforeEnd = open()
  beforeEnd.type('/quote')
  beforeEnd.select(13, 13)
  untouched(beforeEnd)

  const elsewhere = open()
  elsewhere.type('/quote')
  elsewhere.select(1, 1)
  untouched(elsewhere)
})

test('a reader who cannot edit gets no menu', () => {
  const editor = open()
  editor.view.editable = false
  editor.type('/')
  assert.equal(editor.shown(), false)
})

test('when nothing matches, Enter is the editor\'s and the text stays', () => {
  const editor = open()
  editor.type('/usr/local')
  assert.equal(editor.shown(), true)
  assert.deepEqual([editor.labels(), editor.menu().children[0].textContent], [[], 'No matching blocks'])
  assert.equal(editor.press('Enter'), false)
  assert.deepEqual(editor.blocks(), around(paragraph('/usr/local')))
})

test('Escape closes the menu and leaves the text', () => {
  const editor = open()
  editor.type('/h')
  assert.equal(editor.press('Escape'), true)
  assert.equal(editor.shown(), false)
  assert.equal(editor.press('Enter'), false)
  assert.deepEqual(editor.blocks(), around(paragraph('/h')))
})

test('the arrows go round the choices, and Enter takes the highlighted one', () => {
  const editor = open()
  editor.type('/')
  const all = editor.labels()
  assert.deepEqual(editor.highlighted(), [all[0]])
  editor.press('ArrowUp')
  assert.deepEqual(editor.highlighted(), [all.at(-1)])
  editor.press('ArrowDown')
  editor.press('ArrowDown')
  assert.deepEqual(editor.highlighted(), [all[1]])
  while (editor.highlighted()[0] !== 'Heading 1') {
    editor.press('ArrowDown')
    assert.notDeepEqual(editor.highlighted(), [all[0]])
  }
  editor.press('Enter')
  assert.deepEqual(editor.blocks(), around({ type: 'heading', attrs: { level: 1 } }))
})

test('a highlighted choice stays highlighted while typing narrows the list, and Enter takes it', () => {
  const editor = open()
  editor.type('/')
  editor.row('Heading 3').listeners.pointerenter()
  editor.type('head')
  assert.deepEqual(editor.highlighted(), ['Heading 3'])
  editor.press('Enter')
  assert.deepEqual(editor.blocks(), around({ type: 'heading', attrs: { level: 3 } }))
})

test('a press on a choice does not take the caret out of the document', () => {
  assert.equal(open().pick('Quote'), true)
})

test('a later change that moves nothing does not stop the menu from opening', () => {
  const editor = open()
  editor.view.dispatch(editor.view.state.tr.insertText('/'))
  editor.view.dispatch(editor.view.state.tr.setMeta('decorations', true))
  editor.settle()
  assert.equal(editor.shown(), true)
})

test('an editor that closes takes its menu with it', () => {
  const editor = open()
  editor.view.dispatch(editor.view.state.tr.insertText('/'))
  editor.leave()
  editor.settle()
  assert.deepEqual([runtime.removed, editor.shown()], [1, false])
})
