import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test, { afterEach, beforeEach } from 'node:test'

const STUB = `data:text/javascript,${encodeURIComponent('export const $prose = (make) => ({ make })')}`
registerHooks({
  resolve: (specifier, context, nextResolve) =>
    specifier === '@milkdown/kit/utils' ? { url: STUB, shortCircuit: true } : nextResolve(specifier, context),
})
const { MAX_RICH_CONTENT_WIDTH, MIN_RICH_CONTENT_WIDTH, RICH_BLOCK_WIDTH_EVENT, richBlockWidthControls } =
  await import('../../app/frontend/editor/rich_block_width.ts')

// Everything the module does to the page that has an order: geometry reads,
// observers, listeners, pointer capture, and the widths it announces.
let log
let frames
let sizes
let mutations

// `tag.class:not([attribute="value"])`, with each part optional.
const matchesOne = (node, selector) => {
  const [, tag, name, attribute, value] = selector.match(/^(\w+)?(?:\.([\w-]+))?(?::not\(\[([\w-]+)="(\w+)"\]\))?$/)
  return (!tag || node.tag === tag) && (!name || node.classList.contains(name)) &&
    (!attribute || node.attributes[attribute] !== value)
}

// As much of the DOM as a handle uses.
class FakeElement {
  constructor(tag, className = '', attributes = {}) {
    Object.assign(this, { tag, className, attributes, children: [], parent: null, listeners: [], rect: { left: 0, width: 0 } })
    const names = () => this.className.split(' ').filter(Boolean)
    this.classList = {
      add: (name) => { this.className = [...names(), name].join(' ') },
      remove: (name) => { this.className = names().filter((other) => other !== name).join(' ') },
      contains: (name) => names().includes(name),
    }
  }
  get isConnected() { return this === document.body || Boolean(this.parent?.isConnected) }
  append(...children) { children.forEach((child) => { child.parent = this; this.children.push(child) }) }
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter((child) => child !== this)
    this.parent = null
  }
  closest(selector) {
    if (selector.split(', ').some((one) => matchesOne(this, one))) return this
    return this.parent?.closest(selector) ?? null
  }
  querySelectorAll(selector) {
    const own = selector.split(', ').map((one) => one.match(/^:scope > (.+)$/)[1])
    return this.children.filter((child) => own.some((one) => matchesOne(child, one)))
  }
  setAttribute(name, value) { this.attributes[name] = value }
  addEventListener(type, handler, options) { this.listeners.push({ type, handler, options }) }
  setPointerCapture(id) { log.push(`capture ${id}`) }
  getBoundingClientRect() {
    log.push(`read ${this.name ?? this.tag}`)
    return { ...this.rect, right: this.rect.left + this.rect.width }
  }
}

class FakeObserver {
  constructor(name, callback) { Object.assign(this, { name, callback }) }
  observe(target, options) { log.push(['observe', this.name, target, ...(options ? [options] : [])]) }
  unobserve(target) { log.push(['unobserve', this.name, target]) }
  disconnect() { log.push(`disconnect ${this.name}`) }
}

beforeEach(() => {
  log = []
  frames = new Map()
  let frame = 0
  globalThis.requestAnimationFrame = (callback) => { frames.set(++frame, callback); return frame }
  globalThis.cancelAnimationFrame = (id) => { log.push(`cancel ${id}`); frames.delete(id) }
  globalThis.document = { createElement: (tag) => new FakeElement(tag), body: new FakeElement('body') }
  globalThis.ResizeObserver = class extends FakeObserver {
    constructor(callback) { super('size', callback); sizes = this }
  }
  globalThis.MutationObserver = class extends FakeObserver {
    constructor(callback) { super('mutation', callback); mutations = this }
  }
  const target = new EventTarget()
  globalThis.window = {
    innerWidth: 1400,
    addEventListener: (type, handler) => { log.push(`listen ${type}`); target.addEventListener(type, handler) },
    removeEventListener: (type, handler) => { log.push(`unlisten ${type}`); target.removeEventListener(type, handler) },
    dispatchEvent: (event) => target.dispatchEvent(event),
  }
  target.addEventListener(RICH_BLOCK_WIDTH_EVENT, (event) => log.push(event.detail))
})
afterEach(() => {
  for (const name of ['window', 'document', 'ResizeObserver', 'MutationObserver', 'requestAnimationFrame', 'cancelAnimationFrame']) {
    delete globalThis[name]
  }
})

