import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test, { beforeEach } from 'node:test'

const runtime = {}
globalThis.webmcpEditorRuntime = runtime

const stub = (source) => `data:text/javascript,${encodeURIComponent(`const r = globalThis.webmcpEditorRuntime\n${source}`)}`
const STUBS = {
  '../editor/replace_document': stub(`
    export const replaceDocumentContent = (editor, options) => { r.calls.push(['replace', editor, options]); return r.outcome }
  `),
  '../editor/snapshots': stub(`
    export const pushSnapshot = async (options) => {
      await null
      r.calls.push(['snapshot', options])
      return r.snapshot
    }
  `),
}
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.includes('/app/frontend/lib/webmcp') && specifier.startsWith('.')) {
      if (STUBS[specifier]) return { url: STUBS[specifier], shortCircuit: true }
      return nextResolve(`${specifier}.ts`, context)
    }
    return nextResolve(specifier, context)
  },
})
const { executeEditorTool } = await import('../../app/frontend/lib/webmcp_editor.ts')

const CAP = 20
const ARGS = { agent_name: ' Scout ', content: '# New' }

beforeEach(() => {
  Object.assign(runtime, {
    calls: [],
    outcome: { previous: '# Old', title: 'New' },
    snapshot: { ok: true, status: 200, body: { auto_rejected_suggestions: 2 } },
  })
})

async function run(args = {}, context = {}, includeViewer = false) {
  const { content, isError } = await executeEditorTool(
    { kind: 'editor', input_schema: { properties: { content: { maxLength: CAP } } }, include_viewer_context: includeViewer },
    { ...ARGS, ...args },
    {
      handle: { editor: 'editor', ydoc: 'ydoc' },
      canWrite: true,
      slug: 'doc',
      contentFormat: 'markdown',
      signal: new AbortController().signal,
      viewerContext: { mode: 'edit' },
      ...context,
    },
  )
  return { isError, result: JSON.parse(content[0].text) }
}

for (const [what, args, context, error] of [
  ['without a name', { agent_name: '  ' }, {}, /agent_name/],
  ['with no content', { content: ' \n' }, {}, /content is empty/],
  // Eleven characters, under the cap, but 22 bytes.
  ['over the byte limit', { content: 'é'.repeat(11) }, {}, /byte/],
  ['whose access has ended', {}, { canWrite: false }, /no longer allows editing/],
  ['before the editor is there', {}, { handle: null }, /still loading/],
  ['that was cancelled', {}, { signal: AbortSignal.abort() }, /^cancelled$/],
]) {
  test(`a call ${what} is refused before it touches the document`, async () => {
    const { isError, result } = await run(args, context, true)
    assert.equal(isError, true)
    assert.match(result.error, error)
    assert.deepEqual(result.viewer_context, { mode: 'edit' })
    assert.deepEqual(runtime.calls, [])
  })
}

test('a replacement the editor refuses says so and saves nothing', async () => {
  for (const [error, message] of [['empty', /is empty/], ['no_provenance', /cannot attribute/], ['too_large', /2 MB/]]) {
    runtime.outcome = { error }
    const { isError, result } = await run()
    assert.equal(isError, true)
    assert.match(result.error, message)
    assert.match(result.error, /the document was not changed/)
  }
  assert.ok(runtime.calls.every(([kind]) => kind === 'replace'))
})

test('a replacement is attributed, saved to its own document, and returns what it replaced', async () => {
  const { isError, result } = await run()
  assert.equal(isError, undefined)
  assert.deepEqual(runtime.calls, [
    ['replace', 'editor', { source: '# New', format: 'markdown', author: 'Scout' }],
    ['snapshot', { editor: 'editor', ydoc: 'ydoc', slug: 'doc', contentFormat: 'markdown', agentName: 'Scout' }],
  ])
  const { note, ...values } = result
  assert.match(note, /pending AI provenance by Scout/)
  assert.deepEqual(values, {
    ok: true, bytes: 5, title: 'New', persisted: true, auto_rejected_suggestions: 2, previous_content: '# Old',
  })
})

test('a replacement is attributed to at most the 255 characters a name may have', async () => {
  const author = 'a'.repeat(255)
  await run({ agent_name: ` ${author}b` })
  const [[, , replacement], [, snapshot]] = runtime.calls
  assert.deepEqual([replacement.author, snapshot.agentName], [author, author])
})

test('previous content too long to return whole is cut and says so', async () => {
  runtime.outcome = { previous: 'a'.repeat(256 * 1024), title: null }
  const whole = await run()
  assert.equal(whole.result.previous_content.length, 256 * 1024)
  assert.equal(whole.result.previous_content_truncated, undefined)

  runtime.outcome.previous += 'b'
  const cut = await run()
  assert.equal(cut.result.previous_content, 'a'.repeat(256 * 1024))
  assert.equal(cut.result.previous_content_truncated, true)
})

test('a replacement that was not saved is still reported as made, with the reason', async () => {
  for (const [status, accessLost] of [[403, true], [423, true], [500, false], [null, false]]) {
    runtime.snapshot = { ok: false, status, body: { auto_rejected_suggestions: 2 } }
    const { isError, result } = await run()
    assert.equal(isError, undefined)
    assert.equal(result.ok, true)
    assert.equal(result.persisted, false)
    assert.equal(result.previous_content, '# Old')
    assert.equal(result.snapshot_status, status ?? undefined)
    assert.equal('auto_rejected_suggestions' in result, false)
    assert.match(result.note, /Not logged/)
    assert.equal(/no longer allows editing/.test(result.persistence_note), accessLost)
  }
})
