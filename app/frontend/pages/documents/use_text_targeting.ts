import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from 'react'
import { editorViewCtx } from '@milkdown/kit/core'
import type { EditorView } from '@milkdown/kit/prose/view'
import { TextSelection } from '@milkdown/kit/prose/state'
import type { EditorHandle } from '../../editor/milkdown_editor'
import {
  aiSpanAt,
  applyReviewState,
  bindReviewTarget,
  resolveReviewTarget,
  nextProvenanceRange,
  type AiSpan,
  type ProvenanceFilter,
  type ReviewState,
} from '../../editor/provenance'
import type { EditorMode } from '../../components/mode_control'
import { clearHighlight, domRange, setHighlight } from '../../lib/highlights'
import type { OwnershipPayload } from '../../types/payloads'
import type { TextTarget } from './use_floating_chrome'
import type { useSuggestionReview } from './use_suggestion_review'

// Server-side anchor cap is 10 KB; a truncated anchor still matches as a
// prefix within the block (findTextRange matches the exact search string).
// Single encode + byte slice; a byte-boundary cut mid-codepoint decodes to
// a trailing U+FFFD that would break prefix matching, so strip it.
const ANCHOR_BYTE_CAP = 10 * 1024
const capAnchor = (text: string): string => {
  const bytes = new TextEncoder().encode(text)
  if (bytes.length <= ANCHOR_BYTE_CAP) return text
  return new TextDecoder().decode(bytes.slice(0, ANCHOR_BYTE_CAP)).replace(/�+$/, '')
}

type ReviewItems = ReturnType<typeof useSuggestionReview>['items']

interface Options {
  viewRef: RefObject<EditorView | null>
  handleRef: RefObject<EditorHandle | null>
  modeRef: RefObject<EditorMode>
  ownershipRef: RefObject<OwnershipPayload>
  textTarget: TextTarget | null
  setTextTarget: Dispatch<SetStateAction<TextTarget | null>>
  reviewItems: ReviewItems
  isMobile: boolean
  openSuggestionSheet: (key: string) => void
}

interface TextTargeting {
  reviewNotice: string
  handleSelection: (view: EditorView, cause?: 'selection' | 'document') => void
  closeReview: () => void
  navigateProvenance: (filter: ProvenanceFilter, trigger: HTMLButtonElement, keyboard: boolean) => void
  handleAdvance: (state: ReviewState) => void
}

const PASSAGE_CHANGED_NOTICE = 'That passage changed. Choose text to review again.'

const editorView = (handle: EditorHandle): EditorView =>
  handle.editor.action((ctx) => ctx.get(editorViewCtx))

// Review items carry ranges from the same parser-aware matcher the cards
// anchor with, resolved once per doc version, so this is a plain containment
// check instead of per-suggestion document scans.
const suggestionAt = (items: ReviewItems, pos: number) =>
  items.find((item) => !item.inline && item.range && pos >= item.range.from && pos <= item.range.to)

type Choice = TextTarget | { kind: 'suggestion'; key: string } | null

/** What a selection or tap in the text is about. Priority order: text
 *  selection → mobile suggestion tap → click-to-comment → AI review span. */
function chooseTarget(
  view: EditorView,
  { mode, isMobile, reviewItems }: { mode: EditorMode; isMobile: boolean; reviewItems: ReviewItems },
): Choice {
  // Only require focus when the view is editable: in Comment mode the
  // root is contenteditable=false, which browsers never focus, so
  // hasFocus() is always false and the focus gate would make the selection
  // toolbar unreachable in the read-only mode.
  if (view.editable && !view.hasFocus()) return null

  const { from, to, empty, head, $head } = view.state.selection
  if (!empty) {
    const text = view.state.doc.textBetween(from, to, '\n')
    if (text.trim().length > 0) return { kind: 'selection', text }
  }

  // Mobile: tapping inside a pending suggestion's tinted anchor opens its
  // sheet card — the touch equivalent of glancing at the margin.
  if (isMobile && empty) {
    const hit = suggestionAt(reviewItems, head)
    if (hit) return { kind: 'suggestion', key: hit.key }
  }

  // Comment mode: a bare click offers commenting on the clicked block —
  // no drag-selection needed (Google-Docs click-to-comment). Only
  // non-empty textblocks; clicks on empty paragraphs, images, or rules
  // show nothing. Selection-based commenting above keeps working.
  if (mode === 'comment' && empty) {
    const text = $head.parent.isTextblock ? $head.parent.textContent : ''
    if (text.trim().length > 0) return { kind: 'comment', text: capAnchor(text) }
  }

  const span = aiSpanAt(view.state)
  const target = span ? bindReviewTarget(view.state, span) : null
  return target ? { kind: 'review', target, keyboard: false } : null
}

