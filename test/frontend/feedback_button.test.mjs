import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import test, { afterEach, beforeEach, mock } from 'node:test'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

// A one-component runtime: calling the component again is its next render.
const runtime = (globalThis.feedbackButton = { slots: [], cursor: 0, effects: [] })
const same = (a, b) => a.every((dep, index) => Object.is(dep, b[index]))
runtime.useState = (initial) => {
  const slot = runtime.cursor++
  if (!(slot in runtime.slots)) runtime.slots[slot] = typeof initial === 'function' ? initial() : initial
  return [runtime.slots[slot], (value) => {
    runtime.slots[slot] = typeof value === 'function' ? value(runtime.slots[slot]) : value
  }]
}
runtime.useEffect = (effect, deps) => {
  const slot = runtime.cursor++
  const previous = runtime.slots[slot]
  if (previous && same(deps, previous.deps)) return
  const entry = { deps }
  runtime.slots[slot] = entry
  runtime.effects.push(() => {
    previous?.cleanup?.()
    entry.cleanup = effect()
  })
}
const stub = (source) => `data:text/javascript,${encodeURIComponent(`const r = globalThis.feedbackButton\n${source}`)}`
const STUBS = {
  react: stub(`
    export const { useState, useEffect } = r
    export const useCallback = (callback) => callback
  `),
  'react/jsx-runtime': stub('export const jsx = (type, props) => ({ type, props }); export const jsxs = jsx; export const Fragment = "fragment"'),
  riffrec: stub(`
    export const RiffrecRecorder = 'recorder'
    export const downloadSessionArchive = (...args) => r.downloads.push(args)
  `),
  '../lib/csrf': stub('export const csrfToken = () => "token"'),
}
registerHooks({
  resolve: (specifier, context, nextResolve) => (STUBS[specifier]
    ? { url: STUBS[specifier], shortCircuit: true }
    : nextResolve(specifier, context)),
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context)
    const { outputText } = ts.transpileModule(readFileSync(fileURLToPath(url), 'utf8'), {
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext },
    })
    return { format: 'module', source: outputText, shortCircuit: true }
  },
})
const { FeedbackButton } = await import('../../app/frontend/components/feedback_button.tsx')

const KEY = 'thinkroom.feedbackRunId'
let stored
let requests
beforeEach(() => {
  stored = new Map()
  requests = []
  Object.assign(runtime, { slots: [], effects: [], downloads: [] })
  globalThis.window = {
    localStorage: {
      getItem: (key) => stored.get(key) ?? null,
      setItem: (key, value) => stored.set(key, value),
      removeItem: (key) => stored.delete(key),
    },
  }
  globalThis.fetch = (url, options = {}) => new Promise((resolve, reject) => {
    requests.push({ url, options, method: options.method ?? 'GET', resolve, reject })
  })
  mock.timers.enable({ apis: ['setTimeout'] })
  mock.method(console, 'info', () => {})
})
afterEach(() => {
  mock.timers.reset()
  mock.restoreAll()
})

const recording = (name = 'one') => ({
  archive: new Blob([name]), filename: `${name}.zip`, sessionId: name, filesPresent: ['video'],
})
const settled = () => new Promise((resolve) => { setImmediate(resolve) })

function open({ automationEnabled = true } = {}) {
  const page = {
    render() {
      runtime.cursor = 0
      const tree = FeedbackButton({ automationEnabled })
      runtime.effects.splice(0).forEach((effect) => effect())
      return tree
    },
    all(node = page.render()) {
      return [node].flat(Infinity).flatMap((each) => (each?.props ? [each, ...page.all(each.props.children ?? [])] : []))
    },
    recorder: () => page.all().find(({ type }) => type === 'recorder').props,
    record: (result) => page.recorder().onSessionComplete(result),
    status: () => page.all().find(({ props }) => props.className?.startsWith('feedback-status') && props.role)?.props,
    message: () => page.all(page.status()?.children ?? []).find(({ type }) => type === 'span')?.props.children ?? null,
    buttons: () => page.all().filter(({ type }) => type === 'button').map(({ props }) => props.children),
    press: (label) => page.all().find(({ type, props }) => type === 'button' && props.children === label).props.onClick(),
    links: () => page.all().filter(({ type }) => type === 'a').map(({ props }) => [props.children, props.href]),
    /** The newest request is answered, and the page shows what came of it. */
    async answer(status, body) {
      requests.at(-1).resolve({ status, ok: status < 400, json: async () => body })
      await settled()
      page.render()
    },
    async lose() {
      requests.at(-1).reject(new Error('Network down.'))
      await settled()
      page.render()
    },
    leave: () => runtime.slots.forEach((slot) => slot?.cleanup?.()),
  }
  page.render()
  return page
}
const sent = () => requests.map(({ method, url }) => `${method} ${url}`)
const KEEPS = ['Retry upload', 'Download ZIP']

