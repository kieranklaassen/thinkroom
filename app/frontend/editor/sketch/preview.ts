import {
  MAX_SKETCH_HEIGHT,
  MIN_SKETCH_HEIGHT,
  type SketchScene,
} from './scene'
import { excalidrawAppState, excalidrawElements, excalidrawZoom } from './excalidraw_adapter'
import { loadExcalidraw } from './excalidraw_loader'

const SVG_NS = 'http://www.w3.org/2000/svg'
const SKETCH_PADDING = 24

const number = (value: unknown, fallback = 0): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback

const string = (value: unknown, fallback: string): string =>
  typeof value === 'string' ? value : fallback

type SketchElement = SketchScene['elements'][number]

interface Bounds {
  minX: number
  minY: number
  maxX: number
  maxY: number
}

const liveElements = (scene: SketchScene): SketchElement[] =>
  scene.elements.filter((element) => element.isDeleted !== true)

/** An element's unrotated box. Width and height are signed, as drawn. */
const elementBox = (element: SketchElement) => ({
  x: number(element.x),
  y: number(element.y),
  width: number(element.width),
  height: number(element.height),
})

const elementBounds = (element: SketchElement): Bounds => {
  const box = elementBox(element)
  const width = Math.abs(box.width)
  const height = Math.abs(box.height)
  const angle = number(element.angle)
  const rotatedWidth = Math.abs(width * Math.cos(angle)) + Math.abs(height * Math.sin(angle))
  const rotatedHeight = Math.abs(width * Math.sin(angle)) + Math.abs(height * Math.cos(angle))
  const centerX = box.x + box.width / 2
  const centerY = box.y + box.height / 2
  return {
    minX: centerX - rotatedWidth / 2,
    minY: centerY - rotatedHeight / 2,
    maxX: centerX + rotatedWidth / 2,
    maxY: centerY + rotatedHeight / 2,
  }
}

/** The box around every live element, or null when there is nothing to measure. */
const contentBounds = (scene: SketchScene): Bounds | null => {
  const content: Bounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }
  for (const element of liveElements(scene)) {
    const bounds = elementBounds(element)
    content.minX = Math.min(content.minX, bounds.minX)
    content.minY = Math.min(content.minY, bounds.minY)
    content.maxX = Math.max(content.maxX, bounds.maxX)
    content.maxY = Math.max(content.maxY, bounds.maxY)
  }
  return Number.isFinite(content.minX) ? content : null
}

const svgElement = <K extends keyof SVGElementTagNameMap>(
  name: K,
  attrs: Record<string, string | number>,
): SVGElementTagNameMap[K] => {
  const element = document.createElementNS(SVG_NS, name)
  for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, String(value))
  return element
}

const elementPaint = (element: SketchElement) => ({
  stroke: string(element.strokeColor, '#1b1b1f'),
  'stroke-width': number(element.strokeWidth, 2),
  fill: string(element.backgroundColor, 'transparent'),
  'stroke-linecap': 'round',
})

const openLine = (points: string, element: SketchElement): SVGPolylineElement =>
  svgElement('polyline', { points, ...elementPaint(element), fill: 'none' })

const linePoints = (element: SketchElement): unknown[] =>
  Array.isArray(element.points) ? element.points : []

const drawLine = (element: SketchElement): SVGPolylineElement => {
  const { x, y } = elementBox(element)
  const points = linePoints(element)
    .filter((point): point is unknown[] => Array.isArray(point) && point.length >= 2)
    .map((point) => `${x + number(point[0])},${y + number(point[1])}`)
    .join(' ')
  return openLine(points, element)
}

const drawArrowhead = (element: SketchElement): SVGPolylineElement[] => {
  const points = linePoints(element)
  if (points.length < 2) return []
  const { x, y } = elementBox(element)
  const end = points[points.length - 1] as unknown[]
  const before = points[points.length - 2] as unknown[]
  const endX = x + number(end[0])
  const endY = y + number(end[1])
  const angle = Math.atan2(endY - (y + number(before[1])), endX - (x + number(before[0])))
  const size = Math.max(8, elementPaint(element)['stroke-width'] * 4)
  const barb = (direction: number) =>
    `${endX - Math.cos(direction) * size},${endY - Math.sin(direction) * size}`
  return [openLine(`${barb(angle - 0.55)} ${endX},${endY} ${barb(angle + 0.55)}`, element)]
}

