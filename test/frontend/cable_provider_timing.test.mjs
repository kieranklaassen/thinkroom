import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Awareness, encodeAwarenessUpdate, removeAwarenessStates } from 'y-protocols/awareness'
import * as Y from 'yjs'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (/^\.\.?\//.test(specifier) && !path.extname(specifier) && context.parentURL?.startsWith('file:')) {
      const file = path.resolve(path.dirname(fileURLToPath(context.parentURL)), `${specifier}.ts`)
      if (existsSync(file)) return nextResolve(pathToFileURL(file).href, context)
    }
    return nextResolve(specifier, context)
  },
})

const windowListeners = new Map()
globalThis.window = {
  addEventListener: (event, handler) => windowListeners.set(event, handler),
  removeEventListener: (event) => windowListeners.delete(event),
}
globalThis.document = { querySelector: () => ({ content: 'test-csrf-token' }) }

const { CableProvider } = await import('../../app/frontend/editor/cable_provider.ts')

const toBase64 = (bytes) => Buffer.from(bytes).toString('base64')
const fromBase64 = (text) => new Uint8Array(Buffer.from(text, 'base64'))

// Time stands still until the test moves it, so each assertion names the exact
// millisecond a frame is due.
function connect(t, options = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
  t.mock.method(console, 'warn', () => {})
  const doc = new Y.Doc()
  const sent = []
  const subscription = {
    identifier: 'initial',
    send: (frame) => sent.push({ ...frame, text: doc.getText('t').toString() }),
    unsubscribe() {},
  }
  let callbacks
  const consumer = {
    subscriptions: {
      create(params, handlers) {
        callbacks = handlers
        subscription.params = params
        return subscription
      },
    },
  }
  const provider = new CableProvider(doc, 'demo', {
    consumer, ackTimeoutMs: 10_000, retryBaseMs: 250, retryMaxMs: 1_000, seedRetryMs: 3_000, ...options,
  })
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 204 }))
  t.after(() => provider.destroy())
  const of = (...types) => sent.filter(({ type }) => types.includes(type))
  return {
    doc, provider, subscription,
    updates: () => of('update', 'sync-reply'),
    presence: () => of('awareness'),
    requests: () => of('seed-request'),
    tick: (ms) => t.mock.timers.tick(ms),
    type: (text) => doc.getText('t').insert(doc.getText('t').length, text),
    receive: (frame) => callbacks.received(frame),
    disconnect: () => callbacks.disconnected(),
    reject: () => callbacks.rejected(),
  }
}

function handshake(extra = {}) {
  const empty = new Y.Doc()
  return {
    type: 'sync',
    update: toBase64(Y.encodeStateAsUpdate(empty)),
    sv: toBase64(Y.encodeStateVector(empty)),
    generation: 1,
    ...extra,
  }
}

function textOf(frames) {
  const server = new Y.Doc()
  for (const { update } of frames) Y.applyUpdate(server, fromBase64(update))
  return server.getText('t').toString()
}

function assertSendsAfter(h, count, ms) {
  h.tick(ms - 1)
  assert.equal(h.updates().length, count, `nothing before ${ms} ms`)
  h.tick(1)
  assert.equal(h.updates().length, count + 1, `one frame at ${ms} ms`)
}

const settled = async () => {
  for (let i = 0; i < 20; i += 1) await null
}

const refuse = (h) => h.receive({ type: 'nack', seq: h.updates().at(-1).seq, reason: 'retryable' })
const accept = (h) => h.receive({ type: 'ack', seq: h.updates().at(-1).seq })

test('retries wait twice as long each time up to the maximum, and any settled edit starts over', async (t) => {
  const endings = {
    'a receipt': accept,
    'a final refusal': (h) => h.receive({ type: 'nack', seq: h.updates().at(-1).seq, reason: 'invalid' }),
    'a stored save': async (h) => {
      h.provider.persistCurrentState()
      await settled()
    },
    'a locked document': (h) => h.receive({ type: 'write-denied' }),
    'a new handshake': (h) => h.receive(handshake()),
  }
  const h = connect(t)
  h.receive(handshake())
  for (const [name, end] of Object.entries(endings)) {
    h.type('a')
    for (const delay of [250, 500, 1_000, 1_000]) {
      const count = h.updates().length
      refuse(h)
      assertSendsAfter(h, count, delay)
    }
    await end(h)
    h.type('b')
    const count = h.updates().length
    refuse(h)
    assertSendsAfter(h, count, 250)
    accept(h)
    if (h.provider.inFlight) accept(h)
    assert.equal(h.provider.inFlight, null, name)
  }
})

