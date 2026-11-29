class DocumentSocialPreview
  TITLE_MAX_GRAPHEMES = 96
  DESCRIPTION_MAX_GRAPHEMES = 125
  AUTHOR_MAX_GRAPHEMES = 30
  LABELS_MAX = 3
  PAGE_TITLE_MAX_GRAPHEMES = 60
  PAGE_TITLE_SUFFIXES = [
    " — A collaborative document shared with you on Thinkroom",
    " — A collaborative document shared on Thinkroom",
    " — Open this shared document on Thinkroom",
    " — Read and collaborate on Thinkroom"
  ].freeze
  PAGE_TITLE_FALLBACK_SUFFIX = " · Thinkroom"

  # Code points read per grapheme kept; see #bound.
  CODE_POINTS_PER_GRAPHEME = 4

  attr_reader :title, :description, :page_title, :author, :labels, :display_title

  def initialize(document)
    fragment = DocumentPlainText.readable(format: document.content_format, content: document.current_content)
    # Same value as Document#display_title, from the one parse this card needs.
    @display_title = (DocumentTitle.in(fragment) if document.current_content.present?) || document.title
    raw_title = @display_title.to_s.squish.presence || "Untitled"
    @title = bound(raw_title, TITLE_MAX_GRAPHEMES)
    @description = description_for(document, fragment, raw_title)
    @page_title = page_title_for(raw_title)
    @author = author_for(document)
    @labels = labels_for(document)
  end

  # First grapheme of the author name, for the footer avatar. Nil when the
  # document has no attributable author.
  def author_initial
    author&.scan(/\X/)&.first&.upcase
  end

  private

  # The owner takes precedence (the person who shared the doc); the seed author
  # is the fallback for still-unclaimed docs seeded by a named human or agent.
  # Blank for anonymous/unclaimed documents so the card omits attribution
  # rather than inventing a name.
  def author_for(document)
    raw = document.owner_name.presence || document.seed_author_name.presence
    return nil if raw.blank?

    bound(raw.to_s.squish, AUTHOR_MAX_GRAPHEMES)
  end

  def labels_for(document)
    Array(document.tags).filter_map { |tag| tag.to_s.squish.presence }.first(LABELS_MAX)
  end

  def description_for(document, fragment, raw_title)
    # Enough text that cutting the rest cannot change the clipped excerpt: the
    # title it may start with, plus more than #bound reads.
    at_least = raw_title.length + ((DESCRIPTION_MAX_GRAPHEMES + 1) * CODE_POINTS_PER_GRAPHEME)
    plain_text = DocumentPlainText.text(fragment, format: document.content_format, at_least:).squish
    excerpt = if plain_text == raw_title || plain_text.start_with?("#{raw_title} ")
      plain_text.delete_prefix(raw_title).strip
    else
      plain_text
    end
    bound(excerpt.presence || title, DESCRIPTION_MAX_GRAPHEMES)
  end

  def page_title_for(raw_title)
    PAGE_TITLE_SUFFIXES.each do |suffix|
      descriptive = "#{raw_title}#{suffix}"
      return descriptive if descriptive.each_grapheme_cluster.size <= PAGE_TITLE_MAX_GRAPHEMES
    end

    title_budget = PAGE_TITLE_MAX_GRAPHEMES - PAGE_TITLE_FALLBACK_SUFFIX.scan(/\X/).length
    "#{bound(raw_title, title_budget)}#{PAGE_TITLE_FALLBACK_SUFFIX}"
  end

  def bound(text, maximum)
    # Grapheme-scan only what can matter: a whole long document's plain text
    # would cost more than the rest of the page render. Four code points per
    # grapheme comfortably covers the clusters that appear in prose.
    prefix = text[0, maximum * CODE_POINTS_PER_GRAPHEME]
    graphemes = prefix.scan(/\X/)
    return text if prefix.length == text.length && graphemes.length <= maximum

    clipped = graphemes.first(maximum - 1).join.rstrip
    word_boundary = clipped.sub(/\s+\S*\z/, "").presence
    "#{word_boundary || clipped}…"
  end
end
