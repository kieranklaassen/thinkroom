import { useCallback, type RefObject } from 'react'
import { router } from '@inertiajs/react'
import { editorViewCtx } from '@milkdown/kit/core'
import type { EditorHandle } from '../../editor/milkdown_editor'
import {
  applySuggestion,
  flashMergedRange,
  suggestionApplicability,
} from '../../editor/suggestions'
import type { DocumentFormat } from '../../editor/document_format'
import {
  acceptInlineSuggestion,
  rejectInlineSuggestion,
  type InlineSuggestion,
} from '../../editor/suggest_changes'
import { patchJSON } from '../../lib/csrf'
import type { SuggestionPayload } from '../../types/payloads'

const NOT_APPLICABLE_NOTICES = {
  ambiguous:
    'This quoted text appears more than once. The suggestion is still pending so no content was changed.',
  missing:
    'The quoted text has changed or was removed. The suggestion is still pending so no content was changed.',
  empty: 'This suggestion has no editable content and was left pending.',
}
const REOPENED_NOTICE =
  'The document changed before this suggestion could be merged. It was returned to pending.'
const NOT_REOPENED_NOTICE =
  'The document changed before this suggestion could be merged, and Thinkroom could not restore it to pending. Refresh before reviewing it again.'

/** Returns a suggestion whose accept was granted but could not be merged to
 *  pending; false when the server refused or could not be reached. */
export async function reopenSuggestion(suggestionId: number, by: string): Promise<boolean> {
  try {
    const response = await patchJSON(`/suggestions/${suggestionId}/reopen`, { by })
    if (response.ok) return true
    console.warn('pruf: suggestion reopen rejected', suggestionId, response.status)
  } catch (error) {
    console.warn('pruf: suggestion reopen failed', suggestionId, error)
  }
  return false
}

/** Asks the server to resolve one row; its card clears optimistically. */
function patchSuggestion(
  suggestion: SuggestionPayload,
  resolution: 'accept' | 'reject',
  by: string,
  onSuccess?: () => void,
) {
  router
    .optimistic((props: { suggestions?: SuggestionPayload[] }) => ({
      suggestions: (props.suggestions ?? []).filter((s) => s.id !== suggestion.id),
    }))
    .patch(
      `/suggestions/${suggestion.id}/${resolution}`,
      { by },
      {
        preserveScroll: true,
        only: ['suggestions', 'activities'],
        async: true,
        ...(onSuccess && { onSuccess }),
      },
    )
}

interface Options {
  handleRef: RefObject<EditorHandle | null>
  contentFormat: DocumentFormat
  identityName: string
  setSuggestionNotice: (notice: string | null) => void
}

/** Accept/reject for a single suggestion: a server row or a tracked edit. */
export function useSuggestionResolution({
  handleRef,
  contentFormat,
  identityName,
  setSuggestionNotice,
}: Options) {
  // The card clears optimistically, but the CRDT insert waits for the server
  // to confirm THIS client won the accept — otherwise two windows accepting
  // concurrently would each insert the text (the loser's PATCH 422s, but a
  // local-first insert could not be rolled back). Async so that a failure to
  // start rejects instead of throwing into the click handler.
  const acceptSuggestion = useCallback(
    async (suggestion: SuggestionPayload) => {
      const live = handleRef.current
      // Optimistic placeholders (negative id) have no server row yet —
      // a PATCH against them would 404.
      if (!live || suggestion.id < 0) return
      const applicability = suggestionApplicability(live.editor, suggestion, contentFormat)
      if (!applicability.ok) {
        setSuggestionNotice(NOT_APPLICABLE_NOTICES[applicability.reason])
        return
      }
      patchSuggestion(suggestion, 'accept', identityName, () => {
        const editor = handleRef.current?.editor
        if (!editor) return
        const merged = applySuggestion(editor, suggestion, contentFormat)
        // A one-beat pulse on the merged text — the reward for review.
        if (merged) {
          flashMergedRange(editor, merged)
          return
        }
        void reopenSuggestion(suggestion.id, identityName).then((reopened) => {
          setSuggestionNotice(reopened ? REOPENED_NOTICE : NOT_REOPENED_NOTICE)
          router.reload({ only: ['suggestions', 'activities'], async: true })
        })
      })
    },
    [handleRef, identityName, contentFormat, setSuggestionNotice],
  )

  const rejectSuggestion = useCallback(
    (suggestion: SuggestionPayload) => {
      if (suggestion.id < 0) return
      patchSuggestion(suggestion, 'reject', identityName)
    },
    [identityName],
  )

  // Doc-native tracked edits resolve via local ProseMirror commands that
  // sync through Yjs — no server round-trip. Idempotent under cross-client
  // races: the command no-ops when the marks are already gone.
  const resolveInline = useCallback(
    (s: InlineSuggestion, accept: boolean) => {
      const live = handleRef.current
      if (!live) return
      try {
        live.editor.action((ctx) => {
          const view = ctx.get(editorViewCtx)
          const acted = accept
            ? acceptInlineSuggestion(view, s.id)
            : rejectInlineSuggestion(view, s.id)
          // Flash only the pure-insertion accept: mark removal preserves
          // positions, so the snapshot range is still valid. Deletion and
          // mixed accepts remove text, leaving s.from/s.to stale.
          if (acted && accept && s.insertedText && !s.deletedText) {
            const max = view.state.doc.content.size
            flashMergedRange(live.editor, {
              from: Math.min(s.from, max),
              to: Math.min(s.to, max),
            })
          }
        })
      } catch {
        // editor torn down mid-navigation
      }
    },
    [handleRef],
  )

  return { acceptSuggestion, rejectSuggestion, resolveInline }
}
