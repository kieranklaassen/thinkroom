import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'
import path from 'node:path'
import test, { mock } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { enableSuggestChanges, suggestChanges, withSuggestChanges } from '@handlewithcare/prosemirror-suggest-changes'
import { Clock, Container, Ctx } from '@milkdown/kit/ctx'
import {
  commands,
  config,
  Editor,
  editorState,
  editorViewCtx,
  init,
  keymap,
  parser,
  parserCtx,
  pasteRule,
  schema,
  schemaCtx,
  serializer,
  SerializerReady,
} from '@milkdown/kit/core'
import { history, undo } from '@milkdown/kit/prose/history'
import { EditorState } from '@milkdown/kit/prose/state'
import { $markSchema } from '@milkdown/kit/utils'
import { ySyncPluginKey } from 'y-prosemirror'

// Reading and writing HTML needs a browser's DOM.
const stub = (source) => `data:text/javascript,${encodeURIComponent(source)}`
const STUBS = {
  './provenance': stub('export const SKIP_PROVENANCE = "skip-provenance"'),
  './document_format': stub(`
    export const sourceParser = (_format, markdownParser) => markdownParser
    export const serializeHtml = (doc) => '<html>' + doc.textContent
  `),
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/editor/replace_document.ts') && STUBS[specifier]) {
      return { url: STUBS[specifier], shortCircuit: true }
    }
    if (/^\.\.?\//.test(specifier) && context.parentURL?.startsWith('file:')) {
      const file = `${path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier)}.ts`
      if (existsSync(file)) return { url: pathToFileURL(file).href, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
})

// Milkdown's timers signal each other through window events.
const events = new EventTarget()
for (const name of ['addEventListener', 'removeEventListener', 'dispatchEvent']) {
  globalThis[name] ??= events[name].bind(events)
}

const { markdownPresets } = await import('../../app/frontend/editor/schema_attributes.ts')
const { documentSizeGuard, documentSizeGuardCtx, MAX_DOCUMENT_SIZE } = await import('../../app/frontend/editor/document_size_guard.ts')
const { deletionSchema, insertionSchema, modificationSchema } = await import('../../app/frontend/editor/suggest_changes/marks.ts')
const { suggestParse, suggestStringify } = await import('../../app/frontend/editor/suggest_changes/remark.ts')
const { isEmptyDocument, replaceDocumentContent } = await import('../../app/frontend/editor/replace_document.ts')

const provenanceMark = $markSchema('provenance', () => ({
  attrs: { kind: {}, author: {}, state: {} },
  parseMarkdown: { match: () => false, runner: () => {} },
  toMarkdown: { match: () => false, runner: () => {} },
}))

// The editor's parser, serializer and schema; its view is the test's, so no DOM.
async function buildMarkdown() {
  const ctx = new Ctx(new Container(), new Clock())
  const editor = Editor.make()
  const core = [schema, parser, serializer, commands, keymap, pasteRule, editorState]
  const marks = [provenanceMark, insertionSchema, deletionSchema, modificationSchema, suggestParse, suggestStringify].flat()
  const plugins = [...core, init(editor), config(async () => {}), ...markdownPresets, ...marks]
  plugins.map((plugin) => plugin(ctx)).forEach((runner) => void runner?.())
  await ctx.wait(SerializerReady)
  ctx.inject(editorViewCtx)
  ctx.inject(documentSizeGuardCtx.key)
  return { ctx, parse: ctx.get(parserCtx), schema: ctx.get(schemaCtx) }
}
// Milkdown's own timeouts would keep the process open for seconds.
mock.timers.enable({ apis: ['setTimeout'] })
const markdown = await buildMarkdown()
const [, sizeGuard] = documentSizeGuard
await sizeGuard(markdown.ctx)()
mock.timers.reset()

function open(source, { limit = MAX_DOCUMENT_SIZE, plugins = [], dispatch } = {}) {
  const view = {
    state: EditorState.create({ doc: markdown.parse(source), plugins }),
    updateState(state) { view.state = state },
    dispatch: dispatch ?? ((tr) => view.updateState(view.state.apply(tr))),
  }
  const replace = (next, format = 'markdown') => {
    markdown.ctx.set(editorViewCtx, view)
    markdown.ctx.set(documentSizeGuardCtx.key, { onRefused: null, limit })
    return replaceDocumentContent({ action: (run) => run(markdown.ctx) }, { source: next, format, author: 'Scout' })
  }
  return { view, replace }
}
const blocks = ({ state }) => state.doc.children.map((node) => [node.type.name, node.textContent])
// Which tracked changes are left in the document, on text and on whole blocks.
const tracked = ({ state }) => {
  const names = new Set()
  state.doc.descendants((node) => node.marks.forEach(({ type }) => names.add(type.name)))
  names.delete('provenance')
  return [...names]
}

