import { useCallback, useRef, useState, type RefObject } from 'react'
import { router } from '@inertiajs/react'
import type { EditorHandle } from '../../editor/milkdown_editor'
import {
  applySuggestion,
  flashMergedRange,
  suggestionApplicability,
} from '../../editor/suggestions'
import type { DocumentFormat } from '../../editor/document_format'
import { patchJSON } from '../../lib/csrf'
import type { SuggestionPayload } from '../../types/payloads'
import { reopenSuggestion } from './use_suggestion_resolution'

const suggestionCount = (count: number): string =>
  `${count} suggestion${count === 1 ? '' : 's'}`

const skippedNotice = (count: number): string =>
  `${suggestionCount(count)} skipped because the target is missing, ambiguous, or empty; ${count === 1 ? 'it remains' : 'they remain'} pending for individual review.`

/** A suggestion that could not be put back outranks the ones that were. */
function outcomeNotice(skipped: number, reopened: number, reopenFailed: number): string | null {
  const notices: string[] = []
  if (skipped > 0) notices.push(skippedNotice(skipped))
  if (reopenFailed > 0) {
    notices.push(
      `${suggestionCount(reopenFailed)} could not be restored to pending after the document changed. Refresh before reviewing again.`,
    )
  } else if (reopened > 0) {
    notices.push(`${suggestionCount(reopened)} changed before merging and returned to pending.`)
  }
  return notices.length > 0 ? notices.join(' ') : null
}

/** Merges granted suggestions into the document and returns the ids that
 *  failed. Fully synchronous — no await can widen the window in which the
 *  live doc diverges between merges. */
function mergeGranted(
  granted: SuggestionPayload[],
  handleRef: RefObject<EditorHandle | null>,
  contentFormat: DocumentFormat,
): number[] {
  const failedIds: number[] = []
  for (const suggestion of granted) {
    const live = handleRef.current
    if (!live) {
      failedIds.push(suggestion.id)
      continue
    }
    try {
      const merged = applySuggestion(live.editor, suggestion, contentFormat)
      if (merged) {
        flashMergedRange(live.editor, merged)
      } else {
        failedIds.push(suggestion.id)
      }
    } catch (error) {
      console.warn('pruf: bulk merge failed for suggestion', suggestion.id, error)
      failedIds.push(suggestion.id)
    }
  }
  return failedIds
}

interface Options {
  handleRef: RefObject<EditorHandle | null>
  suggestions: SuggestionPayload[]
  slug: string
  contentFormat: DocumentFormat
  identityName: string
  setSuggestionNotice: (notice: string | null) => void
}

/**
 * Accept all applicable suggestions in ONE round trip: the server flips the
 * selected rows atomically and returns the winners, then the bodies merge
 * into the CRDT locally in id order — each merge re-anchors against the
 * post-merge document, exactly as if the cards were clicked one by one,
 * minus the per-card network wait. Cards hide optimistically while the
 * request is in flight; the broadcast-driven props reload makes the clearing
 * durable, and a failed request lets the cards reappear.
 */
export function useAcceptAllSuggestions({
  handleRef,
  suggestions,
  slug,
  contentFormat,
  identityName,
  setSuggestionNotice,
}: Options) {
  const suggestionsRef = useRef(suggestions)
  suggestionsRef.current = suggestions
  const [acceptingSuggestionIds, setAcceptingSuggestionIds] = useState<Set<number>>(
    () => new Set(),
  )
  const acceptingAll = acceptingSuggestionIds.size > 0

  const acceptAllSuggestions = useCallback(async () => {
    const live = handleRef.current
    if (acceptingAll || !live) return
    const pending = suggestionsRef.current.filter((s) => s.id > 0)
    if (pending.length === 0) return
    const applicableIds = pending
      .filter((s) => suggestionApplicability(live.editor, s, contentFormat).ok)
      .map((s) => s.id)
    const skipped = pending.length - applicableIds.length
    if (applicableIds.length === 0) {
      setSuggestionNotice(skippedNotice(skipped))
      return
    }
    setSuggestionNotice(null)
    setAcceptingSuggestionIds(new Set(applicableIds))
    let succeeded = false
    try {
      const response = await patchJSON(`/d/${slug}/suggestions/accept_all`, {
        by: identityName,
        ids: applicableIds,
      })
      if (response.ok) {
        const { accepted } = (await response.json()) as { accepted: SuggestionPayload[] }
        // Live handle: the editor can remount during the awaits above.
        const failedIds = mergeGranted(accepted, handleRef, contentFormat)
        // Each reopen is an independent PATCH, so they run in parallel.
        const reopenResults = await Promise.all(
          failedIds.map((id) => reopenSuggestion(id, identityName)),
        )
        const reopened = reopenResults.filter(Boolean).length
        setSuggestionNotice(outcomeNotice(skipped, reopened, failedIds.length - reopened))
        succeeded = true
      } else {
        console.warn('pruf: accept all rejected', response.status)
      }
    } catch (error) {
      console.warn('pruf: accept all failed', error)
    }
    if (succeeded) {
      // Hold the optimistic clearing until fresh props land — releasing
      // before the reload finishes flashes the accepted cards (and the
      // header button) back for a full round trip. The broadcast-driven
      // debounced reload still covers every other client.
      router.reload({
        only: ['suggestions', 'activities'],
        async: true,
        onFinish: () => setAcceptingSuggestionIds(new Set()),
      })
    } else {
      // Failure: release immediately so the cards reappear (rollback).
      setAcceptingSuggestionIds(new Set())
    }
  }, [acceptingAll, handleRef, slug, contentFormat, identityName, setSuggestionNotice])

  // Optimistic clearing for the bulk path: server-backed cards vanish the
  // moment Accept all is clicked; optimistic placeholders (negative ids,
  // not part of the batch) and blocked suggestions stay visible.
  const visibleSuggestions = acceptingAll
    ? suggestions.filter((s) => !acceptingSuggestionIds.has(s.id))
    : suggestions

  return { acceptAllSuggestions, acceptingAll, visibleSuggestions }
}
