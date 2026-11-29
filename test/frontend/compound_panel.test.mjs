import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import path from 'node:path'
import test, { beforeEach } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import ts from 'typescript'

// A one-component runtime: calling the component again is its next render.
const runtime = (globalThis.compoundPanel = { slots: [], cursor: 0 })
const stub = (source) => `data:text/javascript,${encodeURIComponent(`const r = globalThis.compoundPanel\n${source}`)}`
const STUBS = {
  react: stub(`
    export const useState = (initial) => {
      const slot = r.cursor++
      if (!(slot in r.slots)) r.slots[slot] = initial
      return [r.slots[slot], (value) => { r.slots[slot] = typeof value === 'function' ? value(r.slots[slot]) : value }]
    }
  `),
  'react/jsx-runtime': stub('export const jsx = (type, props) => ({ type, props }); export const jsxs = jsx; export const Fragment = "fragment"'),
}
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (STUBS[specifier]) return { url: STUBS[specifier], shortCircuit: true }
    if (/^\.\.?\//.test(specifier) && context.parentURL?.startsWith('file:')) {
      const file = `${path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier)}.ts`
      if (existsSync(file)) return { url: pathToFileURL(file).href, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context)
    const { outputText } = ts.transpileModule(readFileSync(fileURLToPath(url), 'utf8'), {
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext },
    })
    return { format: 'module', source: outputText, shortCircuit: true }
  },
})
const { CompoundPanel } = await import('../../app/frontend/components/compound_panel.tsx')

beforeEach(() => { runtime.slots = [] })

const lens = (key, rest = {}) => ({ key, name: key, blurb: `About ${key}`, color: 1, enabled: true, origin: 'curated', questions: [], ...rest })
const finding = (id, rest = {}) => ({
  id, reviewer_key: 'Hook', question_id: 'weak', scope: 'phrase', quote: `quote ${id}`, probability: 0.8, note: `note ${id}`, ...rest,
})
const pass = (rest = {}) => ({
  status: 'finished', reviewer_runs: { Hook: { status: 'finished' } }, lenses: [], findings: [],
  created_at: new Date().toISOString(), finished_at: new Date().toISOString(), ...rest,
})

function open(props = {}) {
  const calls = []
  const call = (name) => (...args) => calls.push([name, ...args])
  const lenses = props.lenses ?? [lens('Hook'), lens('Cut')]
  const panel = {
    calls,
    props: {
      reviewers: lenses, packs: [{ id: 3, display_name: 'Pack', source_locator: 'owner/repo', source_sha: 'abc', short_sha: 'abc', lenses }],
      pass: pass(), enabled: true, canWrite: true, canRun: true, requesting: false, packBusy: false, textChanged: false,
      packError: null, error: null, notice: null, anchoredIds: new Set(), changedIds: new Set(),
      ...Object.fromEntries(['onToggleLens', 'onAddPack', 'onRemovePack', 'onDismissPackError', 'onRun', 'onDismissError', 'onJumpTo', 'onHover', 'onDismiss']
        .map((name) => [name, call(name)])),
      ...props,
    },
    render() {
      runtime.cursor = 0
      return CompoundPanel(panel.props)
    },
    find: (className, within = panel.render()) => all(within).find((node) => named(node, className))?.props,
    finding: (id) => all(panel.render()).find((node) => named(node, 'compound-finding') && textOf(node).includes(`note ${id}`)),
    main: (id) => panel.find('compound-finding-main', panel.finding(id)),
    expand(name) {
      all(panel.render()).find((node) => named(node, 'compound-reviewer-main') && textOf(node).startsWith(name)).props.onClick()
    },
    status: () => textOf(panel.find('compound-status')),
  }
  return panel
}
const named = (node, className) => (node.props.className ?? '').split(' ').includes(className)
const children = (node) => [node?.props?.children ?? node?.children ?? []].flat(Infinity)
const all = (node) => (node?.props ? [node, ...children(node).flatMap(all)] : [])
const textOf = (node) => (node == null || typeof node === 'boolean' ? '' : typeof node === 'object' ? children(node).map(textOf).join('') : String(node))

test('only a finding whose words still stand can be jumped to', () => {
  const panel = open({
    pass: pass({ findings: [finding(1), finding(2), finding(3, { scope: 'text' }), finding(4)] }),
    anchoredIds: new Set([1, 2, 3]), changedIds: new Set([2]),
  })
  panel.expand('Hook')
  assert.deepEqual([1, 2, 3, 4].map((id) => panel.main(id).disabled), [false, true, true, true])
  panel.main(1).onClick()
  panel.finding(1).props.onMouseEnter()
  panel.finding(1).props.onMouseLeave()
  assert.deepEqual(panel.calls, [['onJumpTo', finding(1)], ['onHover', finding(1)], ['onHover', null]])
  assert.match(textOf(panel.finding(1)), /quote 1.*80%/)
  assert.match(textOf(panel.finding(2)), /Text changed/)
  assert.equal(panel.finding(2).props.onMouseEnter, undefined)
  assert.match(textOf(panel.finding(3)), /Whole text/)
  assert.doesNotMatch(textOf(panel.finding(4)), /Text changed/)
})

