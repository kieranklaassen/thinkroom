import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

// A one-hook runtime: state lives in slots, so calling the hook again after a
// change is its next render. Effects wait until the render is committed.
const runtime = { slots: [], cursor: 0, visits: [], effects: [], highlights: [], dirty: false }
globalThis.useCommentsRuntime = runtime
runtime.useState = (initial) => {
  const slot = runtime.cursor++
  if (!(slot in runtime.slots)) {
    const state = { value: initial }
    state.set = (value) => {
      const next = typeof value === 'function' ? value(state.value) : value
      if (!Object.is(next, state.value)) runtime.dirty = true
      state.value = next
    }
    runtime.slots[slot] = state
  }
  const { value, set } = runtime.slots[slot]
  return [value, set]
}
const unchanged = (deps, previous) => deps.every((dep, index) => Object.is(dep, previous.deps[index]))
runtime.useCallback = (callback, deps) => {
  const slot = runtime.cursor++
  const previous = runtime.slots[slot]
  if (!previous || !unchanged(deps, previous)) runtime.slots[slot] = { callback, deps }
  return runtime.slots[slot].callback
}
runtime.useEffect = (effect, deps) => {
  const slot = runtime.cursor++
  const previous = runtime.slots[slot]
  if (previous && unchanged(deps, previous)) return
  const current = runtime.slots[slot] = { deps, stop: previous?.stop }
  runtime.effects.push({ current, effect })
}
function commit() {
  const effects = runtime.effects.splice(0)
  for (const { current } of effects) current.stop?.()
  for (const { current, effect } of effects) current.stop = effect()
}

