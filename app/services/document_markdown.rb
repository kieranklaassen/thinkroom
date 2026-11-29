# frozen_string_literal: true

# The one render of document Markdown. A document with very many addresses, or
# very many links in one line, shows the bare ones as text; written links stay
# links. One with very large tables shows its tables as text.
class DocumentMarkdown
  ADDRESS = /@|&(?:commat|#0*64|#x0*40);/in
  MAX_ADDRESSES = 200
  LINK = %r{www\.|://}n
  MAX_LINK_TEXT = 100_000_000
  MAX_COLUMNS = 1_000
  MAX_CELLS = 20_000
  # Bytes a delimiter row's text ends with.
  DELIMITER_END = "|: \t\v\f-".bytes.freeze
  # GFM disallowed raw HTML tags (removed from comrak in 0.56.0). Escaping them
  # before HTML5 parsing keeps raw-text/script tags from swallowing or corrupting
  # the rest of an unsafe preview render; HtmlDocumentSanitizer stays the boundary.
  TAGFILTER = %r{<(?=/?(?:title|textarea|style|xmp|iframe|noembed|noframes|script|plaintext)(?:[\t\n\f\r />]|\z))}i

  class << self
    def to_html(source, options: {}, plugins:)
      bytes = source.b
      off = {}
      off[:autolink] = false if crowded?(bytes)
      off[:table] = false if large_tables?(bytes)
      options = options.merge(extension: { **options[:extension], **off }) if off.any?
      html = Commonmarker.to_html(source, options:, plugins:)
      options.dig(:render, :unsafe) ? html.gsub(TAGFILTER, "&lt;") : html
    rescue Commonmarker::NestingDepthExceededError
      raise DocumentHtml::TooComplex
    end

    private

    def crowded?(source) = many_addresses?(source) || much_link_text?(source)

    def many_addresses?(source)
      position = -1
      (MAX_ADDRESSES + 1).times.all? { position = source.byteindex(ADDRESS, position + 1) }
    end

    def much_link_text?(source)
      return false if longest_line(source) * most_parts(source) <= MAX_LINK_TEXT

      source.each_line.sum { |line| line.bytesize * parts(line) } > MAX_LINK_TEXT
    end

    def longest_line(source)
      longest = start = 0
      while (stop = source.byteindex("\n", start))
        longest = [ longest, stop + 1 - start ].max
        start = stop + 1
      end
      [ longest, source.bytesize - start ].max
    end

    # At least the parts of all lines together, from bytes each part needs.
    def most_parts(source) = source.count("@&:)") + (source.count("w") / 3)

    def parts(line)
      addresses = links = 0
      line.scan(ADDRESS) { addresses += 1 }
      line.scan(LINK) { links += 1 }
      addresses + links + (links.zero? ? 0 : line.count(")"))
    end

    # Every row counts as full: a short one is filled up.
    def large_tables?(source)
      return false unless source.include?("-")

      source = source.gsub(/\r\n?/n, "\n") if source.include?("\r")
      columns = cells = 0
      source.each_line.any? do |line|
        if line.include?("-")
          columns = [ columns, delimited_columns(line) ].max
        elsif columns.positive? && line.match?(/\A[ \t]*\n?\z/n)
          columns = 0
        end
        cells += columns
        columns > MAX_COLUMNS || cells > MAX_CELLS
      end
    end

    # A delimiter row has one run of dashes for each column, up to the line's end,
    # and a pipe between two columns.
    def delimited_columns(line)
      return 0 unless DELIMITER_END.include?(line.getbyte(line.end_with?("\n") ? -2 : -1))

      before = line.rindex(/[^|: \t\v\f\n-]/n)
      delimiters = line.byteslice((before ? before + 1 : 0)..)
      [ delimiters.squeeze("-").count("-"), delimiters.count("|") + 1 ].min
    end
  end
end