function runFrame() {
  const due = [...frames.values()]
  frames.clear()
  due.forEach((callback) => callback())
}
// What was logged while `run` ran.
function during(run) {
  log.length = 0
  run()
  return log.splice(0)
}

const code = (language = 'ruby') => new FakeElement('pre', '', { 'data-language': language })
const sketch = () => new FakeElement('div', 'thinkroom-sketch')
const table = () => new FakeElement('div', 'milkdown-table-block')
const handlesOf = (block) => block.children.filter((child) => child.className.includes('rich-block-width-handle'))
const handleOf = (block) => handlesOf(block)[0]
const PAGE = { page: 'doc-page is-read-mode' }

// An editor 600px wide, centered in a 1400px window, in review mode unless the
// page or canvas says otherwise.
function editor(blocks, { page = 'doc-page', canvas = 'doc-canvas', left = 400, width = 600 } = {}) {
  const pageElement = new FakeElement('div', page)
  const canvasElement = new FakeElement('div', canvas)
  const prose = new FakeElement('div', 'ProseMirror')
  Object.assign(prose, { name: 'prose', rect: { left, width } })
  document.body.append(pageElement)
  pageElement.append(canvasElement)
  canvasElement.append(prose)
  prose.append(...blocks)
  blocks.forEach((block) => { if (!block.rect.width) block.rect = { left: 300, width: 800 } })
  const view = richBlockWidthControls[0].make().spec.view({ dom: prose })
  return { view, prose, page: pageElement, canvas: canvasElement }
}
// One block in an editor, with its handle.
function handled(options, blockWidth = 800) {
  const block = code()
  block.rect = { left: 300, width: blockWidth }
  const mounted = editor([block], options)
  log.length = 0
  return { ...mounted, block, handle: handleOf(block) }
}
// Runs the handle's listeners for one event and says what was done to it.
function fire(element, type, properties = {}) {
  const done = []
  const event = {
    type, ...properties,
    preventDefault: () => done.push('prevent'),
    stopPropagation: () => done.push('stop'),
  }
  element.listeners.filter((listener) => listener.type === type).forEach(({ handler }) => handler(event))
  return done
}
const widths = () => log.filter((entry) => entry && Object.hasOwn(entry, 'commit'))
const press = (handle, clientX, properties) => fire(handle, 'pointerdown', { button: 0, pointerId: 1, clientX, ...properties })
const move = (handle, clientX, pointerId = 1) => fire(handle, 'pointermove', { clientX, pointerId })
const arrow = (handle, key, shiftKey = false) => {
  log.length = 0
  const done = fire(handle, 'keydown', { key, shiftKey })
  return { done, sent: widths() }
}
const values = (handle) => ['min', 'max', 'now', 'text'].map((name) => handle.attributes[`aria-value${name}`])
const measured = (...blocks) => sizes.callback(blocks.map((target) => ({ target })))
const limits = (options) => {
  const { block, handle } = handled(options)
  measured(block)
  return values(handle).slice(0, 2)
}

test('the shared names keep their values', () => {
  assert.deepEqual(
    [MIN_RICH_CONTENT_WIDTH, MAX_RICH_CONTENT_WIDTH, RICH_BLOCK_WIDTH_EVENT],
    [640, 1200, 'thinkroom:rich-block-width'],
  )
  assert.equal(richBlockWidthControls.length, 1)
  assert.match(richBlockWidthControls[0].make().spec.key.key, /^RICH_BLOCK_WIDTH\$/)
})

test('a handle is a labelled separator at the end of its block', () => {
  const { block, handle } = handled()
  assert.equal(block.children.at(-1), handle)
  const { tag, type, className, contentEditable, title, attributes } = handle
  assert.deepEqual({ tag, type, className, contentEditable, title, attributes }, {
    tag: 'button', type: 'button', className: 'rich-block-width-handle', contentEditable: 'false',
    title: 'Drag to resize sketches, tables, and code blocks · Arrow keys adjust · Double-click resets',
    attributes: {
      role: 'separator', 'aria-label': 'Sketch, table, and code block width', 'aria-orientation': 'vertical',
    },
  })
  assert.deepEqual(
    handle.children.map((grip) => [grip.tag, grip.textContent, grip.attributes]),
    [['span', '•••', { 'aria-hidden': 'true' }]],
  )
  assert.deepEqual(handle.listeners.map(({ type: event, options }) => [event, options]), [
    'mousedown', 'click', 'dblclick', 'keydown', 'pointerdown', 'pointermove', 'pointerup', 'pointercancel',
  ].map((event) => [event, undefined]))
})

