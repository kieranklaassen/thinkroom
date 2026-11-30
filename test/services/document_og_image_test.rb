require "test_helper"
require_relative "../test_helpers/own_process_helpers"

class DocumentOgImageServiceTest < ActiveSupport::TestCase
  include OwnProcessHelpers

  test "renders a social-compatible PNG at the declared dimensions" do
    script = <<~'RUBY'
      document = Document.new(
        title: "Fallback",
        content_format: "markdown",
        seed_content: "# A minimal <plan> & review\n\nText with symbols: © → ✓"
      )
      png = DocumentOgImage.call(document)
      image = Vips::Image.new_from_buffer(png, "")
      puts JSON.generate(
        png: png.start_with?("\x89PNG\r\n\x1A\n".b),
        width: image.width,
        height: image.height
      )
    RUBY

    stdout = run_in_own_rails(script)
    result = JSON.parse(stdout)

    assert result["png"]
    assert_equal DocumentOgImage::WIDTH, result["width"]
    assert_equal DocumentOgImage::HEIGHT, result["height"]
  end

  test "cache identity and URL version change with the document version" do
    document = Document.create!(title: "First", seed_content: "Body")
    first_key = DocumentOgImage.cache_key(document)
    first_version = DocumentOgImage.url_version(document)

    travel 1.second do
      document.update!(title: "Second")
    end

    refute_equal first_key, DocumentOgImage.cache_key(document)
    refute_equal first_version, DocumentOgImage.url_version(document)
  end

  test "wraps wide glyphs within the image's visual line budget" do
    lines = DocumentOgImage.send(
      :wrap,
      "W" * 80,
      width: DocumentOgImage::TITLE_LINE_WIDTH,
      maximum: DocumentOgImage::TITLE_MAX_LINES
    )

    assert_equal DocumentOgImage::TITLE_MAX_LINES, lines.length
    assert lines.last.end_with?("…")
    assert lines.all? do |line|
      DocumentOgImage.send(:visual_width, line) <= DocumentOgImage::TITLE_LINE_WIDTH
    end
  end

  test "renders the wordmark, source label, and tagline for an unattributed document" do
    document = Document.new(title: "Plan", seed_content: "# Plan\n\nA useful summary")
    svg = DocumentOgImage.send(:svg, document)

    assert_includes svg, ">Thinkroom<"
    assert_includes svg, "SHARED DOCUMENT"
    assert_includes svg, "A place for deeper thinking"
    refute_includes svg, "owner_token"
  end

  test "renders the author and labels when the document carries them" do
    document = Document.new(
      slug: "abc123",
      title: "Roadmap",
      owner_name: "Ada Lovelace",
      tags: [ "Planning", "Q3" ],
      seed_content: "# Roadmap\n\nWhere we are headed."
    )
    svg = DocumentOgImage.send(:svg, document)

    assert_includes svg, ">Ada Lovelace<"
    assert_includes svg, ">A<" # avatar initial
    assert_includes svg, ">Planning<"
    assert_includes svg, ">Q3<"
    refute_includes svg, "A place for deeper thinking"
  end

  test "escapes user-authored copy in the SVG" do
    document = Document.new(
      title: "Tom & Jerry <plan>",
      owner_name: "A & B",
      tags: [ "<tag>" ],
      seed_content: "Body & <markup>"
    )
    svg = DocumentOgImage.send(:svg, document)

    assert_includes svg, "Tom &amp; Jerry &lt;plan&gt;"
    refute_includes svg, "<plan>"
    refute_includes svg, "<tag>"
  end

  test "keeps the excerpt out of the card's right gutter" do
    script = <<~'RUBY'
      document = Document.new(
        title: "The Proof Demo Document",
        seed_content: "# The Proof Demo Document\n\nWelcome — this document is live. Open this page in a second window and watch edits flow both ways. Everything you type is attributed to you."
      )
      svg = DocumentOgImage.send(:svg, document)
      image = Vips::Image.svgload_buffer(svg, access: :sequential)
      # The title/excerpt must stay left of the right whitespace; this band sits
      # between the header eyebrow and the footer, so it is pure background.
      right_gutter = image.crop(1120, 230, 12, 250)
      background = [251, 250, 247, 255]
      puts JSON.generate(max_delta: (right_gutter - background).abs.max)
    RUBY

    stdout = run_in_own_rails(script)

    assert_equal 0, JSON.parse(stdout)["max_delta"]
  end

  test "a title on three lines leaves room for one line of excerpt, a shorter one for two" do
    body = "The excerpt goes on for quite a while so that it needs more than one line of the card to be read in full by anyone."
    long = card(title: "A considerably longer title that needs the whole of three lines", body:)
    short = card(title: "Short", body:)

    assert_equal [ 3, 1 ], [ lines(long, :TITLE_SIZE).size, lines(long, :DESCRIPTION_SIZE).size ]
    assert_equal [ 1, 2 ], [ lines(short, :TITLE_SIZE).size, lines(short, :DESCRIPTION_SIZE).size ]
    assert lines(long, :DESCRIPTION_SIZE).last.text.end_with?("…")
    line = DocumentOgImage::TITLE_LINE_HEIGHT.to_s
    assert_equal [ "0", line, line ], lines(long, :TITLE_SIZE).map { |tspan| tspan["dy"] }
  end

  test "a document with only a title shows it once, and either way the text block is centered" do
    alone = card(title: "Plan")
    described = card(title: "Plan", body: "A useful summary")

    assert_empty alone.css(%(text[font-size="#{DocumentOgImage::DESCRIPTION_SIZE}"]))
    assert_equal %w[Plan], lines(alone, :TITLE_SIZE).map(&:text)
    assert_equal [ "A useful summary" ], lines(described, :DESCRIPTION_SIZE).map(&:text)

    title = DocumentOgImage::TITLE_LINE_HEIGHT
    excerpt = DocumentOgImage::DESCRIPTION_GAP + DocumentOgImage::DESCRIPTION_LINE_HEIGHT
    assert_in_delta DocumentOgImage::REGION_CENTER, title_top(alone) + (title / 2.0), 0.1
    assert_in_delta DocumentOgImage::REGION_CENTER, title_top(described) + ((title + excerpt) / 2.0), 0.1
  end

  test "wide scripts and emoji break into more lines than Latin text of the same length" do
    { "a" => 1, "日" => 2, "か" => 2, "カ" => 2, "한" => 2, "🎉" => 2 }.each do |character, expected|
      assert_equal expected, lines(card(title: character * 14), :TITLE_SIZE).size, character
    end
  end

  private

  def card(title:, body: nil)
    document = Document.new(title:, content_format: "markdown", seed_content: [ "# #{title}", body ].compact.join("\n\n"))
    Nokogiri::XML(DocumentOgImage.send(:svg, document)).remove_namespaces!
  end

  def title_top(card)
    Float(card.at_css(%(text[font-size="#{DocumentOgImage::TITLE_SIZE}"]))["y"]) - DocumentOgImage::TITLE_FIRST_BASELINE_OFFSET
  end

  def lines(card, size) = card.css(%(text[font-size="#{DocumentOgImage.const_get(size)}"] tspan))
end
