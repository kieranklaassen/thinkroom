require "test_helper"

class DocumentPreviewHtmlTest < ActiveSupport::TestCase
  # A realistic markdown sketch fence: the SketchData wrapper (formatVersion +
  # an excalidraw scene), matching what the editor serializes.
  def sketch_fence(height: 600, id: "sketch_1", description: "flow", elements: [])
    payload = {
      id: id,
      formatVersion: 1,
      description: description,
      height: height,
      scene: { type: "excalidraw", version: 2, elements: elements }
    }
    "```excalidraw\n#{JSON.generate(payload)}\n```"
  end

  def sketch_svg(elements)
    html = DocumentPreviewHtml.call(format: "markdown", content: sketch_fence(elements:))
    Nokogiri::HTML5.fragment(html).at_css("svg.sketch-preview-svg")
  end

  def assert_in_delta_all(expected, numbers)
    actual = numbers.split(/[ ,]/).map(&:to_f)
    assert_equal expected.size, actual.size
    expected.zip(actual) { |want, got| assert_in_delta want, got, 0.001 }
  end

  test "renders markdown to sanitized prose html" do
    html = DocumentPreviewHtml.call(format: "markdown", content: "# Title\n\nA **bold** line.")

    assert_includes html, "<h1>Title</h1>"
    assert_includes html, "<strong>bold</strong>"
  end

  test "returns empty string for blank content" do
    assert_equal "", DocumentPreviewHtml.call(format: "markdown", content: "")
    assert_equal "", DocumentPreviewHtml.call(format: "html", content: nil)
  end

  test "collapses inter-block whitespace so the preview matches the editor DOM" do
    html = DocumentPreviewHtml.call(format: "markdown", content: "# Title\n\nParagraph one.\n\n## Section\n")

    # ProseMirror emits no whitespace text nodes between block elements; the
    # editor renders with white-space: break-spaces, so a stray "\n" would show
    # as a phantom blank line and shift the text on swap.
    assert_includes html, "</h1><p>"
    assert_includes html, "</p><h2>"
    refute_match(/>\s+</, html)
  end

  test "strips the newline Commonmarker emits after every <br>" do
    html = DocumentPreviewHtml.call(format: "markdown", content: "Line one\nLine two\nLine three")

    # Under white-space: break-spaces, "<br>\n" renders as TWO forced breaks —
    # each soft break made the preview one line taller than the editor.
    assert_includes html, "<br>Line two"
    assert_includes html, "<br>Line three"
    refute_includes html, "<br>\n"
  end

  test "preserves whitespace inside code blocks" do
    html = DocumentPreviewHtml.call(format: "markdown", content: "```ruby\ndef x\n  1\nend\n```")

    assert_includes html, "def x\n  1\nend"
  end

  test "replicates ProseMirror's trailing break after a block image" do
    html = DocumentPreviewHtml.call(format: "markdown", content: "![alt](/rails/active_storage/blobs/redirect/abc/x.png)")

    # The editor renders <img> + separator + trailing break (one extra line
    # box); without the same structure the paragraph is a line shorter in the
    # preview and everything below jumps at swap.
    assert_includes html, 'class="ProseMirror-separator"'
    assert_includes html, 'class="ProseMirror-trailingBreak"'
  end

  test "renders a Mermaid fence as the editor's loading figure plus visible source when editable" do
    html = DocumentPreviewHtml.call(
      format: "markdown",
      content: "Before\n\n```mermaid\nflowchart LR\n  A --> B\n```\n\nAfter",
      editable: true
    )

    assert_includes html, 'class="mermaid-diagram"'
    assert_includes html, 'data-state="loading"'
    assert_includes html, "Rendering diagram…"
    # Edit mode keeps the source visible under the figure, exactly like the editor.
    assert_includes html, "flowchart LR"
    assert_includes html, "Before"
    assert_includes html, "After"
  end

  test "hides Mermaid source when the editor will not be editable" do
    html = DocumentPreviewHtml.call(
      format: "markdown",
      content: "```mermaid\nflowchart LR\n  A --> B\n```",
      editable: false
    )

    assert_includes html, 'class="mermaid-diagram"'
    refute_includes html, "flowchart LR"
  end

  test "sizes the Mermaid figure from persisted render hints" do
    source = "flowchart LR\n  A --> B"
    hash = DocumentPreviewHtml.mermaid_source_hash(source)
    html = DocumentPreviewHtml.call(
      format: "markdown",
      content: "```mermaid\n#{source}\n```",
      render_hints: { "mermaid" => { hash => 421 } }
    )

    assert_includes html, "min-height: 421px"
  end

  test "mermaid_source_hash matches the editor's FNV-1a base36 hash" do
    # Reference value computed with app/frontend/editor/mermaid.ts sourceHash.
    assert_equal "1op0dzs", DocumentPreviewHtml.mermaid_source_hash("flowchart LR\n  A --> B")
  end

  test "does not replace an ordinary code fence that mentions Mermaid" do
    html = DocumentPreviewHtml.call(
      format: "markdown",
      content: "```text\nmermaid flowchart LR\n```"
    )

    refute_includes html, "mermaid-diagram"
    assert_includes html, "mermaid flowchart LR"
  end

  test "wraps tables in the editor's table-block structure" do
    html = DocumentPreviewHtml.call(
      format: "markdown",
      content: "| A | B |\n| --- | --- |\n| 1 | 2 |"
    )

    assert_includes html, 'class="milkdown-table-block"'
    assert_includes html, 'class="table-wrapper"'
    assert_match(/<div class="milkdown-table-block"><div class="table-wrapper"><table>/, html)
  end

  test "raw script blocks render as inert text, matching the editor" do
    html = DocumentPreviewHtml.call(format: "markdown", content: "<script>alert(1)</script>\n\nsafe")

    # The editor shows raw HTML blocks as literal text (data-type="html"
    # spans); DocumentMarkdown's GFM tagfilter + the sanitizer keep the preview
    # identical — visible escaped source, never an executable element.
    refute_includes html, "<script"
    assert_includes html, "&lt;script"
    assert_includes html, "safe"
  end

  test "unclosed raw HTML tags in markdown prose do not truncate or corrupt following blocks" do
    %w[script style iframe textarea plaintext title xmp noembed noframes].each do |tag|
      html = DocumentPreviewHtml.call(
        format: "markdown",
        content: "Avoid <#{tag}> tags.\n\n## Section 2\n\n**Keep me**"
      )

      refute_includes html, "<#{tag}", tag
      assert_includes html, "&lt;#{tag}", tag
      assert_includes html, "<h2>Section 2</h2>", tag
      assert_includes html, "<strong>Keep me</strong>", tag
    end
  end

  test "keeps provenance spans from raw markdown HTML so tints paint first frame" do
    html = DocumentPreviewHtml.call(
      format: "markdown",
      content: %(x <span data-provenance data-kind="ai" data-author="G" data-state="pending">tinted</span> y)
    )

    assert_includes html, 'data-provenance=""'
    assert_includes html, 'data-state="pending"'
  end

  test "strips event handlers from raw markdown HTML" do
    html = DocumentPreviewHtml.call(
      format: "markdown",
      content: %(hello <span onmouseover="steal()">x</span> <img src="https://evil.example/x.png" onerror="steal()">)
    )

    refute_includes html, "onmouseover"
    refute_includes html, "onerror"
    refute_includes html, "evil.example"
  end

  test "strips event handlers and scripts on the html passthrough path" do
    source = "<p>safe</p><script>evil()</script><img src=\"x\" onerror=\"steal()\">"
    html = DocumentPreviewHtml.call(format: "html", content: source)

    refute_includes html, "<script"
    refute_includes html, "onerror"
    refute_includes html, "evil()"
    assert_includes html, "safe"
  end

  test "replaces a real sketch fence with the live sketch figure and drawn scene" do
    elements = [ { type: "rectangle", x: 10, y: 10, width: 100, height: 50, strokeColor: "#1e1e1e" } ]
    html = DocumentPreviewHtml.call(
      format: "markdown",
      content: "Before\n\n#{sketch_fence(height: 600, elements: elements)}\n\nAfter"
    )

    assert_includes html, 'class="thinkroom-sketch"'
    assert_includes html, 'class="thinkroom-sketch-preview"'
    assert_includes html, "height: 600px"
    assert_includes html, "sketch-preview-svg"
    assert_includes html, "<rect" # the scene is actually drawn, not a gray box
    assert_includes html, "--sketch-tape-width" # deterministic tape variation
    refute_includes html, "formatVersion" # raw scene JSON never reaches the preview
  end

  test "draws ellipses and diamonds inside their bounds" do
    box = { x: 10, y: 20, width: 100, height: 60 }
    svg = sketch_svg([ { type: "ellipse", **box }, { type: "diamond", **box } ])

    assert_equal %w[60 50 50 30], %w[cx cy rx ry].map { |name| svg.at_css("ellipse")[name] }
    assert_equal "60,20 110,50 60,80 10,50", svg.at_css("polygon")["points"]
  end

  test "draws lines and strokes through their points, and only arrows get a head" do
    points = [ [ 0, 0 ], [ 100, 0 ] ]
    svg = sketch_svg(%w[line freedraw arrow].map.with_index { |type, row| { type:, x: 5, y: row * 10, points: } })

    strokes = svg.css("polyline").map { |line| line["points"] }
    assert_equal [ "5,0 105,0", "5,10 105,10", "5,20 105,20" ], strokes.first(3)
    assert_equal 4, strokes.size

    barb, tip, other_barb = strokes.last.split.map { |point| point.split(",").map(&:to_f) }
    assert_equal [ 105.0, 20.0 ], tip
    assert_operator barb.first, :<, 105
    assert_in_delta barb.first, other_barb.first, 0.001
    assert_in_delta 20, (barb.last + other_barb.last) / 2, 0.001
    assert_not_in_delta barb.last, other_barb.last, 1
  end

  test "an arrow with one point draws no head" do
    assert_equal [ "5,5" ], sketch_svg([ { type: "arrow", x: 5, y: 5, points: [ [ 0, 0 ] ] } ]).css("polyline").map { |line| line["points"] }
  end

  test "draws rectangles and frames in their own paint" do
    box = { x: 10, y: 20, width: 100, height: 60 }
    paint = { strokeColor: "#112233", backgroundColor: "#aabbcc", strokeWidth: 3 }
    shapes = sketch_svg(%w[rectangle frame].map { |type| { type:, **box, **paint } }).css("g > rect")

    expected = { "x" => "10", "y" => "20", "width" => "100", "height" => "60", "rx" => "4",
                 "stroke" => "#112233", "stroke-width" => "3", "fill" => "#aabbcc", "stroke-linecap" => "round" }
    assert_equal [ expected, expected ], shapes.map(&:to_h)
  end

  test "draws a shape with missing or malformed attributes in the default paint" do
    svg = sketch_svg([ { type: "rectangle", x: "left", y: nil, width: [ 1 ], strokeWidth: "thick", opacity: "half", angle: {} } ])

    assert_equal({ "opacity" => "1", "transform" => "rotate(0 0 0)" }, svg.at_css("g").to_h)
    expected = { "x" => "0", "y" => "0", "width" => "0", "height" => "0", "rx" => "4",
                 "stroke" => "#1b1b1f", "stroke-width" => "2", "fill" => "transparent", "stroke-linecap" => "round" }
    assert_equal expected, svg.at_css("g > rect").to_h
  end

  test "turns and fades a shape about its center and frames the turned box" do
    svg = sketch_svg([ { type: "rectangle", x: 0, y: 0, width: 400, height: 200, angle: Math::PI / 2, opacity: 50 } ])

    assert_equal({ "opacity" => "0.5", "transform" => "rotate(90 200 100)" }, svg.at_css("g").to_h)
    assert_in_delta_all [ 76, -124, 248, 448 ], svg["viewBox"]
  end

  test "frames every live shape and gives a small drawing the minimum size" do
    shapes = [ { type: "rectangle", x: 300, y: 200, width: -100, height: -50 }, { type: "ellipse", x: 0, y: 0, width: 20, height: 10 } ]
    deleted = { type: "rectangle", x: 9000, y: 9000, width: 10, height: 10, isDeleted: true }

    svg = sketch_svg([ *shapes, deleted ])
    assert_equal "-24 -24 348 248", svg["viewBox"]
    assert_equal 2, svg.css("g").size
    assert_equal "-24 -24 240 140", sketch_svg([ shapes.last ])["viewBox"]
  end

  test "labels a sketch with nothing left to draw" do
    svg = sketch_svg([ { type: "rectangle", isDeleted: true } ])

    assert_equal "0 0 640 320", svg["viewBox"]
    expected = { "x" => "320", "y" => "160", "text-anchor" => "middle", "fill" => "#8b867f",
                 "font-size" => "18", "font-family" => "system-ui, sans-serif" }
    assert_equal expected, svg.at_css("text").to_h
    assert_equal "Empty sketch", svg.text
  end

  test "draws text line by line in the stroke color" do
    svg = sketch_svg([ { type: "text", x: 5, y: 10, fontSize: 16, strokeColor: "#112233", text: "one\n\n<two>\n" } ])

    expected = { "x" => "5", "y" => "26", "fill" => "#112233", "stroke" => "none",
                 "font-size" => "16", "font-family" => "system-ui, sans-serif" }
    assert_equal expected, svg.at_css("text").to_h
    assert_equal [ [ "0", "one" ], [ "20", "" ], [ "20", "<two>" ], [ "20", "" ] ],
                 svg.css("tspan").map { |line| [ line["dy"], line.text ] }
    assert_equal [ "5" ], svg.css("tspan").map { |line| line["x"] }.uniq
  end

  test "draws text without words or a size as one empty element" do
    text = sketch_svg([ { type: "text", text: 7 } ]).at_css("text")

    assert_equal %w[20 20], [ text["y"], text["font-size"] ]
    assert_empty text.children
  end

  test "draws lines and arrowheads unfilled, with a head that grows with the stroke" do
    points = [ [ 0, 0 ], [ 100, 0 ] ]
    svg = sketch_svg([ { type: "arrow", x: 0, y: 0, points:, strokeColor: "#112233", backgroundColor: "#aabbcc", strokeWidth: 5 } ])

    paint = { "stroke" => "#112233", "stroke-width" => "5", "fill" => "none", "stroke-linecap" => "round" }
    assert_equal [ paint, paint ], svg.css("polyline").map { |line| line.to_h.except("points") }
    assert_in_delta_all [ 100 - Math.cos(0.55) * 20, Math.sin(0.55) * 20, 100, 0, 100 - Math.cos(0.55) * 20, -Math.sin(0.55) * 20 ],
                        svg.css("polyline").last["points"]
    thin = sketch_svg([ { type: "arrow", points:, strokeWidth: 1 } ]).css("polyline").last["points"]
    assert_in_delta 100 - Math.cos(0.55) * 8, thin.to_f, 0.001
  end

  test "a line without points draws an empty stroke" do
    assert_equal [ "" ], sketch_svg([ { type: "line" } ]).css("polyline").map { |line| line["points"] }
  end

  test "marks sketches editable only when the viewer gets sketch controls" do
    fence = sketch_fence

    interactive = DocumentPreviewHtml.call(format: "markdown", content: fence, sketch_interactive: true)
    readonly = DocumentPreviewHtml.call(format: "markdown", content: fence, sketch_interactive: false)

    assert_includes interactive, "thinkroom-sketch is-editable"
    assert_includes interactive, "Add a title…"
    refute_includes readonly, "is-editable"
    refute_includes readonly, "Add a title…"
  end

  test "hides the empty caption on non-interactive sketches like the editor does" do
    html = DocumentPreviewHtml.call(format: "markdown", content: sketch_fence(description: ""))

    assert_includes html, "thinkroom-sketch-caption is-empty"
  end

  test "does NOT skeletonize a non-sketch code block that merely has a scene key" do
    # A JSON/config code sample with a top-level "scene" key must survive as code
    # (the sanitizer strips the lang hint, so detection keys on the sketch shape).
    fence = "```json\n#{JSON.generate({ scene: "a beach at sunset", note: "tutorial" })}\n```"
    html = DocumentPreviewHtml.call(format: "markdown", content: fence)

    refute_includes html, "thinkroom-sketch"
    assert_includes html, "a beach at sunset"
  end

  test "keeps an invalid-id sketch fence as a code block, matching the editor" do
    payload = { id: "bad id with spaces", formatVersion: 1, scene: { type: "excalidraw", version: 2, elements: [] } }
    html = DocumentPreviewHtml.call(format: "markdown", content: "```excalidraw\n#{JSON.generate(payload)}\n```")

    refute_includes html, "thinkroom-sketch"
  end

  test "clamps sketch height to the allowed range" do
    high = DocumentPreviewHtml.call(format: "markdown", content: sketch_fence(height: 999_999))
    low = DocumentPreviewHtml.call(format: "markdown", content: sketch_fence(height: 10))

    assert_includes high, "height: #{ThinkroomSketch::MAX_HEIGHT}px"
    assert_includes low, "height: #{ThinkroomSketch::MIN_HEIGHT}px"
  end

  test "falls back to the default height when the sketch omits one" do
    payload = { id: "s1", formatVersion: 1, scene: { type: "excalidraw", version: 2, elements: [] } }
    fence = "```excalidraw\n#{JSON.generate(payload)}\n```"

    html = DocumentPreviewHtml.call(format: "markdown", content: fence)

    assert_includes html, "height: #{ThinkroomSketch::DEFAULT_HEIGHT}px"
  end

  test "renders an html sketch figure at its reserved height" do
    scene = { type: "excalidraw", version: 2, elements: [ { type: "text", text: "Review" } ], appState: {}, files: {} }.to_json
    figure = %(<figure data-thinkroom-sketch data-sketch-id="flow_1" data-sketch-height="320" ) +
      %(data-format-version="1" data-description="Flow" data-scene="#{CGI.escapeHTML(scene)}"><figcaption>Flow</figcaption></figure>)

    html = DocumentPreviewHtml.call(format: "html", content: figure)

    assert_includes html, 'class="thinkroom-sketch"'
    assert_includes html, "height: 320px"
    assert_includes html, "Review" # the text element is drawn into the SVG
  end

  test "counts blocks the way the editor counts doc.childCount" do
    content = "# Title\n\nOne\n\nTwo"

    # Three blocks, last one a paragraph: nothing for the trailing plugin to add.
    assert_equal 3, DocumentPreviewHtml.block_count(DocumentPreviewHtml.call(format: "markdown", content: content))
  end

  test "counts an editable Mermaid figure and its source as the editor's single block" do
    content = "Intro\n\n```mermaid\nflowchart LR\n  A --> B\n```\n\nAfter"

    # The editor renders that figure as a widget decoration on the code_block,
    # so both previews are three blocks however the source is displayed.
    editable = DocumentPreviewHtml.call(format: "markdown", content: content, editable: true)
    hidden = DocumentPreviewHtml.call(format: "markdown", content: content, editable: false)

    assert_equal 3, DocumentPreviewHtml.block_count(editable)
    assert_equal 3, DocumentPreviewHtml.block_count(hidden)
  end

  test "counts the paragraph the trailing plugin appends after a non-paragraph block" do
    html = DocumentPreviewHtml.call(format: "markdown", content: "Intro\n\n- one\n- two")

    assert_equal 3, DocumentPreviewHtml.block_count(html)
  end

  test "serves a repeat render with identical inputs from the cache" do
    content = "# Cached #{SecureRandom.hex(4)}\n\nA paragraph that is expensive to render at scale."
    key = DocumentPreviewHtml.cache_key(
      format: "markdown", source: content, editable: true, sketch_interactive: false, render_hints: {}
    )
    DocumentPreviewHtml::CACHE.write(key, "<p>served from cache</p>")

    assert_equal "<p>served from cache</p>",
                 DocumentPreviewHtml.call(format: "markdown", content: content, editable: true)
  end

  test "never shares a cache entry across differing inputs" do
    source = "```mermaid\ngraph TD; A-->B\n```"
    hidden = DocumentPreviewHtml.call(format: "markdown", content: source, editable: false)
    shown = DocumentPreviewHtml.call(format: "markdown", content: source, editable: true)
    hinted = DocumentPreviewHtml.call(
      format: "markdown", content: source, editable: true,
      render_hints: { "mermaid" => { DocumentPreviewHtml.mermaid_source_hash("graph TD; A-->B") => 240 } }
    )

    refute_equal hidden, shown
    refute_equal shown, hinted
    assert_includes hinted, "min-height: 240px"
    refute_includes shown, "min-height: 240px"
  end

  test "wraps outer and sibling tables once without wrapping nested tables" do
    source = <<~HTML
      <table><tbody><tr><td>
        <table><tbody><tr><td>inner</td></tr></tbody></table>
      </td></tr></tbody></table>
      <table><tbody><tr><td>second</td></tr></tbody></table>
    HTML

    html = DocumentPreviewHtml.call(format: "html", content: source)
    fragment = Nokogiri::HTML5.fragment(html)

    assert_equal 2, fragment.css("div.milkdown-table-block").length
    assert_equal 2, fragment.css("div.table-wrapper").length
    assert_equal 3, fragment.css("table").length
    assert_equal 0, fragment.css("table div.milkdown-table-block").length
  end

  test "adds trailing breaks for empty paragraphs and trailing hard breaks after newline collapse" do
    html = DocumentPreviewHtml.call(
      format: "html",
      content: "<p></p><p>line<br>\n</p><p>line<br>\nnext</p>"
    )

    assert_includes html, '<p><br class="ProseMirror-trailingBreak"></p>'
    assert_includes html, '<p>line<br><br class="ProseMirror-trailingBreak"></p>'
    assert_includes html, "<p>line<br>next</p>"
  end

  test "preserves text runs adjacent to unwrapped elements instead of dropping surrounding whitespace" do
    source = "<ul>\n  <li><p>item</p></li>\n</ul>\n<custom-tag>\n  kept\n</custom-tag>"

    html = DocumentPreviewHtml.call(format: "html", content: source)

    assert_equal "<ul><li><p>item</p></li></ul>\n\n  kept\n", html
  end

  test "handles case-insensitive Mermaid fences in markdown" do
    html = DocumentPreviewHtml.call(
      format: "markdown",
      content: "```MERMAID\nflowchart LR\n  A --> B\n```",
      editable: false
    )

    assert_includes html, 'class="mermaid-diagram"'
    refute_includes html, "flowchart LR"
  end

  test "removes multi-node all-whitespace runs left by unwrapped tags between blocks" do
    source = "<ul>\n  <li>a</li>\n  <custom-tag>   </custom-tag>\n  <li>b</li>\n</ul>"

    html = DocumentPreviewHtml.call(format: "html", content: source)

    assert_equal "<ul><li>a</li><li>b</li></ul>", html
  end

  test "canonicalizes button-scope table unwrapping inside p with ProseMirror trailing breaks" do
    source = "<p><button><table><tr><td>x</td></tr></table></button></p>"

    html = DocumentPreviewHtml.call(format: "html", content: source)

    assert_equal(
      '<p><br class="ProseMirror-trailingBreak"></p>' \
      '<div class="milkdown-table-block"><div class="table-wrapper">' \
      "<table><tbody><tr><td>x</td></tr></tbody></table></div></div>" \
      '<p><br class="ProseMirror-trailingBreak"></p>',
      html
    )
  end

  test "annotates Active Storage image dimensions in a batched query" do
    first = ActiveStorage::Blob.create_and_upload!(
      io: StringIO.new("\x89PNG\r\n\x1A\nfirst"),
      filename: "first.png",
      content_type: "image/png"
    )
    first.update!(metadata: first.metadata.merge("width" => 640, "height" => 360))

    second = ActiveStorage::Blob.create_and_upload!(
      io: StringIO.new("\x89PNG\r\n\x1A\nsecond"),
      filename: "second.png",
      content_type: "image/png"
    )
    second.update!(metadata: second.metadata.merge("width" => 800, "height" => 450))

    markdown = <<~MD
      ![first](/rails/active_storage/blobs/redirect/#{first.signed_id}/first.png)

      ![second](/rails/active_storage/blobs/redirect/#{second.signed_id}/second.png)
    MD

    blob_queries = []
    subscriber = ActiveSupport::Notifications.subscribe("sql.active_record") do |*, payload|
      next if payload[:name] == "SCHEMA" || payload[:cached]

      blob_queries << payload[:sql] if payload[:sql].include?("active_storage_blobs")
    end

    html = begin
      DocumentPreviewHtml.call(format: "markdown", content: markdown)
    ensure
      ActiveSupport::Notifications.unsubscribe(subscriber)
    end

    imgs = Nokogiri::HTML5.fragment(html).css("img[src]")

    assert_equal 1, blob_queries.size
    assert_equal 2, imgs.size
    assert_equal [ "640", "360" ], [ imgs[0]["width"], imgs[0]["height"] ]
    assert_equal [ "800", "450" ], [ imgs[1]["width"], imgs[1]["height"] ]
  end

  test "puts the Mermaid loading figure where its source is, and before it when editable" do
    figure = '<figure class="mermaid-diagram" data-state="loading" aria-label="Mermaid diagram">' \
      '<span class="mermaid-diagram-status" role="status">Rendering diagram…</span></figure>'
    content = "Before\n\n```mermaid\ngraph TD\n```\n\nAfter"
    render = ->(editable) { DocumentPreviewHtml.call(format: "markdown", content:, editable:) }

    assert_equal "<p>Before</p>#{figure}<p>After</p>", render.(false)
    assert_equal(
      "<p>Before</p>#{figure}<pre data-language=\"mermaid\"><code>graph TD\n</code></pre><p>After</p>",
      render.(true)
    )
  end

  test "ignores Mermaid hints that are not a positive whole number" do
    hash = DocumentPreviewHtml.mermaid_source_hash("graph TD")

    [ 0, -5, "240", 240.5, nil ].each do |height|
      html = DocumentPreviewHtml.call(
        format: "markdown", content: "```mermaid\ngraph TD\n```", render_hints: { "mermaid" => { hash => height } }
      )

      assert_includes html, "mermaid-diagram"
      refute_includes html, "min-height", height.inspect
    end

    [ nil, [], { "mermaid" => nil }, { "mermaid" => [ hash, 240 ] } ].each do |render_hints|
      html = DocumentPreviewHtml.call(format: "markdown", content: "```mermaid\ngraph TD\n```", render_hints:)

      assert_includes html, "mermaid-diagram"
      refute_includes html, "min-height", render_hints.inspect
    end
  end

  test "reserves an image's box only when its link verifies and its size is known" do
    blob = ActiveStorage::Blob.create_and_upload!(
      io: StringIO.new("\x89PNG\r\n\x1A\nsized"), filename: "sized.png", content_type: "image/png"
    )
    path = "/rails/active_storage/blobs/redirect/#{blob.signed_id}/sized.png"
    size = lambda do |src, label|
      html = DocumentPreviewHtml.call(format: "html", content: %(<p><img src="#{src}" width="7" alt="#{label}"></p>))
      img = Nokogiri::HTML5.fragment(html).at_css("img[src]")
      [ img["width"], img["height"] ]
    end

    assert_equal [ nil, nil ], size.(path, "no size yet")

    blob.update!(metadata: blob.metadata.merge("width" => 640, "height" => 360))

    # The sanitizer drops a width written in the source; the known one replaces it.
    assert_equal [ "640", "360" ], size.(path, "sized")
    assert_equal [ "640", "360" ], size.(path.sub("redirect", "proxy"), "proxied")
    assert_equal [ nil, nil ], size.(path.sub(blob.signed_id, "tampered"), "unverified")
    other_purpose = ActiveStorage.verifier.generate(blob.id, purpose: :other)
    assert_equal [ nil, nil ], size.(path.sub(blob.signed_id, other_purpose), "other purpose")
  end

  test "keeps an ordinary figure and collapses the whitespace between its blocks" do
    figure = "<figure>\n <p>a</p>\n <figcaption>b</figcaption>\n</figure>"

    %w[html markdown].each do |format|
      assert_equal "<figure><p>a</p><figcaption>b</figcaption></figure>",
                   DocumentPreviewHtml.call(format:, content: figure).strip
    end
  end

  test "keeps sketch JSON in an HTML code block as code" do
    payload = sketch_fence.lines[1].chomp
    content = "<pre><code>#{CGI.escapeHTML(payload)}</code></pre>"

    refute_includes DocumentPreviewHtml.call(format: "html", content:), "thinkroom-sketch"
    assert_includes DocumentPreviewHtml.call(format: "markdown", content:), "thinkroom-sketch"
  end

  test "counts each editable Mermaid pair once and a blank preview as nothing" do
    pair = "```mermaid\ngraph TD\n```"
    html = DocumentPreviewHtml.call(format: "markdown", content: "#{pair}\n\n#{pair}", editable: true)

    # Two diagrams, and the paragraph the trailing plugin adds after the last.
    assert_equal 3, DocumentPreviewHtml.block_count(html)
    assert_equal 0, DocumentPreviewHtml.block_count("")
    assert_equal 0, DocumentPreviewHtml.block_count(nil)
  end

  test "marks only the Mermaid fence among other code blocks and childless elements" do
    content = "```mermaid\ngraph TD\n```\n\n---\n\n    indented code\n\n```ruby\nputs 1\n```\n\n> ```mermaid\n> graph LR\n> ```"
    html = Nokogiri::HTML5.fragment(DocumentPreviewHtml.call(format: "markdown", content:))

    assert_equal 2, html.css("figure.mermaid-diagram").size
    assert_equal 1, html.css("blockquote figure.mermaid-diagram").size
    assert_equal [ "indented code", "puts 1" ], html.css("pre").map { |pre| pre.text.strip }
  end

  test "sizes a Mermaid figure from the first code inside its block, however deep" do
    size = lambda do |inner|
      hints = { DocumentPreviewHtml.mermaid_source_hash("graph TD") => 240, DocumentPreviewHtml.mermaid_source_hash("graph LR") => 360 }
      html = DocumentPreviewHtml.call(format: "html", content: %(<pre data-language="mermaid">#{inner}</pre>), render_hints: { "mermaid" => hints })
      Nokogiri::HTML5.fragment(html).at_css("figure.mermaid-diagram")["style"]
    end

    assert_equal "min-height: 240px", size.("<code>graph TD</code>")
    assert_equal "min-height: 240px", size.("note <span>one</span><span><em>two</em><code>graph TD\n</code></span><code>graph LR</code>")
    assert_nil size.("<span>graph TD</span>"), "no code, so no source to look up"
    assert_nil size.("")
  end

  test "counts a read-only Mermaid figure that ends the document as the editor does" do
    content = "Intro\n\n```mermaid\ngraph TD\n```"

    # The diagram, the intro, and the paragraph the trailing plugin adds.
    [ true, false ].each do |editable|
      assert_equal 3, DocumentPreviewHtml.block_count(DocumentPreviewHtml.call(format: "markdown", content:, editable:)), "editable: #{editable}"
    end
  end

  test "leaves an image served from any other upload address unsized" do
    blob = ActiveStorage::Blob.create_and_upload!(
      io: StringIO.new("\x89PNG\r\n\x1A\nother"), filename: "other.png", content_type: "image/png"
    )
    blob.update!(metadata: blob.metadata.merge("width" => 640, "height" => 360))
    # A resized copy does not have the stored file's size.
    sources = [ "representations/redirect/#{blob.signed_id}/variation/y.png", "disk/#{blob.signed_id}/y.png", "blobs/redirect/y.png" ]
      .map { |path| "/rails/active_storage/#{path}" }
    content = "<p>#{sources.map { |src| %(<img src="#{src}">) }.join}</p>"
    images = Nokogiri::HTML5.fragment(DocumentPreviewHtml.call(format: "html", content:)).css("img[src]")

    assert_equal sources, images.map { |img| img["src"] }
    assert_equal [ nil ] * 6, images.flat_map { |img| [ img["width"], img["height"] ] }
  end
end
