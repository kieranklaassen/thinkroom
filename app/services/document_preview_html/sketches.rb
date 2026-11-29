class DocumentPreviewHtml
  module Sketches
    class << self
      # Replace each sketch with the same figure the live node view builds
      # (SketchPreview.figure) so first paint shows the actual drawing and the
      # editor's identical figure swaps in with zero shift. Runs post-sanitize;
      # every scene passes ThinkroomSketch validation (element types, colors,
      # points) before anything is rendered, and unrecognized payloads keep
      # their sanitized code-block/figure form.
      def replace_figure(node, interactive:)
        return false unless node.key?("data-thinkroom-sketch")

        parsed = ThinkroomSketch.parse(
          node["data-scene"],
          description: node["data-description"],
          format_version: node["data-format-version"],
          id: node["data-sketch-id"].to_s,
          height: node["data-sketch-height"]
        )
        return false unless parsed

        node.replace(SketchPreview.figure(node.document, parsed, interactive:))
        true
      end

      # The excalidraw fence sanitizes down to <pre><code>{scene json}</code></pre>
      # (the lang hint is dropped), so the JSON payload itself is the signal.
      def replace_fence(pre, interactive:)
        child = pre.child
        while child
          if child.type == Nokogiri::XML::Node::ELEMENT_NODE && child.name == "code"
            code_text = child.text
            if code_text.lstrip.start_with?("{")
              parsed = ThinkroomSketch.parse_markdown_fence(code_text)
              if parsed
                pre.replace(SketchPreview.figure(pre.document, parsed, interactive:))
                return true
              end
            end
          end
          child = child.next_sibling
        end
        false
      end
    end
  end
end
