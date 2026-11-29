import type { Node } from '@milkdown/kit/prose/model'

export const normalizeBlockText = (text: string): string => text.replace(/\s+/g, ' ').trim()

export const renderedBlockText = (node: Node): string =>
  normalizeBlockText(node.textBetween(0, node.content.size, ' ', ' '))

export const isListNode = (node: Node): boolean =>
  node.type.name === 'ordered_list' || node.type.name === 'bullet_list'

export interface StructuralRange {
  from: number
  to: number
  kind: 'block' | 'list'
}

/**
 * Contiguous structural windows whose block-separated rendered text matches
 * the agent-facing quote. Top-level windows cover section rewrites; partial
 * list-child windows cover adjacent list items. A nested window containing
 * every list item is excluded because the equivalent outer top-level list
 * range is the replaceable unit that permits changing the list type.
 */
export function findStructuralRanges(doc: Node, searchText: string): StructuralRange[] {
  if (!searchText) return []
  const results: StructuralRange[] = []

  const visit = (parent: Node, contentStart: number) => {
    const blocks: { text: string; from: number; to: number }[] = []
    parent.forEach((child, offset) => {
      const from = contentStart + offset
      if (child.isBlock) {
        blocks.push({
          text: renderedBlockText(child),
          from,
          to: from + child.nodeSize,
        })
      }
      if (child.childCount > 0) visit(child, from + 1)
    })

    const list = isListNode(parent)
    if ((parent !== doc && !list) || blocks.length !== parent.childCount) return

    for (let start = 0; start < blocks.length; start += 1) {
      if (!blocks[start].text) continue
      let text = ''
      for (let end = start; end < blocks.length; end += 1) {
        if (list && start === 0 && end === blocks.length - 1) continue
        text = normalizeBlockText(`${text} ${blocks[end].text}`)
        if (text.length > searchText.length) break
        if (text === searchText && blocks[end].text) {
          results.push({
            from: blocks[start].from,
            to: blocks[end].to,
            kind: list ? 'list' : 'block',
          })
        }
      }
    }
  }

  visit(doc, 0)
  return results
}
