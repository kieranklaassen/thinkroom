import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

// Excalidraw answers with whatever a test puts here.
const runtime = (globalThis.sketchPreview = { loads: 0, excalidraw: null })
const LOADER = `data:text/javascript,${encodeURIComponent(`
  const runtime = globalThis.sketchPreview
  export const loadExcalidraw = async () => { runtime.loads += 1; return runtime.excalidraw }
`)}`
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === './excalidraw_loader') return { url: LOADER, shortCircuit: true }
    if (/^\.\.?\//.test(specifier) && context.parentURL?.startsWith('file:')) {
      const file = `${path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier)}.ts`
      if (existsSync(file)) return { url: pathToFileURL(file).href, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
})

// As much of the SVG DOM as a preview uses; attributes keep the order they were first set in.
class FakeSvg {
  constructor(tag) {
    Object.assign(this, { tag, attributes: new Map(), children: [], textContent: '' })
    this.classList = { add: (name) => this.setAttribute('class', name) }
    this.dataset = new Proxy({}, {
      set: (_, key, value) => {
        this.setAttribute(`data-${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`, value)
        return true
      },
    })
  }
  setAttribute(name, value) { this.attributes.set(name, value) }
  getAttribute(name) { return this.attributes.get(name) ?? null }
  appendChild(child) { this.append(child) }
  append(...children) { this.children.push(...children) }
  toString() {
    const attributes = [...this.attributes].map(([name, value]) => ` ${name}="${value}"`).join('')
    return `<${this.tag}${attributes}>${this.textContent}${this.children.join('')}</${this.tag}>`
  }
}
globalThis.document = {
  createElementNS: (namespace, tag) => {
    assert.equal(namespace, 'http://www.w3.org/2000/svg')
    return new FakeSvg(tag)
  },
}

const {
  fitSketchViewport, renderExactSketchPreview, renderSketchPreview, sketchSceneViewport, storedSketchViewport,
} = await import('../../app/frontend/editor/sketch/preview.ts')

const scene = (elements, appState = {}) => ({ type: 'excalidraw', version: 2, elements, appState, files: {} })
const box = { x: 10, y: 20, width: 100, height: 40 }
const styled = { strokeColor: '#111', backgroundColor: '#eee', strokeWidth: 3, opacity: 50 }
const group = (element) => renderSketchPreview(scene([element])).children[1]
const shapes = (element) => group(element).children.join('')
const PAINT = 'stroke="#111" stroke-width="3" fill="#eee" stroke-linecap="round"'
const LINE = 'stroke="#111" stroke-width="3" fill="none" stroke-linecap="round"'

test('draws closed shapes inside their box', () => {
  const rect = `<rect x="10" y="20" width="100" height="40" rx="4" ${PAINT}></rect>`
  assert.equal(shapes({ ...box, ...styled, type: 'rectangle' }), rect)
  assert.equal(shapes({ ...box, ...styled, type: 'frame' }), rect)
  assert.equal(
    shapes({ ...box, ...styled, width: -100, height: -40, type: 'ellipse' }),
    `<ellipse cx="-40" cy="0" rx="50" ry="20" ${PAINT}></ellipse>`,
  )
  assert.equal(
    shapes({ ...box, ...styled, type: 'diamond' }),
    `<polygon points="60,20 110,40 60,60 10,40" ${PAINT}></polygon>`,
  )
})

test('draws lines unfilled through their usable points', () => {
  const points = [[0, 0], null, [5], 'no', [10, 'x'], [20, 30, 1]]
  const line = `<polyline points="10,20 20,20 30,50" ${LINE}></polyline>`
  assert.equal(shapes({ ...box, ...styled, type: 'line', points }), line)
  assert.equal(shapes({ ...box, ...styled, type: 'freedraw', points }), line)
  assert.equal(shapes({ ...box, ...styled, type: 'line', points: 'no' }), `<polyline points="" ${LINE}></polyline>`)
})