test('a receipt that never comes is waited for, then the edit waits its backoff and goes out again', (t) => {
  const h = connect(t)
  h.receive(handshake())
  h.type('a')
  h.tick(9_999)
  assert.ok(h.provider.inFlight)
  h.tick(1)
  assert.equal(h.provider.inFlight, null)
  assertSendsAfter(h, 1, 250)

  accept(h)
  h.tick(60_000)
  assert.equal(h.updates().length, 2, 'a received answer ends the wait')
})

test('the wait for a receipt belongs to one frame, and ends with it', (t) => {
  const h = connect(t)
  h.receive(handshake())
  h.type('a')
  h.tick(6_000)
  accept(h)
  h.type('b')
  h.tick(6_000)
  assert.ok(h.provider.inFlight, 'the first frame’s wait does not time out the second')
  h.disconnect()
  h.receive(handshake())
  h.tick(6_000)
  assert.ok(h.provider.inFlight, 'a wait from before the drop does not time out the resend')
  h.disconnect()
  h.tick(60_000)
  assert.equal(h.updates().length, 3)
})

test('a frame answered before its wait began does not time out the next one', (t) => {
  const h = connect(t)
  h.receive(handshake())
  const { send } = h.subscription
  h.subscription.send = (frame) => {
    send(frame)
    if (frame.type === 'update') h.receive({ type: 'ack', seq: frame.seq })
  }
  h.type('a')
  h.subscription.send = send
  h.tick(6_000)
  h.type('b')
  h.tick(4_000)
  assert.ok(h.provider.inFlight)
})

test('edits typed during a backoff wait for it', (t) => {
  const h = connect(t)
  h.receive(handshake())
  h.type('a')
  refuse(h)
  h.type('b')
  assertSendsAfter(h, 1, 250)
  assert.equal(textOf(h.updates().slice(1)), 'ab')
})

test('a disconnect or a new handshake ends a backoff and the edit goes out once', (t) => {
  const h = connect(t)
  h.receive(handshake())
  h.type('a')
  refuse(h)
  h.disconnect()
  h.tick(60_000)
  assert.equal(h.updates().length, 1)
  h.receive(handshake())
  assert.deepEqual(h.updates().map(({ type, seq }) => [type, seq]), [['update', 1], ['sync-reply', 1]])

  refuse(h)
  h.receive(handshake())
  assert.equal(h.updates().length, 3)
  accept(h)
  h.tick(60_000)
  assert.equal(h.updates().length, 3)
})

test('a deleted document or a locked one ends the backoff and the wait for a receipt', (t) => {
  for (const [backoff, end] of [
    [true, (h) => h.reject()],
    [false, (h) => h.reject()],
    [true, (h) => h.receive({ type: 'write-denied' })],
    [false, (h) => h.receive({ type: 'write-denied' })],
  ]) {
    t.mock.timers.reset()
    const h = connect(t)
    h.receive(handshake())
    h.type('a')
    if (backoff) refuse(h)
    end(h)
    h.tick(60_000)
    assert.equal(h.updates().length, 1)
    assert.equal(h.provider.queued.length, 0)
  }

  t.mock.timers.reset()
  const h = connect(t)
  h.receive(handshake())
  h.type('a')
  refuse(h)
  h.receive({ type: 'write-denied' })
  h.type('b')
  assert.equal(h.updates().length, 2, 'a later edit does not sit out the old backoff')
})

test('after a destroy no timer sends anything', (t) => {
  for (const prepare of [(h) => refuse(h), () => {}, (h) => h.provider.awareness.setLocalState({ user: {} })]) {
    t.mock.timers.reset()
    const h = connect(t)
    h.receive(handshake())
    h.type('a')
    prepare(h)
    h.provider.destroy()
    const [updates, presence, inFlight] = [h.updates().length, h.presence().length, h.provider.inFlight]
    h.tick(60_000)
    assert.equal(h.provider.inFlight, inFlight)
    assert.deepEqual([h.updates().length, h.presence().length], [updates, presence])
  }
})

test('edits too large for one frame leave oldest first after a drop', (t) => {
  const h = connect(t)
  h.receive(handshake())
  for (const letter of ['a', 'b', 'c']) h.type(letter.repeat(900_000))
  h.disconnect()
  h.receive(handshake())
  assert.ok(textOf([h.updates()[1]]) === 'a'.repeat(900_000))
})

