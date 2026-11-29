import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test, { beforeEach, mock } from 'node:test'

// A one-hook runtime: state lives in slots, so calling the hook again after a
// change is its next render.
const runtime = { slots: [], cursor: 0 }
globalThis.suggestionReviewRuntime = runtime
runtime.useState = (initial) => {
  const slot = runtime.cursor++
  if (!(slot in runtime.slots)) runtime.slots[slot] = typeof initial === 'function' ? initial() : initial
  return [runtime.slots[slot], (value) => {
    runtime.slots[slot] = typeof value === 'function' ? value(runtime.slots[slot]) : value
  }]
}
runtime.useMemo = (make, deps) => {
  const slot = runtime.cursor++
  const previous = runtime.slots[slot]
  if (!previous || !deps.every((dep, index) => Object.is(dep, previous.deps[index]))) {
    runtime.slots[slot] = { deps, value: make() }
  }
  return runtime.slots[slot].value
}

const stub = (source) => `data:text/javascript,${encodeURIComponent(`const r = globalThis.suggestionReviewRuntime\n${source}`)}`
// The document is a list of merged suggestions; whether one fits is the test's to say.
const STUBS = {
  react: stub(`
    export const { useState, useMemo } = r
    export const useRef = (initial) => useState({ current: initial })[0]
    export const useCallback = (callback, deps) => useMemo(() => callback, deps)
  `),
  '@inertiajs/react': stub(`
    export const router = {
      optimistic: (change) => ({ patch: (url, data, options) => r.visits.push({ url, data, options, change }) }),
      reload: (options) => r.reloads.push(options),
    }
  `),
  '@milkdown/kit/core': stub('export const editorViewCtx = "view", parserCtx = "parser", schemaCtx = "schema"'),
  '../../editor/suggestions': stub(`
    export const suggestionApplicability = (_editor, { id }) => r.blocked.has(id) ? { ok: false, reason: r.blocked.get(id) } : { ok: true }
    export const applySuggestion = (editor, { id }) => r.merge(editor, id)
    export const findSuggestionTarget = (_doc, _parser, search) => r.ranges.get(search) ?? null
    export const flashMergedRange = () => {}
  `),
  '../../editor/document_format': stub('export const sourceParser = () => () => {}'),
  '../../editor/suggest_changes': stub(`
    export const collectInlineSuggestions = () => r.inline
    export const acceptInlineSuggestion = (_view, id) => { r.resolved.push(['accept', id]); return true }
    export const rejectInlineSuggestion = (_view, id) => { r.resolved.push(['reject', id]); return true }
  `),
  '../../lib/csrf': stub(`
    export const patchJSON = (url, body) => new Promise((resolve, reject) => r.requests.push({ url, body, resolve, reject }))
  `),
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('use_suggestion_review.ts') && STUBS[specifier]) return { url: STUBS[specifier], shortCircuit: true }
    return nextResolve(specifier, context)
  },
})

const { useSuggestionReview } = await import('../../app/frontend/pages/documents/use_suggestion_review.ts')

beforeEach(() => {
  mock.restoreAll()
  mock.method(console, 'warn', () => {})
  Object.assign(runtime, {
    slots: [], visits: [], reloads: [], requests: [], merged: [], inline: [], resolved: [],
    blocked: new Map(), ranges: new Map(), unmergeable: new Set(), throwing: new Set(),
    merge(_editor, id) {
      if (runtime.throwing.has(id)) throw new Error('cannot merge')
      if (runtime.unmergeable.has(id)) return null
      runtime.merged.push(id)
      return { from: 1, to: 2 }
    },
  })
})

const suggestion = (id, rest = {}) => ({
  id, author_name: 'Scout', author_kind: 'agent', intent: null, body: 'New.', anchor_text: null,
  replaces: `old ${id}`, status: 'pending', created_at: '', ...rest,
})
function editorHandle() {
  const ctx = { get: (token) => token === 'view' ? { state: { doc: { content: { size: 100 } } } } : token }
  return { editor: { action: (run) => run(ctx) } }
}
function open(suggestions, { handle = editorHandle() } = {}) {
  const page = { suggestions, handleRef: { current: handle }, docTick: 0, handle }
  return Object.assign(page, {
    render() {
      runtime.cursor = 0
      return useSuggestionReview({
        handle: page.handle, handleRef: page.handleRef, suggestions: page.suggestions, slug: 'doc',
        contentFormat: 'markdown', identityName: 'Ada', docTick: page.docTick,
      })
    },
    item: (id) => page.render().items.find(({ key }) => key === `row-${id}`),
    shown: () => page.render().items.map(({ key }) => key),
  })
}
// Enough turns for an answer to reach whoever waits for it.
const settled = async () => { for (let i = 0; i < 20; i += 1) await null }
async function answer(request, ok, body = {}) {
  request.resolve({ ok, status: ok ? 200 : 422, json: async () => body })
  await settled()
}
const reopens = () => runtime.requests.filter(({ url }) => url.endsWith('/reopen'))
const urls = () => runtime.requests.map(({ url }) => url)

