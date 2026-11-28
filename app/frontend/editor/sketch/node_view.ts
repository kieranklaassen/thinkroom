import type { Node } from '@milkdown/kit/prose/model'
import {
  Decoration,
  DecorationSet,
  type EditorView,
  type NodeView,
  type NodeViewConstructor,
} from '@milkdown/kit/prose/view'
import { $ctx, $prose, $view } from '@milkdown/kit/utils'
import { Plugin, TextSelection } from '@milkdown/kit/prose/state'
import { attrsFromSketchData, dataFromSketchNode, sketchSchema } from './schema'
import { warmSketchTools } from './excalidraw_loader'
import { newSketchData, sketchAccessibleLabel, type SketchData } from './scene'
import { SketchViewDownload } from './view_download'
import { sketchElements, syncSketchInteractivity, syncTapeVariation } from './view_elements'
import { SketchViewPreview } from './view_preview'
import { SketchViewTitle } from './view_title'

export interface SketchControls {
  edit: (data: SketchData, mount: HTMLElement, wrapper: HTMLElement) => void
  save: (data: SketchData) => void
  insert: () => void
  delete: (id: string) => void
  close: (id: string) => void
  enabled: () => boolean
}

export const sketchControlsCtx = $ctx<SketchControls, 'sketchControls'>(
  {
    edit: () => undefined,
    save: () => undefined,
    insert: () => undefined,
    delete: () => undefined,
    close: () => undefined,
    enabled: () => false,
  },
  'sketchControls',
)

const buildSketchView = (initialNode: Node, controls: () => SketchControls): NodeView => {
  const { dom, preview: previewElement, caption, titleInput, editorMount, deleteButton, downloadButton } =
    sketchElements()
  // The sketch as stored, with edits made here that are not saved yet.
  let currentData = dataFromSketchNode(initialNode)
  let renderedTapeId = ''
  const current = () => currentData

  // A sketch that arrived after load (a collaborator's, an undo) still needs
  // its tools ready for the first stroke or click.
  warmSketchTools()

  const preview = new SketchViewPreview({ dom, preview: previewElement, current })

  const render = (node: Node) => {
    currentData = dataFromSketchNode(node)
    if (!currentData) {
      preview.clear()
      title.showInvalid()
      downloadButton.hidden = true
      return
    }
    downloadButton.hidden = false
    preview.show(currentData, node.attrs.scene as string)
    const { description, id } = currentData
    if (title.show(description) && preview.displayed) {
      preview.displayed = { ...preview.displayed, description }
    }
    dom.setAttribute('aria-label', sketchAccessibleLabel(currentData))
    dom.dataset.sketchId = id
    if (id !== renderedTapeId) {
      syncTapeVariation(dom, id)
      renderedTapeId = id
    }
    syncSketchInteractivity(dom, controls().enabled())
  }

  const open = () => {
    const { displayed } = preview
    if (!displayed || !controls().enabled()) return
    const layoutChanged = currentData && (
      currentData.height !== displayed.height ||
      JSON.stringify(currentData.scene) !== JSON.stringify(displayed.scene)
    )
    currentData = displayed
    if (layoutChanged) controls().save(displayed)
    controls().edit(displayed, editorMount, dom)
  }
  const isInside = (target: EventTarget | null): target is globalThis.Node =>
    target instanceof globalThis.Node && (editorMount.contains(target) || caption.contains(target))
  const onClick = (event: MouseEvent) => {
    if (event.button !== 0 || isInside(event.target)) return
    if (event.target instanceof globalThis.Node && !event.target.isConnected) return
    open()
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (isInside(event.target)) return
    if (event.key !== 'Enter' && event.key !== ' ') return
    event.preventDefault()
    open()
  }
  const onDelete = (event: MouseEvent) => {
    event.preventDefault()
    event.stopPropagation()
    if (currentData && controls().enabled()) controls().delete(currentData.id)
  }

  dom.addEventListener('click', onClick)
  dom.addEventListener('keydown', onKeyDown)
  deleteButton.addEventListener('click', onDelete)
  const download = new SketchViewDownload(downloadButton, current)
  const title = new SketchViewTitle({
    caption,
    input: titleInput,
    canSave: () => Boolean(preview.displayed) && controls().enabled(),
    edit: (description) => {
      if (preview.displayed) currentData = preview.displayed = { ...preview.displayed, description }
    },
    save: () => {
      if (currentData) controls().save(currentData)
    },
  })
  render(initialNode)

  return {
    dom,
    update: (node) => {
      if (node.type !== initialNode.type) return false
      render(node)
      return true
    },
    selectNode: () => dom.classList.add('is-selected'),
    deselectNode: () => dom.classList.remove('is-selected'),
    stopEvent: (event) => event.target instanceof globalThis.Node && dom.contains(event.target),
    ignoreMutation: () => true,
    destroy: () => {
      preview.destroy()
      dom.removeEventListener('click', onClick)
      dom.removeEventListener('keydown', onKeyDown)
      deleteButton.removeEventListener('click', onDelete)
      title.destroy()
      download.destroy()
      if (currentData) controls().close(currentData.id)
    },
  }
}

