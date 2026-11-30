// The preview a document opens with, and how the live editor takes over from it.
import assert from 'node:assert/strict'
import test, { afterEach, beforeEach, mock } from 'node:test'
import { fakeBrowser, loadApp, mount } from './component_page.mjs'

const runtime = globalThis.componentPage
const load = loadApp({
  '../../editor/milkdown_editor': `export const DocumentEditor = (props) => {
    r.log.push('editor')
    r.editor = props
    return { type: 'live-editor', props: {} }
  }`,
  '../../editor/highlighter': "export const warmHighlighter = () => { r.log.push('highlighter') }",
  '../../editor/warm_rich_blocks': `export const warmForContent = (html) => { r.log.push('content ' + html) }
    export const warmForEditorsWhenIdle = (mayEdit) => {
      r.log.push('idle ' + mayEdit)
      return () => { r.log.push('cancelled ' + mayEdit) }
    }`,
})
const { LONG_DOCUMENT_BLOCKS, LONG_DOCUMENT_CLASS } = await load('editor/long_document.ts')
const { StagedDocumentEditor } = await load('pages/documents/staged_document_editor.tsx')

const HTML = '<p>Words</p>'
const HANDLE = { editor: 'the editor' }
let browser
let images
let mounted
beforeEach(() => {
  browser = fakeBrowser()
  images = []
  mounted = []
  Object.assign(runtime, { log: [], editor: null })
  mock.timers.enable({ apis: ['setTimeout'] })
  document.querySelectorAll = (selector) => {
    const live = selector.includes('.doc-live-editor')
    const withSource = selector.includes('[src]')
    return images.filter((img) => (img.live || !live) && (img.src || !withSource))
  }
})
afterEach(() => {
  mounted.forEach((page) => page.unmount())
  mock.timers.reset()
  for (const name of ['window', 'document']) delete globalThis[name]
})

function image({ complete = false, src = '/a.png', live = true } = {}) {
  const img = Object.assign(new EventTarget(), { complete, src, live })
  images.push(img)
  return { load: () => img.dispatchEvent(new Event('load')), fail: () => img.dispatchEvent(new Event('error')) }
}

function open(props = {}) {
  const handles = []
  const page = mount(StagedDocumentEditor, {
    contentHtml: HTML, contentBlocks: 1, isClient: true, onHandle: (handle) => handles.push(handle), ...props,
  })
  mounted.push(page)
  // A promise runs on before this does.
  const pass = async () => { await new Promise(setImmediate); return page.phase() }
  return Object.assign(page, {
    handles, pass,
    phase: () => page.find('.doc-editor-stack').props['data-phase'],
    preview: () => page.find('.doc-static-preview'),
    ready: () => { runtime.editor.onReady(HANDLE); return pass() },
    frame: () => { browser.runFrames(); return page.phase() },
    async live() {
      await page.ready()
      page.frame()
      return page.frame()
    },
  })
}

test('the preview shows first, under the editor until that has had two frames to paint', async () => {
  const page = open()
  assert.equal(page.phase(), 'booting')
  assert.equal(page.preview().props['aria-hidden'], 'true')
  assert.deepEqual(page.preview().children[0].props.dangerouslySetInnerHTML, { __html: HTML })
  assert.ok(page.find('.doc-live-editor').querySelector('live-editor'))
  assert.equal(await page.ready(), 'revealing')
  assert.ok(page.preview())
  assert.equal(page.frame(), 'revealing')
  assert.ok(page.preview())
  assert.equal(page.frame(), 'live')
  assert.equal(page.preview(), undefined)
  assert.ok(page.find('live-editor'))
})

test('a document with nothing in it has no preview', () => {
  assert.equal(open({ contentHtml: '' }).preview(), undefined)
})

test('the page gets the editor when it is revealed, and nothing once it is gone', async () => {
  const page = open()
  assert.deepEqual(page.handles.filter(Boolean), [])
  await page.live()
  assert.deepEqual(page.handles.filter(Boolean), [HANDLE])
  assert.equal(page.handles.at(-1), HANDLE)
  page.unmount()
  assert.equal(page.handles.at(-1), null)
})

