import { useMemo, useState, type RefObject } from 'react'
import { editorViewCtx, parserCtx, schemaCtx } from '@milkdown/kit/core'
import type { EditorHandle } from '../../editor/milkdown_editor'
import { findSuggestionTarget } from '../../editor/suggestions'
import { sourceParser, type DocumentFormat } from '../../editor/document_format'
import { collectInlineSuggestions, type InlineSuggestion } from '../../editor/suggest_changes'
import type { ReviewableSuggestion } from '../../components/suggestion_card'
import type { SuggestionPayload } from '../../types/payloads'
import { inlineItem, rowItem } from './suggestion_review_items'
import { useAcceptAllSuggestions } from './use_accept_all_suggestions'
import { useSuggestionResolution } from './use_suggestion_resolution'

interface Options {
  handle: EditorHandle | null
  /** Live handle for code that runs after awaits or inside stable callbacks. */
  handleRef: RefObject<EditorHandle | null>
  suggestions: SuggestionPayload[]
  slug: string
  contentFormat: DocumentFormat
  identityName: string
  /** rAF-coalesced Yjs update counter — the recompute signal for anchors. */
  docTick: number
}

export interface SuggestionReview {
  /** Every pending review item (tracked edits first, then server rows) with
   *  its target range resolved once per doc version. The margin cards, the
   *  mobile sheet, and tap hit-testing all read these ranges instead of
   *  re-searching the document. */
  items: ReviewableSuggestion[]
  /** Server-backed pending suggestions — the population Accept all covers. */
  pendingSuggestionCount: number
  acceptAllSuggestions: () => Promise<void>
  acceptingAll: boolean
  suggestionNotice: string | null
  setSuggestionNotice: (notice: string | null) => void
}

/**
 * The suggestion resolution machine: accept/reject for server rows (agent
 * proposals) and doc-native tracked edits, bulk accept with reopen recovery,
 * and the unified ReviewableSuggestion view models the review surfaces render.
 */
export function useSuggestionReview({
  handle,
  handleRef,
  suggestions,
  slug,
  contentFormat,
  identityName,
  docTick,
}: Options): SuggestionReview {
  const [suggestionNotice, setSuggestionNotice] = useState<string | null>(null)
  const { acceptSuggestion, rejectSuggestion, resolveInline } = useSuggestionResolution({
    handleRef,
    contentFormat,
    identityName,
    setSuggestionNotice,
  })
  const { acceptAllSuggestions, acceptingAll, visibleSuggestions } = useAcceptAllSuggestions({
    handleRef,
    suggestions,
    slug,
    contentFormat,
    identityName,
    setSuggestionNotice,
  })

  const items = useMemo<ReviewableSuggestion[]>(() => {
    const row = (suggestion: SuggestionPayload, range: ReviewableSuggestion['range']) =>
      rowItem(suggestion, range, {
        accept: () => void acceptSuggestion(suggestion),
        reject: () => rejectSuggestion(suggestion),
      })
    const inline = (s: InlineSuggestion, docSize: number) =>
      inlineItem(s, docSize, {
        accept: () => resolveInline(s, true),
        reject: () => resolveInline(s, false),
      })
    // Pre-handle, rows render without resolved ranges (cards anchor at the
    // top; counts stay correct) — the docTick recompute heals them the
    // moment the editor binds.
    if (!handle) return visibleSuggestions.map((suggestion) => row(suggestion, null))
    try {
      return handle.editor.action((ctx) => {
        const { doc } = ctx.get(editorViewCtx).state
        const parser = sourceParser(contentFormat, ctx.get(parserCtx), ctx.get(schemaCtx))
        return [
          ...collectInlineSuggestions(doc).map((s) => inline(s, doc.content.size)),
          ...visibleSuggestions.map((suggestion) => {
            const target = suggestion.replaces ?? suggestion.anchor_text
            return row(suggestion, findSuggestionTarget(doc, parser, target, contentFormat))
          }),
        ]
      })
    } catch {
      // editor torn down mid-navigation
      return visibleSuggestions.map((suggestion) => row(suggestion, null))
    }
    // docTick (local + remote Yjs updates) drives the re-derivation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    handle,
    docTick,
    visibleSuggestions,
    contentFormat,
    acceptSuggestion,
    rejectSuggestion,
    resolveInline,
  ])

  return {
    items,
    pendingSuggestionCount: visibleSuggestions.filter((s) => s.id > 0).length,
    acceptAllSuggestions,
    acceptingAll,
    suggestionNotice,
    setSuggestionNotice,
  }
}