const sketchNodeView = $view(
  sketchSchema.node,
  (ctx): NodeViewConstructor => (node) => buildSketchView(node, () => ctx.get(sketchControlsCtx.key)),
)

const sketchInteractivity = $prose(
  (ctx) =>
    new Plugin({
      view: (view) => {
        const sync = () => {
          const enabled = ctx.get(sketchControlsCtx.key).enabled()
          // A sketch can be inserted from here on, possibly after going offline.
          if (enabled) warmSketchTools()
          if (!enabled) {
            view.dom.querySelectorAll<HTMLElement>('.thinkroom-sketch[data-sketch-id]').forEach((node) => {
              if (node.dataset.sketchId) ctx.get(sketchControlsCtx.key).close(node.dataset.sketchId)
            })
          }
          view.dom.querySelectorAll<HTMLElement>('.thinkroom-sketch').forEach((node) => {
            syncSketchInteractivity(node, enabled)
          })
        }
        sync()
        return { update: sync }
      },
    }),
)

const activateSketch = (view: EditorView, id: string) => {
  requestAnimationFrame(() => {
    view.dom.querySelector<HTMLElement>(`.thinkroom-sketch[data-sketch-id="${id}"]`)?.click()
  })
}

const sketchInsertAffordance = $prose(
  (ctx) =>
    new Plugin({
      props: {
        decorations: (state) => {
          const last = state.doc.lastChild
          if (!ctx.get(sketchControlsCtx.key).enabled() || !last?.isTextblock || last.content.size > 0) {
            return null
          }
          return DecorationSet.create(state.doc, [
            Decoration.widget(state.doc.content.size, (view) => {
              const button = document.createElement('button')
              button.type = 'button'
              button.className = 'sketch-add-inline'
              button.textContent = '+ Add sketch'
              button.contentEditable = 'false'
              button.addEventListener('mousedown', (event) => event.preventDefault())
              button.addEventListener('click', () => {
                view.dispatch(view.state.tr.setSelection(TextSelection.atEnd(view.state.doc)))
                ctx.get(sketchControlsCtx.key).insert()
              })
              return button
            }, { key: 'thinkroom-add-sketch', side: 1 }),
          ])
        },
      },
    }),
)

const sketchSlashCommand = $prose(
  (ctx) =>
    new Plugin({
      props: {
        handleTextInput: (view, from, _to, text) => {
          if (!ctx.get(sketchControlsCtx.key).enabled()) return false
          const $from = view.state.doc.resolve(from)
          if ($from.depth !== 1 || !$from.parent.isTextblock) return false
          const before = $from.parent.textBetween(0, $from.parentOffset, undefined, '\ufffc') + text
          if (before !== '/sketch') return false

          const data = newSketchData()
          const type = view.state.schema.nodes.thinkroomSketch
          const paragraph = view.state.schema.nodes.paragraph
          if (!type || !paragraph) return false
          const blockPos = $from.before(1)
          const tr = view.state.tr.replaceWith(
            blockPos,
            blockPos + $from.parent.nodeSize,
            [type.create(attrsFromSketchData(data)), paragraph.create()],
          )
          view.dispatch(tr.scrollIntoView())
          activateSketch(view, data.id)
          return true
        },
      },
    }),
)

export const sketchNodeViewPlugins = [
  sketchControlsCtx,
  sketchNodeView,
  sketchInteractivity,
  sketchInsertAffordance,
  sketchSlashCommand,
].flat()
