import { editorViewCtx, parserCtx, schemaCtx, type Editor } from '@milkdown/kit/core'
import {
  Fragment,
  Slice,
  type MarkType,
  type Node,
  type NodeType,
} from '@milkdown/kit/prose/model'
import { TextSelection } from '@milkdown/kit/prose/state'
import type { SuggestionPayload } from '../../types/payloads'
import { sourceParser, type DocumentFormat } from '../document_format'
import { documentSizeGuardCtx, exceedsDocumentSize } from '../document_size_guard'
import { SKIP_PROVENANCE } from '../provenance'
import { matchQuotedText } from './quote_match'
import { isListNode } from './structural_ranges'

export const listReplacementContent = (parsed: Node, listItemType: NodeType | undefined) => {
  if (parsed.childCount === 1 && parsed.firstChild && isListNode(parsed.firstChild)) {
    return parsed.firstChild.content
  }
  if (!listItemType) return null
  const item = listItemType.createAndFill(null, parsed.content)
  return item ? Fragment.from(item) : null
}

/**
 * Merge an accepted suggestion into the live document. The inserted text
 * carries provenance matching its author kind: machine authors (ai/agent)
 * get `kind: ai, state: pending` so accepted machine prose stays visibly
 * machine prose until a human reviews it; human authors get the same marks
 * the provenance writer applies to typed text (`kind: human, state:
 * verbatim`) — human prose must never inflate the AI percentages or enter
 * the AI review-state machinery (which keys on kind === 'ai').
 *
 * - `replaces` matched inline + single-textblock body → inline replacement
 *   (keeps the surrounding paragraph intact — the typo-fix path)
 * - `replaces` matched as a block window → the whole window is replaced by
 *   the parsed body (section rewrites)
 * - `replaces` matched inline + multi-block body → replaceRange fits the
 *   block content around the matched text
 * - no `replaces` field → inserted after `anchor_text`'s block, else
 *   appended at the end of the document
 * - a missing or ambiguous `replaces` target → no mutation
 *
 * Returns the inserted range so callers can spotlight the merge.
 */
export function applySuggestion(
  editor: Editor,
  suggestion: SuggestionPayload,
  format: DocumentFormat = 'markdown',
): { from: number; to: number } | null {
  let applied: { from: number; to: number } | null = null

  editor.action((ctx) => {
    const view = ctx.get(editorViewCtx)
    const parser = sourceParser(format, ctx.get(parserCtx), ctx.get(schemaCtx))
    const { state } = view
    const markType = state.schema.marks.provenance as MarkType | undefined
    if (!markType) return

    const parsed = parser(suggestion.body)
    if (!parsed || parsed.content.size === 0) return
    const bodyIsInline = parsed.childCount === 1 && Boolean(parsed.firstChild?.isTextblock)

    let tr = state.tr
    let insertFrom: number
    let insertTo: number

    const targetResult = matchQuotedText(state.doc, parser, format, suggestion.replaces)
    if (suggestion.replaces && targetResult.status !== 'matched') return
    const target = targetResult.status === 'matched' ? targetResult.range : null
    if (target && target.kind === 'inline' && bodyIsInline) {
      const inline = parsed.firstChild!.content
      tr = tr.replaceWith(target.from, target.to, inline)
      insertFrom = target.from
      insertTo = target.from + inline.size
    } else if (target && target.kind === 'list') {
      const replacement = listReplacementContent(parsed, state.schema.nodes.list_item)
      if (!replacement) return
      tr = tr.replaceWith(target.from, target.to, replacement)
      insertFrom = target.from
      insertTo = target.from + replacement.size
    } else if (target && target.kind === 'block') {
      tr = tr.replaceWith(target.from, target.to, parsed.content)
      insertFrom = target.from
      insertTo = target.from + parsed.content.size
    } else if (target) {
      // Inline match, block-shaped body: let replaceRange grow the cut to
      // fit block content (covers-whole-block matches replace the block).
      tr = tr.replaceRange(target.from, target.to, new Slice(parsed.content, 0, 0))
      insertFrom = tr.mapping.map(target.from, -1)
      insertTo = tr.mapping.map(target.to, 1)
    } else {
      const anchorResult = matchQuotedText(state.doc, parser, format, suggestion.anchor_text)
      const anchorRange = anchorResult.status === 'matched' ? anchorResult.range : null
      let insertPos = state.doc.content.size
      if (anchorRange) {
        // Block matches already end at a top-level boundary; inline matches
        // resolve to the end of their enclosing top-level block.
        const $anchor = state.doc.resolve(anchorRange.to)
        insertPos = $anchor.depth >= 1 ? $anchor.after(1) : anchorRange.to
      }
      tr = tr.insert(insertPos, parsed.content)
      insertFrom = insertPos
      insertTo = insertPos + parsed.content.size
    }

    const human = suggestion.author_kind === 'human'
    tr = tr.addMark(
      insertFrom,
      insertTo,
      markType.create(
        human
          ? { kind: 'human', author: suggestion.author_name, state: 'verbatim' }
          : { kind: 'ai', author: suggestion.author_name, state: 'pending' },
      ),
    )
    tr.setMeta(SKIP_PROVENANCE, true)
    tr.setSelection(TextSelection.near(tr.doc.resolve(insertTo)))
    tr.scrollIntoView()
    // The size guard would drop this dispatch silently and the caller would
    // record a merge that never landed; refuse here so it can reopen instead.
    if (exceedsDocumentSize(tr, state, ctx.get(documentSizeGuardCtx.key).limit)) return
    view.dispatch(tr)
    applied = { from: insertFrom, to: insertTo }
  })

  return applied
}