function holdSaves(t) {
  const calls = []
  t.mock.method(globalThis, 'fetch', (_url, { method, body, keepalive }) =>
    new Promise((resolve, reject) => {
      calls.push({ method, bytes: Buffer.byteLength(body), body: JSON.parse(body), keepalive, fail: () => reject(new Error('offline')) })
    }),
  )
  t.after(() => calls.forEach(({ fail }) => fail()))
  return calls
}

test('a save takes keepalive only within 64 KiB, and a snapshot only within 60', async (t) => {
  const h = connect(t)
  const calls = holdSaves(t)
  const settle = async () => {
    calls.at(-1).fail()
    await settled()
  }
  const snapshot = (length) => ({ content: 's'.repeat(length), spans: [], state_vector: '' })
  h.provider.persistCurrentState(snapshot(0))
  const empty = calls[0].bytes
  await settle()
  for (const [bytes, included] of [[60 * 1024, true], [60 * 1024 + 1, false]]) {
    h.provider.persistCurrentState(snapshot(bytes - empty))
    assert.equal('content' in calls.at(-1).body, included, `${bytes} bytes`)
    await settle()
  }

  h.type('x'.repeat(49_300))
  h.provider.persistCurrentState()
  assert.ok(calls.at(-1).bytes > 64 * 1024 && calls.at(-1).bytes < 65 * 1024)
  assert.equal(calls.at(-1).keepalive, false)
})

test('a large edit whose save failed is sent again when the page closes', async (t) => {
  const h = connect(t)
  const calls = holdSaves(t)
  h.type('x'.repeat(100_000))
  h.provider.persistCurrentState()
  calls[0].fail()
  await settled()
  windowListeners.get('pagehide')()
  assert.equal(calls.length, 2)
  assert.equal(calls[1].method, 'POST')
  assert.equal(textOf([calls[1].body]).length, 100_000)
})

test('a save with more than fits takes the frame in flight first', (t) => {
  const h = connect(t)
  const calls = holdSaves(t)
  h.receive(handshake())
  h.type('a'.repeat(1_200_000))
  h.type('b'.repeat(1_200_000))
  h.provider.persistCurrentState()
  assert.ok(textOf([calls[0].body]) === 'a'.repeat(1_200_000))
})

test('a stored save settles the seed claim before the next frame leaves', async (t) => {
  const h = connect(t)
  h.receive(handshake({ seed: true, seed_content: 'x', seed_claim: 'claim' }))
  h.type('seed')
  const peer = new Y.Doc()
  peer.getText('t').insert(0, 'peer')
  h.receive({ type: 'update', update: toBase64(Y.encodeStateAsUpdate(peer)) })
  h.provider.persistCurrentState()
  h.type('!')
  await settled()
  assert.equal(h.updates().length, 2)
  assert.ok(!('seed_claim' in h.updates()[1]))
  assert.match(h.updates()[1].text, /peer/)
})

test('a superseded seed is neither saved when the page closes nor merged with what is stored', (t) => {
  const h = connect(t)
  const calls = holdSaves(t)
  h.receive(handshake({ seed: true, seed_content: 'x', seed_claim: 'claim' }))
  h.type('seed')
  h.receive({ type: 'write-denied', stale: true })
  assert.equal(h.provider.discarded, true)
  h.type(' late')
  windowListeners.get('pagehide')()
  assert.equal(calls.length, 0)

  const stored = new Y.Doc()
  Y.applyUpdate(stored, Y.encodeStateAsUpdate(h.doc))
  stored.getText('t').insert(0, 'stored ')
  h.receive(handshake({
    update: toBase64(Y.encodeStateAsUpdate(stored)),
    sv: toBase64(Y.encodeStateVector(stored)),
  }))
  assert.equal(h.doc.getText('t').toString(), 'seed late')
})

test('a receipt or a save that comes after a destroy sends and merges nothing', async (t) => {
  const h = connect(t)
  h.receive(handshake({ seed: true, seed_content: 'x', seed_claim: 'claim' }))
  h.type('a')
  const peer = new Y.Doc()
  peer.getText('t').insert(0, 'peer')
  h.receive({ type: 'update', update: toBase64(Y.encodeStateAsUpdate(peer)) })
  h.type('b')
  h.provider.destroy()
  await settled()
  assert.equal(h.doc.getText('t').toString(), 'ab')
  accept(h)
  assert.equal(h.updates().length, 1)
})

test('a save of the snapshot alone does not settle the seed claim', async (t) => {
  const h = connect(t)
  h.provider.seedClaim = 'claim'
  h.provider.persistCurrentState({ content: '', spans: [], state_vector: '' })
  await settled()
  assert.equal(h.provider.seedClaim, 'claim')
})

