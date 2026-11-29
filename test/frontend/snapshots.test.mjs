import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'
import path from 'node:path'
import test, { afterEach, beforeEach, mock } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { editorViewCtx, schemaCtx, serializerCtx } from '@milkdown/kit/core'
import { Schema } from '@milkdown/kit/prose/model'
import { EditorState } from '@milkdown/kit/prose/state'
import * as Y from 'yjs'

// Writing HTML needs a browser's DOM.
const stub = (source) => `data:text/javascript,${encodeURIComponent(source)}`
const STUBS = {
  './document_format': stub('export const serializeHtml = (doc, schema) => `<${schema.topNodeType.name}>${doc.textContent}`'),
}
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (STUBS[specifier]) return { url: STUBS[specifier], shortCircuit: true }
    if (/^\.\.?\//.test(specifier) && context.parentURL?.startsWith('file:')) {
      const base = path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier)
      const file = [`${base}.ts`, `${base}/index.ts`].find(existsSync)
      if (file) return { url: pathToFileURL(file).href, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
})
const { buildSnapshotPayload, createSnapshotScheduler, pushSnapshot } = await import(
  '../../app/frontend/editor/snapshots.ts'
)

// Set after the imports: ProseMirror reads a document it finds while loading.
globalThis.document = { querySelector: () => ({ content: 'token' }) }

const DEBOUNCE = 900
const RETRY = 250
const schema = new Schema({
  nodes: { doc: { content: 'paragraph+' }, paragraph: { content: 'text*' }, text: {} },
  marks: { provenance: { attrs: { kind: {}, author: {}, state: {} } } },
})
const AGENT = { kind: 'ai', author: 'Scout', state: 'pending' }

let requests
let warnings
beforeEach(() => {
  requests = []
  warnings = []
  mock.timers.enable({ apis: ['setTimeout'] })
  mock.method(console, 'warn', (...args) => warnings.push(args))
  mock.method(globalThis, 'fetch', (url, init) => new Promise((resolve, reject) => {
    requests.push({
      url, ...init, body: JSON.parse(init.body), fail: reject,
      answer: (status, body) => resolve({
        status, ok: status < 300,
        json: async () => { if (body === undefined) throw new SyntaxError('not JSON'); return body },
      }),
    })
  }))
})
afterEach(() => {
  mock.timers.reset()
  mock.restoreAll()
})

// Enough turns for an answer to reach whoever waits for it.
const settled = async () => { for (let i = 0; i < 20; i += 1) await null }
const answer = async (status, body = {}) => {
  requests.at(-1).answer(status, body)
  await settled()
}
const tick = async (ms) => {
  mock.timers.tick(ms)
  await settled()
}
const contents = () => requests.map(({ body }) => body.content)

function open(text = 'Hello') {
  const ydoc = new Y.Doc()
  ydoc.getText('t').insert(0, text)
  const page = { state: null, figures: [], torn: false, ydoc, slug: 'plan', contentFormat: 'markdown' }
  page.write = (next, ...marks) => {
    page.state = EditorState.create({
      doc: schema.node('doc', null, [schema.node('paragraph', null, [
        schema.text(next), ...marks.map((mark) => schema.text(mark, [schema.mark('provenance', AGENT)])),
      ])]),
    })
  }
  page.write(text)
  const view = {
    get state() { return page.state },
    dom: { querySelectorAll: () => page.figures },
  }
  const slices = new Map([
    [editorViewCtx, view], [schemaCtx, schema], [serializerCtx, (doc) => `${doc.textContent}\n`],
  ])
  page.ctx = { get: (slice) => slices.get(slice) }
  page.editor = { action: (run) => {
    if (page.torn) throw new Error('no view')
    run(page.ctx)
  } }
  return page
}
const payload = ({ ctx, ydoc }, format = 'markdown') => buildSnapshotPayload(ctx, ydoc, format)
const figure = (sourceHash, height) => ({ dataset: { sourceHash }, getBoundingClientRect: () => ({ height }) })

test('a snapshot holds the source in the document\'s own format and who wrote what', () => {
  const page = open()
  page.write('Hello', ' world')
  assert.equal(payload(page).content, 'Hello world\n')
  assert.equal(payload(page, 'html').content, '<doc>Hello world')
  assert.deepEqual(payload(page).spans.map(({ kind, author, state, text }) => [kind, author, state, text]), [
    ['human', '', 'verbatim', 'Hello'], ['ai', 'Scout', 'pending', ' world'],
  ])
})

test('a snapshot says which edits it was read after', () => {
  const page = open()
  // Bytes past 127 have to survive the trip too.
  page.ydoc.getText('t').insert(0, 'x'.repeat(300))
  const seen = Y.decodeStateVector(Buffer.from(payload(page).state_vector, 'base64'))
  assert.deepEqual([...seen], [[page.ydoc.clientID, 305]])
})

test('a snapshot carries measured diagram heights, and none when there are none', () => {
  const page = open()
  page.figures = [figure('flow', 120.4), figure('hidden', 0)]
  assert.deepEqual(payload(page).render_hints, { mermaid: { flow: 120 } })
  page.figures = [figure('hidden', 0)]
  assert.equal('render_hints' in payload(page), false)
})

test('a push saves the document and answers what the server said', async () => {
  const page = open()
  const pushed = pushSnapshot(page)
  await answer(200, { version: 3 })
  assert.deepEqual(await pushed, { ok: true, status: 200, body: { version: 3 } })
  assert.deepEqual(
    requests.map(({ url, method, headers, body }) => [url, method, headers['X-CSRF-Token'], body]),
    [['/d/plan/snapshot', 'POST', 'token', payload(page)]],
  )
})