test('a finished recording is uploaded whole, as this session', async () => {
  const page = open()
  page.record(recording())
  const { url, method, options } = requests[0]
  assert.deepEqual([method, url, options.headers['X-CSRF-Token']], ['POST', '/feedback_runs', 'token'])
  assert.equal(await options.body.get('archive').text(), 'one')
  assert.deepEqual([options.body.get('filename'), options.body.get('session_id')], ['one.zip', 'one'])
  assert.deepEqual([page.message(), page.buttons()], ['Uploading feedback…', []])
})

for (const [what, fail, message] of [
  ['the connection is lost', (page) => page.lose(), 'Network down.'],
  ['the server refuses it', (page) => page.answer(422, { error: 'Too large.' }), 'Too large.'],
  ['the server gives no reason', (page) => page.answer(500, {}), 'Could not upload feedback.'],
]) {
  test(`a recording is kept for another try and for download when ${what}`, async () => {
    const page = open()
    const kept = recording()
    page.record(kept)
    await fail(page)
    assert.deepEqual([page.message(), page.status().role, page.buttons()], [message, 'alert', KEEPS])
    page.press('Download ZIP')
    assert.deepEqual(runtime.downloads, [['one.zip', kept.archive]])

    page.press('Retry upload')
    await fail(page)
    assert.deepEqual([page.message(), page.buttons()], [message, KEEPS])

    page.press('Retry upload')
    assert.deepEqual(page.buttons(), [])
    assert.equal(await requests.at(-1).options.body.get('archive').text(), 'one')
    await page.answer(201, { id: 7, status: 'running' })
    assert.deepEqual([page.message(), page.status().role, page.buttons()], ['Cursor is building your pull request…', 'status', []])
  })
}

test('a run that could not start keeps the recording', async () => {
  const page = open()
  page.record(recording())
  await page.answer(201, { id: 7, status: 'failed', error: 'No agent available.' })
  assert.deepEqual([page.message(), page.status().role, page.buttons()], ['No agent available.', 'alert', KEEPS])
})

test('a retried run is followed again, even under the same number', async () => {
  const page = open()
  page.record(recording())
  await page.answer(201, { id: 7, status: 'failed', error: 'No agent available.' })
  await page.answer(200, { id: 7, status: 'failed', error: 'No agent available.' })
  const before = sent().length
  page.press(KEEPS[0])
  await page.answer(201, { id: 7, status: 'running' })
  assert.deepEqual(sent().slice(before), ['POST /feedback_runs', 'GET /feedback_runs/7'])
})

test('without automation nothing is sent and the recorder is told to download', () => {
  stored.set(KEY, '7')
  const page = open({ automationEnabled: false })
  page.record(recording())
  assert.deepEqual([sent(), page.recorder().download, page.status()], [[], true, undefined])
  assert.equal(open().recorder().download, false)
})

test('before recording, a person is told whether it leaves their machine', () => {
  assert.match(open().recorder().consentDescription, /uploads to Thinkroom/)
  assert.match(open({ automationEnabled: false }).recorder().consentDescription, /Nothing is uploaded/)
})

test('a run is followed to its pull request, and then left alone', async () => {
  const page = open()
  page.record(recording())
  await page.answer(201, { id: 7, status: 'uploaded' })
  assert.equal(stored.get(KEY), '7')
  await page.answer(200, { id: 7, status: 'uploaded' })
  assert.equal(page.message(), 'Feedback uploaded. Starting Cursor…')
  mock.timers.runAll()
  await page.answer(200, { id: 7, status: 'running', agent_url: 'https://agent.test' })
  assert.deepEqual(page.links(), [['Open Cursor', 'https://agent.test']])
  mock.timers.runAll()
  await page.answer(200, { id: 7, status: 'finished', agent_url: 'https://agent.test', pr_url: 'https://pr.test' })
  assert.deepEqual([page.message(), page.links()], ['Pull request ready.', [['Open pull request', 'https://pr.test']]])
  mock.timers.runAll()
  assert.deepEqual(sent(), ['POST /feedback_runs', ...Array(3).fill('GET /feedback_runs/7')])
})

