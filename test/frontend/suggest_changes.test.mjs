import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'
import path from 'node:path'
import test, { mock } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { disableSuggestChanges, enableSuggestChanges, suggestChangesKey } from '@handlewithcare/prosemirror-suggest-changes'
import { Clock, Container, Ctx } from '@milkdown/kit/ctx'
import {
  commands, config, Editor, editorState, editorViewCtx, init, keymap, nodesCtx, parser, parserCtx, pasteRule, prosePluginsCtx, schema, schemaCtx,
  serializer, serializerCtx, SerializerReady,
} from '@milkdown/kit/core'
import { history, undo } from '@milkdown/kit/prose/history'
import { DOMParser, Schema, Slice } from '@milkdown/kit/prose/model'
import { EditorState, NodeSelection, TextSelection } from '@milkdown/kit/prose/state'
import { ySyncPluginKey } from 'y-prosemirror'

// The app's imports leave out the file extension.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (/^\.\.?\//.test(specifier) && context.parentURL?.startsWith('file:')) {
      const target = path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier)
      for (const file of [`${target}.ts`, path.join(target, 'index.ts')]) {
        if (existsSync(file)) return { url: pathToFileURL(file).href, shortCircuit: true }
      }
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
const { provenance, provenanceIdentityCtx, SKIP_PROVENANCE } = await import('../../app/frontend/editor/provenance/index.ts')
const { acceptInlineSuggestion, collectInlineSuggestions, rejectInlineSuggestion, suggestChangesMarks } =
  await import('../../app/frontend/editor/suggest_changes/index.ts')
const { suggestDispatch, suggestState } = await import('../../app/frontend/editor/suggest_changes/intercept.ts')
const { suggestGuard, suggestGuardKey } = await import('../../app/frontend/editor/suggest_changes/normalize.ts')

// The editor's Markdown, authorship and suggestion plugins, in its order; the view, which needs a DOM, is the test's.
async function buildEditor() {
  const ctx = new Ctx(new Container(), new Clock())
  const core = [schema, parser, serializer, commands, keymap, pasteRule, editorState]
  const plugins = [
    ...core, init(Editor.make()), config(async () => {}), ...markdownPresets, ...provenance, ...suggestChangesMarks,
    suggestState, suggestGuard,
  ]
  plugins.map((plugin) => plugin(ctx)).forEach((runner) => void runner?.())
  await ctx.wait(SerializerReady)
  ctx.inject(editorViewCtx)
  return ctx
}
// Milkdown's own timeouts would keep the process open for seconds.
mock.timers.enable({ apis: ['setTimeout'] })
const ctx = await buildEditor()
mock.timers.reset()

const { allowBlockSuggestionMarks } = await import('../../app/frontend/editor/suggest_changes/block_marks.ts')

const { nodes } = ctx.get(schemaCtx)
const parse = ctx.get(parserCtx)
const serialize = (doc) => ctx.get(serializerCtx)(doc).trim()
const bos = (tag, text, id = 'bo-1') => `<${tag} data-suggestion-id="${id}" data-author="Bo">${text}</${tag}>`

function open(source, { suggesting = true, name = 'Ada', dispatch = suggestDispatch } = {}) {
  ctx.set(provenanceIdentityCtx.key, { name })
  const view = {
    state: EditorState.create({ doc: parse(source), plugins: [...ctx.get(prosePluginsCtx), history()] }),
    updateState(state) { view.state = state },
    dispatch,
    edit: (change, meta = {}) => {
      const { tr } = view.state
      change(tr)
      for (const [key, value] of Object.entries(meta)) tr.setMeta(key, value)
      view.dispatch(tr)
    },
    undo: () => undo(view.state, view.dispatch.bind(view)),
    list: () => collectInlineSuggestions(view.state.doc),
    // The text with what is suggested about it: "+new(Ada)", "-old(Ada)".
    runs: () => {
      const runs = []
      view.state.doc.descendants(({ isText, text, marks }) => {
        if (!isText) return
        const pending = marks.find(({ type }) => type.name === 'insertion' || type.name === 'deletion')
        const sign = { insertion: '+', deletion: '-' }[pending?.type.name] ?? ''
        const end = pending ? `(${pending.attrs.author})` : ''
        const last = runs.at(-1)
        if (last?.sign === sign && last.end === end) last.text += text
        else runs.push({ sign, text, end })
      })
      return runs.map(({ sign, text, end }) => sign + text + end)
    },
    words: () => view.state.doc.children.map((block) => block.textContent),
    // Suggestions on a whole block or the text: each mark's name and id.
    marks: () => {
      const found = []
      view.state.doc.descendants((node) => node.marks.forEach(({ type, attrs }) => {
        if (['insertion', 'deletion', 'modification'].includes(type.name)) found.push([type.name, node.type.name, attrs.id])
      }))
      return found
    },
  }
  ctx.set(editorViewCtx, view)
  if (suggesting) enableSuggestChanges(view.state, view.dispatch.bind(view))
  return view
}
const find = ({ state }, type, nth = 0) => {
  const found = []
  state.doc.descendants((node, pos) => { if (node.type.name === type) found.push({ from: pos, to: pos + node.nodeSize }) })
  return found[nth]
}
const resolutions = [[acceptInlineSuggestion, 'accept'], [rejectInlineSuggestion, 'reject']]

