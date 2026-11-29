# Agent-supplied source, normalized for its format, with the create/update
# normalization signal (normalized + warning) computed in one place, so both
# actions report it identically. `parsed` is the parsed Markdown, for the
# response's plain_text to read without parsing again.
SubmittedSource = Data.define(:content, :normalized, :warning, :parsed) do
  # HTML is sanitized to the editable schema; Markdown isn't server-normalized,
  # but an excalidraw fence that fails ThinkroomSketch.parse is silently kept as
  # a dead code block — audit the stored source so the response can report it
  # instead of looking byte-for-byte identical to a recognized sketch.
  # `fallback` seeds the source when no content was supplied (create's
  # DEFAULT_SEED); callers with guaranteed content omit it.
  def self.normalize(format, content, fallback: nil)
    normalization = format == "html" ? HtmlDocumentSanitizer.external(content) : nil
    source = normalization&.content || content || fallback
    parsed = DocumentPlainText.fragment(format:, content: source) unless format == "html"
    sketch_audit = parsed && MarkdownSketchAudit.in(parsed)
    normalized = normalization&.changed? || sketch_audit&.unrecognized? || false
    warning =
      if normalization&.changed?
        "Unsupported HTML was removed or normalized."
      else
        sketch_audit&.warning_message
      end
    new(content: source, normalized:, warning:, parsed:)
  end
end