test('a second recording is followed instead of the first', async () => {
  const page = open()
  page.record(recording())
  await page.answer(201, { id: 7, status: 'running' })
  await page.answer(200, { id: 7, status: 'running' })
  page.record(recording('two'))
  await page.answer(201, { id: 8, status: 'running' })
  const before = requests.length
  mock.timers.runAll()
  assert.deepEqual([requests[before - 1].url, requests.slice(before), stored.get(KEY)], ['/feedback_runs/8', [], '8'])
})

for (const [status, answer] of [[200, { id: 7, status: 'failed', error: 'Old.' }], [404, {}]]) {
  test(`a ${status} for the first run that comes too late changes nothing`, async () => {
    const page = open()
    page.record(recording())
    await page.answer(201, { id: 7, status: 'running' })
    page.record(recording('two'))
    await page.answer(201, { id: 8, status: 'running' })
    requests.find(({ url }) => url === '/feedback_runs/7').resolve({ status, ok: status === 200, json: async () => answer })
    await settled()
    assert.deepEqual([page.message(), stored.get(KEY)], ['Cursor is building your pull request…', '8'])
  })
}

test('the status of an earlier run comes back after a reload', async () => {
  stored.set(KEY, '7')
  const page = open()
  assert.deepEqual(sent(), ['GET /feedback_runs/7'])
  await page.answer(200, { id: 7, status: 'finished' })
  assert.equal(page.message(), 'Cursor finished.')
})

test('a run that is gone, or is not this person\'s, is forgotten and not asked for again', async () => {
  for (const status of [401, 403, 404]) {
    runtime.slots = []
    requests.length = 0
    stored.set(KEY, '7')
    const page = open()
    await page.answer(status, {})
    mock.timers.runAll()
    assert.deepEqual([sent().length, stored.has(KEY)], [1, false], status)
    assert.equal(page.message(), 'Previous automation status is no longer available.')
  }
})

test('a remembered run that is not a number is never asked for', () => {
  for (const value of ['seven', '0', '-1', '7x', '99999999999999999999']) {
    runtime.slots = []
    stored.set(KEY, value)
    open()
    assert.deepEqual([sent(), stored.has(KEY)], [[], false], value)
  }
})

test('a status check that fails says so, tries again, and takes it back', async () => {
  stored.set(KEY, '7')
  const page = open()
  await page.lose()
  assert.deepEqual([page.message(), page.status().role], ['Network down.', 'alert'])
  mock.timers.runAll()
  await page.answer(502, {})
  assert.deepEqual([page.message(), stored.get(KEY)], ['Could not refresh automation status.', '7'])
  mock.timers.runAll()
  await page.answer(200, { id: 7, status: 'running' })
  assert.deepEqual([page.message(), page.status().role], ['Cursor is building your pull request…', 'status'])
  mock.timers.runAll()
  await page.answer(200, { id: 7, status: 'running', error: 'Busy.' })
  assert.deepEqual([page.message(), page.status().role], ['Busy.', 'alert'])
  mock.timers.runAll()
  await page.answer(200, { id: 7, status: 'finished' })
  assert.deepEqual([page.message(), page.status().role, sent().length], ['Cursor finished.', 'status', 5])
})

test('leaving stops the status checks', async () => {
  stored.set(KEY, '7')
  const page = open()
  await page.answer(200, { id: 7, status: 'running' })
  page.leave()
  mock.timers.runAll()
  assert.equal(sent().length, 1)

  runtime.slots = []
  const second = open()
  second.leave()
  await second.lose()
  mock.timers.runAll()
  assert.equal(sent().length, 2)
})

test('a browser that blocks storage still uploads', async () => {
  const blocked = () => { throw new Error('denied') }
  window.localStorage = { getItem: blocked, setItem: blocked, removeItem: blocked }
  const page = open()
  page.record(recording())
  await page.answer(201, { id: 7, status: 'running' })
  assert.deepEqual([page.message(), page.buttons()], ['Cursor is building your pull request…', []])
})
