import type { ReviewableSuggestion } from '../../components/suggestion_card'
import type { InlineSuggestion } from '../../editor/suggest_changes'
import type { SuggestionPayload } from '../../types/payloads'

type Actions = Pick<ReviewableSuggestion, 'accept' | 'reject'>

/** The card of a server row. */
export function rowItem(
  suggestion: SuggestionPayload,
  range: { from: number; to: number } | null,
  actions: Actions,
): ReviewableSuggestion {
  const machine = suggestion.author_kind !== 'human'
  return {
    key: `row-${suggestion.id}`,
    authorName: suggestion.author_name,
    chipKind: suggestion.author_kind,
    glyph: machine ? '✦' : null,
    intent: suggestion.intent,
    oldText: suggestion.replaces,
    newText: suggestion.body,
    canResolve: suggestion.id > 0,
    inline: false,
    markerTitle: `${machine ? '✦ ' : ''}${suggestion.author_name}${suggestion.intent ? ` — ${suggestion.intent}` : ''}`,
    range,
    ...actions,
  }
}

/** The card of a doc-native tracked edit. */
export function inlineItem(
  s: InlineSuggestion,
  docSize: number,
  actions: Actions,
): ReviewableSuggestion {
  const author = s.author || 'Someone'
  return {
    key: `inline-${s.id}`,
    authorName: author,
    chipKind: 'human',
    glyph: '✎',
    intent: 'Suggested edit',
    oldText: s.deletedText || null,
    newText: s.insertedText || null,
    canResolve: true,
    inline: true,
    markerTitle: `✎ ${author} suggested an edit`,
    // Positions come from the marks themselves, never text matching, so
    // duplicated text can't mis-anchor a card.
    range: { from: Math.min(s.from, docSize), to: Math.min(s.to, docSize) },
    ...actions,
  }
}