test('outside Suggest mode an edit is made, not suggested', () => {
  const view = open('Hello world.', { suggesting: false })
  view.edit((tr) => tr.insertText('there', 7, 12))
  assert.deepEqual(view.words(), ['Hello there.'])
  assert.deepEqual(view.marks(), [])
})

test('in Suggest mode typed words are a suggested insertion by the writer', () => {
  const view = open('Hello world.')
  view.edit((tr) => tr.setSelection(TextSelection.create(tr.doc, 7)))
  view.edit((tr) => tr.insertText('new '))
  assert.deepEqual(view.runs(), ['Hello ', '+new (Ada)', 'world.'])
  assert.equal(view.state.selection.head, 11)
})

test('in Suggest mode deleted words stay, marked as a deletion by the writer', () => {
  const view = open('Hello world.')
  view.edit((tr) => tr.delete(1, 7))
  assert.deepEqual(view.runs(), ['-Hello (Ada)', 'world.'])
})

test('replacing words is one suggestion that deletes and inserts', () => {
  const view = open('Hello world.')
  view.edit((tr) => tr.insertText('there', 7, 12))
  assert.deepEqual(view.runs(), ['Hello ', '-world(Ada)', '+there(Ada)', '.'])
  const [{ id, ...suggestion }, ...others] = view.list()
  assert.deepEqual(others, [])
  assert.ok(id)
  assert.deepEqual(suggestion, { author: 'Ada', insertedText: 'there', deletedText: 'world', from: 7, to: 17 })
})

test('typing on extends a suggestion, and an edit elsewhere starts another', () => {
  const view = open('Hello world.')
  view.edit((tr) => tr.insertText('new', 7))
  view.edit((tr) => tr.insertText('er ', 10))
  assert.deepEqual(view.list().map(({ insertedText }) => insertedText), ['newer '])
  view.edit((tr) => tr.insertText('Oh. ', 1))
  assert.deepEqual(view.list().map(({ insertedText }) => insertedText), ['Oh. ', 'newer '])
})

test('two people suggesting at once never share a suggestion id', async () => {
  // Each person's browser loads its own copy of the module.
  const people = [
    await import('../../app/frontend/editor/suggest_changes/intercept.ts?first'),
    await import('../../app/frontend/editor/suggest_changes/intercept.ts?second'),
  ]
  const ids = people.flatMap(({ suggestDispatch: dispatch }) => [1, 2].map(() => {
    const view = open('Hello.', { dispatch })
    view.edit((tr) => tr.insertText('x', 3))
    return view.list()[0].id
  }))
  assert.equal(new Set(ids).size, 4)
})

test('deleting words that are only suggested removes them', () => {
  const view = open(`Hello ${bos('ins', 'brave')} world.`)
  view.edit((tr) => tr.delete(7, 10))
  assert.deepEqual(view.runs(), ['Hello ', '+ve(Bo)', ' world.'])
})

test('undoing in Suggest mode takes the suggestion back instead of suggesting the reverse', () => {
  const view = open('Hello world.')
  view.edit((tr) => tr.delete(1, 7))
  // What the collaborative undo dispatches.
  view.edit((tr) => tr.replace(1, 7, parse('Hello world.').slice(1, 7)), { [ySyncPluginKey.key]: { isUndoRedoOperation: true } })
  assert.deepEqual(view.runs(), ['Hello world.'])
})

