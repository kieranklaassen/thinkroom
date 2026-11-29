# Server-rendered HTML for the document's current content, painted instantly on
# page load so the editor frame shows real text before Milkdown finishes its
# async boot. The live editor (hydrated from yjs_state) swaps in over this once
# it is ready; because both render the same content into the same prose styles,
# the swap is seamless. See app/frontend/pages/documents/show.tsx (doc-editor-stack).
#
# Parity contract: every block this preview emits must occupy exactly the box
# the live editor's DOM will occupy, or the swap reads as a flicker/jump.
# The transforms below exist to close measured mismatches:
#   - Commonmarker's "\n" after <br> renders as a phantom line under
#     white-space: break-spaces (ProseMirror emits no such text node).
#   - ProseMirror appends a separator + trailing break line after a block
#     image / trailing hard break / empty paragraph.
#   - The editor wraps tables in the table-block chrome (own typography).
#   - Mermaid fences render as a loading <figure> BEFORE the source <pre>
#     (hidden when not editable), sized from persisted render hints.
#   - Sketches render as the real sketch figure (border/caption/tape) with a
#     server-drawn SVG of the scene — not a gray placeholder.
class DocumentPreviewHtml
  # Rendering a long document's preview (Commonmarker, HtmlDocumentSanitizer,
  # and a single Nokogiri DOM transform pass) is requested on every page load,
  # yet only changes with its inputs. Recent renders stay in a bounded
  # in-process LRU keyed by a digest of every input; uncompressed so a hit is
  # a hash lookup, not an inflate.
  CACHE = ActiveSupport::Cache::MemoryStore.new(size: 64.megabytes, compress: false)
  CACHE_VERSION = 1

  # The preview's parts live in app/services/document_preview_html/; callers
  # use this class.
  private_constant :BlockCount, :ImageDimensions, :Mermaid, :Sketches, :Transformer
  TRAILING_EXEMPT_BLOCKS = BlockCount::TRAILING_EXEMPT_BLOCKS
  WHITESPACE_BLOCK_PARENTS = Transformer::WHITESPACE_BLOCK_PARENTS
  WHITESPACE_BLOCK_PARENTS_SET = Transformer::WHITESPACE_BLOCK_PARENTS_SET
  ALL_WHITESPACE = Transformer::ALL_WHITESPACE
  SIGNED_BLOB_SRC = ImageDimensions::SIGNED_BLOB_SRC

  class << self
    # editable: whether the editor will mount with contenteditable (Edit or
    #   Suggest mode for a writer) — controls Mermaid source visibility.
    # sketch_interactive: whether sketches will be clickable (Edit mode only)
    #   — controls the caption affordance so it doesn't flash at swap.
    # render_hints: Document#render_hints ({"mermaid" => {hash => px}}).
    def call(format:, content:, editable: false, sketch_interactive: false, render_hints: {})
      source = content.to_s
      return "" if source.blank?

      key = cache_key(format:, source:, editable:, sketch_interactive:, render_hints:)
      CACHE.fetch(key) { render(format:, source:, editable:, sketch_interactive:, render_hints:) }
    end

    # Top-level blocks in a rendered preview: the same count the editor sees
    # as doc.childCount, so the server preview and the live editor agree on
    # whether a document is long (editor/long_document.ts). Two structural
    # differences keep the raw element count from matching, and both can flip
    # a document across the threshold on one layer only.
    def block_count(html)
      return 0 if html.blank?

      CACHE.fetch([ "document-preview-blocks", CACHE_VERSION, Digest::SHA256.hexdigest(html) ]) do
        BlockCount.call(DocumentHtml.parse(html))
      end
    end

    def cache_key(format:, source:, editable:, sketch_interactive:, render_hints:)
      [
        "document-preview-html", CACHE_VERSION, format, editable, sketch_interactive,
        Digest::SHA256.hexdigest(source), Digest::SHA256.hexdigest(render_hints.to_json)
      ]
    end

    def mermaid_source_hash(source)
      Mermaid.source_hash(source)
    end

    private

    def render(format:, source:, editable:, sketch_interactive:, render_hints:)
      html = if format == "html"
        source
      else
        # header_ids: nil drops Commonmarker's empty heading anchor (<a class=
        # "anchor">). The live Milkdown editor renders a bare <h1>, so without
        # this the preview's heading is structurally taller and the first
        # paragraph jumps ~30px when the editor swaps in.
        #
        # render.unsafe passes raw HTML through to the sanitizer below instead
        # of dropping it. The editor parses inline HTML (provenance spans,
        # suggestion ins/del) into marks, so a preview that drops those tags
        # loses their tint until the swap — a visible color flash.
        # HtmlDocumentSanitizer remains the security boundary either way.
        rendered = DocumentMarkdown.to_html(
          source,
          options: { render: { unsafe: true }, extension: { header_ids: nil } },
          plugins: { table: true, strikethrough: true, tasklist: true }
        )
        Mermaid.mark_fences(rendered)
      end

      # Security boundary: document content is authored by humans and agents, so
      # it is sanitized before it can reach dangerouslySetInnerHTML on the client.
      sanitized = HtmlDocumentSanitizer.snapshot(html).content
      fragment = DocumentHtml.parse(sanitized)
      hints = render_hints.is_a?(Hash) ? render_hints.fetch("mermaid", {}) : {}
      Transformer.new(format:, editable:, sketch_interactive:, hints:).call(fragment)
      fragment.to_html
    end
  end
end
