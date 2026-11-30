// The tools a page offers an agent in the browser: offered, kept, replaced and withdrawn.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import test, { afterEach, beforeEach, mock } from 'node:test'
import { fileURLToPath } from 'node:url'
import { fakeBrowser, loadApp, mount } from './component_page.mjs'

const load = loadApp()
// The build says whether this is development; here a test does.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('/use_webmcp_tools.ts')) return nextLoad(url, context)
    const source = readFileSync(fileURLToPath(url), 'utf8').replaceAll('import.meta.env', 'globalThis.vite')
    return { format: 'module-typescript', source, shortCircuit: true }
  },
})
const { useWebmcpTools } = await load('lib/use_webmcp_tools.ts')

const Page = (props) => { useWebmcpTools(props); return null }
const tool = (name, rest = {}) => ({
  kind: 'request', name, description: `Does ${name}`, input_schema: { type: 'object', properties: {} },
  annotations: { read_only_hint: true, untrusted_content_hint: false }, ...rest,
})
const answer = (text) => ({ content: [{ type: 'text', text }] })

let pages
let registered
let register
let warnings
beforeEach(() => {
  fakeBrowser()
  globalThis.vite = { DEV: false }
  pages = []
  registered = []
  register = async () => {}
  document.modelContext = {
    registerTool(spec, options) {
      registered.push({ ...spec, ...options })
      return register(spec)
    },
  }
  warnings = []
  mock.method(console, 'warn', (text) => warnings.push(text))
})
afterEach(() => {
  pages.forEach((page) => page.unmount())
  mock.restoreAll()
})
const start = (props) => {
  const page = mount(Page, { key: 'doc', tools: [tool('read'), tool('write')], execute: async () => answer('done'), ...props })
  pages.push(page)
  return page
}
const offered = () => registered.filter(({ signal }) => !signal.aborted).map(({ name }) => name)
const leave = (page) => { pages = []; page.unmount() }
const settle = () => new Promise(setImmediate)

test('each tool is offered with its name, description, input and hints', () => {
  start({ tools: [tool('read'), tool('write', { annotations: { read_only_hint: false, untrusted_content_hint: true } })] })
  assert.deepEqual(registered.map(({ name, description, inputSchema, annotations }) => ({ name, description, inputSchema, annotations })), [
    { name: 'read', description: 'Does read', inputSchema: tool('read').input_schema, annotations: { readOnlyHint: true, untrustedContentHint: false } },
    { name: 'write', description: 'Does write', inputSchema: tool('write').input_schema, annotations: { readOnlyHint: false, untrustedContentHint: true } },
  ])
})

test('a browser that takes no tools is left alone', () => {
  for (const context of [undefined, {}]) {
    document.modelContext = context
    leave(start())
  }
  assert.deepEqual([registered, warnings], [[], []])
})

test('new tools for the same page are not offered again, and a call is run as the page now would', async () => {
  const page = start({ execute: async () => answer('old') })
  page.update({ tools: [tool('read'), tool('more')], execute: async () => answer('new') })
  assert.deepEqual(registered.map(({ name }) => name), ['read', 'write'])
  assert.deepEqual(offered(), ['read', 'write'])
  assert.deepEqual(await registered[0].execute({}), answer('new'))
})

test('another page withdraws the tools and offers its own', () => {
  const page = start()
  page.update({ key: 'other', tools: [tool('other')] })
  assert.deepEqual(registered.map(({ name }) => name), ['read', 'write', 'other'])
  assert.deepEqual(offered(), ['other'])
})

test('leaving the page withdraws its tools and stops what they were doing', async () => {
  const running = []
  const page = start({ execute: (_tool, _args, signal) => { running.push(signal); return new Promise(() => {}) } })
  registered[0].execute({})
  registered[1].execute({}, { signal: new AbortController().signal })
  assert.deepEqual(running.map(({ aborted }) => aborted), [false, false])
  leave(page)
  assert.deepEqual([offered(), running.map(({ aborted }) => aborted)], [[], [true, true]])
})

test('an agent that cancels a call stops that call only', () => {
  const running = []
  start({ execute: (_tool, _args, signal) => { running.push(signal); return new Promise(() => {}) } })
  const call = new AbortController()
  registered[0].execute({}, { signal: call.signal })
  registered[1].execute({})
  call.abort()
  assert.deepEqual(running.map(({ aborted }) => aborted), [true, false])
  assert.deepEqual(offered(), ['read', 'write'])
})

test('a call reaches the page with its tool and input, or an empty input', async () => {
  const calls = []
  start({ execute: async ({ name }, args) => { calls.push([name, args]); return answer(name) } })
  assert.deepEqual(await registered[1].execute({ title: 'T' }), answer('write'))
  assert.deepEqual(await registered[0].execute(undefined), answer('read'))
  assert.deepEqual(calls, [['write', { title: 'T' }], ['read', {}]])
})

test('a call that fails or answers nothing gives the agent an error to read', async () => {
  const page = start()
  const run = async (execute) => { page.update({ execute }); return registered[0].execute({}) }
  const error = (text) => ({ ...answer(JSON.stringify({ error: text })), isError: true })
  assert.deepEqual(await run(async () => undefined), error('read returned no result'))
  assert.deepEqual(await run(async () => null), error('read returned no result'))
  assert.deepEqual(await run(async () => { throw new Error('offline') }), error('offline'))
  assert.deepEqual(await run(() => { throw 'refused' }), error('refused'))
})

for (const [how, fail] of [
  ['at once', (error) => { throw error }],
  ['later', (error) => Promise.reject(error)],
]) {
  test(`a tool the browser refuses ${how} does not keep the others from being offered, and is reported`, async () => {
    register = ({ name }) => (name === 'read' ? fail(new Error('no room')) : undefined)
    start()
    await settle()
    assert.deepEqual(offered(), ['read', 'write'])
    assert.equal(warnings.length, 1)
    assert.match(warnings[0], /failed to register read: no room/)
  })
}

test('a name already taken is told apart from other failures, and a withdrawn offer is not reported', async () => {
  register = ({ name }) => Promise.reject(Object.assign(new Error('refused'), { name: name === 'read' ? 'InvalidStateError' : 'AbortError' }))
  start()
  await settle()
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /read is already registered/)
})

test('in development a name the browser would refuse is skipped and reported', () => {
  globalThis.vite.DEV = true
  start({ tools: [tool('not a name'), tool('write')] })
  assert.deepEqual(offered(), ['write'])
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /invalid name: "not a name"/)
})

test('outside development every name is left to the browser to judge', () => {
  start({ tools: [tool('not a name'), tool('write')] })
  assert.deepEqual([offered(), warnings], [['not a name', 'write'], []])
})

test('in development a tool can be run by hand, without a browser that takes tools, until the page is left', async () => {
  globalThis.vite.DEV = true
  for (const context of [document.modelContext, undefined]) {
    document.modelContext = context
    const page = start({ execute: async ({ name }, args) => answer(`${name} ${args.title}`) })
    assert.deepEqual(await window.__thinkroomWebmcp.execute(tool('mine'), { title: 'T' }), answer('mine T'))
    leave(page)
    assert.equal(window.__thinkroomWebmcp, undefined)
  }
})

test('outside development nothing is left on the window', () => {
  start()
  assert.equal('__thinkroomWebmcp' in window, false)
})
