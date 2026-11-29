# A document as one view of its page shows it. The preview options mirror what
# that view's editor can do; the caller decides them, and what it may claim.
class DocumentPage
  # The Yjs state rides in the page HTML (base64) so the editor binds an
  # already-populated doc on first paint. Past this size the embed costs more
  # than it saves — a 10 MB blob is 14 MB of HTML before any script runs — so
  # the prop is omitted and the editor takes the SyncChannel handshake path
  # it already uses for a document with no embedded state.
  MAX_EMBEDDED_STATE_BYTES = 1.megabyte

  def initialize(document, editable:, sketch_interactive:)
    @document = document
    @preview_options = { editable:, sketch_interactive: }
  end

  def formattable? = @document.formattable?(**@preview_options)

  # The document as text, for a page that cannot format it.
  def source = @document.current_content.to_s.scrub.tr("\0", "�")

  # The `document` prop. `display_title` is passed when the caller has parsed it.
  def props(seed_granted:, seed_claim:, display_title:)
    content_html = preview_or_source
    yjs_state_b64 = embedded_yjs_state_b64
    @document.slice(:id, :slug, :title, :content_format, :content_generation).merge(
      # Only the client that won the seed claim applies the template; on
      # every other load (every load of a live document) the seed is dead
      # weight the size of the document, so it rides with the grant only.
      seed_content: (@document.seed_content if seed_granted),
      seed_version: @document.updated_at.iso8601(6),
      seed_granted:,
      # Returned with the first seed write; see Document#seed_claim_token.
      seed_claim:,
      seed_author_kind: @document.seed_author_kind,
      seed_author_name: @document.seed_author_name,
      has_state: @document.yjs_state.present?,
      yjs_state_b64:,
      yjs_state_checksum: (@document.yjs_state_checksum if yjs_state_b64),
      # Server-rendered prose for an instant first paint; the live editor
      # swaps in over it once Milkdown binds the hydrated Yjs state. The
      # block count lets the preview adopt the long-document rendering the
      # editor will use, so the two layers keep the same geometry.
      content_html:,
      content_blocks: DocumentPreviewHtml.block_count(content_html),
      # Client-measured render geometry (Mermaid figure heights) persisted
      # from earlier snapshots; the editor pre-sizes its diagram figures from
      # the same hints the preview skeletons used, so neither layer jumps
      # when mermaid finishes rendering.
      render_hints: @document.render_hints || {},
      # First-H1 title derived on the server so the header reads correctly on
      # first paint, before the editor mounts and derives the same title.
      display_title: display_title || @document.display_title
    )
  end

  private

  # An open page keeps its editor, so there the source only fills the preview.
  def preview_or_source
    return @document.preview_html(**@preview_options) if formattable?

    tag = ActionController::Base.helpers.tag
    tag.pre(tag.code(source))
  end

  def embedded_yjs_state_b64
    state = @document.yjs_state
    return nil if state.blank? || state.bytesize > MAX_EMBEDDED_STATE_BYTES

    Base64.strict_encode64(state)
  end
end