test('what is owed leaves before anyone hears the document is live', (t) => {
  const h = connect(t)
  h.type('a')
  let sentBefore
  h.provider.on('synced', () => { sentBefore = h.updates().length })
  h.receive(handshake())
  assert.equal(sentBefore, 1)
})

test('an edit the server refuses for good is dropped and the next one goes out at once', (t) => {
  const h = connect(t)
  h.receive(handshake())
  h.type('a')
  h.doc.getText('other').insert(0, 'b')
  h.receive({ type: 'nack', seq: 1, reason: 'invalid' })
  assert.equal(h.updates().length, 2)
  assert.equal(textOf([h.updates()[1]]), '', 'the refused edit is not sent again')
  assert.equal(h.provider.queued.length, 0)
})

test('a receipt applies the held peer edits before the next frame leaves', (t) => {
  const h = connect(t)
  h.receive(handshake({ seed: true, seed_content: 'x', seed_claim: 'claim' }))
  h.type('seed')
  h.type('!')
  const peer = new Y.Doc()
  peer.getText('t').insert(0, 'peer')
  h.receive({ type: 'update', update: toBase64(Y.encodeStateAsUpdate(peer)) })
  assert.equal(h.doc.getText('t').toString(), 'seed!')

  accept(h)
  const next = h.updates()[1]
  assert.match(next.text, /peer/)
  assert.ok(!('seed_claim' in next))
})

test('a save stored after the handshake sends what is still queued as an ordinary update', async (t) => {
  const h = connect(t)
  h.receive(handshake())
  h.type('a')
  h.provider.persistCurrentState()
  h.type('b')
  await settled()
  assert.deepEqual(h.updates().map(({ type, seq }) => [type, seq]), [['update', 1], ['update', 2]])
})

test('a waiting writer asks for the seed after the delay, and again when nobody answers', (t) => {
  const h = connect(t)
  h.receive(handshake({ seed_pending: true }))
  for (const [ms, count] of [[2_999, 0], [1, 1], [10_000, 1], [2_999, 1], [1, 2]]) {
    h.tick(ms)
    assert.equal(h.requests().length, count)
  }
  h.disconnect()
  h.tick(60_000)
  assert.equal(h.requests().length, 2)
})

test('a waiting writer stops asking once the document is gone, superseded or closed', (t) => {
  for (const end of [
    (h) => h.reject(),
    (h) => h.provider.destroy(),
    (h) => h.receive(handshake({ generation: 2 })),
  ]) {
    for (const wait of [0, 3_000]) {
      t.mock.timers.reset()
      const h = connect(t)
      h.receive(handshake({ seed_pending: true }))
      h.tick(wait)
      const count = h.requests().length
      end(h)
      h.tick(60_000)
      assert.equal(h.requests().length, count)
    }
  }
})

test('only the handshake that follows a seed-request counts as its answer', (t) => {
  const h = connect(t)
  h.receive(handshake({ seed_pending: true }))
  h.tick(3_000)
  h.receive(handshake({ seed: true, seed_content: 'x', seed_claim: 'claim' }))
  h.type('a')
  h.receive(handshake())
  assert.deepEqual(h.updates().map(({ seq }) => seq), [1, 2], 'a later handshake resends what is unanswered')
})

test('presence changes inside 100 ms become one frame when they are up', (t) => {
  const h = connect(t)
  h.receive(handshake())
  const before = h.presence().length
  h.tick(40)
  h.provider.awareness.setLocalState({ n: 1 })
  h.provider.awareness.setLocalState({ n: 2 })
  h.tick(59)
  assert.equal(h.presence().length, before)
  h.tick(1)
  assert.equal(h.presence().length, before + 1)

  h.tick(100)
  h.provider.awareness.setLocalState({ n: 3 })
  assert.equal(h.presence().length, before + 2, 'a change after a quiet spell goes at once')
  h.tick(60_000)
  assert.equal(h.presence().length, before + 2)
})

test('leaving the page and losing focus send the waiting presence at once', async (t) => {
  const h = connect(t)
  h.receive(handshake())
  const before = h.presence().length
  h.provider.awareness.setLocalState({ n: 1 })
  windowListeners.get('blur')()
  assert.equal(h.presence().length, before + 1)
  h.provider.awareness.setLocalState({ n: 2 })
  await null
  assert.equal(h.presence().length, before + 2, 'a change made while the window loses focus goes too')

  h.provider.awareness.setLocalState(null)
  assert.equal(h.presence().length, before + 3)
  h.tick(60_000)
  assert.equal(h.presence().length, before + 3)
})

