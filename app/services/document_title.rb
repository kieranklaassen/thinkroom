require "strscan"

class DocumentTitle
  MAX_LENGTH = 255

  # A start or end tag, without the elements that have no end tag.
  NESTING_TAG = %r{<(?:/|(?!(?:br|hr|img|input)\b)[a-z])}
  END_TAG = "/".ord
  # Far below the parser's own limit (Nokogiri::Gumbo::DEFAULT_MAX_TREE_DEPTH).
  MAX_SHALLOW_DEPTH = 100

  class << self
    def call(format:, content:)
      return self.in(DocumentPlainText.fragment(format:, content:)) if format == "html"

      html = DocumentPlainText.markdown_html(content)
      self.in(DocumentHtml.parse(shallow?(html) ? first_heading(html) : html))
    end

    # The title in an already parsed source (DocumentPlainText.fragment).
    def in(fragment)
      fragment.at_xpath(".//h1", DocumentPlainText::NO_NAMESPACES)
        &.text
        &.squish
        &.first(MAX_LENGTH)
        &.presence
    end

    private

    # Rendered Markdown has no raw HTML: its tags are the renderer's own, and the
    # first heading reads the same without what surrounds it.
    def first_heading(html)
      start = html.byteindex("<h1")
      stop = html.byteindex("</h1>", start) if start
      stop ? html.byteslice(start...stop) : ""
    end

    # True when a parse of the whole could not be refused for its depth, so that
    # reading only a part of it accepts nothing more.
    def shallow?(html)
      scanner = StringScanner.new(html)
      depth = 0
      while scanner.skip_until(NESTING_TAG)
        depth += html.getbyte(scanner.pos - 1) == END_TAG ? -1 : 1
        return false unless depth.between?(0, MAX_SHALLOW_DEPTH)
      end
      depth.zero?
    end
  end
end