test('an edit arriving from someone else is not turned into a suggestion', () => {
  const view = open('Hello world.')
  view.edit((tr) => tr.insertText('new ', 7), { [ySyncPluginKey.key]: { isChangeOrigin: true } })
  assert.deepEqual(view.runs(), ['Hello new world.'])
})

test('in Suggest mode the selection moves without changing the document', () => {
  const view = open('One.\n\n***\n\nTwo.')
  const before = view.state.doc
  const { from } = find(view, 'hr')
  view.edit((tr) => tr.setSelection(NodeSelection.create(tr.doc, from)))
  assert.equal(view.state.selection.node?.type.name, 'hr')
  view.edit((tr) => tr.setSelection(TextSelection.create(tr.doc, 3)))
  assert.equal(view.state.selection.head, 3)
  assert.ok(view.state.doc.eq(before))
})

test('a selection move made for a document that has changed since is dropped', () => {
  for (const suggesting of [true, false]) {
    const view = open('Hello world.', { suggesting })
    const late = view.state.tr.setSelection(TextSelection.create(view.state.doc, 8))
    view.edit((tr) => tr.delete(1, 3), { [ySyncPluginKey.key]: { isChangeOrigin: true } })
    const current = view.state
    view.dispatch(late)
    assert.ok(view.state === current)
  }
})

test('accepting a replacement leaves the new words, rejecting it the old ones', () => {
  const left = resolutions.map(([resolve]) => {
    const view = open('Hello world.')
    view.edit((tr) => tr.insertText('there', 7, 12))
    assert.equal(resolve(view, view.list()[0].id), true)
    return view.runs().join('')
  })
  assert.deepEqual(left, ['Hello there.', 'Hello world.'])
})

test('resolving one suggestion leaves the others pending', () => {
  const left = resolutions.map(([resolve]) => {
    const view = open(`a ${bos('ins', 'x', 'one')} b ${bos('ins', 'y', 'two')} c`, { suggesting: false })
    resolve(view, 'one')
    return view.runs()
  })
  assert.deepEqual(left, [['a x b ', '+y(Bo)', ' c'], ['a b ', '+y(Bo)', ' c']])
})

test('resolving a suggestion that is already gone does nothing', () => {
  for (const [resolve, name] of resolutions) {
    const view = open('Hello world.')
    view.edit((tr) => tr.insertText('new ', 7))
    const [{ id }] = view.list()
    resolve(view, id)
    const resolved = view.state
    assert.equal(resolve(view, id), false, name)
    assert.ok(view.state === resolved, name)
  }
})

test('undoing after a suggestion is resolved does not bring it back', () => {
  for (const [resolve, name] of resolutions) {
    const view = open(`Hello ${bos('del', 'old')} ${bos('ins', 'new', 'bo-2')} world.`, { suggesting: false })
    resolve(view, 'bo-1')
    resolve(view, 'bo-2')
    const words = view.words()
    assert.equal(view.undo(), false, name)
    assert.deepEqual([view.words(), view.marks()], [words, []], name)
  }
})

test('accepted words stay attributed to whoever suggested them', () => {
  const view = open('Hello world.', { name: 'Bo' })
  view.edit((tr) => tr.insertText('new ', 7))
  ctx.set(provenanceIdentityCtx.key, { name: 'Ada' })
  acceptInlineSuggestion(view, view.list()[0].id)
  const { marks } = view.state.doc.nodeAt(8)
  assert.deepEqual(marks.map(({ type, attrs }) => [type.name, attrs.author]), [['provenance', 'Bo']])
})

test('a paragraph split or joined in Suggest mode can be accepted or rejected', () => {
  const left = ([source, change]) => resolutions.map(([resolve]) => {
    const view = open(source)
    view.edit(change)
    const [suggestion, ...others] = view.list()
    // The library anchors a paragraph break to invisible characters; readers are not shown them.
    assert.deepEqual([suggestion.insertedText, suggestion.deletedText, suggestion.author, others], ['', '', 'Ada', []])
    resolve(view, suggestion.id)
    return view.words()
  })
  assert.deepEqual(left(['OneTwo', (tr) => tr.split(4)]), [['One', 'Two'], ['OneTwo']])
  assert.deepEqual(left(['One.\n\nTwo.', (tr) => tr.join(6)]), [['One.Two.'], ['One.', 'Two.']])
})

