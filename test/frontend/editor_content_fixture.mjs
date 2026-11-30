// Shared by the editor content tests: the real Markdown parser, serializer and
// schema the document editor builds, and as much of the DOM as they use.
import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const runtime = (globalThis.editorContent = { renderSketch: null })
const stub = (source) => `data:text/javascript,${encodeURIComponent(source)}`
const isApp = (url) => /\/app\/frontend\/.*\.ts$/.test(url)
registerHooks({
  resolve(specifier, context, nextResolve) {
    // Excalidraw only runs in a browser; a test says what it draws.
    if (specifier === './sketch/export') {
      return { url: stub('export const sketchToSvg = (scene) => globalThis.editorContent.renderSketch(scene)'), shortCircuit: true }
    }
    if (/^\.\.?\//.test(specifier) && context.parentURL && isApp(context.parentURL)) {
      const base = path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier)
      const file = [`${base}.ts`, path.join(base, 'index.ts')].find(existsSync)
      if (file) return { url: pathToFileURL(file).href, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
})

// Milkdown's timers signal each other through window events.
const events = new EventTarget()
for (const name of ['addEventListener', 'removeEventListener', 'dispatchEvent']) {
  globalThis[name] ??= events[name].bind(events)
}

const editorModule = (file) => import(`../../app/frontend/editor/${file}`)
const core = await import('@milkdown/kit/core')
const { Clock, Container, Ctx } = await import('@milkdown/kit/ctx')
const { EditorState } = await import('@milkdown/kit/prose/state')
const { markdownPresets } = await editorModule('schema_attributes.ts')
const { frontmatter } = await editorModule('frontmatter/index.ts')
const { interactiveTaskListItems } = await editorModule('task_list_items.ts')
const { provenance } = await editorModule('provenance/index.ts')
const { textHighlighter } = await editorModule('text_highlighter/index.ts')
const { sketchSchemaPlugins } = await editorModule('sketch/schema.ts')
const { suggestChangesMarks } = await editorModule('suggest_changes/index.ts')

/** The editor's content plugins, up to but not including its view. */
export async function buildEditor() {
  const ctx = new Ctx(new Container(), new Clock())
  ctx.inject(core.editorViewOptionsCtx, {})
  ctx.inject(core.editorViewCtx, {})
  const { schema, parser, serializer, commands, keymap, pasteRule, editorState, init, config, Editor } = core
  const features = [
    markdownPresets, interactiveTaskListItems, provenance, textHighlighter, frontmatter, sketchSchemaPlugins,
    suggestChangesMarks,
  ].flat()
  const plugins = [
    schema, parser, serializer, commands, keymap, pasteRule, editorState, init(Editor.make()), config(async () => {}),
    ...features,
  ]
  // Milkdown leaves a timeout running for every step it waited for, which would keep the test process alive.
  const timeouts = []
  const { setTimeout } = globalThis
  globalThis.setTimeout = (...args) => timeouts[timeouts.push(setTimeout(...args)) - 1]
  try {
    const running = Promise.all(plugins.map((plugin) => plugin(ctx)).map((runner) => runner?.()))
    // The state, which needs no view, is the last thing the editor builds here.
    await Promise.race([ctx.wait(core.EditorStateReady), running])
  } finally {
    globalThis.setTimeout = setTimeout
    timeouts.forEach((timeout) => timeout.unref())
  }
  const parse = ctx.get(core.parserCtx)
  return {
    ctx,
    parse,
    schema: ctx.get(core.schemaCtx),
    serialize: ctx.get(core.serializerCtx),
    roundTrip: (markdown) => ctx.get(core.serializerCtx)(parse(markdown)),
    createState: (doc, plugins = ctx.get(core.prosePluginsCtx)) => EditorState.create({ doc, plugins }),
    nodeView: (name) => ctx.get(core.nodeViewCtx).find(([id]) => id === name)[1],
    editor: { action: (run) => run(ctx) },
  }
}

/** The selection from the start of `first` to the end of `last`, as positions. */
export function rangeOf(doc, first, last = first) {
  let from = null
  let to = null
  doc.descendants((node, pos) => {
    if (!node.isText) return
    if (from === null && node.text.includes(first)) from = pos + node.text.indexOf(first)
    if (node.text.includes(last)) to = pos + node.text.indexOf(last) + last.length
  })
  if (from === null || to === null) throw new Error(`no text ${first}..${last}`)
  return { from, to }
}

/** Every run of text with the names of its marks, in document order. */
export function textRuns(doc) {
  const runs = []
  doc.descendants((node) => {
    if (node.isText) runs.push([node.text, ...node.marks.map((mark) => mark.type.name)])
  })
  return runs
}

const escapeText = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const escapeAttribute = (text) => escapeText(text).replace(/"/g, '&quot;')
const dashed = (key) => `data-${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`

class FakeNode extends EventTarget {
  constructor(nodeType, nodeName) {
    super()
    Object.assign(this, { nodeType, nodeName, childNodes: [], parentNode: null })
  }
  get firstChild() { return this.childNodes[0] ?? null }
  get nextSibling() { return this.#sibling(1) }
  get previousSibling() { return this.#sibling(-1) }
  #sibling(by) {
    const siblings = this.parentNode?.childNodes ?? []
    return siblings[siblings.indexOf(this) + by] ?? null
  }
  get textContent() {
    return this.nodeType === 3 ? this.nodeValue : this.childNodes.map((child) => child.textContent).join('')
  }
  set textContent(text) { this.replaceChildren(...(text === '' ? [] : [text])) }
  appendChild(child) { this.append(child); return child }
  append(...children) {
    for (const child of children) {
      const node = typeof child === 'string' ? fakeText(child) : child
      node.parentNode = this
      this.childNodes.push(node)
    }
  }
  replaceChildren(...children) { this.childNodes = []; this.append(...children) }
  contains(node) {
    for (let at = node; at; at = at.parentNode) if (at === this) return true
    return false
  }
  get innerHTML() { return this.childNodes.map((child) => child.outerHTML).join('') }
  get outerHTML() { return escapeText(this.nodeValue) }
}
class FakeElement extends FakeNode {
  constructor(tag) {
    super(1, tag.toUpperCase())
    this.localName = tag
    this.attributeMap = new Map()
    this.dataset = new Proxy({}, {
      get: (_, key) => this.attributeMap.get(dashed(key)),
      set: (_, key, value) => { this.setAttribute(dashed(key), value); return true },
      deleteProperty: (_, key) => { this.removeAttribute(dashed(key)); return true },
    })
    this.classList = { add: (name) => this.setAttribute('class', [this.className, name].filter(Boolean).join(' ')) }
    this.style = { cssText: '', length: 0 }
  }
  get className() { return this.getAttribute('class') ?? '' }
  set className(name) { this.setAttribute('class', name) }
  hasAttribute(name) { return this.attributeMap.has(name) }
  getAttribute(name) { return this.attributeMap.get(name) ?? null }
  setAttribute(name, value) { this.attributeMap.set(name, String(value)) }
  removeAttribute(name) { this.attributeMap.delete(name) }
  // Selectors here name a tag, a class or attributes; nothing combines them.
  matches(selector) {
    return selector.split(',').some((part) => {
      const [, tag, rest] = /^([a-z0-9]*)(.*)$/i.exec(part.trim())
      if (tag && tag !== this.localName) return false
      const tests = [...rest.matchAll(/\.([\w-]+)|\[([\w-]+)(?:="?([^"\]]*)"?)?\]/g)]
      if (tests.map(([text]) => text).join('') !== rest) throw new Error(`unsupported selector ${selector}`)
      return tests.every(([, name, attribute, value]) => (name
        ? this.className.split(' ').includes(name)
        : this.hasAttribute(attribute) && (value === undefined || this.getAttribute(attribute) === value)))
    })
  }
  querySelectorAll(selector) {
    return this.childNodes.flatMap((child) => (child instanceof FakeElement
      ? [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]
      : []))
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null }
  cloneNode(deep = false) {
    const copy = new FakeElement(this.localName)
    this.attributeMap.forEach((value, name) => copy.setAttribute(name, value))
    if (deep) copy.append(...this.childNodes.map((child) => (child.nodeType === 3 ? fakeText(child.nodeValue) : child.cloneNode(true))))
    return copy
  }
  get outerHTML() {
    const attributes = [...this.attributeMap].map(([name, value]) => ` ${name}="${escapeAttribute(value)}"`).join('')
    return `<${this.localName}${attributes}>${this.innerHTML}</${this.localName}>`
  }
}
const fakeText = (text) => Object.assign(new FakeNode(3, '#text'), { nodeValue: text })
const fakeDocument = Object.assign(new EventTarget(), {
  createElement: (tag) => new FakeElement(tag),
  createElementNS: (_namespace, tag) => new FakeElement(tag),
  createTextNode: fakeText,
  createDocumentFragment: () => new FakeNode(11, '#document-fragment'),
})

/** Call once the modules under test have loaded: ProseMirror reads a document it finds while loading. */
export function installDom() {
  Object.assign(globalThis, {
    document: fakeDocument, window: { document: fakeDocument }, HTMLElement: FakeElement, Node: FakeNode,
  })
  return fakeDocument
}

export const setSketchRenderer = (render) => { runtime.renderSketch = render }
