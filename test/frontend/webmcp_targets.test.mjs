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
const { executeManifestTool } = await import('../../app/frontend/lib/webmcp_execute.ts')

const ORIGIN = 'https://thinkroom.test'
const RESOLVE = {
  url: `${ORIGIN}/api/docs/demo/comments/:id/resolve`, path_params: ['id'], body_params: ['body'],
}

// Runs the tool and returns the requests it made with what it answered.
async function call(t, request, args = {}) {
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    requests.push({ url, body: init.body && JSON.parse(init.body), agent: init.headers.get('X-Agent-Name'), credentials: init.credentials })
    return new Response('{"ok":true}')
  })
  const location = Object.getOwnPropertyDescriptor(globalThis, 'location')
  Object.defineProperty(globalThis, 'location', { value: { origin: ORIGIN }, configurable: true })
  try {
    const { content, isError } = await executeManifestTool({
      kind: 'request',
      input_schema: { properties: { body: { maxLength: 20 } } },
      request: { method: 'POST', agent_identity: 'required', ...request },
    }, { agent_name: 'Scout', ...args })
    return { requests, isError, result: JSON.parse(content[0].text) }
  } finally {
    t.mock.restoreAll()
    if (location) Object.defineProperty(globalThis, 'location', location)
    else delete globalThis.location
  }
}

test('an id fills its place in the path and only declared fields are sent, without cookies', async (t) => {
  for (const id of [12, '12']) {
    const { requests } = await call(t, RESOLVE, { id, body: 'Done', title: 'Other' })
    assert.deepEqual(requests, [{
      url: `${ORIGIN}/api/docs/demo/comments/12/resolve`, body: { body: 'Done' }, agent: 'Scout', credentials: 'omit',
    }])
  }
})

test('an id that is not a number reaches no other document', async (t) => {
  for (const id of ['../../other/comments/1', '1/../2', '1?x=1', '-1', '1.5', 1.5, '', null, undefined, ['1'], {}]) {
    const { requests, isError, result } = await call(t, RESOLVE, { id })
    assert.equal(isError, true)
    assert.equal(result.field, 'id')
    assert.deepEqual(requests, [])
  }
})

for (const [what, url, error] of [
  ['another site', 'https://elsewhere.test/api/docs', /not the page origin/],
  ['a page outside the API', `${ORIGIN}/d/demo`, /outside \/api\//],
  ['a page reached through the API path', `${ORIGIN}/api/../d/demo`, /outside \/api\//],
  ['the CLI endpoints', `${ORIGIN}/api/cli/session`, /not available/],
  ['uploads', `${ORIGIN}/api/uploads`, /not available/],
  ['an upload', `${ORIGIN}/api/uploads/1`, /not available/],
  ['a path with a place left unfilled', `${ORIGIN}/api/docs/:slug`, /unresolved path parameter/],
]) {
  test(`a tool for ${what} sends nothing`, async (t) => {
    const { requests, isError, result } = await call(t, { url, path_params: [], body_params: [] })
    assert.equal(isError, true)
    assert.match(result.error, error)
    assert.deepEqual(requests, [])
  })
}

test('a write without a name sends nothing', async (t) => {
  for (const agent_name of [undefined, '  ', 7, 'Scout 🔭']) {
    const { requests, isError, result } = await call(t, RESOLVE, { id: 1, agent_name })
    assert.equal(isError, true)
    assert.match(result.error, /agent_name/)
    assert.deepEqual(requests, [])
  }
})

test('a field is limited by its bytes, not its characters', async (t) => {
  const fits = await call(t, RESOLVE, { id: 1, body: 'é'.repeat(10) })
  assert.equal(fits.requests.length, 1)
  const over = await call(t, RESOLVE, { id: 1, body: 'é'.repeat(11) })
  assert.equal(over.isError, true)
  assert.equal(over.result.field, 'body')
  assert.deepEqual(over.requests, [])
})