test('presence waiting when the connection drops or the document goes is not sent', (t) => {
  for (const end of ['disconnect', 'reject']) {
    t.mock.timers.reset()
    const h = connect(t)
    h.receive(handshake())
    h.provider.awareness.setLocalState({ n: 1 })
    const before = h.presence().length
    h[end]()
    h.provider.awareness.setLocalState({ n: 2 })
    windowListeners.get('blur')()
    h.tick(60_000)
    assert.equal(h.presence().length, before)
  }
})

test('a peer’s presence is shown but not sent on, and goes when the peer leaves', (t) => {
  const h = connect(t)
  h.receive(handshake())
  h.tick(1_000)
  const peer = new Awareness(new Y.Doc())
  t.after(() => peer.destroy())
  peer.setLocalState({ user: { name: 'Grace' } })
  h.receive({ type: 'awareness', update: toBase64(encodeAwarenessUpdate(peer, [peer.clientID])) })
  assert.ok(h.provider.awareness.getStates().has(peer.clientID))
  assert.equal(h.presence().length, 1)

  h.receive({ type: 'awareness-leave', client_id: peer.clientID })
  h.receive({ type: 'awareness-leave', client_id: h.doc.clientID })
  assert.deepEqual([...h.provider.awareness.getStates().keys()], [h.doc.clientID])
})

test('presence sent early does not shorten the next window', (t) => {
  const h = connect(t)
  h.receive(handshake())
  const before = h.presence().length
  h.tick(40)
  h.provider.awareness.setLocalState({ n: 1 })
  h.provider.awareness.setLocalState({ n: 2 })
  h.tick(20)
  windowListeners.get('blur')()
  h.tick(10)
  h.provider.awareness.setLocalState({ n: 3 })
  h.tick(89)
  assert.equal(h.presence().length, before + 1)
  h.tick(1)
  assert.equal(h.presence().length, before + 2)
})

test('only this writer’s own changes are sent', (t) => {
  const h = connect(t)
  h.receive(handshake())
  h.tick(1_000)
  const { awareness } = h.provider
  const peer = new Awareness(new Y.Doc())
  const sameId = new Awareness(Object.assign(new Y.Doc(), { clientID: h.doc.clientID }))
  t.after(() => [peer, sameId].forEach((other) => other.destroy()))
  for (let n = 0; n < 5; n += 1) [peer, sameId].forEach((other) => other.setLocalState({ n }))
  const origins = []
  awareness.on('update', (_change, origin) => origins.push(origin))
  for (const other of [peer, sameId]) {
    h.receive({ type: 'awareness', update: toBase64(encodeAwarenessUpdate(other, [other.clientID])) })
  }
  h.receive({ type: 'awareness-leave', client_id: peer.clientID })
  assert.deepEqual(origins, [h.provider, h.provider, h.provider])

  awareness.states.set(peer.clientID, {})
  removeAwarenessStates(awareness, [peer.clientID], 'timeout')
  h.tick(1_000)
  assert.equal(h.presence().length, 1)
})

test('closing the page says so at once, and a writer who left is not announced again', (t) => {
  const h = connect(t)
  h.receive(handshake())
  windowListeners.get('pagehide')()
  assert.equal(h.presence().length, 2)
  h.disconnect()
  h.receive(handshake())
  assert.equal(h.presence().length, 2)
})

test('a waiting presence change is dropped when the document takes a new client id', (t) => {
  const h = connect(t)
  h.receive(handshake())
  h.provider.awareness.setLocalState({ n: 1 })
  h.doc.clientID += 1
  h.tick(1_000)
  assert.equal(h.presence().length, 1)
})

test('a reconnect asks only for what this document is missing', (t) => {
  const h = connect(t, { initialChecksum: 'page', initialGeneration: 1 })
  const { channel, slug, cid, client_id, checksum, generation, sv } = h.subscription.params
  assert.deepEqual(
    [channel, slug, cid, client_id, checksum, generation, sv],
    ['SyncChannel', 'demo', h.provider.clientId, h.doc.clientID, 'page', 1, undefined],
  )
  h.receive(handshake({ checksum: 'stored' }))
  h.type('a')
  h.disconnect()
  const params = JSON.parse(h.subscription.identifier)
  assert.equal(params.checksum, 'stored')
  assert.equal(params.generation, 1)
  assert.equal(params.sv, toBase64(Y.encodeStateVector(h.doc)))

  h.receive(handshake({ checksum: 'stored' }))
  const peer = new Y.Doc()
  peer.getText('p').insert(0, 'p')
  h.receive({ type: 'update', update: toBase64(Y.encodeStateAsUpdate(peer)) })
  h.disconnect()
  assert.ok(!('checksum' in JSON.parse(h.subscription.identifier)), 'a peer edit makes the stored checksum old')
})

