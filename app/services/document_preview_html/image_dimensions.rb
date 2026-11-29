class DocumentPreviewHtml
  # Images carry no intrinsic size in markdown, so the preview reflows when
  # each one loads. Uploaded images are Active Storage blobs whose analyzed
  # dimensions we know — emit width/height (with height:auto CSS) so the
  # box is reserved from first paint.
  module ImageDimensions
    SIGNED_BLOB_SRC = %r{\A/rails/active_storage/blobs/(?:redirect|proxy)/([^/]+)/}

    class << self
      # The signed blob id of an uploaded image that still needs a size.
      def signed_id(img)
        src = img["src"]
        return if src.nil? || img["width"].present? || img["class"]&.include?("ProseMirror-separator")

        SIGNED_BLOB_SRC.match(src)&.[](1)
      end

      # targets: [image node, signed blob id] pairs.
      def annotate(targets)
        return if targets.empty?

        # One batched SELECT instead of a find_signed per <img>. The signature
        # check (verifier + :blob_id purpose, exactly what Blob.find_signed
        # does) still gates every id; unverifiable or missing blobs just skip.
        blob_ids = targets.map(&:last).uniq.index_with do |signed_id|
          ActiveStorage.verifier.verified(signed_id, purpose: :blob_id)
        end.compact
        blobs = ActiveStorage::Blob.where(id: blob_ids.values).index_by(&:id)

        targets.each do |img, signed_id|
          metadata = blobs[blob_ids[signed_id]]&.metadata
          width = metadata&.dig("width")
          height = metadata&.dig("height")
          next unless width.present? && height.present?

          img["width"] = width.to_s
          img["height"] = height.to_s
        end
      end
    end
  end
end