test('deleting a whole block is suggested on the block, wherever it sits', () => {
  for (const [source, type, nth, accepted] of [
    ['One.\n\nTwo.', 'paragraph', 0, 'Two.'],
    ['* a\n* b', 'list_item', 1, '* a'],
    ['1. a\n2. b', 'list_item', 1, '1. a'],
    ['* a\n\n  b', 'paragraph', 1, '* a'],
    ['> One.\n>\n> Two.', 'paragraph', 1, '> One.'],
    ['| a |\n| - |\n| 1 |\n| 2 |', 'table_row', 0, '| a |\n| - |\n| 2 |'],
  ]) {
    const [kept, undone] = resolutions.map(([resolve]) => {
      const view = open(source)
      const before = view.words()
      const { from, to } = find(view, type, nth)
      view.edit((tr) => tr.delete(from, to))
      assert.deepEqual(view.words(), before, source)
      const [[mark, on, id], ...others] = view.marks()
      assert.deepEqual([mark, on, others], ['deletion', type, []], source)
      assert.equal(resolve(view, id), true)
      assert.deepEqual(view.marks(), [], source)
      return view.state.doc
    })
    assert.equal(serialize(kept), serialize(parse(accepted)), source)
    assert.ok(undone.eq(parse(source)), source)
  }
})

test('containers of blocks allow suggestions next to the marks they already allow', async () => {
  const slice = new Ctx(new Container(), new Clock())
  slice.inject(nodesCtx, [
    ['doc', { content: 'block+' }],
    ['quote', { content: 'block+', group: 'block', marks: 'comment' }],
    ['anything', { content: 'block+', group: 'block', marks: '_' }],
    ['paragraph', { content: 'inline*', group: 'block', marks: 'comment' }],
    ['code', { content: 'text*', group: 'block', marks: '' }],
    ['text', { group: 'inline' }],
  ])
  await allowBlockSuggestionMarks(slice)()
  const built = new Schema({
    nodes: Object.fromEntries(slice.get(nodesCtx)),
    marks: { comment: {}, insertion: {}, deletion: {}, modification: {}, other: {} },
  })
  const allowed = (name) => Object.keys(built.marks).filter((mark) => built.nodes[name].allowsMarkType(built.marks[mark]))
  const suggestions = ['insertion', 'deletion', 'modification']
  assert.deepEqual(allowed('doc'), suggestions)
  assert.deepEqual(allowed('quote'), ['comment', ...suggestions])
  assert.deepEqual(allowed('anything'), ['comment', ...suggestions, 'other'])
  assert.deepEqual([allowed('paragraph'), allowed('code')], [['comment'], []])
})

test('a paragraph made a heading in Suggest mode is saved as a heading, with its words\' suggestions', () => {
  const view = open(`Hello ${bos('ins', 'you')}`)
  view.edit((tr) => tr.setNodeMarkup(0, nodes.heading, { id: '', level: 2 }))
  assert.ok(view.marks().some(([mark, on]) => mark === 'modification' && on === 'heading'))
  assert.equal(serialize(view.state.doc), `## Hello ${bos('ins', 'you')}`)
})

test('editing inside someone\'s pending insertion splits it instead of joining it', () => {
  const view = open(`a ${bos('ins', 'bcde')} f`, { suggesting: false })
  view.edit((tr) => tr.insertText('Z', 5))
  assert.deepEqual(view.runs(), ['a ', '+bc(Bo)', 'Z', '+de(Bo)', ' f'])
})

test('editing inside one\'s own pending insertion outside Suggest mode leaves the rest pending', () => {
  const view = open('a f')
  view.edit((tr) => tr.insertText('bcde', 3))
  disableSuggestChanges(view.state, view.dispatch.bind(view))
  view.edit((tr) => tr.insertText('Z', 5))
  assert.deepEqual(view.runs(), ['a ', '+bc(Ada)', 'Z', '+de(Ada)', 'f'])
})

test('one edit in several places splits each pending suggestion only where it typed', () => {
  const view = open(`${bos('ins', 'abcd')} - ${bos('ins', 'efgh', 'bo-2')}`, { suggesting: false })
  view.edit((tr) => tr.insertText('YY', 10).insertText('XXXX', 3))
  assert.deepEqual(view.runs(), ['+ab(Bo)', 'XXXX', '+cd(Bo)', ' - ', '+ef(Bo)', 'YY', '+gh(Bo)'])
})

