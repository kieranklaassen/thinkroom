import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test, { beforeEach, mock } from 'node:test'

// A one-hook runtime: refs live in slots, so calling the hook again is its next
// render. The effect runs again, after its cleanup, when its deps changed.
const runtime = { slots: [], cursor: 0, effect: null, next: null, reloads: [], subscriptions: [] }
globalThis.metaChannelRuntime = runtime

const stub = (source) => `data:text/javascript,${encodeURIComponent(`const r = globalThis.metaChannelRuntime\n${source}`)}`
const STUBS = {
  react: stub(`
    export const useRef = (initial) => r.slots[r.cursor++] ??= { current: initial }
    export const useEffect = (run, deps) => { r.next = { run, deps } }
  `),
  '@inertiajs/react': stub('export const router = { reload: (options) => r.reloads.push(options) }'),
  './cable': stub(`
    export const getConsumer = (identity) => ({ subscriptions: { create(params, handlers) {
      const subscription = { identity, params, ...handlers, live: true, unsubscribe() { subscription.live = false } }
      r.subscriptions.push(subscription)
      return subscription
    } } })
  `),
}
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('use_meta_channel.ts') && STUBS[specifier]) return { url: STUBS[specifier], shortCircuit: true }
    return nextResolve(specifier, context)
  },
})
const { useMetaChannel } = await import('../../app/frontend/lib/use_meta_channel.ts')

function render(slug, options) {
  runtime.cursor = 0
  useMetaChannel(slug, options)
  const { run, deps } = runtime.next
  if (runtime.effect?.deps.every((dep, index) => Object.is(dep, deps[index]))) return channel()
  runtime.effect?.cleanup()
  runtime.effect = { deps, cleanup: run() }
  return channel()
}
const channel = () => runtime.subscriptions.at(-1)
const leave = () => runtime.effect.cleanup()
const settle = () => mock.timers.tick(1000)

beforeEach((t) => {
  Object.assign(runtime, { slots: [], effect: null, reloads: [], subscriptions: [] })
  mock.timers.enable({ apis: ['setTimeout'] })
  t.after(() => mock.timers.reset())
})

test('a burst of events is one background reload of only what changed', () => {
  const { received } = render('doc')
  received({ event: 'suggestions' })
  mock.timers.tick(100)
  received({ event: 'activities' })
  received({ event: 'suggestions' })
  mock.timers.tick(149)
  assert.deepEqual(runtime.reloads, [])
  mock.timers.tick(1)
  // Not async, it would cancel an accept that is still on its way.
  assert.deepEqual(runtime.reloads, [{ only: ['suggestions', 'activities'], async: true }])

  received({ event: 'comments' })
  settle()
  assert.deepEqual(runtime.reloads[1].only, ['comments'])
})

test('every connection fetches what was broadcast while there was none', () => {
  const { connected } = render('doc')
  for (const count of [1, 2]) {
    connected()
    settle()
    assert.equal(runtime.reloads.length, count)
    assert.deepEqual(runtime.reloads.at(-1).only, ['suggestions', 'comments', 'activities', 'presences', 'highlight_names'])
  }
})

for (const [how, end] of [
  ['deleted', (subscription) => subscription.received({ event: 'document_deleted' })],
  ['gone on reconnecting', (subscription) => subscription.rejected()],
]) {
  test(`a document ${how} leaves once and is never reloaded again`, () => {
    let deleted = 0
    const subscription = render('doc', { onDeleted: () => { deleted += 1 } })
    subscription.received({ event: 'comments' })
    end(subscription)
    settle()
    subscription.received({ event: 'comments' })
    subscription.received({ event: 'document_deleted' })
    subscription.connected()
    settle()
    assert.deepEqual(runtime.reloads, [])
    assert.equal(deleted, 1)
  })
}

test('moving to another document drops the reload the last one was waiting for', () => {
  const first = render('first')
  first.received({ event: 'comments' })
  const second = render('second')
  settle()
  assert.deepEqual(runtime.reloads, [])
  assert.equal(first.live, false)
  assert.deepEqual(second.params, { channel: 'DocumentMetaChannel', slug: 'second' })

  second.received({ event: 'suggestions' })
  settle()
  assert.deepEqual(runtime.reloads.map(({ only }) => only), [['suggestions']])
  second.received({ event: 'comments' })
  leave()
  settle()
  assert.equal(runtime.reloads.length, 1)
})

test('a changed viewer gets a new subscription, and another render does not', () => {
  const guest = render('doc', { connectionIdentity: 'guest' })
  assert.equal(render('doc', { connectionIdentity: 'guest' }), guest)
  const account = render('doc', { connectionIdentity: 'account' })
  assert.equal(guest.live, false)
  assert.equal(account.identity, 'account')
})

test('an event reaches the handlers of the latest render without a reload', () => {
  const seen = []
  const handlers = (name) => ({
    onDeleted: () => seen.push([name, 'deleted']),
    onTitle: (title) => seen.push([name, title]),
    onEditingLock: (locked) => seen.push([name, locked]),
    onContentReset: () => seen.push([name, 'reset']),
    onWritingPass: () => seen.push([name, 'pass']),
    onVersionAvailable: (version) => seen.push([name, version]),
  })
  const { received } = render('doc', handlers('old'))
  render('doc', handlers('new'))
  received({ event: 'title', title: 'Plan' })
  received({ event: 'editing_lock', locked: false })
  received({ event: 'content_reset' })
  received({ event: 'writing_pass' })
  // The first version is the one this tab loaded; only a different one is news.
  for (const version of ['v1', 'v1', 'v2']) received({ event: 'version', version })
  settle()
  assert.deepEqual(runtime.reloads, [])
  received({ event: 'document_deleted' })
  assert.deepEqual(seen, ['Plan', false, 'reset', 'pass', 'v2', 'deleted'].map((value) => ['new', value]))
})