test('a writer still waiting after a drop asks again after the whole delay', (t) => {
  const h = connect(t)
  h.receive(handshake({ seed_pending: true }))
  h.tick(3_000)
  h.disconnect()
  h.receive(handshake({ seed_pending: true }))
  h.tick(2_999)
  assert.equal(h.requests().length, 1)
  h.tick(1)
  assert.equal(h.requests().length, 2)
})

// Frames sent and events heard, in the order they happened.
function recordOrder(h) {
  const order = []
  const { send } = h.subscription
  h.subscription.send = (frame) => {
    order.push(frame.type)
    send(frame)
  }
  for (const event of ['synced', 'seed', 'stale', 'write-denied', 'access-changed']) {
    h.provider.on(event, () => order.push(event))
  }
  return order
}

function stored(text) {
  const doc = new Y.Doc()
  doc.getText('t').insert(0, text)
  return { update: toBase64(Y.encodeStateAsUpdate(doc)), sv: toBase64(Y.encodeStateVector(doc)) }
}

const textIn = (h) => h.doc.getText('t').toString()
const peerTypes = (h, text, type = 'update') => h.receive({ type, update: stored(text).update })
const reconnectParams = (h) => {
  h.disconnect()
  return JSON.parse(h.subscription.identifier)
}

// A writer that asked for the seed and went live on a peer's content first.
function writerAwaitingLateAnswer(t, first = {}) {
  const h = connect(t)
  h.receive(handshake({ seed_pending: true, ...first }))
  h.tick(3_000)
  peerTypes(h, 'peer')
  assert.equal(h.provider.synced, true)
  return h
}

test('a frame this client sent itself is ignored, and a peer’s reply to a handshake is merged', (t) => {
  const h = connect(t)
  h.receive(handshake())
  h.receive({ type: 'update', cid: h.provider.clientId, update: stored('own').update })
  assert.equal(textIn(h), '')
  peerTypes(h, 'peer', 'sync-reply')
  assert.equal(textIn(h), 'peer')
})

test('only an edit refused for good, not an empty presence frame, is warned about', (t) => {
  const h = connect(t)
  h.receive(handshake())
  h.type('a')
  refuse(h)
  h.receive({ type: 'awareness' })
  h.receive({ type: 'awareness-leave' })
  assert.equal(console.warn.mock.callCount(), 0)
  h.tick(250)
  h.receive({ type: 'nack', seq: 2, reason: 'invalid' })
  assert.deepEqual(console.warn.mock.calls.map((call) => call.arguments), [
    ['CableProvider: server rejected update', 'invalid'],
  ])
})

test('a denied write discards the copy only when it is stale and its seed claim is unsettled', (t) => {
  for (const [claimed, frame, event, discarded] of [
    [true, { stale: true }, 'stale', true],
    [true, { reason: 'stale' }, 'stale', true],
    [true, { reason: 'locked' }, 'write-denied', false],
    [false, { stale: true }, 'stale', false],
    [false, { reason: 'stale' }, 'stale', false],
    [false, {}, 'write-denied', false],
  ]) {
    t.mock.timers.reset()
    const h = connect(t)
    h.receive(handshake(claimed ? { seed: true, seed_content: 'x', seed_claim: 'claim' } : {}))
    h.type('a')
    h.type('b')
    const order = recordOrder(h)
    h.provider.on(event, () => order.push(h.provider.inFlight, h.provider.queued.length))
    h.receive({ type: 'write-denied', ...frame })
    const name = JSON.stringify([claimed, frame])
    assert.deepEqual(order, [event, null, 0], name)
    assert.equal(h.provider.discarded, discarded, name)
    assert.equal(h.provider.seedClaim, claimed ? 'claim' : null, name)
  }
})

test('another generation drops the edits, hands back a grant and then says the copy is stale', (t) => {
  for (const [seed, frames] of [[true, ['seed-decline', 'stale']], [false, ['stale']]]) {
    t.mock.timers.reset()
    const h = connect(t)
    h.receive(handshake())
    h.type('a')
    h.disconnect()
    const order = recordOrder(h)
    h.provider.on('stale', () => order.push(h.provider.queued.length))
    h.receive(handshake({ generation: 2, seed, ...stored('new') }))
    assert.deepEqual(order, [...frames, 0])
    assert.equal(textIn(h), 'a')
  }
})

