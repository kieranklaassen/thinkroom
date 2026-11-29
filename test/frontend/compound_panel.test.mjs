import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import path from 'node:path'
import test, { beforeEach } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import ts from 'typescript'

// A small runtime: each mounted component keeps its state by its place in the
// tree, and rendering the tree again without it unmounts it.
const runtime = (globalThis.compoundPanel = { mounted: new Map(), slots: [], cursor: 0 })
const stub = (source) => `data:text/javascript,${encodeURIComponent(`const r = globalThis.compoundPanel\n${source}`)}`
const STUBS = {
  react: stub(`
    export const useState = (initial) => {
      const slots = r.slots
      const slot = r.cursor++
      if (!(slot in slots)) slots[slot] = initial
      return [slots[slot], (value) => { slots[slot] = typeof value === 'function' ? value(slots[slot]) : value }]
    }
  `),
  'react/jsx-runtime': stub('export const jsx = (type, props, key) => ({ type, props, key }); export const jsxs = jsx; export const Fragment = "fragment"'),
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

beforeEach(() => { runtime.mounted = new Map() })

function renderTree(root) {
  const before = runtime.mounted
  runtime.mounted = new Map()
  const expand = (node, place) => {
    if (Array.isArray(node)) return node.map((child, index) => expand(child, `${place}/${child?.key ?? index}`))
    if (!node?.props) return node
    if (typeof node.type !== 'function') return { ...node, props: { ...node.props, children: expand(node.props.children, `${place}<${node.type}>`) } }
    const id = `${place}<${node.type.name}>`
    runtime.slots = before.get(id) ?? []
    runtime.cursor = 0
    runtime.mounted.set(id, runtime.slots)
    return expand(node.type(node.props), id)
  }
  return expand(root, '')
}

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
      return renderTree({ type: CompoundPanel, props: panel.props })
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
  assert.deepEqual(shown.map((node) => [node.props.role, node.props.className, textOf(node)]), [['alert', 'compound-notice compound-notice--error', 'Run failed.×']])
  panel.find('compound-notice-dismiss').onClick()
  assert.deepEqual(panel.calls, [['onDismissError']])
})

test('a switch and Remove act on their own reviewer and pack', () => {
  const panel = open()
  all(panel.render()).find(({ props }) => props['aria-label'] === 'Cut reviewer').props.onChange()
  panel.find('compound-pack-remove').onClick()
  assert.deepEqual(panel.calls, [['onToggleLens', 3, 'Cut'], ['onRemovePack', 3]])
})

test('with several packs, a switch and Remove act on the pack they are in', () => {
  const pack = (id, key) => ({ id, display_name: `Pack ${id}`, source_locator: 'owner/repo', source_sha: 'abc', short_sha: 'abc', lenses: [lens(key)] })
  const panel = open({ packs: [pack(3, 'Hook'), pack(5, 'Cut')] })
  const labelled = (label) => all(panel.render()).find(({ props }) => props['aria-label'] === label).props
  labelled('Cut reviewer').onChange()
  labelled('Remove Pack 5').onClick()
  labelled('Hook reviewer').onChange()
  labelled('Remove Pack 3').onClick()
  assert.deepEqual(panel.calls, [['onToggleLens', 5, 'Cut'], ['onRemovePack', 5], ['onToggleLens', 3, 'Hook'], ['onRemovePack', 3]])
})

test('while packs are changing nothing else can change them', () => {
  const panel = open({ packBusy: true })
  assert.deepEqual(all(panel.render()).filter(({ props }) => props.role === 'switch').map(({ props }) => props.disabled), [true, true])
  assert.ok(panel.find('compound-pack-remove').disabled)
  assert.ok(panel.find('compound-add-pack-toggle').disabled)
})

test('a notice without an error is shown as a status, and can be dismissed', () => {
  const panel = open({ notice: 'Queued.' })
  const shown = all(panel.render()).filter((node) => named(node, 'compound-notice'))
  assert.deepEqual(shown.map((node) => [node.props.role, node.props.className, textOf(node)]), [['status', 'compound-notice', 'Queued.×']])
  panel.find('compound-notice-dismiss').onClick()
  assert.deepEqual(panel.calls, [['onDismissError']])
})

test('a pack error is shown by the add form, and is dismissed on its own', () => {
  const panel = open({ packError: 'No such repository.' })
  const shown = all({ props: panel.find('compound-packs-footer') }).filter((node) => named(node, 'compound-notice'))
  assert.deepEqual(shown.map((node) => [node.props.role, node.props.className, textOf(node)]), [['alert', 'compound-notice compound-notice--error', 'No such repository.×']])
  panel.find('compound-notice-dismiss').onClick()
  assert.deepEqual(panel.calls, [['onDismissPackError']])
})

test('only one reviewer is open at a time, and stays open while its pass and pack change', () => {
  const panel = open({ pass: pass({ findings: [finding(1), finding(2, { reviewer_key: 'Cut' })] }) })
  const expanded = () => all(panel.render()).filter((node) => named(node, 'compound-reviewer-main')).map(({ props }) => props['aria-expanded'])
  panel.expand('Hook')
  panel.expand('Cut')
  assert.deepEqual(expanded(), [false, true])
  panel.props.pass = null
  assert.deepEqual(expanded(), [false, true])
  const { packs } = panel.props
  panel.props.packs = []
  panel.render()
  panel.props.packs = packs
  assert.deepEqual(expanded(), [false, true])
  panel.expand('Cut')
  assert.deepEqual(expanded(), [false, false])
})

