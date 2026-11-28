import { downloadSketchSvg } from './export'
import type { SketchData } from './scene'

const RESET_DELAY_MS = 1600

/** The button that downloads a sketch and says how that went. */
export class SketchViewDownload {
  private readonly button: HTMLButtonElement
  private readonly current: () => SketchData | null
  private resetTimer: ReturnType<typeof setTimeout> | null = null
  private destroyed = false

  constructor(button: HTMLButtonElement, current: () => SketchData | null) {
    this.button = button
    this.current = current
    button.addEventListener('click', this.onClick)
  }

  destroy(): void {
    this.destroyed = true
    this.button.removeEventListener('click', this.onClick)
    if (this.resetTimer) clearTimeout(this.resetTimer)
  }

  private readonly onClick = (event: MouseEvent) => {
    event.preventDefault()
    event.stopPropagation()
    const { button } = this
    const data = this.current()
    if (!data || button.disabled) return
    if (this.resetTimer) clearTimeout(this.resetTimer)
    button.disabled = true
    button.textContent = 'Preparing…'
    void downloadSketchSvg(data.scene, data.description || 'sketch')
      .then(() => {
        if (this.destroyed) return
        button.textContent = 'Downloaded'
        button.setAttribute('aria-label', 'Sketch downloaded as SVG')
        this.resetTimer = setTimeout(this.reset, RESET_DELAY_MS)
      })
      .catch((error) => {
        if (this.destroyed) return
        console.warn('thinkroom: sketch export failed', error)
        button.disabled = false
        button.textContent = 'Retry'
        button.setAttribute('aria-label', 'Sketch export failed. Retry download')
      })
  }

  private readonly reset = () => {
    this.resetTimer = null
    this.button.disabled = false
    this.button.textContent = 'Download'
    this.button.setAttribute('aria-label', 'Download sketch as SVG')
  }
}
