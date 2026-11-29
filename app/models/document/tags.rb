# The limits and normal form of tags. Document declares when they apply.
module Document::Tags
  MAX_TAGS = 8
  MAX_TAG_LENGTH = 32

  private

  def normalize_tags
    seen = Set.new
    self.tags = Array(tags).filter_map do |tag|
      normalized = tag.to_s.squish
      next if normalized.blank?

      key = normalized.downcase
      next if seen.include?(key)

      seen << key
      normalized
    end
  end

  def tags_are_bounded
    errors.add(:tags, "can include at most #{MAX_TAGS} tags") if tags.length > MAX_TAGS
    return unless tags.any? { |tag| tag.length > MAX_TAG_LENGTH }

    errors.add(:tags, "must be #{MAX_TAG_LENGTH} characters or fewer")
  end
end