const drawText = (element: SketchElement): SVGTextElement => {
  const { x, y } = elementBox(element)
  const fontSize = number(element.fontSize, 20)
  const text = svgElement('text', {
    x,
    y: y + fontSize,
    fill: elementPaint(element).stroke,
    stroke: 'none',
    'font-size': fontSize,
    'font-family': 'system-ui, sans-serif',
  })
  string(element.text, '').split('\n').forEach((line, index) => {
    const tspan = svgElement('tspan', { x, dy: index === 0 ? 0 : fontSize * 1.25 })
    tspan.textContent = line
    text.appendChild(tspan)
  })
  return text
}

const drawShapes = (element: SketchElement): SVGElement[] => {
  const { x, y, width, height } = elementBox(element)
  const centerX = x + width / 2
  const centerY = y + height / 2
  const paint = elementPaint(element)

  switch (element.type) {
    case 'rectangle':
    case 'frame':
      return [svgElement('rect', { x, y, width, height, rx: 4, ...paint })]
    case 'ellipse':
      return [
        svgElement('ellipse', {
          cx: centerX,
          cy: centerY,
          rx: Math.abs(width / 2),
          ry: Math.abs(height / 2),
          ...paint,
        }),
      ]
    case 'diamond':
      return [
        svgElement('polygon', {
          points: `${centerX},${y} ${x + width},${centerY} ${centerX},${y + height} ${x},${centerY}`,
          ...paint,
        }),
      ]
    case 'line':
    case 'freedraw':
      return [drawLine(element)]
    case 'arrow':
      return [drawLine(element), ...drawArrowhead(element)]
    case 'text':
      return [drawText(element)]
    default:
      return []
  }
}

const drawElement = (element: SketchElement): SVGGElement => {
  const { x, y, width, height } = elementBox(element)
  const degrees = (number(element.angle) * 180) / Math.PI
  const group = svgElement('g', {
    opacity: number(element.opacity, 100) / 100,
    transform: `rotate(${degrees} ${x + width / 2} ${y + height / 2})`,
  })
  group.append(...drawShapes(element))
  return group
}

const emptyLabel = (frame: { width: number; height: number }): SVGTextElement => {
  const label = svgElement('text', {
    x: frame.width / 2,
    y: frame.height / 2,
    'text-anchor': 'middle',
    fill: '#8b867f',
    'font-size': 18,
    'font-family': 'system-ui, sans-serif',
  })
  label.textContent = 'Empty sketch'
  return label
}

const previewFrame = (bounds: Bounds | null) => {
  if (!bounds) return { x: 0, y: 0, width: 640, height: 320 }
  return {
    x: bounds.minX - SKETCH_PADDING,
    y: bounds.minY - SKETCH_PADDING,
    width: Math.max(240, bounds.maxX - bounds.minX + SKETCH_PADDING * 2),
    height: Math.max(140, bounds.maxY - bounds.minY + SKETCH_PADDING * 2),
  }
}

/** Lightweight document preview. The full Excalidraw renderer stays lazy and
 * is used for editing/export; this renderer keeps initial document load small. */
export function renderSketchPreview(scene: SketchScene): SVGSVGElement {
  const bounds = contentBounds(scene)
  const frame = previewFrame(bounds)
  const svg = svgElement('svg', {
    viewBox: `${frame.x} ${frame.y} ${frame.width} ${frame.height}`,
    role: 'img',
    preserveAspectRatio: 'xMidYMid meet',
  })
  svg.classList.add('sketch-preview-svg')
  svg.appendChild(svgElement('rect', { ...frame, fill: 'transparent' }))
  for (const element of liveElements(scene)) svg.appendChild(drawElement(element))
  if (!bounds) svg.appendChild(emptyLabel(frame))
  return svg
}

export interface SketchViewport {
  height: number
  scrollX: number
  scrollY: number
  zoom: number
}

export function fitSketchViewport(
  scene: SketchScene,
  viewportWidth: number,
  minimumHeight: number,
): SketchViewport {
  const bounds = contentBounds(scene)
  if (!bounds) return { height: minimumHeight, scrollX: 0, scrollY: 0, zoom: 1 }

  const contentWidth = Math.max(1, bounds.maxX - bounds.minX)
  const contentHeight = Math.max(1, bounds.maxY - bounds.minY)
  const paddedWidth = contentWidth + SKETCH_PADDING * 2
  const paddedHeight = contentHeight + SKETCH_PADDING * 2
  const zoom = Math.max(
    0.1,
    Math.min(viewportWidth / paddedWidth, MAX_SKETCH_HEIGHT / paddedHeight),
  )
  const height = Math.min(
    MAX_SKETCH_HEIGHT,
    Math.max(MIN_SKETCH_HEIGHT, minimumHeight, Math.ceil(paddedHeight * zoom)),
  )
  return {
    height,
    scrollX: (viewportWidth / zoom - contentWidth) / 2 - bounds.minX,
    scrollY: (height / zoom - contentHeight) / 2 - bounds.minY,
    zoom,
  }
}

