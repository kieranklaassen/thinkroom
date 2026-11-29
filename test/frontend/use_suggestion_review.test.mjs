import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test, { beforeEach, mock } from 'node:test'

// A one-hook runtime: state lives in slots, so calling the hook again after a
// change is its next render.
const runtime = { slots: [], cursor: 0 }
globalThis.suggestionReviewRuntime = runtime
runtime.useState = (initial) => {
  const slot = runtime.cursor++
  if (!(slot in runtime.slots)) {
    const state = { value: typeof initial === 'function' ? initial() : initial }
    state.set = (value) => { state.value = typeof value === 'function' ? value(state.value) : value }
    runtime.slots[slot] = state
  }
  const { value, set } = runtime.slots[slot]
  return [value, set]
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
    export const suggestionApplicability = (_editor, { id }, format) => {
      r.formats.push(['judge', format])
      return r.blocked.has(id) ? { ok: false, reason: r.blocked.get(id) } : { ok: true }
    }
    export const applySuggestion = (editor, { id }, format) => {
      r.formats.push(['apply', format])
      return r.merge(editor, id)
    }
    export const findSuggestionTarget = (_doc, _parser, search, format) => {
      r.formats.push(['find', format])
      return r.ranges.get(search) ?? null
    }
    export const flashMergedRange = (editor, range) => r.flashed.push({ editor, range })
  `),
  '../../editor/document_format': stub('export const sourceParser = (format) => { r.formats.push(["parse", format]); return () => {} }'),
  '../../editor/suggest_changes': stub(`
    export const collectInlineSuggestions = () => r.inline
    export const acceptInlineSuggestion = (_view, id) => { r.resolved.push(['accept', id]); return r.acted }
    export const rejectInlineSuggestion = (_view, id) => { r.resolved.push(['reject', id]); return r.acted }
  `),
  '../../lib/csrf': stub(`
    export const patchJSON = (url, body) => new Promise((resolve, reject) => r.requests.push({ url, body, resolve, reject }))
  `),
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.includes('/pages/documents/')) {
      if (STUBS[specifier]) return { url: STUBS[specifier], shortCircuit: true }
      if (specifier.startsWith('./')) return nextResolve(`${specifier}.ts`, context)
    }
    return nextResolve(specifier, context)
  },
})

const { useSuggestionReview } = await import('../../app/frontend/pages/documents/use_suggestion_review.ts')

beforeEach(() => {
  mock.restoreAll()
  runtime.warn = mock.method(console, 'warn', () => {})
  Object.assign(runtime, {
    slots: [], visits: [], reloads: [], requests: [], merged: [], inline: [], resolved: [], flashed: [], formats: [], acted: true,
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
  const page = { suggestions, handleRef: { current: handle }, docTick: 0, handle, slug: 'doc', contentFormat: 'markdown', identityName: 'Ada' }
  return Object.assign(page, {
    render() {
      runtime.cursor = 0
      return useSuggestionReview({
        handle: page.handle, handleRef: page.handleRef, suggestions: page.suggestions, slug: page.slug,
        contentFormat: page.contentFormat, identityName: page.identityName, docTick: page.docTick,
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
  options.onFinish?.()
  assert.deepEqual([runtime.merged, runtime.requests], [[1], []])
})

test('a suggestion someone else already resolved is not merged here', () => {
  const page = open([suggestion(1)])
  page.item(1).accept()
  runtime.visits[0].options.onFinish?.()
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
  assert.equal(
    refused,
    'The document changed before this suggestion could be merged, and Thinkroom could not restore it to pending. Refresh before reviewing it again.',
  )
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
  const reasons = {
    ambiguous: 'This quoted text appears more than once. The suggestion is still pending so no content was changed.',
    missing: 'The quoted text has changed or was removed. The suggestion is still pending so no content was changed.',
    empty: 'This suggestion has no editable content and was left pending.',
  }
  for (const [reason, said] of Object.entries(reasons)) {
    runtime.slots = []
    runtime.blocked.set(1, reason)
    const page = open([suggestion(1)])
    page.item(1).accept()
    assert.equal(page.render().suggestionNotice, said)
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
  assert.equal(
    page.render().suggestionNotice,
    '2 suggestions skipped because the target is missing, ambiguous, or empty; they remain pending for individual review.',
  )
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

const warnings = () => runtime.warn.mock.calls.map((call) => call.arguments)
const RELOAD = { only: ['suggestions', 'activities'], async: true }
const tracked = (rest = {}) => ({ id: 's1', author: 'Grace', insertedText: 'new', deletedText: '', from: 3, to: 7, ...rest })

test('resolving a suggestion keeps the scroll place and asks only for suggestions and activities', () => {
  const page = open([suggestion(1)])
  page.item(1).accept()
  page.item(1).reject()
  assert.deepEqual(runtime.visits.map(({ data }) => data), [{ by: 'Ada' }, { by: 'Ada' }])
  for (const { options, change } of runtime.visits) {
    const { onSuccess: _onSuccess, onFinish: _onFinish, ...visit } = options
    assert.deepEqual(visit, { ...RELOAD, preserveScroll: true })
    assert.deepEqual(change({}), { suggestions: [] })
  }
})

test('a suggestion returned to pending asks for fresh suggestions once its notice is up', async () => {
  runtime.unmergeable.add(1)
  const page = open([suggestion(1)])
  page.item(1).accept()
  runtime.visits[0].options.onSuccess()
  assert.deepEqual(runtime.requests[0].body, { by: 'Ada' })
  assert.deepEqual([page.render().suggestionNotice, runtime.reloads], [null, []])
  await answer(runtime.requests[0], true)
  assert.equal(page.render().suggestionNotice, 'The document changed before this suggestion could be merged. It was returned to pending.')
  assert.deepEqual(runtime.reloads, [RELOAD])
})

test('an accept that cannot start never throws out of the card', async () => {
  const listeners = process.listeners('unhandledRejection')
  process.removeAllListeners('unhandledRejection')
  const rejections = []
  process.on('unhandledRejection', (error) => rejections.push(error.message))
  try {
    const page = open([suggestion(1)])
    const item = page.item(1)
    runtime.blocked = { has() { throw new Error('no view') } }
    assert.equal(item.accept(), undefined)
    await new Promise((resolve) => setImmediate(resolve))
    assert.deepEqual([rejections, runtime.visits], [['no view'], []])
  } finally {
    process.removeAllListeners('unhandledRejection')
    for (const listener of listeners) process.on('unhandledRejection', listener)
  }
})

test('an accept asked for while no editor is there sends nothing', () => {
  const page = open([suggestion(1)])
  const item = page.item(1)
  page.handleRef.current = null
  item.accept()
  assert.deepEqual([runtime.visits, page.render().suggestionNotice], [[], null])
})

test('a card says who suggests what', () => {
  runtime.inline = [tracked(), tracked({ id: 's2', author: '', insertedText: '', deletedText: 'gone', from: 101, to: 900 })]
  runtime.ranges.set('old 1', { from: 1, to: 4 }).set('anchor', { from: 8, to: 9 })
  const page = open([suggestion(1, { intent: 'Shorter' }), suggestion(2, { author_kind: 'human', author_name: 'Lin', replaces: '', anchor_text: 'anchor' }), suggestion(3, { author_kind: 'ai' })])
  assert.deepEqual(page.render().items.map(({ accept: _accept, reject: _reject, ...shown }) => shown), [
    { key: 'inline-s1', authorName: 'Grace', chipKind: 'human', glyph: '✎', intent: 'Suggested edit', oldText: null, newText: 'new', canResolve: true, inline: true, markerTitle: '✎ Grace suggested an edit', range: { from: 3, to: 7 } },
    { key: 'inline-s2', authorName: 'Someone', chipKind: 'human', glyph: '✎', intent: 'Suggested edit', oldText: 'gone', newText: null, canResolve: true, inline: true, markerTitle: '✎ Someone suggested an edit', range: { from: 100, to: 100 } },
    { key: 'row-1', authorName: 'Scout', chipKind: 'agent', glyph: '✦', intent: 'Shorter', oldText: 'old 1', newText: 'New.', canResolve: true, inline: false, markerTitle: '✦ Scout — Shorter', range: { from: 1, to: 4 } },
    { key: 'row-2', authorName: 'Lin', chipKind: 'human', glyph: null, intent: null, oldText: '', newText: 'New.', canResolve: true, inline: false, markerTitle: 'Lin', range: null },
    { key: 'row-3', authorName: 'Scout', chipKind: 'ai', glyph: '✦', intent: null, oldText: 'old 3', newText: 'New.', canResolve: true, inline: false, markerTitle: '✦ Scout', range: null },
  ])
})

test('merged text flashes, for one accept and for each of accept all', async () => {
  const page = open([suggestion(1), suggestion(2)])
  page.item(1).accept()
  runtime.visits[0].options.onSuccess()
  const flash = { editor: page.handle.editor, range: { from: 1, to: 2 } }
  assert.deepEqual(runtime.flashed, [flash])
  const { done, request } = acceptAll(page)
  await answer(request, true, granted(1, 2))
  await done
  assert.deepEqual(runtime.flashed, [flash, flash, flash])
})

test('of the tracked edits only an accepted pure insertion flashes, inside the document', () => {
  const flashes = []
  for (const [edit, action, acted] of [
    [tracked({ from: 95, to: 900 }), 'accept', true],
    [tracked({ from: 101, to: 900 }), 'accept', true],
    [tracked(), 'accept', false],
    [tracked(), 'reject', true],
    [tracked({ deletedText: 'old' }), 'accept', true],
    [tracked({ insertedText: '', deletedText: 'old' }), 'accept', true],
  ]) {
    Object.assign(runtime, { slots: [], inline: [edit], acted, flashed: [] })
    open([]).render().items[0][action]()
    flashes.push(runtime.flashed.map(({ range }) => range))
  }
  assert.deepEqual(flashes, [[{ from: 95, to: 100 }], [{ from: 100, to: 100 }], [], [], [], []])
})

test('a tracked edit resolved once its editor is gone does nothing', () => {
  runtime.inline = [tracked()]
  const page = open([])
  const [edit] = page.render().items
  for (const current of [null, { editor: { action: () => { throw new Error('no view') } } }]) {
    page.handleRef.current = current
    edit.accept()
    edit.reject()
  }
  assert.deepEqual([runtime.resolved, runtime.flashed], [[], []])
})

test('the items and accept all change only when what they depend on does', () => {
  const page = open([suggestion(1)])
  const changed = (change) => {
    const before = page.render()
    Object.assign(page, change)
    const after = page.render()
    return [before.items !== after.items, before.acceptAllSuggestions !== after.acceptAllSuggestions]
  }
  assert.deepEqual(changed({}), [false, false])
  assert.deepEqual(changed({ docTick: 1 }), [true, false])
  assert.deepEqual(changed({ suggestions: [suggestion(1)] }), [true, false])
  assert.deepEqual(changed({ handle: editorHandle() }), [true, false])
  assert.deepEqual(changed({ slug: 'other' }), [false, true])
  assert.deepEqual(changed({ contentFormat: 'html' }), [true, true])
  assert.deepEqual(changed({ identityName: 'Lin' }), [true, true])
  assert.deepEqual(changed({ handleRef: { current: page.handle } }), [true, true])
  void page.render().acceptAllSuggestions()
  assert.deepEqual(changed({}), [true, false])
})

test('accept all covers suggestions that arrived since, and takes the old notice down', () => {
  const page = open([suggestion(1)])
  const { acceptAllSuggestions, setSuggestionNotice } = page.render()
  setSuggestionNotice('Earlier')
  page.suggestions = [suggestion(1), suggestion(2)]
  page.render()
  void acceptAllSuggestions()
  assert.deepEqual(runtime.requests[0].body.ids, [1, 2])
  assert.equal(page.render().suggestionNotice, null)
})

test('accept all without an editor, or without stored suggestions, does nothing', async () => {
  for (const [suggestions, options] of [[[suggestion(1)], { handle: null }], [[suggestion(-1)], {}]]) {
    runtime.slots = []
    const page = open(suggestions, options)
    page.render().setSuggestionNotice('Earlier')
    await page.render().acceptAllSuggestions()
    assert.deepEqual([runtime.requests, page.render().suggestionNotice], [[], 'Earlier'])
  }
})

test('accept all reports what it skipped with what it returned or could not restore', async () => {
  const notices = []
  for (const restored of [[true, true], [false, false], [true, false]]) {
    Object.assign(runtime, { slots: [], requests: [], reloads: [] })
    runtime.blocked.set(1, 'missing')
    runtime.unmergeable.add(2).add(3)
    const page = open([suggestion(1), suggestion(2), suggestion(3)])
    const { done, request } = acceptAll(page)
    await answer(request, true, granted(2, 3))
    assert.deepEqual([reopens().map(({ body }) => body), runtime.reloads], [[{ by: 'Ada' }, { by: 'Ada' }], []])
    for (const [index, reopen] of reopens().entries()) await answer(reopen, restored[index])
    await done
    const { onFinish: _onFinish, ...reload } = runtime.reloads[0]
    assert.deepEqual(reload, RELOAD)
    notices.push(page.render().suggestionNotice)
  }
  const skipped = '1 suggestion skipped because the target is missing, ambiguous, or empty; it remains pending for individual review.'
  assert.deepEqual(notices, [
    `${skipped} 2 suggestions changed before merging and returned to pending.`,
    `${skipped} 2 suggestions could not be restored to pending after the document changed. Refresh before reviewing again.`,
    `${skipped} 1 suggestion could not be restored to pending after the document changed. Refresh before reviewing again.`,
  ])
})

test('accept all that merges everything leaves no notice', async () => {
  const page = open([suggestion(1)])
  const { done, request } = acceptAll(page)
  page.render().setSuggestionNotice('Meanwhile')
  await answer(request, true, granted(1))
  await done
  assert.equal(page.render().suggestionNotice, null)
})

test('each failure is logged with what failed', async () => {
  runtime.throwing.add(1)
  runtime.unmergeable.add(2)
  const page = open([suggestion(1), suggestion(2)])
  const first = acceptAll(page)
  await answer(first.request, true, granted(1, 2))
  const offline = new Error('offline')
  await answer(reopens()[0], false)
  reopens()[1].reject(offline)
  await first.done
  assert.equal(warnings()[0][2].message, 'cannot merge')
  assert.deepEqual(warnings(), [
    ['pruf: bulk merge failed for suggestion', 1, warnings()[0][2]],
    ['pruf: suggestion reopen rejected', 1, 422],
    ['pruf: suggestion reopen failed', 2, offline],
  ])
  for (const [fail, said] of [
    [(request) => answer(request, false), ['pruf: accept all rejected', 422]],
    [(request) => request.reject(offline), ['pruf: accept all failed', offline]],
  ]) {
    Object.assign(runtime, { slots: [], requests: [], reloads: [] })
    const { done, request } = acceptAll(open([suggestion(3)]))
    await fail(request)
    await done
    assert.deepEqual([warnings().at(-1), runtime.reloads], [said, []])
  }
})

test('an editor that went away during accept all is not logged as a failed merge', async () => {
  const page = open([suggestion(1)])
  const { done, request } = acceptAll(page)
  page.handleRef.current = null
  await answer(request, true, granted(1))
  await answer(reopens()[0], true)
  await done
  assert.deepEqual(warnings(), [])
  assert.equal(page.render().suggestionNotice, '1 suggestion changed before merging and returned to pending.')
})

test('suggestions are resolved and reopened under the name the reader goes by now, in the document they are in', async () => {
  runtime.unmergeable.add(1)
  const page = open([suggestion(1)])
  page.render()
  Object.assign(page, { identityName: 'Lin', slug: 'other' })
  page.item(1).accept()
  page.item(1).reject()
  assert.deepEqual(runtime.visits.map(({ data }) => data), [{ by: 'Lin' }, { by: 'Lin' }])
  runtime.visits[0].options.onSuccess()
  const [single] = runtime.requests.splice(0)
  assert.deepEqual([single.url, single.body], ['/suggestions/1/reopen', { by: 'Lin' }])
  const { done, request } = acceptAll(page)
  assert.deepEqual([request.url, request.body], ['/d/other/suggestions/accept_all', { by: 'Lin', ids: [1] }])
  await answer(request, true, granted(1))
  assert.deepEqual(reopens().map(({ body }) => body), [{ by: 'Lin' }])
  await answer(reopens()[0], true)
  await done
})

test('suggestions are placed, judged and merged in the format of the document', async () => {
  const page = open([suggestion(1)])
  page.contentFormat = 'html'
  page.item(1).accept()
  runtime.visits[0].options.onSuccess()
  const single = runtime.formats.splice(0)
  const { done, request } = acceptAll(page)
  await answer(request, true, granted(1))
  await done
  for (const formats of [single, runtime.formats]) {
    assert.deepEqual(formats.filter(([, format]) => format !== 'html'), [])
    assert.deepEqual(['judge', 'apply'].filter((step) => !formats.some(([name]) => name === step)), [])
  }
  assert.deepEqual(single.slice(0, 2), [['parse', 'html'], ['find', 'html']])
})