const stub = (source) => `data:text/javascript,${encodeURIComponent(`const r = globalThis.useCommentsRuntime\n${source}`)}`
// The document is plain text, so a position is an index into it. Text typed at
// a bound position pushes it along, unless it is bound to what comes before.
const STUBS = {
  react: stub(`
    export const { useState, useCallback, useEffect } = r
    export const useRef = (initial) => useState({ current: initial })[0]
  `),
  '@inertiajs/react': stub(`
    const visit = (kind, change) => (url, data, options) => r.visits.push({ kind, url, data, options, change })
    export const router = {
      optimistic: (change) => ({ post: visit('post', change), patch: visit('patch', change) }),
      reload: (options) => r.visits.push({ kind: 'reload', options }),
    }
  `),
  '../../editor/comment_anchors': stub('export const findCommentAnchorRange = (doc, text) => doc.find(text)'),
  '../../editor/collab_positions': stub(`
    export const toRelativePosition = (_state, pos, assoc = 0) => r.unbindable === pos ? null : { pos, assoc }
    export const fromRelativePosition = (state, { pos, assoc }) => state.lost ? null : pos + state.shift + (state.typedAt === pos && assoc >= 0 ? 1 : 0)
  `),
  '../../lib/highlights': stub(`
    export const domRange = (_view, from, to) => ({ from, to })
    export const setHighlight = (name, ranges) => r.highlights.push(['set', name, ranges])
    export const clearHighlight = (name) => r.highlights.push(['clear', name])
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

const { useComments } = await import('../../app/frontend/pages/documents/use_comments.ts')
const { useCommentResolution } = await import('../../app/frontend/pages/documents/use_comment_resolution.ts')

const COMMENT = { id: 7, author_name: 'Ada', author_kind: 'human', body: 'Saved', anchor_text: null, resolved: false, created_at: '' }

// Only a lost connection is handled; the others reach Inertia's callback when
// showing an answer failed. Anything but false leaves the visit's error uncaught.
const LOST = Object.assign(new Error('Network error'), { code: 'ERR_NETWORK' })
const OTHERS = [new Error('Page failed to render'), Object.assign(new Error('Other'), { code: 'ERR_OTHER' })]

function render() {
  runtime.cursor = 0
  return useComments({
    comments: [COMMENT], canComment: true, slug: 'doc', identityName: 'Ada', viewRef: { current: null },
    effectiveMode: 'comment', isMobile: false, docTick: 0,
  })
}
const lastVisit = (kind) => {
  const visit = runtime.visits.at(-1)
  assert.equal(visit.kind, kind)
  return visit.options
}
function start() {
  Object.assign(runtime, { slots: [], effects: [] })
  runtime.visits.length = 0
  return render()
}
function post() {
  start().submitComment('My draft', 'quoted')
  return lastVisit('post')
}
function resolve() {
  start().resolveComment(COMMENT)
  return lastVisit('patch')
}
function assertDraftKept() {
  const { failedComment } = render()
  assert.equal(failedComment.body, 'My draft')
  assert.equal(failedComment.anchor, 'quoted')
  assert.equal(failedComment.message, 'Connection lost. This comment may already be saved.')
  assert.equal(failedComment.uncertain, true)
  assert.equal(failedComment.checkedMissing, false)
}

const UNRESOLVED = 'Could not confirm resolution. Check your connection and try Resolve again if the comment is still open.'

function assertPosting(error, swallowed) {
  const options = post()
  assert.equal(options.onNetworkError(error) === false, swallowed)
  options.onFinish()
  assertDraftKept()
}

test('a comment that lost its connection keeps the draft and is handled', () => {
  assertPosting(LOST, true)
})

test('a comment whose answer could not be shown keeps the draft and its own error', () => {
  for (const error of OTHERS) assertPosting(error, false)
})

function assertResolving(error, swallowed) {
  const options = resolve()
  assert.equal(options.onNetworkError(error) === false, swallowed)
  options.onFinish()
  const { commentNotice, resolvingComments } = render()
  assert.equal(commentNotice, UNRESOLVED)
  assert.equal(resolvingComments.size, 0)
  return lastVisit('reload')
}

test('a resolve that lost its connection says so and is handled', () => {
  assertResolving(LOST, true)
})

test('a resolve whose answer could not be shown says so and keeps its own error', () => {
  for (const error of OTHERS) assertResolving(error, false)
})

test('the reload after an unconfirmed resolve hides only a lost connection', () => {
  const reload = assertResolving(LOST, true)
  assert.equal(reload.onNetworkError(LOST), false)
  for (const error of OTHERS) assert.notEqual(reload.onNetworkError(error), false)
  assert.equal(render().commentNotice, UNRESOLVED)
})

test('checking for a saved comment hides only a lost connection and always keeps the draft', () => {
  for (const error of [LOST, ...OTHERS]) {
    const posting = post()
    posting.onNetworkError(LOST)
    posting.onFinish()
    render().checkFailedComment()
    assert.equal(render().checkingComment, true)
    const check = lastVisit('reload')
    assert.equal(check.onNetworkError(error) === false, error === LOST)
    check.onFinish()
    assert.equal(render().checkingComment, false)
    assertDraftKept()
  }
})

// Two sentences, or the text given, where | parts one block from the next.
function editorView({ from = 0, to = 0, text = 'Alpha beta. Alpha gamma.' } = {}) {
  const view = {
    focused: 0,
    focus: () => { view.focused += 1 },
    state: {
      shift: 0,
      lost: false,
      doc: {
        text,
        get content() { return { size: this.text.length } },
        textBetween(start, end, separator = '') {
          if (end > this.text.length) throw new RangeError('Out of range')
          return this.text.slice(start, end).replaceAll('|', separator)
        },
        find(quote) {
          const start = this.text.indexOf(quote)
          return start < 0 ? null : { from: start, to: start + quote.length }
        },
      },
      selection: {
        from, to, empty: from === to,
        $from: { depth: 0 },
      },
    },
  }
  return view
}
// A caret inside the paragraph that starts and ends at these positions.
function caret(view, start, end) {
  view.state.selection.$from = {
    depth: 1, parent: { content: { size: end - start }, textBetween: (from, to, separator) => view.state.doc.textBetween(start + from, start + to, separator) },
    start: () => start, end: () => end,
  }
  return view
}
function open(rest = {}) {
  Object.assign(runtime, { slots: [], effects: [], highlights: [], unbindable: undefined })
  runtime.visits.length = 0
  const props = {
    comments: [COMMENT], canComment: true, slug: 'doc', identityName: 'Ada', viewRef: { current: editorView() },
    effectiveMode: 'comment', isMobile: false, docTick: 0, ...rest,
  }
  return {
    props,
    get view() { return props.viewRef.current },
    render(change = {}) {
      Object.assign(props, change)
      let result
      do {
        Object.assign(runtime, { cursor: 0, dirty: false })
        result = useComments({ ...props })
        commit()
      } while (runtime.dirty)
      return result
    },
  }
}
const VISIT = { preserveScroll: true, only: ['comments', 'activities', 'ownership'], async: true }
const plain = (options) => Object.fromEntries(Object.entries(options).filter(([, value]) => typeof value !== 'function'))

// A page with one comment whose fate is unknown.
function openUncertain(rest) {
  const page = open(rest)
  page.render().submitComment('My draft', 'quoted')
  const { options } = runtime.visits[0]
  options.onNetworkError(LOST)
  options.onFinish()
  return page
}
const answerCheck = (comments, options = lastVisit('reload')) => {
  options.onSuccess({ props: { comments } })
  options.onFinish()
}
const SAVED = { ...COMMENT, id: 8, body: 'My draft', anchor_text: 'quoted' }
const UNSAVED = 'No saved copy found yet. Check again, or retry anyway. Retrying could create a duplicate if the original request is still completing.'
const ALREADY_SAVED = 'A matching comment is already saved. It was not posted again.'

test('a posted comment is sent and shown at once, and only one is posted at a time', () => {
  const page = open()
  page.render().submitComment('My draft', 'quoted')
  const [{ url, data, options, change }] = runtime.visits
  assert.deepEqual([url, data], ['/d/doc/comments', { body: 'My draft', anchor_text: 'quoted', author_name: 'Ada' }])
  assert.deepEqual(plain(options), VISIT)
  const [first, shown] = change({ comments: [COMMENT] }).comments
  assert.equal(first, COMMENT)
  assert.ok(shown.id < 0)
  assert.ok(Date.parse(shown.created_at))
  assert.deepEqual({ ...shown, id: 0, created_at: '' }, {
    id: 0, author_name: 'Ada', author_kind: 'human', body: 'My draft', anchor_text: 'quoted', resolved: false, created_at: '',
  })
  assert.equal(change({}).comments.length, 1)

  page.render().submitComment('Second', null)
  assert.equal(runtime.visits.length, 1)
  options.onFinish()
  page.render().submitComment('Second', null)
  assert.deepEqual(runtime.visits[1].data, { body: 'Second', anchor_text: null, author_name: 'Ada' })
})

test('a blank comment, or one from someone who cannot comment, is not posted', () => {
  open().render().submitComment(' \n', null)
  assert.deepEqual(runtime.visits, [])
  open({ canComment: false }).render().submitComment('My draft', null)
  assert.deepEqual(runtime.visits, [])
})

test('every way a post can fail keeps the draft with its own message', () => {
  const failure = (fail) => {
    const page = open()
    page.render().submitComment('My draft', 'quoted')
    const returned = fail(lastVisit('post'))
    const { failedComment } = page.render()
    assert.deepEqual(
      { ...failedComment, message: '', uncertain: false },
      { body: 'My draft', anchor: 'quoted', message: '', uncertain: false, previousIds: [7], authorName: 'Ada', checkedMissing: false },
    )
    return [failedComment.message, failedComment.uncertain, returned]
  }
  const interrupted = 'Posting was interrupted. Check whether the comment was saved.'
  assert.deepEqual(failure((o) => o.onError({ comment: 'Too long.' })), ['Too long.', false, undefined])
  assert.deepEqual(failure((o) => o.onError({})), ['Could not post this comment.', false, undefined])
  for (const [status, uncertain] of [[422, false], [408, true], [499, false], [500, true], [503, true]]) {
    assert.deepEqual(failure((o) => o.onHttpException({ status })), [`Could not post this comment (${status}).`, uncertain, false])
  }
  assert.deepEqual(failure((o) => o.onCancel()), [interrupted, true, undefined])
})

test('a refused comment can be retried at once, and an uncertain one only after a check found no copy', () => {
  const refused = open()
  refused.render().submitComment('My draft', 'quoted')
  lastVisit('post').onError({})
  lastVisit('post').onFinish()
  refused.render({ canComment: false }).retryFailedComment()
  assert.equal(runtime.visits.length, 1)
  refused.render({ canComment: true }).retryFailedComment()
  assert.deepEqual(runtime.visits[1].data, { body: 'My draft', anchor_text: 'quoted', author_name: 'Ada' })
  assert.equal(refused.render().failedComment, null)

  const page = openUncertain()
  page.render().retryFailedComment()
  assert.equal(runtime.visits.length, 1)
  page.render().checkFailedComment()
  assert.deepEqual(plain(lastVisit('reload')), { only: ['comments', 'ownership'] })
  assert.equal(lastVisit('reload').onHttpException({ status: 500 }), false)
  page.render().checkFailedComment()
  assert.equal(runtime.visits.length, 2)
  answerCheck([COMMENT])
  const { failedComment, checkingComment } = page.render()
  assert.equal(failedComment.uncertain, true)
  assert.deepEqual([failedComment.checkedMissing, failedComment.message, failedComment.body, checkingComment], [true, UNSAVED, 'My draft', false])
  page.render().retryFailedComment()
  assert.equal(runtime.visits[2].kind, 'post')
})

test('a check recognizes only a new saved copy of the same comment', () => {
  for (const row of [
    { ...SAVED, id: COMMENT.id }, { ...SAVED, id: -1 }, { ...SAVED, id: 0 }, { ...SAVED, author_kind: 'agent' }, { ...SAVED, author_name: 'Bo' },
    { ...SAVED, body: 'Other' }, { ...SAVED, anchor_text: null },
  ]) {
    const page = openUncertain()
    page.render().checkFailedComment()
    answerCheck([COMMENT, row])
    assert.equal(page.render().failedComment.checkedMissing, true)
    assert.equal(page.render().commentNotice, null)
  }
  // The author is whoever posted it, whatever they are called by now.
  const page = openUncertain()
  page.render({ identityName: 'Renamed' }).checkFailedComment()
  answerCheck([COMMENT, SAVED])
  assert.equal(page.render().failedComment, null)
  assert.equal(page.render().commentNotice, ALREADY_SAVED)
  page.render().submitComment('Next', null)
  assert.equal(page.render().commentNotice, null)
})

test('the rows known when posting are the latest ones, though the callback is older', () => {
  const page = open()
  const { submitComment } = page.render()
  page.render({ comments: [COMMENT, SAVED] })
  submitComment('My draft', 'quoted')
  lastVisit('post').onCancel()
  assert.deepEqual(page.render().failedComment.previousIds, [7, 8])
})

test('a check that was overtaken by dismissing or posting changes nothing', () => {
  for (const overtake of [
    (page) => page.render().dismissFailedComment(),
    (page) => page.render().submitComment('Next', null),
  ]) {
    const page = openUncertain()
    page.render().checkFailedComment()
    const check = lastVisit('reload')
    overtake(page)
    assert.equal(page.render().checkingComment, false)
    answerCheck([COMMENT], check)
    answerCheck([COMMENT, SAVED], check)
    assert.equal(page.render().failedComment, null)
    assert.equal(page.render().commentNotice, null)
  }
  // Nor does it end the check that followed it.
  const page = openUncertain()
  page.render().checkFailedComment()
  const stale = lastVisit('reload')
  page.render().submitComment('Next', null)
  lastVisit('post').onCancel()
  page.render().checkFailedComment()
  stale.onFinish()
  assert.equal(page.render().checkingComment, true)
})

test('of two checks started from one render, only the newer answer counts', () => {
  const page = openUncertain()
  const { checkFailedComment } = page.render()
  checkFailedComment()
  const older = lastVisit('reload')
  checkFailedComment()
  const newer = lastVisit('reload')
  assert.notEqual(older, newer)

  answerCheck([COMMENT], older)
  const pending = page.render()
  assert.deepEqual([pending.failedComment.body, pending.failedComment.checkedMissing, pending.checkingComment], ['My draft', false, true])

  answerCheck([COMMENT, SAVED], newer)
  // Nor does an older answer that comes last bring the draft back.
  for (const late of [() => {}, () => answerCheck([COMMENT], older)]) {
    late()
    const { failedComment, commentNotice, checkingComment } = page.render()
    assert.deepEqual([failedComment, commentNotice, checkingComment], [null, ALREADY_SAVED, false])
  }
})

test('resolving marks only its comment, and asks once', () => {
  const page = open()
  const other = { ...COMMENT, id: 9 }
  page.render().resolveComment(COMMENT)
  const [{ url, data, options, change }] = runtime.visits
  assert.deepEqual([url, data, plain(options)], ['/comments/7/resolve', { by: 'Ada' }, VISIT])
  assert.deepEqual(change({ comments: [COMMENT, other] }).comments, [{ ...COMMENT, resolved: true }, other])
  assert.deepEqual(change({}).comments, [])
  assert.deepEqual([...page.render().resolvingComments], [7])
  assert.equal(page.render().commentNotice, 'Resolving comment…')
  page.render().resolveComment(COMMENT)
  assert.equal(runtime.visits.length, 1)
  options.onSuccess()
  options.onFinish()
  assert.equal(runtime.visits.length, 1)
  assert.equal(page.render().resolvingComments.size, 0)
  assert.equal(page.render().commentNotice, null)
})

test('comments being resolved at the same time finish on their own', () => {
  const other = { ...COMMENT, id: 9 }
  const page = open({ comments: [COMMENT, other] })
  page.render().resolveComment(COMMENT)
  const first = lastVisit('patch')
  page.render().resolveComment(other)
  assert.deepEqual(runtime.visits.map(({ url }) => url), ['/comments/7/resolve', '/comments/9/resolve'])
  assert.deepEqual([...page.render().resolvingComments], [7, 9])
  first.onSuccess()
  first.onFinish()
  assert.deepEqual([...page.render().resolvingComments], [9])
  page.render().resolveComment(other)
  assert.equal(runtime.visits.length, 2)
})

test('a comment that cannot be resolved is not asked about', () => {
  const placeholder = { ...COMMENT, id: -5 }
  const done = { ...COMMENT, resolved: true }
  for (const [props, comment] of [
    [{ comments: [placeholder] }, placeholder], [{ comments: [] }, COMMENT], [{ comments: [done] }, COMMENT], [{ canComment: false }, COMMENT],
  ]) {
    open(props).render().resolveComment(comment)
    assert.deepEqual(runtime.visits, [])
  }
})

test('an unconfirmed resolve says so and reloads until that comment is confirmed', () => {
  for (const [fail, returned] of [[(o) => o.onError({}), undefined], [(o) => o.onHttpException({ status: 500 }), false], [(o) => o.onCancel(), undefined]]) {
    const page = open({ comments: [COMMENT, { ...COMMENT, id: 9 }] })
    page.render().resolveComment(COMMENT)
    const failing = lastVisit('patch')
    assert.equal(fail(failing), returned)
    failing.onFinish()
    assert.deepEqual(plain(lastVisit('reload')), { only: ['comments', 'ownership'] })
    assert.equal(lastVisit('reload').onHttpException({ status: 500 }), false)
    assert.equal(page.render().commentNotice, UNRESOLVED)

    const resolveNext = (id, settle) => {
      page.render().resolveComment({ ...COMMENT, id })
      settle(lastVisit('patch'))
      lastVisit('patch').onFinish()
      return page.render().commentNotice
    }
    assert.equal(resolveNext(9, (o) => o.onCancel()), UNRESOLVED)
    assert.equal(resolveNext(9, (o) => o.onSuccess()), UNRESOLVED)
    assert.equal(resolveNext(7, (o) => o.onSuccess()), null)
  }
})

test('a change to the resolving or unconfirmed comments leaves what an earlier render was given as it was', () => {
  Object.assign(runtime, { slots: [], effects: [] })
  runtime.visits.length = 0
  const other = { ...COMMENT, id: 9 }
  const commentsRef = { current: [COMMENT, other] }
  const renderResolution = () => {
    runtime.cursor = 0
    return useCommentResolution({ commentsRef, canComment: true, identityName: 'Ada' })
  }
  const resolveNext = (comment) => {
    renderResolution().resolveComment(comment)
    return lastVisit('patch')
  }
  const given = []
  let first, second
  for (const step of [
    () => {},
    () => { first = resolveNext(COMMENT) },
    () => { second = resolveNext(other) },
    () => first.onCancel(),
    () => first.onFinish(),
    () => second.onCancel(),
    () => second.onFinish(),
    () => resolveNext(COMMENT).onSuccess(),
    () => resolveNext(other).onSuccess(),
  ]) {
    step()
    given.push(renderResolution())
  }
  assert.deepEqual(given.map(({ resolvingComments, resolveErrors }) => [[...resolvingComments], [...resolveErrors]]), [
    [[], []],
    [[7], []],
    [[7, 9], []],
    [[7, 9], [7]],
    [[9], [7]],
    [[9], [7, 9]],
    [[], [7, 9]],
    [[7], [9]],
    [[7, 9], []],
  ])
})

test('the notice prefers an unconfirmed resolve, then one in progress, then posting', () => {
  const page = openUncertain({ comments: [COMMENT, { ...COMMENT, id: 9 }] })
  page.render().checkFailedComment()
  answerCheck([SAVED])
  assert.equal(page.render().commentNotice, ALREADY_SAVED)
  page.render().resolveComment(COMMENT)
  assert.equal(page.render().commentNotice, 'Resolving comment…')
  const resolving = lastVisit('patch')
  resolving.onCancel()
  assert.equal(page.render().commentNotice, UNRESOLVED)
  page.render().clearCommentNotice()
  assert.equal(page.render().commentNotice, 'Resolving comment…')
  resolving.onFinish()
  assert.equal(page.render().commentNotice, null)
})

test('the composer binds the selection, else the clicked paragraph, else the unique quote', () => {
  const range = (view, quote) => {
    const page = open({ viewRef: { current: view } })
    page.render().openComposer(quote)
    const { composerAnchor, getComposerRange } = page.render()
    assert.equal(composerAnchor, quote)
    return getComposerRange()
  }
  assert.deepEqual(range(editorView({ from: 12, to: 17 }), 'Alpha'), { from: 12, to: 17 })
  assert.deepEqual(range(caret(editorView(), 12, 24), 'Alpha gamma.'), { from: 12, to: 24 })
  assert.deepEqual(range(editorView({ from: 0, to: 11, text: 'First|block. Rest' }), 'First\nblock'), { from: 0, to: 11 })
  assert.deepEqual(range(caret(editorView({ text: 'First|block. Rest' }), 0, 12), 'First\nblock.'), { from: 0, to: 12 })
  // A selection or paragraph that is not the quote does not stand in for it.
  assert.deepEqual(range(caret(editorView({ from: 12, to: 17 }), 12, 24), 'beta'), { from: 6, to: 10 })
  assert.equal(range(editorView(), 'absent'), null)
  assert.equal(range(null, 'Alpha'), null)
})

test('a composer range follows edits, and once lost stays lost', () => {
  const opened = () => {
    const page = open({ viewRef: { current: editorView({ from: 12, to: 17 }) } })
    page.render().openComposer('Alpha')
    return page
  }
  const moved = opened()
  moved.view.state.doc.text = `Hi. ${moved.view.state.doc.text}`
  moved.view.state.shift = 4
  assert.deepEqual(moved.render().getComposerRange(), { from: 16, to: 21 })

  const typed = opened()
  typed.view.state.typedAt = 17
  assert.deepEqual(typed.render().getComposerRange(), { from: 12, to: 17 })

  for (const lose of [
    (state) => { state.doc.text = 'Alpha beta. Other gamma.' },
    (state) => { state.lost = true },
    (state) => { state.doc.text = 'Alpha' },
  ]) {
    const page = opened()
    const { text } = page.view.state.doc
    lose(page.view.state)
    assert.equal(page.render().getComposerRange(), null)
    Object.assign(page.view.state, { lost: false })
    page.view.state.doc.text = text
    assert.equal(page.render().getComposerRange(), null)
  }

  // An end that cannot be bound leaves no range, not even an earlier draft's.
  for (const end of [12, 17]) {
    const unbound = opened()
    runtime.unbindable = end
    unbound.render().openComposer('Alpha')
    assert.equal(unbound.render().getComposerRange(), null)
  }

  const closed = opened()
  closed.render().cancelComposer()
  assert.equal(closed.render().getComposerRange(), null)
})

test('the composer stays closed while a comment is posting or failed', () => {
  const page = open()
  const { openComposer } = page.render()
  page.render().submitComment('My draft', null)
  openComposer('Alpha')
  assert.equal(page.render().composerAnchor, null)
  lastVisit('post').onCancel()
  lastVisit('post').onFinish()
  page.render().openComposer('Alpha')
  assert.equal(page.render().composerAnchor, null)
  page.render().dismissFailedComment()
  page.render().openComposer('Alpha')
  assert.equal(page.render().composerAnchor, 'Alpha')
})

test('the draft anchor is marked on desktop until the composer closes', () => {
  const mark = (from, to) => ['set', 'comment-anchor-draft', [{ from, to }]]
  const clear = ['clear', 'comment-anchor-draft']
  const page = open({ viewRef: { current: editorView({ from: 12, to: 17 }) } })
  page.render().openComposer('Alpha')
  assert.equal(page.render().composerOpen, true)
  page.view.state.doc.text = `Hi. ${page.view.state.doc.text}`
  page.view.state.shift = 4
  page.render({ docTick: 1 })
  assert.deepEqual(runtime.highlights, [mark(12, 17), clear, mark(16, 21)])
  page.view.state.lost = true
  page.render({ docTick: 2 })
  assert.deepEqual(runtime.highlights.slice(3), [clear, ['set', 'comment-anchor-draft', []]])
  page.render().cancelComposer()
  page.render()
  assert.deepEqual(runtime.highlights.slice(5), [clear])

  const shrinking = open({ viewRef: { current: editorView({ from: 12, to: 17 }) } })
  shrinking.render().openComposer('Alpha')
  shrinking.render()
  shrinking.render({ isMobile: true })
  assert.deepEqual(runtime.highlights, [mark(12, 17), clear])

  const phone = open({ isMobile: true })
  phone.render().openComposer('Alpha')
  const { composerAnchor, composerOpen } = phone.render()
  assert.deepEqual([composerAnchor, composerOpen, runtime.highlights], ['Alpha', false, []])
})

test('a mode change, a post, closing and cancelling all close the composer, and some refocus the editor', () => {
  const closing = (close) => {
    const page = open()
    page.render().openComposer('beta')
    close(page)
    assert.equal(page.render().composerAnchor, null)
    return page.view.focused
  }
  assert.equal(closing((page) => page.render({ effectiveMode: 'edit' })), 0)
  assert.equal(closing((page) => page.render().submitComment('Unanchored', null)), 0)
  assert.equal(closing((page) => page.render().cancelComposer()), 0)
  assert.equal(closing((page) => page.render().closeComposer()), 1)
  assert.equal(closing((page) => page.render().submitAnchoredComment('My draft')), 1)
  assert.deepEqual(runtime.visits[0].data, { body: 'My draft', anchor_text: 'beta', author_name: 'Ada' })
})

test('each callback changes only when what it uses does', () => {
  const CALLBACKS = [
    'submitComment', 'resolveComment', 'openComposer', 'retryFailedComment', 'checkFailedComment', 'cancelComposer', 'closeComposer',
    'submitAnchoredComment', 'getComposerRange',
  ]
  const changed = (page, change) => {
    const before = page.render()
    change(page)
    const after = page.render()
    return CALLBACKS.filter((name) => before[name] !== after[name]).sort()
  }
  const set = (change) => (page) => page.render(change)
  const page = open()
  assert.deepEqual(changed(page, set({})), [])
  assert.deepEqual(changed(page, set({ comments: [], effectiveMode: 'edit', isMobile: true, docTick: 1 })), [])
  assert.deepEqual(changed(page, set({ slug: 'other' })), ['retryFailedComment', 'submitAnchoredComment', 'submitComment'])
  const asAuthor = ['resolveComment', 'retryFailedComment', 'submitAnchoredComment', 'submitComment']
  assert.deepEqual(changed(page, set({ identityName: 'Bo' })), asAuthor)
  assert.deepEqual(changed(page, set({ canComment: false })), asAuthor)
  assert.deepEqual(changed(page, set({ viewRef: { current: editorView() } })), [
    'closeComposer', 'getComposerRange', 'openComposer', 'submitAnchoredComment',
  ])
  assert.deepEqual(changed(page, () => page.render().openComposer('beta')), ['getComposerRange', 'submitAnchoredComment'])

  const failing = open()
  assert.deepEqual(changed(failing, () => {
    failing.render().submitComment('My draft', null)
    lastVisit('post').onCancel()
  }), ['checkFailedComment', 'openComposer', 'retryFailedComment'])
  assert.deepEqual(changed(failing, () => failing.render().checkFailedComment()), ['checkFailedComment'])
})