test('a pack is added by its typed locator, and the form stays open and empty for another', () => {
  const panel = open()
  panel.find('compound-add-pack-toggle').onClick()
  const submit = () => panel.find('compound-add-pack-submit').disabled
  assert.equal(submit(), true)
  panel.find('compound-add-pack-input').onChange({ target: { value: ' ' } })
  assert.equal(submit(), true)
  panel.find('compound-add-pack-input').onChange({ target: { value: 'owner/repo' } })
  assert.equal(submit(), false)
  panel.props.packError = 'Try again.'
  panel.props.packs = []
  assert.equal(panel.find('compound-add-pack-input').value, 'owner/repo')
  let prevented = false
  panel.find('compound-add-pack').onSubmit({ preventDefault: () => { prevented = true } })
  assert.ok(prevented)
  assert.deepEqual(panel.calls, [['onAddPack', 'owner/repo']])
  panel.props.packBusy = true
  assert.deepEqual([panel.find('compound-add-pack-input').value, panel.find('compound-add-pack-input').disabled], ['', true])
  assert.equal(textOf(panel.find('compound-add-pack-submit')), 'Adding…')
})

test('Escape closes the add form and forgets what was typed', () => {
  const panel = open()
  panel.find('compound-add-pack-toggle').onClick()
  panel.find('compound-add-pack-input').onChange({ target: { value: 'owner/repo' } })
  panel.find('compound-add-pack-input').onKeyDown({ key: 'a' })
  assert.equal(panel.find('compound-add-pack-input').value, 'owner/repo')
  panel.find('compound-add-pack-input').onKeyDown({ key: 'Escape' })
  assert.equal(panel.find('compound-add-pack'), undefined)
  panel.find('compound-add-pack-toggle').onClick()
  assert.equal(panel.find('compound-add-pack-input').value, '')
})

test('a finding says whether it can be jumped to, or else why not', () => {
  const panel = open({
    pass: pass({ findings: [finding(1), finding(2), finding(3)] }), anchoredIds: new Set([1, 2]), changedIds: new Set([2]),
  })
  panel.expand('Hook')
  assert.deepEqual([1, 2, 3].map((id) => panel.main(id).title), ['Show in document', 'Text changed since the run', 'note 3'])
})

test('a finding neither it nor its question explains is named by the question', () => {
  const panel = open({ pass: pass({ findings: [finding(1, { note: null })] }) })
  panel.expand('Hook')
  assert.equal(textOf(panel.find('compound-finding-note')), 'weak')
})

test('the run button says what it will do', () => {
  const label = (props) => textOf(open(props).find('compound-run'))
  assert.equal(label({ pass: null }), 'Run all')
  assert.equal(label({}), 'Run again')
  assert.equal(label({ requesting: true }), 'Starting…')
})

test('a reviewer shows its run only until it finished, and counts findings only while on', () => {
  const panel = open({
    lenses: [lens('Hook'), lens('Cut', { enabled: false })],
    pass: pass({
      reviewer_runs: { Hook: { status: 'running' }, Cut: { status: 'finished' } },
      findings: [finding(1), finding(2, { reviewer_key: 'Cut' })],
    }),
  })
  const states = all(panel.render()).filter((node) => named(node, 'compound-reviewer-state')).map(textOf)
  assert.deepEqual(states, ['Reviewing…1', ''])
})

test('a pack is described by its source, and by its version and fetch when known', () => {
  const pack = { id: 3, display_name: 'Pack', source_locator: 'owner/repo', source_sha: 'abcdef', short_sha: 'abc', lenses: [] }
  const meta = (rest) => {
    const { title, children } = open({ packs: [{ ...pack, ...rest }] }).find('compound-pack-meta')
    return [title, textOf({ props: { children } })]
  }
  assert.deepEqual(meta({ version: null, fetched_at: null }), ['owner/repo at abcdef', 'owner/repo · abc'])
  assert.deepEqual(meta({ version: '1.2', fetched_at: new Date().toISOString() }), ['owner/repo at abcdef, fetched just now', 'owner/repo · 1.2 · abc'])
})

test('a reviewer shows its colour, its origin and whether it is off', () => {
  const panel = open({ lenses: [lens('Hook', { color: 2 }), lens('Cut', { enabled: false, origin: 'sidecar' })] })
  const rows = all(panel.render()).filter((node) => named(node, 'compound-reviewer'))
  assert.deepEqual(rows.map((row) => [named(row, 'is-off'), row.props.style['--cw-color'], panel.find('compound-reviewer-main', row).title]), [
    [false, 'var(--cw-2)', 'About Hook (Thinkroom-curated questions)'],
    [true, 'var(--cw-1)', 'About Cut (pack-defined questions)'],
  ])
})

test('findings keep the order of the pass, and changed ones are marked', () => {
  const panel = open({ pass: pass({ findings: [finding(2), finding(1), finding(3)] }), changedIds: new Set([1]) })
  panel.expand('Hook')
  const shown = all(panel.render()).filter((node) => named(node, 'compound-finding'))
  assert.deepEqual(shown.map((node) => [textOf(panel.find('compound-finding-note', node)), named(node, 'is-changed')]), [
    ['note 2', false], ['note 1', true], ['note 3', false],
  ])
})
