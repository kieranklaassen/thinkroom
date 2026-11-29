require "uri"

class HtmlDocumentSanitizer
  Result = Data.define(:content, :changed?)

  TAGS = %w[
    p h1 h2 h3 h4 h5 h6 blockquote pre code br hr
    ul ol li strong b em i s del a img
    table thead tbody tr th td span ins figure figcaption
  ].freeze

  ATTRIBUTES = %w[
    href title src alt start style colspan rowspan colwidth
    data-language data-item-type data-label data-list-type data-spread data-checked
    data-is-header data-provenance data-kind data-author data-state data-suggestion-id
    data-thinkroom-sketch data-sketch-id data-sketch-height data-scene data-description data-format-version
    data-highlighter data-color
  ].freeze

  PROVENANCE_KINDS = %w[human ai].freeze
  PROVENANCE_STATES = %w[verbatim pending reviewed endorsed].freeze
  ACTIVE_STORAGE_PATH = %r{
    \A/rails/active_storage/
    (?:
      blobs/(?:redirect|proxy)|
      representations/(?:redirect|proxy)|
      disk
    )/
  }x.freeze
  ALIGNMENT = /\A\s*text-align:\s*(left|center|right)\s*;?\s*\z/i
  MAX_AUTHOR_LENGTH = 255
  MAX_SUGGESTION_ID_LENGTH = 255
  DROP_WITH_CONTENT = %w[script style iframe object embed template svg math].freeze
  # The same elements by local name: svg and math have a namespace. The test is
  # Nokogiri's own because local-name() copies the name at every comparison.
  DROPPED = "descendant::*[#{DROP_WITH_CONTENT.map { |name| "nokogiri-builtin:local-name-is('#{name}')" }.join(" or ")}]".freeze
  # All that is left to clean once the tags are safe.
  CLEANABLE = "descendant::*[@* or local-name()='img']".freeze
  PROVENANCE_ATTRIBUTES = %w[data-provenance data-kind data-author data-state].freeze
  SUGGESTION_ATTRIBUTES = %w[data-suggestion-id data-author].freeze
  SKETCH_ATTRIBUTES = %w[
    data-thinkroom-sketch data-sketch-id data-sketch-height data-scene data-description data-format-version
  ].freeze
  HIGHLIGHTER_ATTRIBUTES = %w[data-highlighter data-color].freeze
  THINKROOM_ATTRIBUTES = (
    PROVENANCE_ATTRIBUTES + SUGGESTION_ATTRIBUTES + SKETCH_ATTRIBUTES + HIGHLIGHTER_ATTRIBUTES
  ).uniq.freeze
  EXTERNAL_ATTRIBUTES = (ATTRIBUTES - THINKROOM_ATTRIBUTES).freeze

  class << self
    def external(source)
      DocumentHtml.within_limits { sanitize(source, trusted_metadata: false) }
    end

    def snapshot(source)
      DocumentHtml.within_limits { sanitize(source, trusted_metadata: true) }
    end

    private

    def sanitize(source, trusted_metadata:)
      original = source.to_s
      source_fragment = DocumentHtml.parse(original)
      source_fragment.xpath(DROPPED, DocumentPlainText::NO_NAMESPACES).remove
      sanitized = Rails::HTML5::SafeListSanitizer.new.sanitize(
        source_fragment.to_html,
        tags: TAGS,
        attributes: ATTRIBUTES
      ).to_s

      fragment = DocumentHtml.parse(sanitized)
      fragment.xpath(CLEANABLE, DocumentPlainText::NO_NAMESPACES).each do |node|
        sanitize_style(node)
        sanitize_image(node)
        sanitize_thinkroom_metadata(node, trusted: trusted_metadata)
      end

      content = fragment.to_html
      Result.new(content:, changed?: content != original)
    end

    def sanitize_style(node)
      style = node["style"]
      return unless style

      if %w[td th].include?(node.name) && (match = ALIGNMENT.match(style))
        node["style"] = "text-align: #{match[1].downcase}"
      else
        node.remove_attribute("style")
      end
    end

    def sanitize_image(node)
      return unless node.name == "img"

      node.remove unless valid_active_storage_src?(node["src"])
    end

    def sanitize_thinkroom_metadata(node, trusted:)
      # Most elements carry none of these: nothing to strip or restore.
      return if THINKROOM_ATTRIBUTES.none? { |attribute| node.key?(attribute) }

      metadata = THINKROOM_ATTRIBUTES.to_h { |attribute| [ attribute, node[attribute] ] }
      strip_thinkroom_metadata(node)
      return unless trusted

      restore_provenance(node, metadata) if valid_provenance?(node, metadata)
      restore_suggestion(node, metadata) if valid_suggestion?(node, metadata)
      restore_sketch(node, metadata) if valid_sketch?(node, metadata)
      restore_highlighter(node, metadata) if valid_highlighter?(node, metadata)
    end

    def valid_active_storage_src?(source)
      source = source.to_s
      return false if source.blank? || source.include?("\\") || source.match?(/%(?:2f|5c)/i)

      uri = URI.parse(source)
      return false if uri.scheme || uri.host || uri.userinfo || uri.query || uri.fragment

      decoded_path = URI::DEFAULT_PARSER.unescape(uri.path.to_s)
      return false if decoded_path.split("/").any? { |segment| %w[. ..].include?(segment) }

      decoded_path.match?(ACTIVE_STORAGE_PATH)
    rescue URI::InvalidURIError
      false
    end

    def valid_provenance?(node, metadata)
      node.name == "span" &&
        !metadata["data-provenance"].nil? &&
        PROVENANCE_KINDS.include?(metadata["data-kind"]) &&
        PROVENANCE_STATES.include?(metadata["data-state"]) &&
        metadata["data-author"].to_s.length <= MAX_AUTHOR_LENGTH
    end

    def restore_provenance(node, metadata)
      node["data-provenance"] = ""
      node["data-kind"] = metadata["data-kind"]
      node["data-author"] = metadata["data-author"].to_s
      node["data-state"] = metadata["data-state"]
    end

    def valid_suggestion?(node, metadata)
      suggestion_id = metadata["data-suggestion-id"].to_s
      %w[ins del].include?(node.name) &&
        suggestion_id.present? &&
        suggestion_id.length <= MAX_SUGGESTION_ID_LENGTH &&
        metadata["data-author"].to_s.length <= MAX_AUTHOR_LENGTH
    end

    def restore_suggestion(node, metadata)
      node["data-suggestion-id"] = metadata["data-suggestion-id"]
      node["data-author"] = metadata["data-author"].to_s
    end

    def valid_sketch?(node, metadata)
      return false unless node.name == "figure" && !metadata["data-thinkroom-sketch"].nil?
      return false unless metadata["data-sketch-id"].to_s.match?(/\A[a-zA-Z0-9_-]{1,100}\z/)
      height = metadata["data-sketch-height"].to_s
      return false if height.present? && !height.match?(/\A(?:1[89]\d|[2-9]\d{2}|1[01]\d{2}|1200)\z/)

      ThinkroomSketch.parse(
        metadata["data-scene"],
        description: metadata["data-description"],
        format_version: metadata["data-format-version"]
      ).present?
    end

    def restore_sketch(node, metadata)
      SKETCH_ATTRIBUTES.each do |attribute|
        node[attribute] = metadata[attribute].to_s
      end
      node["data-thinkroom-sketch"] = ""
      node["data-format-version"] = ThinkroomSketch::FORMAT_VERSION.to_s
    end

    def valid_highlighter?(node, metadata)
      node.name == "span" &&
        !metadata["data-highlighter"].nil? &&
        HighlightPalette::COLOR_IDS.include?(metadata["data-color"])
    end

    def restore_highlighter(node, metadata)
      node["data-highlighter"] = ""
      node["data-color"] = metadata["data-color"]
    end

    def strip_thinkroom_metadata(node)
      THINKROOM_ATTRIBUTES.each { |attribute| node.remove_attribute(attribute) }
    end
  end
end
