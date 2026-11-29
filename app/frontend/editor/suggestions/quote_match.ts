import type { Node } from '@milkdown/kit/prose/model'
import type { SourceParser } from '../document_format'
import { parseQuote } from './parse_cache'
import {
  findStructuralRanges,
  normalizeBlockText,
  renderedBlockText,
  type StructuralRange,
} from './structural_ranges'
import { findTextRanges } from './text_ranges'

interface MatchedRange {
  from: number
  to: number
  /** Inline text, top-level blocks, or a partial window of sibling list items. */
  kind: 'inline' | 'block' | 'list'
}

type MatchResult =
  | { status: 'matched'; range: MatchedRange }
  | { status: 'ambiguous' }
  | { status: 'missing' }

const uniqueMatch = (
  ranges: { from: number; to: number }[],
  kind: MatchedRange['kind'],
): MatchResult => {
  if (ranges.length === 0) return { status: 'missing' }
  if (ranges.length > 1) return { status: 'ambiguous' }
  return { status: 'matched', range: { ...ranges[0], kind } }
}

const uniqueStructuralMatch = (ranges: StructuralRange[]): MatchResult => {
  if (ranges.length === 0) return { status: 'missing' }
  if (ranges.length > 1) return { status: 'ambiguous' }
  return { status: 'matched', range: ranges[0] }
}

/**
 * Locate suggestion-quoted text in the document. Agents quote the markdown
 * SOURCE they read from the API (`### Heading`, `**bold**`, `\~` escapes),
 * but the document only contains rendered text — so a raw string search is
 * tried first (fast path for plain-text quotes), then the quote is parsed
 * through the same Milkdown parser as the body and matched by rendered
 * text: block-sequence-wise for blocky quotes, inline for short ones.
 * Without this, "replace" silently degraded to "insert-after" and content
 * duplicated (the J3YVc161mb double-outline incident).
 */
export function matchQuotedText(
  doc: Node,
  parser: SourceParser,
  cacheScope: string,
  search: string | null,
): MatchResult {
  if (!search) return { status: 'missing' }

  const raw = uniqueMatch(findTextRanges(doc, search), 'inline')
  if (raw.status !== 'missing') return raw

  const parsed = parseQuote(parser, cacheScope, search)
  if (!parsed || parsed.content.size === 0) return { status: 'missing' }

  const block = uniqueStructuralMatch(
    findStructuralRanges(doc, renderedBlockText(parsed)),
  )
  if (block.status !== 'missing') return block

  // Source-styled inline quote (e.g. `**Date:** 2026` or `<strong>Date:</strong>`)
  // inside a larger
  // paragraph: match its rendered text within a single block.
  if (parsed.childCount === 1 && parsed.firstChild?.isTextblock) {
    return uniqueMatch(
      findTextRanges(doc, normalizeBlockText(parsed.firstChild.textContent)),
      'inline',
    )
  }
  return { status: 'missing' }
}

/**
 * Where a suggestion's quoted text (replaces, else anchor) lives in the
 * doc — for margin-card placement and jump-to-anchor. Same matcher accept
 * uses, so cards anchor correctly for markdown-quoting suggestions instead
 * of stacking at the document top.
 */
export function findSuggestionTarget(
  doc: Node,
  parser: SourceParser,
  search: string | null,
  cacheScope = 'markdown',
): { from: number; to: number } | null {
  const match = matchQuotedText(doc, parser, cacheScope, search)
  return match.status === 'matched'
    ? { from: match.range.from, to: match.range.to }
    : null
}
