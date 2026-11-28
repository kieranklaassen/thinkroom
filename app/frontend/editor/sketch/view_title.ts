const SAVE_DELAY_MS = 300

interface SketchViewTitleOptions {
  caption: HTMLElement
  input: HTMLInputElement
  /** Whether a typed title may be saved now. */
  canSave: () => boolean
  /** A typed title, before it is saved. */
  edit: (title: string) => void
  save: () => void
}

/** The title under a sketch, saved shortly after typing stops or on leaving it. */
export class SketchViewTitle {
  private readonly options: SketchViewTitleOptions
  private timer: ReturnType<typeof setTimeout> | null = null
  private shown = ''

  constructor(options: SketchViewTitleOptions) {
    this.options = options
    options.input.addEventListener('input', this.onInput)
    options.input.addEventListener('blur', this.saveNow)
  }

  /** Answers whether the stored title changed. */
  show(title: string): boolean {
    if (title === this.shown) return false
    const { input } = this.options
    if (document.activeElement !== input) input.value = title
    this.markEmpty(title)
    this.shown = title
    return true
  }

  showInvalid(): void {
    const { input } = this.options
    input.value = 'Invalid sketch'
    input.readOnly = true
  }

  destroy(): void {
    const { input } = this.options
    input.removeEventListener('input', this.onInput)
    input.removeEventListener('blur', this.saveNow)
    if (this.timer) clearTimeout(this.timer)
  }

  private readonly onInput = () => {
    const { input, edit } = this.options
    this.markEmpty(input.value)
    edit(input.value)
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(this.saveNow, SAVE_DELAY_MS)
  }

  private readonly saveNow = () => {
    const { input, canSave, edit, save } = this.options
    if (!canSave()) return
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    edit(input.value)
    this.markEmpty(input.value)
    save()
  }

  private markEmpty(title: string): void {
    this.options.caption.classList.toggle('is-empty', title.length === 0)
  }
}