const savedZoom = (scene: SketchScene): unknown => {
  const zoom = scene.appState.zoom
  return zoom && typeof zoom === 'object' && 'value' in zoom ? zoom.value : undefined
}

/** Preserve the viewport Excalidraw emitted while the user was editing.
 * Re-fitting after save would make the closed preview visibly zoom. */
export function sketchSceneViewport(scene: SketchScene, height: number): SketchViewport {
  const zoom = number(savedZoom(scene), 1)
  return {
    height,
    scrollX: number(scene.appState.scrollX),
    scrollY: number(scene.appState.scrollY),
    zoom,
  }
}

/** Reuse a persisted editor viewport when it still shows the complete scene.
 * Agent-authored or legacy scenes with missing/clipped viewport state fall
 * back to fitSketchViewport instead. */
export function storedSketchViewport(
  scene: SketchScene,
  width: number,
  height: number,
): SketchViewport | null {
  if (
    typeof scene.appState.scrollX !== 'number' ||
    typeof scene.appState.scrollY !== 'number' ||
    typeof savedZoom(scene) !== 'number'
  ) return null

  const viewport = sketchSceneViewport(scene, height)
  const bounds = contentBounds(scene)
  if (!bounds) return viewport
  const left = (bounds.minX + viewport.scrollX) * viewport.zoom
  const top = (bounds.minY + viewport.scrollY) * viewport.zoom
  const right = (bounds.maxX + viewport.scrollX) * viewport.zoom
  const bottom = (bounds.maxY + viewport.scrollY) * viewport.zoom
  const guard = SKETCH_PADDING * viewport.zoom
  return left >= guard && top >= guard && right <= width - guard && bottom <= height - guard
    ? viewport
    : null
}

/** Excalidraw may device-scale the SVG's width/height attributes (2× on a
 * Retina display). The viewBox remains in stable scene/CSS coordinates,
 * which is what the editor canvas and our outer viewport both use. */
const exportedSize = (exported: SVGSVGElement) => {
  const viewBox = exported.getAttribute('viewBox')?.trim().split(/[ ,]+/).map(Number)
  return {
    width: number(viewBox?.[2], Number(exported.getAttribute('width'))),
    height: number(viewBox?.[3], Number(exported.getAttribute('height'))),
  }
}

/** Render the document preview with Excalidraw's own RoughJS/freehand
 * pipeline. The lightweight renderer above is only a failure fallback; the
 * exact renderer replaces it in the pre-paint microtask. */
export async function renderExactSketchPreview(
  scene: SketchScene,
  viewportWidth: number,
  fittedViewport: SketchViewport,
): Promise<SVGSVGElement | null> {
  const elements = excalidrawElements(liveElements(scene))
  if (elements.length === 0) return null

  const { exportToSvg, getCommonBounds, sceneCoordsToViewportCoords } = await loadExcalidraw()
  const exported = await exportToSvg({
    elements,
    appState: {
      ...excalidrawAppState(scene.appState),
      exportBackground: false,
      exportWithDarkMode: false,
      viewBackgroundColor: '#fffef9',
    },
    files: null,
    exportPadding: SKETCH_PADDING,
    skipInliningFonts: true,
  })
  const [minX, minY] = getCommonBounds(elements)
  const { height: viewportHeight, scrollX, scrollY, zoom } = fittedViewport
  const topLeft = sceneCoordsToViewportCoords(
    { sceneX: minX - SKETCH_PADDING, sceneY: minY - SKETCH_PADDING },
    {
      zoom: excalidrawZoom(zoom),
      offsetLeft: 0,
      offsetTop: 0,
      scrollX,
      scrollY,
    },
  )
  const svg = svgElement('svg', {
    viewBox: `0 0 ${viewportWidth} ${viewportHeight}`,
    width: viewportWidth,
    height: viewportHeight,
    preserveAspectRatio: 'xMidYMid meet',
    role: 'img',
    focusable: 'false',
  })
  svg.dataset.renderer = 'excalidraw'
  svg.classList.add('sketch-preview-svg')

  const { width, height } = exportedSize(exported)
  exported.setAttribute('x', String(topLeft.x))
  exported.setAttribute('y', String(topLeft.y))
  exported.setAttribute('width', String(width * zoom))
  exported.setAttribute('height', String(height * zoom))
  exported.dataset.excalidrawScene = ''
  svg.append(exported)
  return svg
}
