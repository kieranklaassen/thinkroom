import type { Node } from '@milkdown/kit/prose/model'

/**
 * First within-block occurrence of `search` as a doc position range.
 *
 * Maps string offsets through a per-text-child segment table rather than
 * assuming 1 char == 1 position: inline leaf nodes (hard breaks, images)
 * contribute nothing to textContent but occupy a document position each,
 * which would otherwise shift every anchor after them.
 */
export function findTextRange(
  doc: Node,
  search: string | null,
): { from: number; to: number } | null {
  return findTextRanges(doc, search)[0] ?? null
}

export function findTextRanges(doc: Node, search: string | null, overlapping = false): { from: number; to: number }[] {
  if (!search) return []
  const results: { from: number; to: number }[] = []

  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true

    let text = ''
    const segments: { strFrom: number; strTo: number; docFrom: number }[] = []
    node.forEach((child, offset) => {
      if (child.isText && child.text) {
        segments.push({
          strFrom: text.length,
          strTo: text.length + child.text.length,
          docFrom: pos + 1 + offset,
        })
        text += child.text
      }
    })

    let fromIndex = 0
    while (fromIndex <= text.length - search.length) {
      const index = text.indexOf(search, fromIndex)
      if (index === -1) break
      const endIndex = index + search.length
      const startSeg = segments.find((s) => index >= s.strFrom && index < s.strTo)
      const endSeg = segments.find((s) => endIndex > s.strFrom && endIndex <= s.strTo)
      if (startSeg && endSeg) {
        results.push({
          from: startSeg.docFrom + (index - startSeg.strFrom),
          to: endSeg.docFrom + (endIndex - endSeg.strFrom),
        })
      }
      fromIndex = index + (overlapping ? 1 : Math.max(1, search.length))
    }
    return true
  })

  return results
}