test('the editor never sees a mouse press, click or key on a handle', () => {
  const { handle } = handled()
  assert.deepEqual(fire(handle, 'mousedown'), ['stop'])
  assert.deepEqual(fire(handle, 'click'), ['stop'])
  assert.deepEqual(fire(handle, 'keydown', { key: 'a' }), ['stop'])
  assert.deepEqual(fire(handle, 'keydown', { key: 'ArrowUp' }), ['stop'])
  assert.deepEqual(log, [])
})

test('Home and a double-click reset the width without reading geometry', () => {
  const { handle } = handled()
  assert.deepEqual(fire(handle, 'keydown', { key: 'Home' }), ['stop', 'prevent'])
  assert.deepEqual(fire(handle, 'dblclick'), ['prevent', 'stop'])
  assert.deepEqual(log, [{ width: null, commit: true }, { width: null, commit: true }])
})

test('review-aligned blocks may grow left as far as the prose reaches, less a margin', () => {
  assert.deepEqual(limits(), ['640', '976'])
  assert.deepEqual(limits({ left: 900.4 }), ['640', '1200'])
  assert.deepEqual(limits({ left: 100.4, width: 700.2 }), ['700', '777'])
})

test('page-aligned blocks grow both ways, as far as the nearer window edge allows', () => {
  for (const options of [PAGE, { canvas: 'doc-canvas is-focus' }]) {
    assert.deepEqual(limits(options), ['640', '1200'])
    assert.deepEqual(limits({ ...options, left: 100 }), ['640', '752'])
    assert.deepEqual(limits({ ...options, left: 700 }), ['640', '752'])
    assert.deepEqual(limits({ ...options, left: 100.4, width: 600.4 }), ['640', '753'])
  }
})

test('the smallest width wins over too little room', () => {
  assert.deepEqual(limits({ left: 0 }), ['640', '640'])
  assert.deepEqual(limits({ ...PAGE, left: 0 }), ['640', '640'])
  assert.deepEqual(limits({ ...PAGE, left: 0, width: 1300 }), ['1300', '1300'])
})

test('without the editor around it, a block takes its bounds from the window', () => {
  const { block, handle, prose } = handled()
  prose.className = ''
  measured(block)
  assert.deepEqual(values(handle).slice(0, 2), ['640', '1200'])
  window.innerWidth = 900
  measured(block)
  assert.deepEqual(values(handle).slice(0, 2), ['640', '876'])
})

test('arrow keys move the edge the way they point, further with Shift', () => {
  const review = handled().handle
  assert.deepEqual(arrow(review, 'ArrowLeft'), { done: ['stop', 'prevent'], sent: [{ width: 832, commit: true }] })
  assert.deepEqual(arrow(review, 'ArrowRight').sent, [{ width: 768, commit: true }])
  assert.deepEqual(arrow(review, 'ArrowLeft', true).sent, [{ width: 896, commit: true }])
  assert.deepEqual(arrow(review, 'ArrowRight', true).sent, [{ width: 704, commit: true }])

  const page = handled(PAGE).handle
  assert.deepEqual(arrow(page, 'ArrowRight'), { done: ['stop', 'prevent'], sent: [{ width: 832, commit: true }] })
  assert.deepEqual(arrow(page, 'ArrowLeft').sent, [{ width: 768, commit: true }])
  assert.deepEqual(arrow(page, 'ArrowRight', true).sent, [{ width: 896, commit: true }])
  assert.deepEqual(arrow(page, 'ArrowLeft', true).sent, [{ width: 704, commit: true }])
})

test('an arrow key reads the block, then the prose, once each', () => {
  const { handle } = handled()
  arrow(handle, 'ArrowLeft')
  assert.deepEqual(log, ['read pre', 'read prose', { width: 832, commit: true }])
})

