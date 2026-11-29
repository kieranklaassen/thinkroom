import { editorViewCtx, parserCtx, schemaCtx, type Editor } from '@milkdown/kit/core'
import type { Node } from '@milkdown/kit/prose/model'
import type { SuggestionPayload } from '../../types/payloads'
import { sourceParser, type DocumentFormat } from '../document_format'
import { listReplacementContent } from './apply'
import { matchQuotedText } from './quote_match'

export type SuggestionApplicability =
  | { ok: true }
  | { ok: false; reason: 'ambiguous' | 'empty' | 'missing' }

export function suggestionApplicability(
  editor: Editor,
  suggestion: SuggestionPayload,
  format: DocumentFormat,
): SuggestionApplicability {
  return editor.action((ctx) => {
    const view = ctx.get(editorViewCtx)
    const parser = sourceParser(format, ctx.get(parserCtx), ctx.get(schemaCtx))
    let parsed: Node | undefined
    try {
      parsed = parser(suggestion.body)
    } catch {
      return { ok: false, reason: 'empty' }
    }
    if (!parsed || parsed.content.size === 0) return { ok: false, reason: 'empty' }

    if (suggestion.replaces) {
      const match = matchQuotedText(view.state.doc, parser, format, suggestion.replaces)
      if (match.status === 'ambiguous') return { ok: false, reason: 'ambiguous' }
      if (match.status === 'missing') return { ok: false, reason: 'missing' }
      if (
        match.range.kind === 'list' &&
        !listReplacementContent(parsed, view.state.schema.nodes.list_item)
      ) {
        return { ok: false, reason: 'empty' }
      }
    }
    return { ok: true }
  })
}
