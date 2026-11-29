# How a document reads: its text, its title, and the HTML painted before the
# editor mounts.
module Document::Rendering
  # A write renders its new source more than once (auto-rejecting suggestions,
  # then the response), so this instance keeps the text of the last source it
  # rendered and reuses it only for that exact source.
  def plain_text(content = current_content)
    key = [ content_format, content ]
    unless @plain_text && @plain_text_key == key
      fragment = @parsed_source[1] if @parsed_source && @parsed_source[0] == content
      fragment ||= DocumentPlainText.readable(format: content_format, content:)
      @plain_text = DocumentPlainText.text(fragment, format: content_format).freeze
      @plain_text_key = [ content_format, content.dup ]
      @parsed_source = nil # reading the text replaced the fragment's sketches
    end
    @plain_text
  end

  # Hands over a source the caller has already parsed
  # (DocumentPlainText.fragment in this document's format).
  def use_parsed_source(source, fragment)
    @parsed_source = [ source, fragment ]
  end

  # Sanitized HTML of the current content, painted on first load so the editor
  # frame shows real text before Milkdown finishes binding the hydrated state.
  # `editable`/`sketch_interactive` describe the editor the viewer is about to
  # get, so mode-dependent chrome (Mermaid source, sketch caption affordance)
  # is identical on both sides of the preview → editor swap.
  def preview_html(editable: false, sketch_interactive: false)
    DocumentPreviewHtml.call(
      format: content_format,
      content: current_content,
      editable:,
      sketch_interactive:,
      render_hints: render_hints || {}
    )
  end

  # False when the content is too complex to format; its page is the source.
  def formattable?(**preview_options)
    DocumentPreviewHtml.block_count(preview_html(**preview_options))
    true
  rescue DocumentHtml::TooComplex
    false
  end

  # The title to show before the editor mounts. The editor derives the header
  # title from the document's first H1; deriving the same thing here means the
  # header reads correctly on first paint instead of flashing the stored title.
  def display_title
    content = current_content
    return title if content.blank?

    DocumentTitle.in(DocumentPlainText.readable(format: content_format, content:)).presence || title
  end

  # Markdown source without provenance span or suggestion-mark markup — the
  # human-readable export. Suggestion tags unwrap keeping content: pending
  # insertions are in the doc, pending deletions are still in the doc until
  # accepted (document-as-is view). Paired-capture so semantic <ins>/<del>
  # without data-suggestion-id are left untouched.
  def plain_markdown
    content_markdown.to_s
      .gsub(/<span data-provenance[^>]*>/, "")
      .gsub(/<span data-highlighter[^>]*>/, "")
      .gsub("</span>", "")
      .gsub(%r{<(ins|del)\s+data-suggestion-id[^>]*>(.*?)</\1>}m, '\2')
  end
end