test('another generation stops the wait for the seed before anyone hears of it', (t) => {
  const h = connect(t)
  h.receive(handshake({ seed_pending: true }))
  const order = recordOrder(h)
  h.provider.on('stale', () => peerTypes(h, 'peer'))
  h.receive(handshake({ generation: 2 }))
  assert.deepEqual(order, ['stale'], 'content that arrives now does not make the stale copy live')
})

test('another generation leaves the one this client has, and the state of its connection', (t) => {
  const h = connect(t)
  h.receive(handshake())
  h.receive(handshake({ generation: 2 }))
  assert.equal(h.provider.synced, true)
  assert.equal(reconnectParams(h).generation, 1)
})

test('a handshake that names no generation is not stale and keeps the known one', (t) => {
  const h = connect(t)
  h.receive(handshake())
  const order = recordOrder(h)
  h.receive(handshake({ generation: undefined }))
  assert.deepEqual(order, ['synced', 'awareness'])
  assert.equal(reconnectParams(h).generation, 1)
})

test('another generation is told before the seed claim is looked at', (t) => {
  const h = connect(t)
  h.receive(handshake({ seed: true, seed_content: 'x', seed_claim: 'claim' }))
  h.type('seed')
  const order = recordOrder(h)
  h.receive(handshake({ generation: 2, seed: true, ...stored('theirs') }))
  assert.deepEqual(order, ['seed-decline', 'stale'])
  assert.equal(h.provider.discarded, false)
})

test('another generation uses up the seed-request it may have answered', (t) => {
  const h = writerAwaitingLateAnswer(t)
  h.receive(handshake({ generation: 2 }))
  h.type('a')
  h.receive(handshake())
  assert.equal(h.updates().length, 2, 'the next handshake is a new subscription and resends the edit')
})

test('a handshake without a state vector leaves the seed claim unsettled', (t) => {
  const h = connect(t)
  h.receive(handshake({ seed: true, seed_content: 'x', seed_claim: 'claim' }))
  h.type('seed')
  h.disconnect()
  h.receive(handshake({ sv: undefined, seed_pending: true }))
  assert.equal(h.provider.seedClaim, 'claim')
  assert.equal(h.provider.synced, true)
})

test('a reader with a local seed goes live again while nothing is stored, and is stale once something may be', (t) => {
  for (const [frame, live] of [
    [{ seed_pending: true }, true],
    [{ seed_pending: true, update: '' }, true],
    [{ seed_pending: true, update: undefined }, true],
    [{ seed: true }, true],
    [{}, false],
    [{ update: '' }, false],
    [{ seed: true, ...stored('theirs') }, false],
  ]) {
    t.mock.timers.reset()
    const h = connect(t, { canWrite: false })
    h.receive(handshake({ seed_pending: true, seed_content: 'x', generation: undefined }))
    h.type('seed')
    h.disconnect()
    const order = recordOrder(h)
    h.receive(handshake({ seed_content: 'x', checksum: 'stored', generation: 5, ...frame }))
    const name = JSON.stringify(frame)
    assert.deepEqual(order, live ? ['synced', 'awareness'] : ['stale'], name)
    assert.equal(h.provider.discarded, !live, name)
    assert.equal(textIn(h), 'seed', name)
    const { checksum, generation } = reconnectParams(h)
    assert.deepEqual([checksum, generation], [undefined, undefined], name)
  }
})

test('a late answer without a grant only merges what it carries', (t) => {
  for (const frame of [{ update: '' }, { update: undefined }, stored(' late')]) {
    t.mock.timers.reset()
    const h = writerAwaitingLateAnswer(t, { generation: undefined })
    const order = recordOrder(h)
    h.receive(handshake({ checksum: 'stored', generation: 5, ...frame }))
    assert.deepEqual(order, [])
    assert.equal(h.provider.synced, true)
    assert.equal(textIn(h).length, frame.update ? 9 : 4)
    const { checksum, generation } = reconnectParams(h)
    assert.deepEqual([checksum, generation], [undefined, undefined])
  }
})

test('a late grant is handed back before what came with it is merged', (t) => {
  const h = writerAwaitingLateAnswer(t)
  let textWhenDeclined
  const { send } = h.subscription
  h.subscription.send = (frame) => {
    if (frame.type === 'seed-decline') textWhenDeclined = textIn(h)
    send(frame)
  }
  h.receive(handshake({ seed: true, seed_claim: 'claim', ...stored(' late') }))
  assert.equal(textWhenDeclined, 'peer')
  assert.equal(textIn(h).length, 9)
})