test('a replacement that would show nothing is refused and leaves the document alone', () => {
  const { paragraph, hardbreak } = markdown.schema.nodes
  const onlyBreaks = markdown.schema.node('doc', null, [paragraph.create(null, hardbreak.create())])
  for (const empty of [onlyBreaks, markdown.parse(' \n\n ')]) {
    assert.equal(isEmptyDocument(empty), true)
  }
  const { view, replace } = open('Old words.')
  const before = view.state
  assert.deepEqual(replace('\n \n'), { error: 'empty' })
  assert.equal(view.state, before)
})

test('a replacement with something to show but no words is accepted', () => {
  for (const [source, shown] of [
    ['![](https://example.com/a.png)', 'paragraph'], ['***', 'hr'], ['```\n```', 'code_block'],
  ]) {
    const { view, replace } = open('Old words.')
    assert.ok('previous' in replace(source), source)
    assert.deepEqual(blocks(view).map(([type]) => type), [shown])
  }
})

test('a replacement over the size limit is refused and leaves the document alone', () => {
  const { view, replace } = open('Old words.', { limit: 30 })
  const before = view.state
  assert.deepEqual(replace('x'.repeat(40)), { error: 'too_large' })
  assert.equal(view.state, before)
  assert.ok('previous' in replace('Short.'))
  assert.deepEqual(blocks(view), [['paragraph', 'Short.']])
})

test('the previous document comes back in its own format', () => {
  const source = '# Old title\n\nOld **words**.\n'
  assert.equal(open(source).replace('New.').previous, source)
  assert.equal(open(source).replace('New.', 'html').previous, '<html>Old titleOld words.')
})

test('the writer can undo a replacement', () => {
  const { view, replace } = open('Old words.', { plugins: [history()] })
  const before = view.state.doc
  replace('# New\n\nOther words.')
  assert.deepEqual(blocks(view), [['heading', 'New'], ['paragraph', 'Other words.']])
  assert.equal(undo(view.state, view.dispatch), true)
  assert.ok(view.state.doc.eq(before))
})

test('a replacement while suggesting is not turned into tracked changes', () => {
  let id = 0
  const { view, replace } = open('Old words.', { plugins: [suggestChanges()], dispatch: withSuggestChanges(undefined, () => `s${++id}`) })
  enableSuggestChanges(view.state, view.dispatch.bind(view))
  // The mode is on: an ordinary edit is tracked.
  view.dispatch(view.state.tr.insertText('New ', 1))
  assert.deepEqual(tracked(view), ['insertion'])
  replace('Other words.')
  assert.deepEqual(blocks(view), [['paragraph', 'Other words.']])
  assert.deepEqual(tracked(view), [])
})

test('tracked changes in the new source become its plain text', () => {
  const { view, replace } = open('Old words.')
  const source = 'Keep <del data-suggestion-id="a">this</del><ins data-suggestion-id="b">that</ins>.'
  assert.notDeepEqual(tracked({ state: { doc: markdown.parse(source) } }), [])
  replace(source)
  assert.deepEqual(blocks(view), [['paragraph', 'Keep thisthat.']])
  assert.deepEqual(tracked(view), [])
})

// --- The size guard on every other edit, with room for 20.

function guarded(source, { listen = true } = {}) {
  const refused = []
  markdown.ctx.set(documentSizeGuardCtx.key, { onRefused: listen ? (info) => refused.push(info) : null, limit: 20 })
  const { view } = open(source, { plugins: [sizeGuard.plugin()] })
  return { view, refused, type: (text, pos = 1) => view.dispatch(view.state.tr.insertText(text, pos)) }
}

test('an edit that takes the document over its limit is refused, and the writer is told by how much', () => {
  const { view, refused, type } = guarded('Words.')
  type('x'.repeat(12))
  assert.equal(view.state.doc.content.size, 20)
  const before = view.state
  type('y')
  assert.equal(view.state.doc, before.doc)
  assert.deepEqual(refused, [{ size: 21, limit: 20 }])
})

test('an edit is refused also while nobody is there to be told', () => {
  const { view, type } = guarded('Words.', { listen: false })
  type('x'.repeat(40))
  assert.deepEqual(blocks(view), [['paragraph', 'Words.']])
})

test('a document over its limit can be moved in, kept as long and cut, but not grown', () => {
  const { view, refused, type } = guarded('x'.repeat(40))
  const size = () => view.state.doc.content.size
  view.dispatch(view.state.tr.setMeta('anything', true))
  view.dispatch(view.state.tr.replaceWith(1, 2, markdown.schema.text('y')))
  assert.equal(view.state.doc.textContent[0], 'y')
  view.dispatch(view.state.tr.delete(1, 5))
  assert.deepEqual([size(), refused], [38, []])
  type('z')
  assert.deepEqual([size(), refused], [38, [{ size: 39, limit: 20 }]])
})

test('another person\'s edit is never refused', () => {
  const { view, refused } = guarded('Words.')
  view.dispatch(view.state.tr.insertText('x'.repeat(40), 1).setMeta(ySyncPluginKey, { isChangeOrigin: true }))
  assert.deepEqual(blocks(view), [['paragraph', `${'x'.repeat(40)}Words.`]])
  assert.deepEqual(refused, [])
})
