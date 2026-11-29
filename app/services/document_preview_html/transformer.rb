class DocumentPreviewHtml
  # Single-pass DOM transformer combining inter-block whitespace collapsing,
  # <br>\n stripping, ProseMirror trailing breaks, table-block wrapping,
  # sketch rendering, Mermaid loading figures, and Active Storage image
  # dimension annotation.
  class Transformer
    # Block containers whose children are block elements; the whitespace between
    # those children is the markdown renderer's pretty-printing, never content.
    WHITESPACE_BLOCK_PARENTS = %w[
      ul ol li blockquote table thead tbody tr figure dl
    ].freeze
    WHITESPACE_BLOCK_PARENTS_SET = WHITESPACE_BLOCK_PARENTS.to_set.freeze
    ALL_WHITESPACE = /\A\s*\z/

    def initialize(format:, editable:, sketch_interactive:, hints:)
      @is_html = format == "html"
      @editable = editable
      @sketch_interactive = sketch_interactive
      @hints = hints.is_a?(Hash) && hints.any? ? hints : nil
      @image_targets = []
    end

    def call(fragment)
      transform_children(fragment, true, false)
      ImageDimensions.annotate(@image_targets)
      fragment
    end

    private

    def transform_children(parent, collapse_whitespace, in_table)
      node = parent.child
      while node
        next_node = node.next_sibling
        type = node.type

        if type == Nokogiri::XML::Node::TEXT_NODE
          node.remove if collapse_whitespace && node.content.match?(ALL_WHITESPACE)
        elsif type == Nokogiri::XML::Node::ELEMENT_NODE
          # Dispatched here rather than in a method: the walk is hot enough
          # that a call per element shows.
          name = node.name
          case name
          when "br"
            next_node = collapse_break_newline(node, next_node)
          when "img"
            collect_image_target(node)
          when "p"
            transform_children(node, false, in_table) if node.child
            add_trailing_break(node)
          when "table"
            transform_children(node, true, true) if node.child
            wrap_table(node) unless in_table
          when "figure"
            transform_figure(node, in_table)
          when "pre"
            transform_pre(node, in_table)
          else
            transform_children(node, WHITESPACE_BLOCK_PARENTS_SET.include?(name), in_table) if node.child
          end
        end

        node = next_node
      end
    end

    def transform_figure(figure, in_table)
      return if @is_html && Sketches.replace_figure(figure, interactive: @sketch_interactive)

      transform_children(figure, true, in_table) if figure.child
    end

    def transform_pre(pre, in_table)
      return if !@is_html && Sketches.replace_fence(pre, interactive: @sketch_interactive)

      mermaid = pre["data-language"] == "mermaid"
      # A Mermaid source that is about to be removed needs no transform.
      transform_children(pre, false, in_table) if (!mermaid || @editable) && pre.child
      Mermaid.replace_pre(pre, hints: @hints, editable: @editable) if mermaid
    end

    # Commonmarker renders soft/hard line breaks as "<br>\n" — the literal
    # newline is a second forced break under white-space: break-spaces, so
    # every line break made the preview one full line taller than the editor
    # (which emits a bare <br>). Strip exactly one newline after each <br>.
    def collapse_break_newline(br, next_node)
      sibling = br.next_sibling
      return next_node unless sibling&.type == Nokogiri::XML::Node::TEXT_NODE

      content = sibling.content
      return next_node unless content.start_with?("\n")

      if content.bytesize == 1
        after = sibling.next_sibling
        sibling.remove
        after
      else
        sibling.content = content.byteslice(1..)
        next_node
      end
    end

    # ProseMirror renders a separator + trailing break after a textblock that
    # ends in a non-text inline (a block image), after a trailing hard break,
    # and inside empty paragraphs — each adds one line box the plain HTML
    # doesn't have. Replicate the exact DOM so both layers wrap identically.
    def add_trailing_break(paragraph)
      last = nil
      child = paragraph.child
      while child
        last = child unless child.type == Nokogiri::XML::Node::TEXT_NODE && child.content.empty?
        child = child.next_sibling
      end

      if last.nil?
        paragraph << trailing_break(paragraph.document)
      elsif last.type == Nokogiri::XML::Node::ELEMENT_NODE
        case last.name
        when "img"
          separator = Nokogiri::XML::Node.new("img", paragraph.document)
          separator["class"] = "ProseMirror-separator"
          separator["alt"] = ""
          paragraph << separator
          paragraph << trailing_break(paragraph.document)
        when "br"
          paragraph << trailing_break(paragraph.document)
        end
      end
    end

    def trailing_break(document)
      br = Nokogiri::XML::Node.new("br", document)
      br["class"] = "ProseMirror-trailingBreak"
      br
    end

    def collect_image_target(img)
      signed_id = ImageDimensions.signed_id(img)
      @image_targets << [ img, signed_id ] if signed_id
    end

    # The editor renders every table inside the table-block chrome, whose
    # typography (UI font at 0.875em, own cell padding) makes it ~90px taller
    # than a bare prose table. Give the preview the same wrapper so the boxes
    # match; the chrome's interactive handles only appear in the live editor.
    def wrap_table(table)
      block = Nokogiri::XML::Node.new("div", table.document)
      block["class"] = "milkdown-table-block"
      wrapper = Nokogiri::XML::Node.new("div", table.document)
      wrapper["class"] = "table-wrapper"
      table.replace(block)
      block << wrapper
      wrapper << table
    end
  end
end
