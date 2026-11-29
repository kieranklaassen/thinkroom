import { editorViewCtx, type Editor } from '@milkdown/kit/core'
import { clearHighlight, domRange, setHighlight } from '../../lib/highlights'

/**
 * One-beat pulse on freshly merged text: a strong tint that steps down to
 * resting and clears (~600ms). Highlight pseudo-elements can't transition,
 * so the fade is two steps — still reads as a single ease-out pulse.
 */
export function flashMergedRange(editor: Editor, range: { from: number; to: number }): void {
  editor.action((ctx) => {
    const dom = domRange(ctx.get(editorViewCtx), range.from, range.to)
    if (!dom) return // best-effort flourish — never let it break an accept
    setHighlight('sug-merged', [dom])
    setTimeout(() => {
      clearHighlight('sug-merged')
      setHighlight('sug-merged-soft', [dom])
    }, 260)
    setTimeout(() => clearHighlight('sug-merged-soft'), 620)
  })
}