test('gives an arrow a head along its last segment', () => {
  const heads = (element) => {
    const [line, ...rest] = group({ ...box, ...styled, type: 'arrow', ...element }).children
    return { line: line.getAttribute('points'), heads: rest.map(String) }
  }
  // Rounded, since trigonometry may differ in its last digit between engines.
  const rounded = (text) => text.replace(/-?\d+\.\d+/g, (value) => Number(value).toFixed(2))
  const { line, heads: [head, ...others] } = heads({ points: [[0, 90], [0, 0], [100, 0]] })
  assert.equal(line, '10,110 10,20 110,20')
  assert.equal(rounded(head), `<polyline points="99.77,26.27 110,20 99.77,13.73" ${LINE}></polyline>`)
  assert.deepEqual(others, [])
  // Down and to the right at 45 degrees: the barbs mirror each other across the line.
  const diagonal = heads({ points: [[0, 10], [30, 40]] }).heads[0]
  assert.match(rounded(diagonal), /points="28.33,57.20 40,60 37.20,48.33"/)
  const thin = heads({ points: [[0, 0], [100, 0]], strokeWidth: 1 }).heads[0]
  assert.match(rounded(thin), /points="103.18,24.18 110,20 103.18,15.82"/)
  // A coordinate or stroke that is not a number counts as its default.
  assert.equal(rounded(heads({ points: [['x', 'x'], [100, 0]] }).heads[0]), rounded(head))
  const still = heads({ points: [[-100, 0], ['x', 'x']] }).heads[0]
  assert.match(rounded(still), /points="-0.23,26.27 10,20 -0.23,13.73"/)
  const odd = heads({ points: [[0, 0], [100, 0]], strokeWidth: '3' }).heads[0]
  assert.match(rounded(odd), /points="103.18,24.18 110,20 103.18,15.82"/)
  assert.deepEqual(heads({ points: [[0, 0]] }).heads, [])
  assert.deepEqual(heads({ points: undefined }), { line: '', heads: [] })
  assert.throws(() => heads({ points: [[0, 0], null] }), TypeError)
  assert.throws(() => heads({ points: [null, [0, 0]] }), TypeError)
})

test('stacks text line by line', () => {
  assert.equal(
    shapes({ ...box, ...styled, type: 'text', text: 'one\n\ntwo', fontSize: 16 }),
    '<text x="10" y="36" fill="#111" stroke="none" font-size="16" font-family="system-ui, sans-serif">' +
      '<tspan x="10" dy="0">one</tspan><tspan x="10" dy="20"></tspan><tspan x="10" dy="20">two</tspan></text>',
  )
  assert.match(shapes({ type: 'text', text: 7 }), /y="20" fill="#1b1b1f".* font-size="20".*<tspan x="0" dy="0"><\/tspan>/)
})

test('turns and fades a shape with its group', () => {
  const { attributes } = group({ ...box, ...styled, type: 'rectangle', angle: Math.PI / 2 })
  assert.deepEqual([...attributes], [['opacity', '0.5'], ['transform', 'rotate(90 60 40)']])
})

test('keeps a stroke width and an opacity of zero', () => {
  const none = String(group({ ...box, strokeWidth: 0, opacity: 0, type: 'rectangle' }))
  assert.match(none, /^<g opacity="0" .* stroke-width="0"/)
})

test('draws malformed values as defaults and unknown types as nothing', () => {
  const odd = { x: '1', y: NaN, width: null, height: Infinity, angle: {}, opacity: '9', strokeColor: 1, strokeWidth: '2' }
  assert.equal(
    String(group({ ...odd, type: 'rectangle' })),
    '<g opacity="1" transform="rotate(0 0 0)"><rect x="0" y="0" width="0" height="0" rx="4" ' +
      'stroke="#1b1b1f" stroke-width="2" fill="transparent" stroke-linecap="round"></rect></g>',
  )
  for (const type of ['image', 'constructor', undefined]) assert.equal(shapes({ ...box, type }), '')
})

