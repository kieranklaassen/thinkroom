class DocumentPlainText
  BLOCK_SEPARATOR = " "
  # The canonical Commonmarker plugin set for rendering document markdown to the
  # text projection agents read. MarkdownSketchAudit renders with the same set
  # so its create-time recognition signal matches what this projection produces.
  MARKDOWN_PLUGINS = { table: true, strikethrough: true, tasklist: true }.freeze

  # Whitespace that is not a single space already.
  WHITESPACE_RUN = /[[:space:]&&[^ ]][[:space:]]*| [[:space:]]+/

  # Given to every query of a fragment: without it, the query first reads the
  # namespaces of every top-level block.
  NO_NAMESPACES = {}.freeze

  # A CSS search would start over at every top-level block, and a path that
  # starts with ".//" would miss a top-level one.
  MARKDOWN_SKETCHES = "descendant::pre[@lang='excalidraw']/code".freeze
  HTML_SKETCHES = "descendant::*[@data-thinkroom-sketch][local-name()='figure']".freeze

  class << self
    def call(format:, content:)
      text(readable(format:, content:), format:)
    end

    # The parsed source. A caller that needs both the title and the text parses
    # once and reads the title (DocumentTitle.in) before the text, which
    # replaces sketches in place.
    def fragment(format:, content:)
      DocumentHtml.parse(format == "html" ? utf8(content) : markdown_html(content))
    end

    # Nothing that reads this needs heading ids.
    def markdown_html(content)
      DocumentMarkdown.to_html(utf8(content), options: { extension: { header_ids: nil } }, plugins: MARKDOWN_PLUGINS)
    end

    # For readers: a source too complex to parse is one text, itself, with no
    # title and no sketches.
    def readable(format:, content:)
      fragment(format:, content:)
    rescue DocumentHtml::TooComplex
      source = content.to_s.scrub.tr("\0", "\uFFFD")
      DocumentHtml.parse("").tap { |fragment| fragment << Nokogiri::XML::Text.new(source, fragment.document) }
    end

    # With `at_least`, reading may stop once the result has that many
    # characters; the result is then a prefix of the full text.
    def text(fragment, format:, at_least: nil)
      replace_sketches(fragment, format:)

      pieces = []
      collected = 0
      enough = at_least
      fragment.xpath(".//text()", NO_NAMESPACES).each do |node|
        piece = node.text
        pieces << piece
        next unless at_least

        collected += piece.length
        next if collected < enough

        text = normalize(pieces)
        return text if text.length >= at_least

        # Whitespace collapsed below the target: read as much again.
        enough = collected * 2
      end
      normalize(pieces)
    end

    private

    def utf8(content)
      content.to_s.encode(Encoding::UTF_8, invalid: :replace, undef: :replace, replace: "�")
    end

    def normalize(pieces)
      # String#squish, without replacing each single space by itself.
      text = pieces.join(BLOCK_SEPARATOR)
      text.gsub!(WHITESPACE_RUN, " ")
      text.strip!
      text.gsub(/ ([.,;:!?])/, '\1')
    end

    def replace_sketches(fragment, format:)
      if format == "html"
        fragment.xpath(HTML_SKETCHES, NO_NAMESPACES).each do |node|
          replace_with_semantics(
            node,
            scene: node["data-scene"],
            description: node["data-description"],
            format_version: node["data-format-version"]
          )
        end
      else
        fragment.xpath(MARKDOWN_SKETCHES, NO_NAMESPACES).each do |node|
          # A malformed body (unparseable, non-Hash, missing scene, or a value
          # that can't be re-encoded) returns nil and is left visible instead of
          # raising — the same outcome MarkdownSketchAudit reports as unrecognized.
          parsed = ThinkroomSketch.parse_markdown_fence(node.text)
          node.parent.replace(Nokogiri::XML::Text.new(parsed.semantic_text, node.parent.document)) if parsed
        end
      end
    end

    def replace_with_semantics(node, scene:, description:, format_version:)
      parsed = ThinkroomSketch.parse(scene, description:, format_version:)
      node.replace(Nokogiri::XML::Text.new(parsed.semantic_text, node.document)) if parsed
    end
  end
end