test('an accepted suggestion is merged only once the server grants it', () => {
  const page = open([suggestion(1), suggestion(2)])
  page.item(1).accept()
  const [{ url, data, options, change }] = runtime.visits
  assert.deepEqual([url, data], ['/suggestions/1/accept', { by: 'Ada' }])
  assert.deepEqual(change({ suggestions: page.suggestions }).suggestions.map(({ id }) => id), [2])
  assert.deepEqual(runtime.merged, [])
  options.onSuccess()
  options.onFinish()
  assert.deepEqual([runtime.merged, runtime.requests], [[1], []])
})

test('a suggestion someone else already resolved is not merged here', () => {
  const page = open([suggestion(1)])
  page.item(1).accept()
  runtime.visits[0].options.onFinish()
  assert.deepEqual(runtime.merged, [])
})

test('a granted suggestion that no longer fits goes back to pending, or the reader is told it did not', async () => {
  const notices = []
  for (const settle of [(request) => answer(request, true), (request) => answer(request, false), async (request) => {
    request.reject(new Error('offline'))
    await settled()
  }]) {
    Object.assign(runtime, { slots: [], visits: [], requests: [], reloads: [], unmergeable: new Set([1]) })
    const page = open([suggestion(1)])
    page.item(1).accept()
    runtime.visits[0].options.onSuccess()
    assert.deepEqual(urls(), ['/suggestions/1/reopen'])
    await settle(runtime.requests[0])
    notices.push(page.render().suggestionNotice)
    assert.deepEqual(runtime.reloads.map(({ only }) => only.includes('suggestions')), [true])
  }
  const [restored, refused, offline] = notices
  assert.match(restored, /returned to pending/)
  assert.match(refused, /could not restore/)
  assert.equal(offline, refused)
})

test('a granted suggestion reaches the editor that is there by then', () => {
  const page = open([suggestion(1)])
  const targets = []
  runtime.merge = (editor) => { targets.push(editor); return { from: 1, to: 2 } }
  page.item(1).accept()
  page.handleRef.current = editorHandle()
  runtime.visits[0].options.onSuccess()
  assert.equal(targets.length, 1)
  assert.equal(targets[0], page.handleRef.current.editor)
})

test('a suggestion that cannot apply asks the server nothing and says why', () => {
  const reasons = { ambiguous: /more than once/, missing: /changed or was removed/, empty: /no editable content/ }
  for (const [reason, said] of Object.entries(reasons)) {
    runtime.slots = []
    runtime.blocked.set(1, reason)
    const page = open([suggestion(1)])
    page.item(1).accept()
    assert.match(page.render().suggestionNotice, said)
  }
  assert.deepEqual(runtime.visits, [])
})

test('a rejected suggestion is rejected on the server and never merged', () => {
  const page = open([suggestion(1), suggestion(2)])
  page.item(2).reject()
  const [{ url, change, options }] = runtime.visits
  assert.equal(url, '/suggestions/2/reject')
  assert.deepEqual(change({ suggestions: page.suggestions }).suggestions.map(({ id }) => id), [1])
  options.onSuccess?.()
  assert.deepEqual(runtime.merged, [])
})

test('a suggestion the server has not stored yet cannot be resolved, sent or counted', async () => {
  const page = open([suggestion(-1), suggestion(2)])
  assert.deepEqual([page.item(-1).canResolve, page.item(2).canResolve], [false, true])
  page.item(-1).accept()
  page.item(-1).reject()
  assert.deepEqual(runtime.visits, [])
  assert.equal(page.render().pendingSuggestionCount, 1)
  void page.render().acceptAllSuggestions()
  assert.deepEqual(runtime.requests[0].body.ids, [2])
})

test('a tracked edit is accepted or rejected in the document itself', () => {
  runtime.inline = [{ id: 's1', author: '', insertedText: 'new', deletedText: '', from: 3, to: 900 }]
  const page = open([suggestion(1)])
  assert.deepEqual(page.shown(), ['inline-s1', 'row-1'])
  const [edit] = page.render().items
  edit.accept()
  edit.reject()
  assert.deepEqual(runtime.resolved, [['accept', 's1'], ['reject', 's1']])
  assert.deepEqual(runtime.visits, [])
})

test('suggestions are placed again as the document changes', () => {
  const page = open([suggestion(1), suggestion(2, { replaces: null, anchor_text: 'after this' })])
  assert.deepEqual(page.render().items.map(({ range }) => range), [null, null])
  runtime.ranges.set('old 1', { from: 1, to: 4 }).set('after this', { from: 6, to: 9 })
  page.docTick += 1
  assert.deepEqual(page.render().items.map(({ range }) => range), [{ from: 1, to: 4 }, { from: 6, to: 9 }])
})