/** Review/selection chrome belongs to the text that opened it. ProseMirror
 *  does not dispatch a selection transaction when focus moves to page
 *  chrome, so explicitly clear these transient targets on outside clicks.
 *  Keep clicks on the floating chrome itself alive so its actions still run. */
function useOutsideClickClears({
  handleRef,
  handleSelection,
  setTextTarget,
}: Pick<Options, 'handleRef' | 'setTextTarget'> & Pick<TextTargeting, 'handleSelection'>): void {
  useEffect(() => {
    let editorClickRaf = 0
    const cancelReevaluation = () => {
      if (editorClickRaf) cancelAnimationFrame(editorClickRaf)
    }
    // A dismissed popover leaves ProseMirror's cursor where it was. A
    // second click on that exact span therefore produces no selection
    // transaction, so explicitly re-evaluate provenance after the click.
    const reevaluateAfterClick = () => {
      cancelReevaluation()
      editorClickRaf = requestAnimationFrame(() => {
        editorClickRaf = 0
        // Not viewRef: a first click where the cursor already starts
        // reports no selection, so viewRef can still be null here.
        try {
          if (handleRef.current) handleSelection(editorView(handleRef.current))
        } catch {
          // editor torn down mid-navigation
        }
      })
    }
    const clearTextTarget = (event: PointerEvent) => {
      const clicked = event.target
      if (!(clicked instanceof Element)) return
      if (clicked.closest('.milkdown .ProseMirror')) {
        if (clicked.closest('[data-provenance]')) reevaluateAfterClick()
        return
      }
      if (
        clicked.closest('.selection-toolbar, .review-popover, .comment-composer--anchored, .prov-summary')
      ) {
        return
      }

      setTextTarget(null)
    }

    window.addEventListener('pointerdown', clearTextTarget, true)
    return () => {
      cancelReevaluation()
      window.removeEventListener('pointerdown', clearTextTarget, true)
    }
  }, [handleRef, handleSelection, setTextTarget])
}

const nothingToStepToNotice = (filter: ProvenanceFilter): string =>
  filter === 'unreviewed'
    ? 'All caught up — no unreviewed AI text.'
    : `No ${filter === 'human' ? 'human' : 'AI'} text in this document.`

/** Selects the passage, revealing its beginning, not the far end of a
 *  multi-screen passage. */
function revealPassage(view: EditorView, span: Pick<AiSpan, 'from' | 'to'>): void {
  view.focus()
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, span.to, span.from)).scrollIntoView())
  const start = view.coordsAtPos(span.from)
  window.scrollBy({ top: start.top - Math.min(300, window.innerHeight * 0.4), behavior: 'instant' })
}

/** Which passage the floating chrome belongs to: chosen by selecting,
 *  tapping, or stepping through provenance, and dropped by clicking away. */
