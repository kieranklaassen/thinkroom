class DocumentPreviewHtml
  # Top-level blocks as the editor's doc.childCount sees them: see
  # DocumentPreviewHtml.block_count.
  module BlockCount
    # Milkdown's trailing plugin appends an empty paragraph whenever the last
    # block is neither a paragraph nor a heading, so the editor holds one block
    # more than the preview emitted.
    TRAILING_EXEMPT_BLOCKS = %w[p h1 h2 h3 h4 h5 h6].freeze

    class << self
      def call(fragment)
        count = 0
        last = nil
        node = fragment.first_element_child
        while node
          count += 1 unless Mermaid.widget_figure?(node)
          last = node
          node = node.next_element
        end
        count += 1 if trailing_paragraph?(last)
        count
      end

      private

      def trailing_paragraph?(last_child)
        last_child.present? && TRAILING_EXEMPT_BLOCKS.exclude?(last_child.name)
      end
    end
  end
end