test('arrow keys stop at the bounds and announce whole pixels', () => {
  assert.deepEqual(arrow(handled({}, 960).handle, 'ArrowLeft').sent, [{ width: 976, commit: true }])
  assert.deepEqual(arrow(handled({}, 650).handle, 'ArrowRight').sent, [{ width: 640, commit: true }])
  assert.deepEqual(arrow(handled({}, 800.6).handle, 'ArrowLeft').sent, [{ width: 833, commit: true }])
})

test('arrow keys follow the mode, window and block as they are when pressed', () => {
  const { handle, page, canvas, block } = handled()
  page.className = 'doc-page is-read-mode'
  assert.deepEqual(arrow(handle, 'ArrowRight').sent, [{ width: 832, commit: true }])
  block.rect.width = 900
  assert.deepEqual(arrow(handle, 'ArrowRight').sent, [{ width: 932, commit: true }])
  page.className = 'doc-page'
  assert.deepEqual(arrow(handle, 'ArrowRight').sent, [{ width: 868, commit: true }])
  canvas.className = 'doc-canvas is-focus'
  window.innerWidth = 1150
  assert.deepEqual(arrow(handle, 'ArrowRight').sent, [{ width: 852, commit: true }])
})

test('a press captures the pointer before it reads geometry, and announces nothing', () => {
  const { handle } = handled()
  assert.deepEqual(press(handle, 300), ['prevent', 'stop'])
  assert.deepEqual(log, ['capture 1', 'read prose', 'read pre'])
  assert.equal(handle.className, 'rich-block-width-handle is-dragging')
})

test('only the main button starts a drag', () => {
  for (const button of [1, 2]) {
    const { handle } = handled()
    assert.deepEqual(press(handle, 300, { button }), [])
    move(handle, 200)
    fire(handle, 'pointerup', { pointerId: 1 })
    assert.deepEqual(log, [])
    assert.equal(handle.className, 'rich-block-width-handle')
  }
})

test('a review-aligned drag follows the pointer one to one, to the left', () => {
  const { handle } = handled()
  press(handle, 300)
  move(handle, 250)
  move(handle, 350)
  move(handle, 249.6)
  assert.deepEqual(widths(), [850, 750, 850].map((width) => ({ width, commit: false })))
})

test('a page-aligned drag grows both sides, so it counts twice, to the right', () => {
  const { handle } = handled(PAGE)
  press(handle, 1100)
  move(handle, 1150)
  move(handle, 1050)
  assert.deepEqual(widths(), [900, 700].map((width) => ({ width, commit: false })))
})

test('a drag stops at the bounds', () => {
  const { handle } = handled()
  press(handle, 300)
  move(handle, -500)
  move(handle, 900)
  assert.deepEqual(widths(), [976, 640].map((width) => ({ width, commit: false })))
})

test('a drag keeps the mode, start and largest width it was pressed with, but not the smallest', () => {
  const { handle, page, block, prose } = handled()
  press(handle, 300)
  page.className = 'doc-page is-read-mode'
  block.rect.width = 900
  move(handle, 250)
  move(handle, -500)
  prose.rect.width = 700
  move(handle, 900)
  prose.rect.width = 1100
  move(handle, 900)
  assert.deepEqual(widths(), [850, 976, 700, 976].map((width) => ({ width, commit: false })))
})

test('a move reads only the prose, and leaves the event alone', () => {
  const { handle } = handled()
  press(handle, 300)
  log.length = 0
  assert.deepEqual(move(handle, 250), [])
  assert.deepEqual(log, ['read prose', { width: 850, commit: false }])
})

test('a drag has ended by the time its width is committed', () => {
  const { handle } = handled()
  press(handle, 300)
  const { dispatchEvent } = window
  const seen = []
  window.dispatchEvent = (event) => {
    seen.push([handle.className, move(handle, 100)])
    return dispatchEvent(event)
  }
  fire(handle, 'pointerup', { pointerId: 1 })
  assert.deepEqual(seen, [['rich-block-width-handle', []]])
  assert.deepEqual(widths(), [{ width: 800, commit: true }])
})

test('letting go or losing the pointer commits the last width once', () => {
  for (const end of ['pointerup', 'pointercancel']) {
    const { handle } = handled()
    press(handle, 300)
    move(handle, 250)
    assert.deepEqual(fire(handle, end, { pointerId: 1, clientX: 100 }), [])
    assert.equal(handle.className, 'rich-block-width-handle')
    move(handle, 200)
    fire(handle, end, { pointerId: 1 })
    assert.deepEqual(widths(), [{ width: 850, commit: false }, { width: 850, commit: true }])
  }
})

