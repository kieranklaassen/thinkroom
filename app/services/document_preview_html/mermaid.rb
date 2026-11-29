class DocumentPreviewHtml
  # How the preview marks, draws and counts Mermaid diagrams, so they occupy
  # the box app/frontend/editor/mermaid.ts gives them.
  module Mermaid
    class << self
      # FNV-1a over UTF-16 code units, matching sourceHash in
      # app/frontend/editor/mermaid.ts so persisted render hints line up with
      # the hashes the editor computes for its diagram figures.
      def source_hash(source)
        hash = source.encode(Encoding::UTF_16LE).unpack("v*").reduce(2_166_136_261) do |acc, unit|
          ((acc ^ unit) * 16_777_619) & 0xFFFFFFFF
        end
        hash.to_s(36)
      end

      # Commonmarker writes the fenced language to a `lang` attribute, which the
      # document sanitizer intentionally drops. Translate only the Mermaid signal
      # to the already-supported data-language attribute before sanitizing so the
      # instant preview can mark diagram blocks without trusting arbitrary HTML.
      def mark_fences(html)
        # The parse/serialize round-trip is pure overhead for the common
        # zero-mermaid document; without the substring the loop can't match.
        return html unless html.match?(/lang="mermaid"/i)

        fragment = DocumentHtml.parse(html)
        mark_pre_elements(fragment)
        fragment.to_html
      end

      # Mermaid: the editor inserts a derived <figure class="mermaid-diagram">
      # BEFORE the source <pre> (which stays in the doc; CSS hides it when the
      # view is not editable). Mirror that exact structure: a loading figure —
      # min-height from the persisted render hint when one exists, so the box is
      # right-sized before mermaid ever runs — followed by the untouched source.
      def replace_pre(pre, hints:, editable:)
        figure = Nokogiri::XML::Node.new("figure", pre.document)
        figure["class"] = "mermaid-diagram"
        figure["data-state"] = "loading"
        figure["aria-label"] = "Mermaid diagram"
        if hints
          code_text = first_code_descendant(pre)&.text.to_s.sub(/\n\z/, "")
          hint = height_hint(code_text, hints)
          figure["style"] = "min-height: #{hint}px" if hint
        end
        status = Nokogiri::XML::Node.new("span", pre.document)
        status["class"] = "mermaid-diagram-status"
        status["role"] = "status"
        status.content = "Rendering diagram…"
        figure << status

        pre.add_previous_sibling(figure)
        pre.remove unless editable
      end

      # An editable preview keeps the Mermaid source <pre> and puts the loading
      # figure beside it (replace_pre), but the editor builds that figure as
      # a widget decoration on the code_block (editor/mermaid.ts) — so the pair
      # is a single block to doc.childCount.
      def widget_figure?(node)
        return false unless node.name == "figure" && node["class"].to_s.split.include?("mermaid-diagram")

        sibling = node.next_element
        sibling&.name == "pre" && sibling["data-language"].to_s.casecmp?("mermaid")
      end

      private

      def mark_pre_elements(parent)
        node = parent.child
        while node
          if node.type == Nokogiri::XML::Node::ELEMENT_NODE
            if node.name == "pre" && node["lang"]&.casecmp?("mermaid")
              node["data-language"] = "mermaid"
            end
            mark_pre_elements(node) if node.child
          end
          node = node.next_sibling
        end
      end

      def first_code_descendant(parent)
        node = parent.child
        while node
          if node.type == Nokogiri::XML::Node::ELEMENT_NODE
            return node if node.name == "code"

            found = first_code_descendant(node)
            return found if found
          end
          node = node.next_sibling
        end
        nil
      end

      def height_hint(source, hints)
        value = hints[source_hash(source)]
        value.is_a?(Integer) && value.positive? ? value : nil
      end
    end
  end
end
