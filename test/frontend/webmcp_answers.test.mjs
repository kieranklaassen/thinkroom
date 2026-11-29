import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.includes('/app/frontend/lib/webmcp') && specifier.startsWith('.')) {
      return nextResolve(`${specifier}.ts`, context)
    }
    return nextResolve(specifier, context)
  },
})
const { executeManifestTool, IDENTITY_ERROR } = await import('../../app/frontend/lib/webmcp_execute.ts')

const ORIGIN = 'https://thinkroom.test'
const READ = { method: 'GET', url: `${ORIGIN}/api/docs/demo`, path_params: [], body_params: [], agent_identity: 'omit' }
const WRITE = { ...READ, method: 'POST', body_params: ['body'], agent_identity: 'required' }
const VIEWER = { can_edit: true }

// Runs a tool against one canned answer; returns what it sent and its raw result.
async function call(t, { request = READ, args = {}, answer = '{"ok":true}', status = 200, viewer = false, ...options } = {}) {
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    requests.push({ url, method: init.method, headers: Object.fromEntries(init.headers), body: init.body })
    return new Response(answer, { status })
  })
  const location = Object.getOwnPropertyDescriptor(globalThis, 'location')
  Object.defineProperty(globalThis, 'location', { value: { origin: ORIGIN }, configurable: true })
  try {
    const result = await executeManifestTool({
      kind: 'request',
      input_schema: { properties: { body: { maxLength: 5 } } },
      include_viewer_context: viewer,
      request,
    }, args, options)
    return { requests, result, isError: result.isError, text: result.content[0].text }
  } finally {
    t.mock.restoreAll()
    if (location) Object.defineProperty(globalThis, 'location', location)
    else delete globalThis.location
  }
}

test('a read sends only an Accept header, even when a name is given', async (t) => {
  const { requests } = await call(t, { args: { agent_name: 'Scout', body: 'Hello' } })
  assert.deepEqual(requests, [
    { url: READ.url, method: 'GET', headers: { accept: 'application/json' }, body: undefined },
  ])
})

test('a write sends its trimmed name and JSON body', async (t) => {
  const { requests } = await call(t, { request: WRITE, args: { agent_name: '  Scout ', body: 'Hello' } })
  assert.deepEqual(requests, [{
    url: WRITE.url,
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json', 'x-agent-name': 'Scout' },
    body: '{"body":"Hello"}',
  }])
})

test('the first check that fails decides the error', async (t) => {
  // Every check fails at first; each step then repairs the one just reported.
  const request = { ...WRITE, path_params: ['id'], url: `${WRITE.url}/comments/:id` }
  const args = { agent_name: ' ', id: 'x', body: 'too long' }
  const signal = AbortSignal.abort()
  const steps = [
    [{}, { error: IDENTITY_ERROR }],
    [{ agent_name: 'Scout 🔭' }, { error: 'id must be a numeric id', field: 'id' }],
    [{ id: 1 }, { error: 'agent_name must use ASCII characters so it can travel in the X-Agent-Name header.' }],
    [{ agent_name: 'Scout' }, { error: 'body is 8 bytes; the cap is 5 bytes of UTF-8.', field: 'body', max_bytes: 5 }],
    [{ body: 'fits' }, { error: 'cancelled' }],
  ]
  for (const [repair, error] of steps) {
    Object.assign(args, repair)
    const { requests, isError, text } = await call(t, { request, args, signal })
    assert.equal(isError, true)
    assert.equal(text, JSON.stringify(error))
    assert.deepEqual(requests, [])
  }
})

for (const [what, answer, plain, withViewer] of [
  ['an object', '{ "a": 1 }', '{"a":1}', '{"a":1,"viewer_context":{"can_edit":true}}'],
  ['a list', '[1]', '[1]', '{"body":[1],"viewer_context":{"can_edit":true}}'],
  ['a string', '"hi"', '"hi"', '{"body":"hi","viewer_context":{"can_edit":true}}'],
  ['null', 'null', 'null', '{"body":null,"viewer_context":{"can_edit":true}}'],
  ['text that is not JSON', 'plain', '{"body":"plain"}', '{"body":"plain","viewer_context":{"can_edit":true}}'],
  ['nothing', '', '{"body":""}', '{"body":"","viewer_context":{"can_edit":true}}'],
]) {
  test(`a successful answer of ${what}`, async (t) => {
    const { result } = await call(t, { answer })
    assert.deepEqual(result, { content: [{ type: 'text', text: plain }] })
    const { result: merged } = await call(t, { answer, viewer: true, viewerContext: VIEWER })
    assert.deepEqual(merged, { content: [{ type: 'text', text: withViewer }] })
  })
}

test('a missing viewer context is reported as null', async (t) => {
  const { text } = await call(t, { viewer: true })
  assert.equal(text, '{"ok":true,"viewer_context":null}')
})

for (const [what, answer, expected] of [
  ['an object', '{"error":"no"}', '{"status":502,"error":"no"}'],
  ['an object with its own status', '{"status":"locked"}', '{"status":"locked"}'],
  ['a list', '[1]', '{"status":502,"body":[1]}'],
  ['null', 'null', '{"status":502,"body":null}'],
  ['an HTML page', '<h1>Bad</h1>', '{"status":502,"body":"<h1>Bad</h1>"}'],
  ['nothing', ' ', '{"status":502,"body":" "}'],
]) {
  test(`a failed answer of ${what}`, async (t) => {
    const { result } = await call(t, { answer, status: 502, viewer: true, viewerContext: VIEWER })
    assert.deepEqual(result, { content: [{ type: 'text', text: expected }], isError: true })
  })
}