export function useTextTargeting({
  viewRef,
  handleRef,
  modeRef,
  ownershipRef,
  textTarget,
  setTextTarget,
  reviewItems,
  isMobile,
  openSuggestionSheet,
}: Options): TextTargeting {
  const textTargetRef = useRef(textTarget)
  textTargetRef.current = textTarget
  const reviewTrigger = useRef<HTMLElement | null>(null)
  const navigatingReview = useRef(false)
  const [reviewNotice, setReviewNotice] = useState('')
  const reviewItemsRef = useRef(reviewItems)
  reviewItemsRef.current = reviewItems
  const isMobileRef = useRef(isMobile)
  isMobileRef.current = isMobile

  // Exactly one target (or none) comes out — the single textTarget cell makes
  // that mutual exclusion structural.
  const handleSelection = useCallback((view: EditorView, cause: 'selection' | 'document' = 'selection') => {
    viewRef.current = view
    if (navigatingReview.current || modeRef.current === 'read') return
    if (cause === 'document') {
      const current = textTargetRef.current
      if (current?.kind === 'review') {
        if (!resolveReviewTarget(view.state, current.target)) {
          setTextTarget(null)
          setReviewNotice(PASSAGE_CHANGED_NOTICE)
        }
        return
      }
      // A remote edit or undo must not reopen dismissed guidance.
      if (!current) return
    }
    setReviewNotice('')
    reviewTrigger.current = null
    const choice = chooseTarget(view, {
      mode: modeRef.current,
      isMobile: isMobileRef.current,
      reviewItems: reviewItemsRef.current,
    })
    if (choice?.kind === 'suggestion') {
      openSuggestionSheet(choice.key)
      setTextTarget(null)
    } else {
      setTextTarget(choice)
    }
  }, [modeRef, openSuggestionSheet, setTextTarget, viewRef])

  useOutsideClickClears({ handleRef, handleSelection, setTextTarget })

  const closeReview = useCallback(() => {
    setTextTarget(null)
    textTargetRef.current = null
    clearHighlight('review-target')
    const trigger = reviewTrigger.current
    if (trigger?.isConnected) trigger.focus({ preventScroll: true })
    else viewRef.current?.focus()
  }, [setTextTarget, viewRef])

  const navigateProvenance = useCallback((filter: ProvenanceFilter, trigger: HTMLButtonElement, keyboard: boolean) => {
    const handle = handleRef.current
    if (!handle || modeRef.current === 'read') return
    const view = editorView(handle)
    viewRef.current = view
    const span = nextProvenanceRange(view.state, filter)
    clearHighlight('review-target')
    if (!span) {
      setTextTarget(null)
      textTargetRef.current = null
      setReviewNotice(nothingToStepToNotice(filter))
      return
    }
    const target = span.attrs.kind === 'ai' ? bindReviewTarget(view.state, span) : null
    navigatingReview.current = true
    revealPassage(view, span)
    navigatingReview.current = false
    reviewTrigger.current = trigger
    const next: TextTarget | null = target ? { kind: 'review', target, keyboard } : null
    textTargetRef.current = next
    setTextTarget(next)
    setReviewNotice(span.attrs.kind === 'human' ? 'Human-written passage selected.' : '')
    if (!target) trigger.focus({ preventScroll: true })
  }, [handleRef, modeRef, setTextTarget, viewRef])

  const handleAdvance = useCallback((state: ReviewState) => {
    const view = viewRef.current
    const current = textTargetRef.current
    if (!view || current?.kind !== 'review' || modeRef.current !== 'edit' || !ownershipRef.current.can_write) return
    const span = resolveReviewTarget(view.state, current.target)
    if (!span) {
      setTextTarget(null)
      setReviewNotice(PASSAGE_CHANGED_NOTICE)
      return
    }
    applyReviewState(view, span, state)
  }, [modeRef, ownershipRef, setTextTarget, viewRef])

  return { reviewNotice, handleSelection, closeReview, navigateProvenance, handleAdvance }
}

/** Tints the passage under review while its popover is up; Escape closes it. */
export function useReviewHighlight({
  viewRef,
  textTarget,
  reviewActive,
  liveReviewSpan,
  docTick,
  closeReview,
}: {
  viewRef: RefObject<EditorView | null>
  textTarget: TextTarget | null
  reviewActive: boolean
  liveReviewSpan: AiSpan | null
  docTick: number
  closeReview: () => void
}): void {
  useEffect(() => {
    const view = viewRef.current
    const range = reviewActive && liveReviewSpan && view ? domRange(view, liveReviewSpan.from, liveReviewSpan.to) : null
    setHighlight('review-target', range ? [range] : [])
    return () => clearHighlight('review-target')
  }, [viewRef, reviewActive, liveReviewSpan, docTick])

  useEffect(() => {
    if (textTarget?.kind !== 'review') return
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      closeReview()
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [textTarget, closeReview])
}