test('a new subscription merges the stored state before this client counts as live, and does not send it back', (t) => {
  const h = connect(t)
  h.receive(handshake())
  let syncedWhenMerged
  h.doc.on('update', () => { syncedWhenMerged = h.provider.synced })
  h.receive(handshake(stored('theirs')))
  assert.equal(syncedWhenMerged, false)
  assert.equal(h.provider.synced, true)
  assert.equal(textIn(h), 'theirs')
  assert.equal(h.updates().length, 0)
})

test('a new subscription to an unchanged document goes live without an update', (t) => {
  const h = connect(t)
  h.receive(handshake({ update: '', checksum: 'stored' }))
  assert.equal(h.provider.synced, true)
  assert.equal(reconnectParams(h).checksum, 'stored')
  h.receive(handshake({ update: undefined }))
  assert.equal(h.provider.synced, true)
  assert.ok(!('checksum' in reconnectParams(h)), 'a handshake without a checksum leaves none')
})

test('a handshake whose state cannot be read leaves the client not live, with the checksum and generation it had', (t) => {
  const whole = Buffer.from(stored('theirs').update, 'base64')
  const malformed = { update: toBase64(whole.subarray(0, whole.length / 2)), checksum: 'new', generation: 1 }
  for (const wasLive of [false, true]) {
    t.mock.timers.reset()
    const h = connect(t, { initialChecksum: 'page' })
    if (wasLive) h.receive(handshake({ checksum: 'stored', generation: undefined }))
    assert.equal(h.provider.synced, wasLive)
    const order = recordOrder(h)
    assert.throws(() => h.receive(handshake(malformed)), /Unexpected end of array/)
    assert.equal(h.provider.synced, false)
    assert.deepEqual(order, [])
    const params = reconnectParams(h)
    assert.equal(params.checksum, wasLive ? 'stored' : 'page')
    assert.ok(!('generation' in params))
  }
})

test('a reader that already holds content neither answers a grant nor takes its template', (t) => {
  for (const before of [{}, stored('theirs')]) {
    t.mock.timers.reset()
    const h = connect(t, { canWrite: false })
    if (!before.update) h.type('local')
    const order = recordOrder(h)
    h.receive(handshake({ seed: true, seed_content: 'x', seed_claim: 'claim', ...before }))
    assert.deepEqual(order, ['synced', 'awareness'])
    assert.equal(h.provider.seedContent, null)
    assert.equal(h.provider.seedClaim, null)
  }
})

test('a reader takes the template only from a handshake that says the seed is pending', (t) => {
  const h = connect(t, { canWrite: false })
  const order = recordOrder(h)
  h.receive(handshake({ seed_content: 'x' }))
  assert.deepEqual(order, ['synced', 'awareness'])
  assert.equal(h.provider.seedContent, null)
})

test('a reader that hands a grant back is already waiting for content when it reports its access', (t) => {
  const h = connect(t, { canWrite: false })
  const order = recordOrder(h)
  h.provider.on('access-changed', () => peerTypes(h, 'peer'))
  h.receive(handshake({ seed: true, seed_content: 'x', seed_claim: 'claim' }))
  assert.deepEqual(order, ['seed-decline', 'access-changed', 'synced', 'awareness'])
})

test('a waiting writer is not live, and reports changed access only once it is waiting again', (t) => {
  const h = connect(t)
  h.receive(handshake())
  const order = recordOrder(h)
  h.receive(handshake({ seed_pending: true }))
  assert.equal(h.provider.synced, false)
  h.provider.on('access-changed', () => peerTypes(h, 'peer'))
  h.receive(handshake({ seed_pending: true, seed_content: 'x' }))
  assert.deepEqual(order, ['access-changed', 'synced', 'awareness'])
})

test('the whole seed and its claim are in place when it is announced, and that comes before the document is live', (t) => {
  const h = connect(t)
  const { provider } = h
  const order = recordOrder(h)
  let seen
  provider.on('seed', () => {
    const { seedContent, seedClaim, seedFormat, seedAuthorKind, seedAuthorName, synced } = provider
    seen = [seedContent, seedClaim, seedFormat, seedAuthorKind, seedAuthorName, synced]
  })
  const grant = { seed: true, seed_content: 'x', seed_claim: 'claim' }
  h.receive(handshake({ ...grant, content_format: 'html', seed_author_kind: 'agent', seed_author_name: 'Ada' }))
  assert.deepEqual(order, ['seed', 'synced', 'awareness'])
  assert.deepEqual(seen, ['x', 'claim', 'html', 'agent', 'Ada', false])

  h.disconnect()
  h.receive(handshake({ ...grant, seed_claim: undefined }))
  assert.deepEqual(seen, ['x', null, 'markdown', null, null, false])
})