test('only a replacement names its agent', async () => {
  const page = open()
  void pushSnapshot({ ...page, agentName: 'Scout' })
  void pushSnapshot(page)
  assert.deepEqual(requests.map(({ body }) => body.agent_name), ['Scout', undefined])
})

test('a saved snapshot is saved even when its answer cannot be read', async () => {
  const pushed = pushSnapshot(open())
  requests[0].answer(200)
  assert.deepEqual(await pushed, { ok: true, status: 200, body: null })
})

test('a conflict is retried with the document as it is by then', async () => {
  const page = open()
  const pushed = pushSnapshot(page)
  await answer(409)
  page.write('Hello again')
  await tick(RETRY - 1)
  assert.deepEqual(contents(), ['Hello\n'])
  await tick(1)
  assert.deepEqual(contents(), ['Hello\n', 'Hello again\n'])
  await answer(200)
  assert.equal((await pushed).ok, true)
})

test('a retry keeps naming the agent', async () => {
  void pushSnapshot({ ...open(), agentName: 'Scout' })
  await answer(409)
  await tick(RETRY)
  assert.deepEqual(requests.map(({ body }) => body.agent_name), ['Scout', 'Scout'])
})

test('a conflict that does not end is given up after three retries', async () => {
  const pushed = pushSnapshot(open())
  for (let i = 0; i < 3; i += 1) {
    await answer(409)
    await tick(RETRY)
  }
  assert.equal(requests.length, 4)
  await answer(409)
  await tick(RETRY)
  assert.equal(requests.length, 4)
  const { ok, status } = await pushed
  assert.deepEqual([ok, status], [false, 409])
})

test('another refusal is not retried', async () => {
  const pushed = pushSnapshot(open())
  await answer(422)
  await tick(RETRY)
  assert.equal(requests.length, 1)
  const { ok, status } = await pushed
  assert.deepEqual([ok, status], [false, 422])
})

for (const during of ['the request', 'the wait']) test(`an abort during ${during} ends the retries`, async () => {
  const controller = new AbortController()
  const pushed = pushSnapshot({ ...open(), signal: controller.signal })
  if (during === 'the request') controller.abort()
  await answer(409)
  let outcome
  void pushed.then((value) => { outcome = value })
  await settled()
  // Already over when it was aborted before the answer.
  assert.equal(Boolean(outcome), during === 'the request')
  controller.abort()
  await tick(RETRY)
  assert.deepEqual([requests.length, outcome.ok, outcome.status], [1, false, 409])
})

test('a push that gets no answer, or has no editor to read, says so', async () => {
  const page = open()
  const error = new TypeError('offline')
  const pushed = pushSnapshot(page)
  requests[0].fail(error)
  assert.deepEqual(await pushed, { ok: false, status: null, error })
  page.torn = true
  const unread = await pushSnapshot(page)
  assert.deepEqual([unread.ok, unread.status, unread.error instanceof Error], [false, null, true])
  assert.equal(requests.length, 1)
})

function schedule(page = open(), options = {}) {
  const told = { tooLarge: 0, canWrite: true }
  const scheduler = createSnapshotScheduler({
    ...page, canWrite: () => told.canWrite, onTooLarge: () => { told.tooLarge += 1 }, ...options,
  })
  return { page, told, ...scheduler }
}

test('a burst of edits is saved once, as it ended', async () => {
  const { page, schedule: edited } = schedule()
  for (const text of ['H', 'He', 'Hey']) {
    page.write(text)
    edited()
    await tick(DEBOUNCE - 1)
  }
  assert.deepEqual(contents(), [])
  await tick(1)
  assert.deepEqual(contents(), ['Hey\n'])
  edited()
  await tick(DEBOUNCE)
  assert.equal(requests.length, 2)
})

test('a writer who may no longer write saves nothing', async () => {
  const { told, schedule: edited } = schedule()
  edited()
  told.canWrite = false
  await tick(DEBOUNCE)
  assert.equal(requests.length, 0)
  told.canWrite = true
  edited()
  await tick(DEBOUNCE)
  assert.equal(requests.length, 1)
})

test('a page that closes saves nothing more and says nothing more', async () => {
  const waiting = schedule()
  waiting.schedule()
  waiting.dispose()
  await tick(DEBOUNCE)
  assert.equal(requests.length, 0)

  const retrying = schedule()
  retrying.schedule()
  await tick(DEBOUNCE)
  await answer(409)
  retrying.dispose()
  await tick(RETRY)
  assert.equal(requests.length, 1)

  const answered = schedule()
  answered.schedule()
  await tick(DEBOUNCE)
  answered.dispose()
  await answer(413)
  assert.deepEqual([answered.told.tooLarge, warnings], [0, []])
})

test('a document too large to save is reported once, and other failures are only logged', async () => {
  const { told, schedule: edited } = schedule()
  const fails = async (status) => {
    edited()
    await tick(DEBOUNCE)
    await answer(status)
  }
  await fails(500)
  assert.equal(told.tooLarge, 0)
  await fails(413)
  assert.equal(told.tooLarge, 1)
  await fails(413)
  assert.equal(told.tooLarge, 1)
  assert.deepEqual(warnings.map((args) => args.at(-1)), [500, 413, 413])
})

test('a save that never got through is logged with what went wrong, and a good one is not', async () => {
  const { schedule: edited } = schedule()
  const error = new TypeError('offline')
  edited()
  await tick(DEBOUNCE)
  requests[0].fail(error)
  await settled()
  assert.deepEqual(warnings.map((args) => args.at(-1)), [error])
  edited()
  await tick(DEBOUNCE)
  await answer(200)
  assert.equal(warnings.length, 1)
})