test('frames the live elements in order, padded and no smaller than the minimum', () => {
  const elements = [
    { ...box, type: 'diamond' },
    { ...box, x: -9000, type: 'rectangle', isDeleted: true },
    { ...box, x: 310, height: -240, type: 'ellipse', isDeleted: false },
  ]
  const svg = renderSketchPreview(scene(elements))
  const [backdrop, ...groups] = svg.children
  assert.deepEqual([...svg.attributes], [
    ['viewBox', '-14 -244 448 328'], ['role', 'img'],
    ['preserveAspectRatio', 'xMidYMid meet'], ['class', 'sketch-preview-svg'],
  ])
  assert.equal(String(backdrop), '<rect x="-14" y="-244" width="448" height="328" fill="transparent"></rect>')
  assert.deepEqual(groups.map((child) => child.children[0].tag), ['polygon', 'ellipse'])
  // Whichever comes first, the widest reach in each direction counts.
  const reversed = renderSketchPreview(scene(elements.toReversed()))
  assert.equal(reversed.getAttribute('viewBox'), '-14 -244 448 328')
  const viewBox = (element) => renderSketchPreview(scene([element])).getAttribute('viewBox')
  assert.equal(viewBox({ ...box, width: 1, height: 1 }), '-14 -4 240 140')
  // A quarter turn swaps the box's sides around its center.
  const turned = (angle) => viewBox({ x: 0, y: 0, width: 400, height: 200, angle }).split(' ').map(Number).map(Math.round)
  assert.deepEqual(turned(Math.PI / 2), [76, -124, 248, 448])
  assert.deepEqual(turned(-Math.PI / 2), [76, -124, 248, 448])
  assert.deepEqual(turned((3 * Math.PI) / 4), [-36, -136, 472, 472])
})

test('labels a sketch with nothing to measure', () => {
  const label = '<text x="320" y="160" text-anchor="middle" fill="#8b867f" font-size="18" ' +
    'font-family="system-ui, sans-serif">Empty sketch</text>'
  for (const elements of [[], [{ ...box, type: 'rectangle', isDeleted: true }]]) {
    assert.equal(
      String(renderSketchPreview(scene(elements))),
      '<svg viewBox="0 0 640 320" role="img" preserveAspectRatio="xMidYMid meet" class="sketch-preview-svg">' +
        `<rect x="0" y="0" width="640" height="320" fill="transparent"></rect>${label}</svg>`,
    )
  }
  // Too large to measure: still drawn, with the label last.
  const children = renderSketchPreview(scene([{ x: -1.7e308, y: 0, width: 1e308, height: 1e308, angle: 1, type: 'ellipse' }])).children
  assert.deepEqual(children.map(({ tag }) => tag), ['rect', 'g', 'text'])
})

test('fits a scene into the viewport', () => {
  assert.deepEqual(fitSketchViewport(scene([]), 800, 300), { height: 300, scrollX: 0, scrollY: 0, zoom: 1 })
  // 352×152 of content is 400×200 with its padding.
  const wide = scene([{ x: 10, y: 20, width: 352, height: 152 }])
  assert.deepEqual(fitSketchViewport(wide, 800, 300), { height: 400, scrollX: 14, scrollY: 4, zoom: 2 })
  assert.deepEqual(fitSketchViewport(wide, 200, 300), { height: 300, scrollX: 14, scrollY: 204, zoom: 0.5 })
  assert.equal(fitSketchViewport(wide, 200, 0).height, 180)
  assert.equal(fitSketchViewport(wide, 200, 5000).height, 1200)
  // 148×98 with its padding: the height rounds up to a whole pixel, so nothing is cut off.
  assert.equal(fitSketchViewport(scene([{ ...box, height: 50 }]), 800, 300).height, 530)
  // Content without a size counts as one pixel in each direction, 49×49 with its padding.
  assert.deepEqual(fitSketchViewport(scene([{ x: 10, y: 20 }]), 490, 0), { height: 490, scrollX: 14, scrollY: 4, zoom: 10 })
  // Tall content is held by the maximum height, and zoom never drops under a tenth.
  assert.equal(fitSketchViewport(scene([{ height: 2352, width: 1 }]), 8000, 300).zoom, 0.5)
  assert.equal(fitSketchViewport(scene([{ width: 1e6 }]), 800, 300).zoom, 0.1)
})

