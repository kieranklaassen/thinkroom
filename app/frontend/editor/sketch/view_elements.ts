import { MAX_SKETCH_DESCRIPTION } from './scene'

const buttonElement = (className: string, text: string, label: string): HTMLButtonElement => {
  const button = document.createElement('button')
  button.className = className
  button.type = 'button'
  button.textContent = text
  button.contentEditable = 'false'
  button.setAttribute('aria-label', label)
  return button
}

/** The figure a sketch is shown and edited in. The server preview
 * (app/services/sketch_preview.rb) builds the same structure. */
export const sketchElements = () => {
  const dom = document.createElement('figure')
  const preview = document.createElement('div')
  const caption = document.createElement('figcaption')
  const titleInput = document.createElement('input')
  const editorMount = document.createElement('div')
  dom.className = 'thinkroom-sketch'
  dom.contentEditable = 'false'
  preview.className = 'thinkroom-sketch-preview'
  caption.className = 'thinkroom-sketch-caption'
  titleInput.className = 'thinkroom-sketch-title'
  titleInput.type = 'text'
  titleInput.maxLength = MAX_SKETCH_DESCRIPTION
  titleInput.setAttribute('aria-label', 'Sketch title')
  caption.append(titleInput)
  editorMount.className = 'thinkroom-sketch-editor-mount'
  const deleteButton = buttonElement('sketch-delete-tape', '×', 'Delete sketch')
  const downloadButton = buttonElement('sketch-download-button', 'Download', 'Download sketch as SVG')
  dom.append(preview, editorMount, caption, downloadButton, deleteButton)
  return { dom, preview, caption, titleInput, editorMount, deleteButton, downloadButton }
}

export const syncSketchInteractivity = (dom: HTMLElement, interactive: boolean) => {
  const caption = dom.querySelector<HTMLElement>('.thinkroom-sketch-caption')
  const title = dom.querySelector<HTMLInputElement>('.thinkroom-sketch-title')
  const deleteButton = dom.querySelector<HTMLButtonElement>('.sketch-delete-tape')
  dom.classList.toggle('is-editable', interactive)
  caption?.classList.toggle('is-editable', interactive)
  if (title) {
    title.readOnly = !interactive
    title.tabIndex = interactive ? 0 : -1
    title.placeholder = interactive ? 'Add a title…' : ''
  }
  if (deleteButton) deleteButton.hidden = !interactive
  if (interactive) {
    dom.setAttribute('role', 'button')
    dom.tabIndex = 0
    dom.title = 'Edit sketch'
  } else {
    dom.removeAttribute('role')
    dom.removeAttribute('tabindex')
    dom.removeAttribute('title')
  }
}

export const syncTapeVariation = (dom: HTMLElement, id: string) => {
  const hash = Array.from(id).reduce(
    (value, character) => Math.imul(value ^ character.charCodeAt(0), 16_777_619) >>> 0,
    2_166_136_261,
  )
  dom.style.setProperty('--sketch-tape-width', `${86 + (hash % 23)}px`)
  dom.style.setProperty('--sketch-tape-offset', `${((hash >>> 8) % 21) - 10}px`)
  dom.style.setProperty('--sketch-tape-angle', `${(((hash >>> 16) % 29) - 14) / 10}deg`)
}
