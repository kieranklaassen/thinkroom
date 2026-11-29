import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import type { EditorView } from '@milkdown/kit/prose/view'
import { findCommentAnchorRange, type CommentRange } from '../../editor/comment_anchors'
import { fromRelativePosition, toRelativePosition } from '../../editor/collab_positions'
import { domRange, setHighlight, clearHighlight } from '../../lib/highlights'

interface Options {
  viewRef: RefObject<EditorView | null>
  effectiveMode: string
  isMobile: boolean
  docTick: number
}

/** The anchored composer: which text a new comment is about, and where it is. */
export function useCommentComposer({ viewRef, effectiveMode, isMobile, docTick }: Options) {
  const [composerAnchor, setComposerAnchor] = useState<string | null>(null)
  const composerOpen = !isMobile && composerAnchor !== null
  const composerBinding = useRef<{ from: unknown; to: unknown } | null>(null)
  const getComposerRange = useCallback((): CommentRange | null => {
    const view = viewRef.current
    const binding = composerBinding.current
    if (!view || !binding || composerAnchor === null) return null
    const from = fromRelativePosition(view.state, binding.from)
    const to = fromRelativePosition(view.state, binding.to)
    if (from !== null && to !== null && from < to && to <= view.state.doc.content.size &&
        view.state.doc.textBetween(from, to, '\n') === composerAnchor) return { from, to }
    composerBinding.current = null // never switch to another copy mid-draft
    return null
  }, [composerAnchor, viewRef])

  useEffect(() => {
    setComposerAnchor(null)
  }, [effectiveMode])

  // The anchored text stays visibly marked while the composer is open —
  // the editor selection itself collapses when focus moves to the textarea.
  useEffect(() => {
    if (!composerOpen || composerAnchor === null) return
    const view = viewRef.current
    if (!view) return
    const range = getComposerRange()
    const dom = range ? domRange(view, range.from, range.to) : null
    setHighlight('comment-anchor-draft', dom ? [dom] : [])
    return () => clearHighlight('comment-anchor-draft')
    // docTick keeps the highlight tracking edits around the anchor.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [composerOpen, composerAnchor, docTick, getComposerRange])

  const openComposer = useCallback((anchorText: string) => {
    const state = viewRef.current?.state
    composerBinding.current = null
    if (state) {
      const { from, to, $from, empty } = state.selection
      // A new draft knows which occurrence was selected/clicked. Saved
      // quote-only comments do not: they still use the unique matcher.
      const range: CommentRange | null = !empty && state.doc.textBetween(from, to, '\n') === anchorText
        ? { from, to }
        : $from.depth > 0 && $from.parent.textBetween(0, $from.parent.content.size, '\n') === anchorText
          ? { from: $from.start(), to: $from.end() }
          : findCommentAnchorRange(state.doc, anchorText)
      if (range) {
        const start = toRelativePosition(state, range.from)
        const end = toRelativePosition(state, range.to, -1)
        if (start && end) composerBinding.current = { from: start, to: end }
      }
    }
    setComposerAnchor(anchorText)
  }, [viewRef])

  const cancelComposer = useCallback(() => {
    setComposerAnchor(null)
  }, [])

  const closeComposer = useCallback(() => {
    setComposerAnchor(null)
    viewRef.current?.focus()
  }, [viewRef])

  return { composerAnchor, composerOpen, getComposerRange, openComposer, cancelComposer, closeComposer }
}