test('reads the viewport a scene was saved with', () => {
  const read = (appState) => sketchSceneViewport(scene([], appState), 300)
  assert.deepEqual(read({ scrollX: 5, scrollY: -6, zoom: { value: 2 } }), { height: 300, scrollX: 5, scrollY: -6, zoom: 2 })
  for (const zoom of [undefined, null, 2, {}, { value: '2' }, { value: NaN }]) {
    assert.deepEqual(read({ scrollX: '5', zoom }), { height: 300, scrollX: 0, scrollY: 0, zoom: 1 })
  }
})

test('reuses a saved viewport only while it shows the whole scene', () => {
  const saved = { scrollX: 14, scrollY: 4, zoom: { value: 2 } }
  const stored = (appState, width = 800, height = 400, elements = [{ x: 10, y: 20, width: 352, height: 152 }]) =>
    storedSketchViewport(scene(elements, appState), width, height)
  assert.deepEqual(stored(saved), { height: 400, scrollX: 14, scrollY: 4, zoom: 2 })
  assert.deepEqual(stored({ ...saved, scrollX: 9999 }, 800, 400, []), { height: 400, scrollX: 9999, scrollY: 4, zoom: 2 })
  // Each edge keeps the padding free.
  assert.equal(stored(saved, 799), null)
  assert.equal(stored(saved, 800, 399), null)
  assert.equal(stored({ ...saved, scrollX: 13 }), null)
  assert.equal(stored({ ...saved, scrollY: 3 }), null)
  for (const missing of [{ scrollX: '14' }, { scrollY: null }, { zoom: undefined }, { zoom: 2 }, { zoom: {} }, { zoom: { value: '2' } }]) {
    assert.equal(stored({ ...saved, ...missing }), null)
  }
})

test("places Excalidraw's own drawing in the viewport", async () => {
  const calls = []
  const answer = (attributes) => {
    const exported = new FakeSvg('svg')
    for (const [name, value] of Object.entries(attributes)) exported.setAttribute(name, value)
    calls.length = 0
    runtime.excalidraw = {
      exportToSvg: async (options) => { calls.push(options); return exported },
      getCommonBounds: (elements) => { calls.push(elements); return [100, 200, 300, 400] },
      sceneCoordsToViewportCoords: ({ sceneX, sceneY }, state) => {
        calls.push(state)
        return { x: (sceneX + state.scrollX) * state.zoom.value, y: (sceneY + state.scrollY) * state.zoom.value }
      },
    }
  }
  const viewport = { height: 400, scrollX: 4, scrollY: -6, zoom: 2 }
  const live = { ...box, type: 'rectangle', isDeleted: false }
  const render = () => renderExactSketchPreview(
    scene([live, { ...live, isDeleted: true }], { gridSize: 5, exportBackground: true }), 800, viewport,
  )
  const placed = (viewBox, width, height) =>
    '<svg viewBox="0 0 800 400" width="800" height="400" preserveAspectRatio="xMidYMid meet" role="img" ' +
    'focusable="false" data-renderer="excalidraw" class="sketch-preview-svg">' +
    `<svg${viewBox} width="${width}" height="${height}" x="160" y="340" data-excalidraw-scene=""></svg></svg>`

  // A device-scaled size is ignored in favor of the view box.
  answer({ viewBox: ' 0 0,250 125 ', width: '500', height: '250' })
  assert.equal(String(await render()), placed(' viewBox=" 0 0,250 125 "', 500, 250))
  assert.deepEqual(calls, [
    {
      elements: [live],
      appState: { gridSize: 5, exportBackground: false, exportWithDarkMode: false, viewBackgroundColor: '#fffef9' },
      files: null, exportPadding: 24, skipInliningFonts: true,
    },
    [live],
    { zoom: { value: 2 }, offsetLeft: 0, offsetTop: 0, scrollX: 4, scrollY: -6 },
  ])
  answer({ width: '500', height: '250' })
  assert.equal(String(await render()), placed('', 1000, 500))
})

test('does not load Excalidraw for a sketch with nothing to draw', async () => {
  const loads = runtime.loads
  const nothing = scene([{ ...box, type: 'rectangle', isDeleted: true }])
  assert.equal(await renderExactSketchPreview(nothing, 800, { height: 1, scrollX: 0, scrollY: 0, zoom: 1 }), null)
  assert.equal(runtime.loads, loads)
})