test('suggestions still show before the editor is there and after it is gone', () => {
  const gone = { editor: { action: () => { throw new Error('no view') } } }
  for (const handle of [null, gone]) {
    runtime.slots = []
    const page = open([suggestion(1)], { handle })
    assert.deepEqual(page.shown(), ['row-1'])
    assert.equal(page.item(1).range, null)
    assert.equal(page.render().pendingSuggestionCount, 1)
  }
})

// Accept all, up to the server's answer.
function acceptAll(page) {
  const done = page.render().acceptAllSuggestions()
  return { done, request: runtime.requests[0] }
}
const granted = (...ids) => ({ accepted: ids.map((id) => suggestion(id)) })

test('accept all merges what the server grants, in its order, and nothing else', async () => {
  runtime.blocked.set(2, 'missing')
  const page = open([suggestion(1), suggestion(2), suggestion(3), suggestion(4)])
  const { done, request } = acceptAll(page)
  assert.deepEqual([request.url, request.body], ['/d/doc/suggestions/accept_all', { by: 'Ada', ids: [1, 3, 4] }])
  assert.deepEqual(runtime.merged, [])
  await answer(request, true, granted(4, 1))
  await done
  assert.deepEqual([runtime.merged, reopens()], [[4, 1], []])
  assert.match(page.render().suggestionNotice, /^1 suggestion skipped/)
})

test('accept all with nothing that applies sends nothing and says so', async () => {
  runtime.blocked.set(1, 'missing').set(2, 'ambiguous')
  const page = open([suggestion(1), suggestion(2)])
  await page.render().acceptAllSuggestions()
  assert.deepEqual([runtime.requests, page.render().acceptingAll], [[], false])
  assert.match(page.render().suggestionNotice, /^2 suggestions skipped/)
})

test('a second accept all waits for the first', () => {
  const page = open([suggestion(1)])
  void page.render().acceptAllSuggestions()
  assert.equal(page.render().acceptingAll, true)
  void page.render().acceptAllSuggestions()
  assert.equal(runtime.requests.length, 1)
})

test('one suggestion that fails to merge does not stop the rest, and goes back to pending', async () => {
  runtime.throwing.add(1)
  runtime.unmergeable.add(2)
  const page = open([suggestion(1), suggestion(2), suggestion(3)])
  const { done, request } = acceptAll(page)
  await answer(request, true, granted(1, 2, 3))
  assert.deepEqual(runtime.merged, [3])
  assert.deepEqual(reopens().map(({ url }) => url), ['/suggestions/1/reopen', '/suggestions/2/reopen'])
  for (const reopen of reopens()) await answer(reopen, true)
  await done
  assert.match(page.render().suggestionNotice, /^2 suggestions changed before merging and returned to pending/)
})

test('a granted suggestion that could not be put back is reported over one that could', async () => {
  runtime.unmergeable.add(1).add(2)
  const page = open([suggestion(1), suggestion(2)])
  const { done, request } = acceptAll(page)
  await answer(request, true, granted(1, 2))
  await answer(reopens()[0], true)
  await answer(reopens()[1], false)
  await done
  assert.match(page.render().suggestionNotice, /^1 suggestion could not be restored.*Refresh/)
})

test('suggestions granted after the editor went away go back to pending', async () => {
  const page = open([suggestion(1), suggestion(2)])
  const { done, request } = acceptAll(page)
  page.handleRef.current = null
  await answer(request, true, granted(1, 2))
  assert.equal(reopens().length, 2)
  for (const reopen of reopens()) await answer(reopen, true)
  await done
  assert.deepEqual(runtime.merged, [])
})

test('accepted cards stay away until fresh suggestions land; the others stay', async () => {
  runtime.blocked.set(2, 'missing')
  const page = open([suggestion(1), suggestion(2), suggestion(-3)])
  const { done, request } = acceptAll(page)
  assert.deepEqual(page.shown(), ['row-2', 'row--3'])
  assert.equal(page.render().pendingSuggestionCount, 1)
  await answer(request, true, granted(1))
  await done
  assert.deepEqual([page.shown(), page.render().acceptingAll], [['row-2', 'row--3'], true])
  page.suggestions = [suggestion(2)]
  runtime.reloads[0].onFinish()
  assert.deepEqual([page.shown(), page.render().acceptingAll], [['row-2'], false])
})

test('cards come back, and accept all works again, when the request fails', async () => {
  for (const fail of [(request) => answer(request, false), (request) => request.reject(new Error('offline'))]) {
    Object.assign(runtime, { slots: [], requests: [] })
    const page = open([suggestion(1)])
    const { done, request } = acceptAll(page)
    assert.deepEqual(page.shown(), [])
    await fail(request)
    await done
    assert.deepEqual([page.shown(), page.render().acceptingAll, runtime.merged], [['row-1'], false, []])
    void page.render().acceptAllSuggestions()
    assert.equal(runtime.requests.length, 2)
  }
})