test('a press without a move commits the width the block already had', () => {
  const { handle } = handled({}, 1300.6)
  press(handle, 300)
  fire(handle, 'pointerup', { pointerId: 1 })
  assert.deepEqual(widths(), [{ width: 1301, commit: true }])
})

test('a second drag starts from its own press', () => {
  const { handle } = handled()
  press(handle, 300)
  move(handle, 250)
  fire(handle, 'pointerup', { pointerId: 1 })
  log.length = 0
  press(handle, 500, { pointerId: 2 })
  fire(handle, 'pointerup', { pointerId: 2 })
  assert.deepEqual(widths(), [{ width: 800, commit: true }])
})

test('other pointers neither move nor end a drag', () => {
  const { handle } = handled()
  press(handle, 300)
  move(handle, 100, 2)
  fire(handle, 'pointerup', { pointerId: 2 })
  fire(handle, 'pointercancel', { pointerId: 2 })
  assert.equal(handle.className, 'rich-block-width-handle is-dragging')
  move(handle, 250)
  assert.deepEqual(widths(), [{ width: 850, commit: false }])
})

test('handles drag apart from each other', () => {
  const blocks = [code(), sketch()]
  editor(blocks)
  log.length = 0
  press(handleOf(blocks[0]), 300)
  move(handleOf(blocks[1]), 250)
  fire(handleOf(blocks[1]), 'pointerup', { pointerId: 1 })
  assert.deepEqual(widths(), [])
})

test('every top-level sketch, table and code block gets one handle', () => {
  const blocks = [sketch(), table(), code(), new FakeElement('pre')]
  const mermaid = code('mermaid')
  const list = new FakeElement('ul')
  const nested = code()
  list.append(nested)
  const { view } = editor([...blocks, mermaid, list])
  assert.deepEqual(log.filter(([, name]) => name === 'size').map(([, , block]) => block), blocks)
  view.update()
  runFrame()
  assert.deepEqual(blocks.map((block) => handlesOf(block).length), [1, 1, 1, 1])
  assert.deepEqual([mermaid, nested].map((block) => handlesOf(block).length), [0, 0])
})

test('mounting adds the handles, then watches content and the window, and reads no geometry', () => {
  const blocks = [sketch(), code()]
  const { prose } = editor(blocks)
  assert.deepEqual(log, [
    ['observe', 'size', blocks[0]],
    ['observe', 'size', blocks[1]],
    ['observe', 'mutation', prose, { childList: true, subtree: true }],
    'listen resize',
  ])
  assert.equal(frames.size, 0)
})

test('content changes share one frame, which adds and drops handles without reading geometry', () => {
  const kept = code()
  const { view, prose } = editor([kept])
  const added = table()
  added.rect = { left: 300, width: 800 }
  prose.append(added)
  assert.deepEqual(during(() => {
    view.update()
    mutations.callback()
    view.update()
  }), [])
  assert.equal(frames.size, 1)
  assert.equal(handlesOf(added).length, 0)
  assert.deepEqual(during(runFrame), [['observe', 'size', added]])
  assert.deepEqual([kept, added].map((block) => handlesOf(block).length), [1, 1])

  const handle = handleOf(added)
  added.remove()
  mutations.callback()
  assert.equal(frames.size, 1)
  assert.deepEqual(during(runFrame), [['unobserve', 'size', added]])
  assert.equal(handle.parent, null)
  window.dispatchEvent(new Event('resize'))
  assert.deepEqual([values(handleOf(kept))[2], values(handle)[2]], ['800', undefined])
})

test('a pass that fails does not stop the next one', () => {
  const { view, prose } = editor([])
  const block = code()
  prose.append(block)
  const { createElement } = document
  document.createElement = () => { throw new Error('refused') }
  view.update()
  assert.throws(runFrame, /refused/)
  document.createElement = createElement
  view.update()
  runFrame()
  assert.equal(handlesOf(block).length, 1)
})

test('new blocks are handled before gone ones are dropped', () => {
  const gone = code()
  const { view, prose } = editor([gone])
  const added = sketch()
  gone.remove()
  prose.append(added)
  view.update()
  assert.deepEqual(during(runFrame), [['observe', 'size', added], ['unobserve', 'size', gone]])
})