test('editing inside words someone suggests deleting keeps the new words', () => {
  const view = open(`a ${bos('del', 'bcde')} f`, { suggesting: false })
  view.edit((tr) => tr.insert(5, tr.doc.type.schema.text('Z', tr.doc.nodeAt(4).marks)))
  assert.deepEqual(view.runs(), ['a ', '-bc(Bo)', 'Z', '-de(Bo)', ' f'])
})

test('pending text that arrives from someone else is neither settled nor signed', () => {
  for (const meta of [{ [ySyncPluginKey.key]: { isChangeOrigin: true } }, { [SKIP_PROVENANCE]: true }]) {
    for (const suggesting of [true, false]) {
      const view = open('a f', { suggesting })
      const pending = ctx.get(schemaCtx).marks.insertion.create({ id: 'cy-1' })
      view.edit(
        (tr) => tr.insert(3, tr.doc.type.schema.text('ZZ', [pending])),
        { ...meta, [suggestChangesKey.key]: { skip: true } },
      )
      assert.deepEqual(view.runs(), ['a ', '+ZZ()', 'f'])
    }
  }
})

test('a copied block suggested by one person keeps another\'s name on their pending words', () => {
  const view = open(`a ${bos('ins', 'bcde')} f`)
  view.edit((tr) => tr.insert(0, tr.doc.firstChild))
  const pending = '+bcde(Bo)'
  assert.deepEqual(view.runs(), ['a ', pending, ' fa ', pending, ' f'])
})

test('pasted content loses copied suggestions and keeps everything else', () => {
  const copied = parse(`# T ${bos('ins', 'new')}\n\n* a **b ${bos('del', 'old')}**`)
  const view = open(`One.\n\nTwo.`)
  const { from, to } = find(view, 'paragraph')
  view.edit((tr) => tr.delete(from, to))
  const guard = suggestGuardKey.get(view.state)
  const paste = (slice) => guard.props.transformPasted(slice)
  assert.deepEqual(
    paste(new Slice(copied.content, 1, 3)).toJSON(),
    new Slice(parse('# T new\n\n* a **b old**').content, 1, 3).toJSON(),
  )
  // A whole block's suggestion goes too.
  assert.deepEqual(view.marks().map(([mark, on]) => [mark, on]), [['deletion', 'paragraph']])
  assert.ok(paste(view.state.doc.slice(0)).content.eq(parse('One.\n\nTwo.').content))
  assert.ok(paste(parse('Plain **bold**.').slice(0)).content.eq(parse('Plain **bold**.').content))
})

test('pending suggestions are listed in order, each with its author, words and place', () => {
  const doc = parse([
    `Keep ${bos('del', 'this', 'x')} and ${bos('ins', 'that', 'x')}.`,
    `<ins data-suggestion-id="y">An</ins><ins data-suggestion-id="y" data-author="Cy">d **more**</ins> later.`,
    '', `* ${bos('ins', 'last', 'z')}`,
  ].join('\n'))
  const listed = collectInlineSuggestions(doc)
  assert.deepEqual(listed.map(({ from: _from, to: _to, ...rest }) => rest), [
    { id: 'x', author: 'Bo', insertedText: 'that', deletedText: 'this' },
    { id: 'y', author: 'Cy', insertedText: 'And more', deletedText: '' },
    { id: 'z', author: 'Bo', insertedText: 'last', deletedText: '' },
  ])
  assert.deepEqual(listed.map(({ from, to }) => doc.textBetween(from, to)), ['this and that', 'And more', 'last'])
})

test('a long suggestion is listed by the start of its words', () => {
  const words = 'abcdefghij'.repeat(40)
  const [{ insertedText, deletedText }] = collectInlineSuggestions(parse([
    bos('ins', words), bos('ins', `**${words}**`), bos('del', words), bos('del', `**${words}**`),
  ].join(' ')))
  for (const text of [insertedText, deletedText]) {
    assert.ok(words.startsWith(text) && text.length < words.length && text.length > 100, text)
  }
})