test('until the text was measured no finding can be jumped to', () => {
  const panel = open({ pass: pass({ findings: [finding(1)] }), anchoredIds: null })
  panel.expand('Hook')
  assert.ok(panel.main(1).disabled)
})

test('each reviewer lists its own findings', () => {
  const panel = open({ pass: pass({ findings: [finding(1), finding(2, { reviewer_key: 'Cut' })] }) })
  panel.expand('Cut')
  assert.equal(panel.finding(1), undefined)
  assert.ok(panel.finding(2))
})

test('a finding without a note is explained by the question it was judged with', () => {
  const question = (note) => lens('Hook', { questions: [{ id: 'weak', note }] })
  const panel = open({
    lenses: [question('note new')],
    pass: pass({ lenses: [question('note old')], findings: [finding(1, { note: null })] }),
  })
  panel.expand('Hook')
  assert.ok(panel.finding('old'))
})

test('only a writer can dismiss, and dismisses that finding', () => {
  const panel = open({ pass: pass({ findings: [finding(1), finding(2)] }) })
  panel.expand('Hook')
  panel.find('compound-finding-dismiss', panel.finding(2)).onClick()
  assert.deepEqual(panel.calls, [['onDismiss', finding(2)]])
  panel.props.canWrite = false
  assert.equal(panel.find('compound-finding-dismiss'), undefined)
  assert.ok(panel.finding(2))
})

test('a reviewer that failed says why, and the others keep their findings', () => {
  const panel = open({
    pass: pass({
      reviewer_runs: { Hook: { status: 'failed', error: 'Timed out.' }, Cut: { status: 'finished' } },
      findings: [finding(1, { reviewer_key: 'Cut' })],
    }),
  })
  assert.equal(textOf(panel.find('compound-run-error')), 'Timed out.')
  panel.expand('Cut')
  assert.ok(panel.finding(1))
})

test('an open reviewer tells nothing found from not run and switched off', () => {
  const panel = open({ lenses: [lens('Hook'), lens('Cut'), lens('Off', { enabled: false })] })
  const said = (name) => {
    panel.expand(name)
    return textOf(panel.find('compound-findings'))
  }
  assert.equal(said('Hook'), 'No findings.')
  assert.equal(said('Cut'), 'Not run yet.')
  assert.match(said('Off'), /^Off\. /)
})

test('while reviewing, the status counts reviewers that are done, also those that failed', () => {
  const reviewer_runs = { a: { status: 'finished' }, b: { status: 'failed' }, c: { status: 'running' }, d: { status: 'queued' } }
  for (const status of ['queued', 'running']) {
    assert.equal(open({ pass: pass({ status, reviewer_runs }) }).status(), 'Reviewing, 2 of 4 done…')
  }
})

test('afterwards the status tells a failed run, and what no longer matches the text', () => {
  const status = (props) => open(props).status()
  assert.equal(status({ pass: undefined }), 'Loading…')
  assert.match(status({ pass: null }), /^Run the reviewers/)
  assert.equal(status({}), 'Finished just now')
  assert.equal(status({ pass: pass({ status: 'failed' }) }), 'Failed just now')
  assert.match(status({ textChanged: true, changedIds: new Set([1]) }), /text changed since the last run, 1 finding changed$/)
  assert.match(status({ changedIds: new Set([1, 2]) }), /2 findings changed$/)
})

test('running is blocked, with the reason, when it would not work', () => {
  const run = (props) => open(props).find('compound-run')
  assert.equal(run({}).disabled, false)
  assert.equal(run({ canRun: false }).disabled, true)
  const none = run({ reviewers: [] })
  assert.deepEqual([none.disabled, none.title], [true, 'Switch on at least one reviewer'])
  assert.match(run({ canRun: false, canWrite: false }).title, /Only writers/)
  assert.match(run({ canRun: false, enabled: false }).title, /not configured/)
})

test('an error is shown in place of the notice, and can be dismissed', () => {
  const panel = open({ error: 'Run failed.', notice: 'Queued.' })
  const shown = all(panel.render()).filter((node) => named(node, 'compound-notice'))
  assert.deepEqual(shown.map((node) => [node.props.role, textOf(node)]), [['alert', 'Run failed.×']])
  panel.find('compound-notice-dismiss').onClick()
  assert.deepEqual(panel.calls, [['onDismissError']])
})

test('a switch and Remove act on their own reviewer and pack', () => {
  const panel = open()
  all(panel.render()).find(({ props }) => props['aria-label'] === 'Cut reviewer').props.onChange()
  panel.find('compound-pack-remove').onClick()
  assert.deepEqual(panel.calls, [['onToggleLens', 3, 'Cut'], ['onRemovePack', 3]])
})

test('while packs are changing nothing else can change them', () => {
  const panel = open({ packBusy: true })
  assert.deepEqual(all(panel.render()).filter(({ props }) => props.role === 'switch').map(({ props }) => props.disabled), [true, true])
  assert.ok(panel.find('compound-pack-remove').disabled)
  assert.ok(panel.find('compound-add-pack-toggle').disabled)
})