test('a code block that becomes a diagram loses its handle, and gets one when it changes back', () => {
  const block = code()
  const { view } = editor([block])
  const first = handleOf(block)
  block.attributes['data-language'] = 'mermaid'
  view.update()
  assert.deepEqual(during(runFrame), [['unobserve', 'size', block]])
  assert.equal(handlesOf(block).length, 0)
  block.attributes['data-language'] = 'ruby'
  view.update()
  assert.deepEqual(during(runFrame), [['observe', 'size', block]])
  assert.equal(handlesOf(block).length, 1)
  assert.notEqual(handleOf(block), first)
})

test('a handle taken out of its block is dropped on one pass and replaced on the next', () => {
  const block = code()
  const { view } = editor([block])
  handleOf(block).remove()
  view.update()
  runFrame()
  assert.equal(handlesOf(block).length, 0)
  view.update()
  runFrame()
  assert.equal(handlesOf(block).length, 1)
})

test('a size change puts the bounds and width on the handles of the blocks that changed', () => {
  const blocks = [code(), sketch(), table()]
  editor(blocks)
  blocks[0].rect.width = 700.4
  assert.deepEqual(during(() => measured(blocks[0], blocks[2])), ['read prose', 'read pre', 'read div'])
  assert.deepEqual(values(handleOf(blocks[0])), ['640', '976', '700', '700 pixels. Press Home or double-click to reset.'])
  assert.deepEqual(values(handleOf(blocks[2])), ['640', '976', '800', '800 pixels. Press Home or double-click to reset.'])
  assert.deepEqual(values(handleOf(blocks[1])), [undefined, undefined, undefined, undefined])
  assert.deepEqual(during(() => measured()), [])
})

test('a window resize measures every block', () => {
  const blocks = [code(), sketch()]
  const { prose } = editor(blocks)
  prose.rect.left = 300
  assert.deepEqual(
    during(() => window.dispatchEvent(new Event('resize'))),
    ['read prose', 'read pre', 'read div'],
  )
  assert.deepEqual(blocks.map((block) => values(handleOf(block))[1]), ['876', '876'])
})

test('a window resize without blocks reads nothing', () => {
  editor([])
  assert.deepEqual(during(() => window.dispatchEvent(new Event('resize'))), [])
})

test('without a size observer, each pass over the content measures every block', () => {
  delete globalThis.ResizeObserver
  const block = code()
  const { view, prose } = editor([block])
  assert.deepEqual(log, [
    'read prose', 'read pre', ['observe', 'mutation', prose, { childList: true, subtree: true }], 'listen resize',
  ])
  assert.equal(values(handleOf(block))[2], '800')
  block.rect.width = 900
  view.update()
  assert.deepEqual(during(runFrame), ['read prose', 'read pre'])
  assert.equal(values(handleOf(block))[2], '900')
  block.remove()
  view.update()
  assert.deepEqual(during(runFrame), [])
  assert.deepEqual(during(() => view.destroy()), ['disconnect mutation', 'unlisten resize'])
})

test('closing the editor cancels the waiting frame and stops watching, and leaves the handles', () => {
  const block = code()
  const { view } = editor([block])
  view.update()
  assert.deepEqual(
    during(() => view.destroy()),
    ['cancel 1', 'disconnect mutation', 'disconnect size', 'unlisten resize'],
  )
  assert.equal(frames.size, 0)
  assert.deepEqual(during(() => window.dispatchEvent(new Event('resize'))), [])
  assert.equal(handlesOf(block).length, 1)
})

test('closing the editor with no frame waiting cancels none', () => {
  const { view } = editor([code()])
  view.update()
  runFrame()
  assert.deepEqual(
    during(() => view.destroy()),
    ['disconnect mutation', 'disconnect size', 'unlisten resize'],
  )
})

test('each editor has its own handles, observers and frame', () => {
  const plugin = richBlockWidthControls[0].make()
  const views = [0, 1].map(() => {
    const prose = new FakeElement('div', 'ProseMirror')
    document.body.append(prose)
    prose.append(code())
    return { prose, view: plugin.spec.view({ dom: prose }) }
  })
  views.forEach(({ view }) => view.update())
  assert.equal(frames.size, 2)
  views[0].view.destroy()
  assert.equal(frames.size, 1)
  assert.deepEqual(views.map(({ prose }) => handlesOf(prose.children[0]).length), [1, 1])
})