test('pending suggestions are saved in Markdown and come back', () => {
  const view = open('Hello brave world.\n\n* a **bold** item\n\n| a | b |\n| - | - |\n| 1 | 2 |')
  view.edit((tr) => tr.insertText('there', 7, 12))
  const { from } = find(view, 'list_item')
  view.edit((tr) => tr.insertText('er', from + 8))
  view.edit((tr) => tr.insertText('5', find(view, 'table_cell').from + 2, find(view, 'table_cell').from + 3))
  const [first, second, third] = view.list()
  const saved = serialize(view.state.doc)
  const reopened = parse(saved)
  assert.deepEqual(collectInlineSuggestions(reopened), [first, second, third])
  assert.equal(serialize(reopened), saved)
  assert.ok(saved.includes(`<del data-suggestion-id="${first.id}" data-author="Ada">brave</del>`), saved)
  assert.ok(saved.includes(`<ins data-suggestion-id="${first.id}" data-author="Ada">there</ins>`), saved)
})

test('a suggestion read back from Markdown can be accepted or rejected', () => {
  const left = resolutions.map(([resolve]) => {
    const view = open(`Say **${bos('del', 'old')}${bos('ins', 'new *words*')}** now.`, { suggesting: false })
    assert.deepEqual(view.runs(), ['Say ', '-old(Bo)', '+new words(Bo)', ' now.'])
    resolve(view, 'bo-1')
    return serialize(view.state.doc)
  })
  assert.deepEqual(left, ['Say **new *words*** now.', 'Say **old** now.'])
})

test('an author\'s quotes do not break a saved suggestion', () => {
  const view = open('Hello world.', { name: 'Ada "Al" Lee' })
  view.edit((tr) => tr.insertText('there', 7, 12))
  const [{ id, insertedText, deletedText }] = view.list()
  const [back, ...others] = collectInlineSuggestions(parse(serialize(view.state.doc)))
  assert.deepEqual([back.id, back.insertedText, back.deletedText, others], [id, insertedText, deletedText, []])
})

test('underlined or struck HTML that is not a suggestion, or never ends, is left as written', () => {
  for (const source of [
    'a <ins>b</ins> <del>c</del> d',
    'a <ins data-suggestion-id="x" data-author="Bo">b',
    'a <del data-suggestion-id="x" data-author="Bo">b</ins> c',
    '</ins>a <ins data-suggestion-id="x" data-author="Bo">b',
  ]) {
    const doc = parse(source)
    assert.deepEqual(collectInlineSuggestions(doc), [], source)
    assert.equal(serialize(doc), source)
  }
})

test('a suggestion that never ends does not hide the ones after it', () => {
  const source = `a <ins data-suggestion-id="x" data-author="Cy">b ${bos('del', 'c')} d`
  const doc = parse(source)
  assert.deepEqual(
    collectInlineSuggestions(doc).map(({ id, author, insertedText, deletedText }) => [id, author, insertedText, deletedText]),
    [['bo-1', 'Bo', '', 'c']],
  )
  assert.equal(serialize(doc), source)
})

test('in HTML a suggestion keeps its id and author, and plain <ins> and <del> are not suggestions', () => {
  // Just enough of an element for ProseMirror to match its parse rules: tag and data attributes.
  const element = (tag, attributes = {}) => ({
    nodeName: tag.toUpperCase(),
    dataset: Object.fromEntries(Object.entries(attributes).filter(([name]) => name.startsWith('data-'))
      .map(([name, value]) => [name.slice(5).replace(/-(.)/g, (_, letter) => letter.toUpperCase()), value])),
    getAttribute: (name) => attributes[name] ?? null,
    matches: (selector) => {
      const parts = /^(\w+)(?:\[([\w-]+)\])?$/.exec(selector)
      return Boolean(parts) && parts[1] === tag && (!parts[2] || parts[2] in attributes)
    },
  })
  const parserRules = DOMParser.fromSchema(ctx.get(schemaCtx))
  const read = (el) => {
    const rule = parserRules.matchTag(el, { matchesContext: () => true })
    return rule?.mark && { mark: rule.mark, ...rule.attrs }
  }
  const { insertion, deletion } = ctx.get(schemaCtx).marks
  for (const type of [insertion, deletion]) {
    const [tag, attributes] = type.spec.toDOM(type.create({ id: 's1', author: 'Bo' }), true)
    assert.deepEqual(read(element(tag, attributes)), { mark: type.name, id: 's1', author: 'Bo' })
    assert.match(attributes.title, /Bo$/)
    const [, unnamed] = type.spec.toDOM(type.create({ id: 's1' }), true)
    assert.match(unnamed.title, /someone$/)
    assert.deepEqual(read(element(tag, { 'data-suggestion-id': 's1' })), { mark: type.name, id: 's1', author: '' })
    assert.notEqual(read(element(tag))?.mark, type.name)
  }
})