test('the page\'s latest callback is the one told the editor came or went', async () => {
  const page = open()
  const renewed = []
  page.update({ onHandle: (handle) => renewed.push(handle) })
  const before = page.handles.length
  await page.live()
  assert.deepEqual(renewed, [HANDLE])
  page.unmount()
  assert.deepEqual(renewed, [HANDLE, null])
  assert.equal(page.handles.length, before)
})

test('images that are there already, the preview\'s, and the editor\'s own separators are not waited for', async () => {
  image({ complete: true })
  image({ src: '' })
  image({ live: false })
  assert.equal(await open().ready(), 'revealing')
})

test('the editor is revealed once its last image has loaded or failed', async () => {
  image({ complete: true })
  const first = image()
  const second = image()
  const page = open()
  assert.equal(await page.ready(), 'booting')
  first.load()
  // The same image again is not the other one.
  first.load()
  assert.equal(await page.pass(), 'booting')
  assert.equal(browser.frames.size, 0)
  assert.deepEqual(page.handles.filter(Boolean), [])
  second.fail()
  assert.equal(await page.pass(), 'revealing')
  assert.equal(page.handles.at(-1), HANDLE)
  page.frame()
  assert.equal(page.frame(), 'live')
})

test('an image that never arrives holds the preview for a second and a half at most', async () => {
  const slow = image()
  const page = open()
  await page.ready()
  mock.timers.tick(1499)
  assert.equal(await page.pass(), 'booting')
  mock.timers.tick(1)
  assert.equal(await page.pass(), 'revealing')
  page.frame()
  assert.equal(page.frame(), 'live')
  slow.load()
  assert.equal(await page.pass(), 'live')
})

test('the preview of a long document is laid out as the editor lays it out', () => {
  const classes = (contentBlocks) => open({ contentBlocks }).preview().children[0].classes
  assert.deepEqual(classes(LONG_DOCUMENT_BLOCKS - 1), ['ProseMirror'])
  assert.deepEqual(classes(LONG_DOCUMENT_BLOCKS), ['ProseMirror', LONG_DOCUMENT_CLASS])
})

test('what the document\'s blocks need is fetched before the editor mounts, once', () => {
  const page = open()
  assert.deepEqual(runtime.log, [`content ${HTML}`, 'editor'])
  page.update({ contentHtml: '<p>Other</p>' })
  assert.deepEqual(runtime.log.filter((entry) => entry.startsWith('content')), [`content ${HTML}`])
})

test('what editing needs is fetched only after the editor is live, for who may edit', async () => {
  const idle = () => runtime.log.filter((entry) => /^(idle|cancelled)/.test(entry))
  const page = open()
  await page.ready()
  page.frame()
  assert.deepEqual(idle(), [])
  page.frame()
  assert.deepEqual(idle(), ['idle true'])
  page.update({ canWrite: false })
  assert.deepEqual(idle(), ['idle true', 'cancelled true', 'idle false'])
  page.unmount()
  assert.deepEqual(idle().slice(3), ['cancelled false'])
})

test('leaving before the editor is live fetches nothing for editing', async () => {
  const page = open()
  await page.ready()
  page.unmount()
  assert.deepEqual(runtime.log.filter((entry) => /^(idle|cancelled)/.test(entry)), [])
})

test('entering an editable document fetches the code colors, and a read-only one does not', () => {
  for (const [editable, fetched] of [[true, ['highlighter']], [false, []]]) {
    const page = open({ editable })
    runtime.log = []
    page.send(page.find('live-editor'), 'onFocus')
    assert.deepEqual(runtime.log.filter((entry) => entry === 'highlighter'), fetched)
  }
})

test('the editor is given the page\'s own settings, and not the preview\'s', () => {
  open({ editable: true, canWrite: true, authorName: 'Ada' })
  const { onReady, ...settings } = runtime.editor
  assert.equal(typeof onReady, 'function')
  assert.deepEqual(settings, { editable: true, canWrite: true, authorName: 'Ada' })
})

test('the server renders the preview over an empty place for the editor, and fetches nothing', () => {
  delete globalThis.window
  const page = open({ isClient: false })
  assert.equal(page.phase(), 'booting')
  assert.ok(page.preview())
  assert.deepEqual(page.find('.doc-live-editor').content, [])
  assert.deepEqual(runtime.log, [])
})
