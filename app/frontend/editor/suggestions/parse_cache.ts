import type { Node } from '@milkdown/kit/prose/model'
import type { SourceParser } from '../document_format'

// Parsing a quote is deterministic for a given source string, and the margin
// measure pass re-matches every suggestion on each document change — caching
// makes the per-keystroke cost a Map lookup instead of a markdown parse.
// Cached nodes are only read for textContent/shape, so a cache entry from a
// torn-down editor's schema is still valid data.
const PARSE_CACHE_MAX = 200
const parseCache = new Map<string, Node | null>()

export const parseQuote = (parser: SourceParser, cacheScope: string, search: string): Node | null => {
  const cacheKey = `${cacheScope}\u0000${search}`
  const cached = parseCache.get(cacheKey)
  if (cached !== undefined) return cached
  let parsed: Node | null
  try {
    parsed = parser(search) ?? null
  } catch {
    parsed = null
  }
  if (parseCache.size >= PARSE_CACHE_MAX) {
    const oldest = parseCache.keys().next().value
    if (oldest !== undefined) parseCache.delete(oldest)
  }
  parseCache.set(cacheKey, parsed)
  return parsed
}
