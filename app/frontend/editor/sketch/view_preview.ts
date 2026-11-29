import {
  fitSketchViewport,
  renderExactSketchPreview,
  renderSketchPreview,
  storedSketchViewport,
} from './preview'
import type { SketchData } from './scene'

interface SketchViewPreviewOptions {
  dom: HTMLElement
  preview: HTMLElement
  current: () => SketchData | null
}

/**
 * Draws a sketch: a light preview at once, the exact one when it is ready.
 * `displayed` is the sketch as drawn. It differs from the stored one when the
 * stored viewport does not show the whole scene and a fitted one is used.
 */
export class SketchViewPreview {
  displayed: SketchData | null = null
  private readonly options: SketchViewPreviewOptions
  private readonly resizeObserver: ResizeObserver
  private drawnScene = ''
  private drawnWidth = 0
  // Only the newest drawing may land.
  private generation = 0
  private destroyed = false

  constructor(options: SketchViewPreviewOptions) {
    this.options = options
    const { preview, current } = options
    this.resizeObserver = new ResizeObserver(() => {
      const data = current()
      if (!data || preview.clientWidth === 0 || preview.clientWidth === this.drawnWidth) return
      this.drawExact(data)
    })
    this.resizeObserver.observe(preview)
  }

  show(data: SketchData, scene: string): void {
    const { preview } = this.options
    preview.style.height = `${data.height}px`
    if (scene === this.drawnScene) return
    this.displayed = data
    preview.replaceChildren(renderSketchPreview(data.scene))
    this.drawExact(data)
    this.drawnScene = scene
  }

  describe(description: string): SketchData | null {
    if (this.displayed) this.displayed = { ...this.displayed, description }
    return this.displayed
  }

  clear(): void {
    this.options.preview.replaceChildren()
  }

  destroy(): void {
    this.destroyed = true
    this.generation += 1
    this.resizeObserver.disconnect()
  }

  private drawExact(data: SketchData): void {
    const { dom, preview } = this.options
    const generation = ++this.generation
    const isCurrent = () => !this.destroyed && generation === this.generation
    // ProseMirror attaches the node view before the microtask queue drains.
    // Measure and render there so the exact Excalidraw SVG replaces the
    // fallback before the browser's first paint, without waiting for rAF.
    queueMicrotask(() => {
      if (!isCurrent()) return
      const width = Math.max(1, preview.clientWidth || dom.clientWidth || 640)
      this.drawnWidth = width
      // Reuse the exact editor viewport when it contains the whole scene;
      // legacy, agent-authored, or edge-clipped scenes are safely fitted.
      const storedViewport = storedSketchViewport(data.scene, width, data.height)
      const viewport = storedViewport ?? fitSketchViewport(data.scene, width, data.height)
      this.displayed = storedViewport
        ? data
        : {
            ...data,
            height: viewport.height,
            scene: {
              ...data.scene,
              appState: {
                ...data.scene.appState,
                scrollX: viewport.scrollX,
                scrollY: viewport.scrollY,
                zoom: { value: viewport.zoom },
              },
            },
          }
      preview.style.height = `${viewport.height}px`
      void renderExactSketchPreview(data.scene, width, viewport).then((exactPreview) => {
        if (exactPreview && isCurrent()) preview.replaceChildren(exactPreview)
      }).catch(() => {
        // Keep the safe lightweight preview if exact SVG generation fails.
      })
    })
  }
}
