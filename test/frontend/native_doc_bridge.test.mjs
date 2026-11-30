// What the native app's shell reads and presses on a document page.
import assert from 'node:assert/strict'
import test, { afterEach, beforeEach } from 'node:test'
import { loadApp, mount } from './component_page.mjs'

const load = loadApp({
  '@ruby-native/react': `export const NativeNavbar = ({ title, children }) => ({ type: 'native-navbar', props: { title, children } })
    export const NativeButton = (props) => ({ type: 'native-button', props })
    export const NativeMenuItem = (props) => ({ type: 'native-item', props })
    export const NativeShareButton = () => ({ type: 'native-share', props: {} })`,
})
const { NativeDocBridge } = await load('pages/documents/native_doc_bridge.tsx')

let calls
beforeEach(() => {
  calls = []
  globalThis.window = { RubyNative: { postMessage: (message) => calls.push(['shell', message]) } }
})
afterEach(() => { delete globalThis.window })

function bridge(props = {}) {
  const call = (name) => (...args) => { calls.push([name, ...args]) }
  const page = mount(NativeDocBridge, {
    documentTitle: 'My title', availableModes: ['edit', 'suggest', 'read'], effectiveMode: 'edit', modeLocked: false,
    isReading: false, exportReady: true, changeMode: call('mode'),
    onToggleActivity: () => call('activity')(), onOpenTheme: () => call('theme')(),
    onExportMarkdown: async () => call('markdown')(), onExportHtml: async () => call('html')(),
    ...props,
  })
  return Object.assign(page, {
    items: () => page.all('native-item').map((item) => item.props),
    titles: () => page.items().map(({ title }) => title),
    /** Does what the shell does with a `click` selector. */
    tap(selector) {
      calls = []
      page.press(page.find(`[id="${selector.slice(1)}"]`))
      return calls
    },
  })
}
const itemOf = (page, title) => page.items().find((item) => item.title === title)
const ALWAYS = ['Appearance', 'Export Markdown', 'Export HTML', 'Home']

test('the menu offers each mode there is, and marks the one the document is in', () => {
  const page = bridge({ effectiveMode: 'suggest' })
  assert.equal(page.find('native-navbar').props.title, 'My title')
  assert.ok(page.find('native-share'))
  assert.deepEqual(page.titles(), ['Edit', 'Suggest', 'Read', 'Activity', ...ALWAYS])
  assert.deepEqual(page.items().filter(({ selected }) => selected).map(({ title }) => title), ['Suggest'])
  page.update({ availableModes: ['comment', 'read'], effectiveMode: 'comment' })
  assert.deepEqual(page.titles(), ['Comment', 'Read', 'Activity', ...ALWAYS])
})

test('a locked mode is not offered in the menu', () => {
  assert.deepEqual(bridge({ modeLocked: true }).titles(), ['Activity', ...ALWAYS])
})

test('activity is not offered while reading', () => {
  const page = bridge({ effectiveMode: 'read', isReading: true })
  assert.deepEqual(page.titles(), ['Edit', 'Suggest', 'Read', ...ALWAYS])
})

test('each menu item does what it says', () => {
  const page = bridge()
  const expected = {
    Edit: [['mode', 'edit']], Suggest: [['mode', 'suggest']], Read: [['mode', 'read']], Activity: [['activity']],
    Appearance: [['theme']], 'Export Markdown': [['markdown']], 'Export HTML': [['html']],
  }
  for (const [title, done] of Object.entries(expected)) {
    assert.deepEqual(page.tap(itemOf(page, title).click), done, title)
  }
  assert.equal(itemOf(page, 'Home').href, '/')
})

test('the back button asks the shell to go back, and does nothing without a shell', () => {
  const page = bridge()
  const back = page.all('native-button').find(({ props }) => props.position === 'leading').props.click
  assert.deepEqual(page.tap(back), [['shell', { action: 'back' }]])
  delete window.RubyNative
  assert.deepEqual(page.tap(back), [])
})

test('what the shell presses is there for it, and out of everyone else\'s way', () => {
  const page = bridge()
  const buttons = page.find('.native-bridge').within('button')
  assert.equal(buttons.length, 8)
  assert.equal(page.find('.native-bridge').props['aria-hidden'], 'true')
  for (const { props } of buttons) assert.deepEqual([props.type, props.tabIndex], ['button', -1], props.id)
})

test('exporting before the editor is ready does nothing, and works once it is', () => {
  const page = bridge({ exportReady: false })
  for (const [title, done] of [['Export Markdown', [['markdown']]], ['Export HTML', [['html']]]]) {
    const { click } = itemOf(page, title)
    page.update({ exportReady: false })
    assert.deepEqual(page.tap(click), [], title)
    page.update({ exportReady: true })
    assert.deepEqual(page.tap(click), done, title)
  }
})

test('a menu opened before reading began cannot open activity', () => {
  const page = bridge()
  const { click } = itemOf(page, 'Activity')
  page.update({ effectiveMode: 'read', isReading: true })
  assert.deepEqual(page.tap(click), [])
  page.update({ effectiveMode: 'edit', isReading: false })
  assert.deepEqual(page.tap(click), [['activity']])
})
