require "test_helper"

class MarkdownSketchAuditTest < ActiveSupport::TestCase
  # A SketchData wrapper that ThinkroomSketch.parse recognizes (a real
  # excalidraw scene with a text label).
  def valid_fence(description: "Approval flow", label: "Draft")
    payload = {
      id: "flow1", formatVersion: 1, description:, height: 260,
      scene: { type: "excalidraw", version: 2, elements: [ { type: "text", text: label } ] }
    }
    "```excalidraw\n#{JSON.generate(payload)}\n```"
  end

  test "recognizes a valid sketch fence" do
    result = MarkdownSketchAudit.call("Before\n\n#{valid_fence}\n\nAfter")

    assert_equal 1, result.fence_count
    assert_equal 0, result.unrecognized_count
    refute result.unrecognized?
  end

  test "flags the documented-but-wrong shape as unrecognized" do
    # The exact failure from the issue: top-level `version` (not formatVersion)
    # and a scene that is not a full excalidraw export.
    payload = { version: 1, id: "x", description: "nope", scene: { elements: [] } }
    fence = "```excalidraw\n#{JSON.generate(payload)}\n```"

    result = MarkdownSketchAudit.call(fence)

    assert_equal 1, result.fence_count
    assert_equal 1, result.unrecognized_count
    assert result.unrecognized?
  end

  test "treats malformed JSON in the fence as unrecognized" do
    result = MarkdownSketchAudit.call("```excalidraw\n{not valid json\n```")

    assert_equal 1, result.fence_count
    assert result.unrecognized?
  end

  test "treats a fence missing the scene key as unrecognized" do
    fence = "```excalidraw\n#{JSON.generate({ formatVersion: 1, id: "x" })}\n```"

    result = MarkdownSketchAudit.call(fence)

    assert_equal 1, result.fence_count
    assert result.unrecognized?
  end

  test "treats a missing or invalid id as unrecognized, matching the editor" do
    # The editor (normalizeSketchData) and the static preview keep these as
    # code blocks, so the create-time signal must warn about them too.
    scene = { type: "excalidraw", version: 2, elements: [] }
    [ nil, "bad id with spaces", "x" * 101 ].each do |id|
      payload = { formatVersion: 1, scene: }.merge(id.nil? ? {} : { id: })
      result = MarkdownSketchAudit.call("```excalidraw\n#{JSON.generate(payload)}\n```")

      assert_equal 1, result.fence_count, "id #{id.inspect}"
      assert result.unrecognized?, "id #{id.inspect} should be unrecognized"
    end
  end

  test "treats valid-JSON-but-non-Hash and unencodable bodies as unrecognized without raising" do
    # These bodies make DocumentPlainText's old code raise; the audit must agree
    # (unrecognized) and never raise, since both run on the create request.
    [ "[1,2,3]", "42", %("hi"), %({"formatVersion":1,"scene":{"type":"excalidraw","version":2,"elements":[],"x":1e309}}) ].each do |body|
      result = assert_nothing_raised { MarkdownSketchAudit.call("```excalidraw\n#{body}\n```") }
      assert_equal 1, result.fence_count, "body #{body.inspect} should be seen as a fence"
      assert result.unrecognized?, "body #{body.inspect} should be unrecognized"
    end
  end

  test "ignores a non-excalidraw code block that merely holds a scene key" do
    fence = "```json\n#{JSON.generate({ formatVersion: 1, scene: { type: "excalidraw" } })}\n```"

    result = MarkdownSketchAudit.call(fence)

    assert_equal 0, result.fence_count
    refute result.unrecognized?
  end

  test "counts each fence independently when valid and invalid are mixed" do
    bad = "```excalidraw\n#{JSON.generate({ version: 1, scene: {} })}\n```"
    content = "#{valid_fence}\n\nText between\n\n#{bad}"

    result = MarkdownSketchAudit.call(content)

    assert_equal 2, result.fence_count
    assert_equal 1, result.unrecognized_count
    assert result.unrecognized?
  end

  test "warning_message is nil, singular, or pluralized by count" do
    assert_nil MarkdownSketchAudit::Result.new(fence_count: 1, unrecognized_count: 0).warning_message
    assert_includes MarkdownSketchAudit::Result.new(fence_count: 1, unrecognized_count: 1).warning_message,
                    "An excalidraw block"
    assert_includes MarkdownSketchAudit::Result.new(fence_count: 3, unrecognized_count: 2).warning_message,
                    "2 excalidraw blocks"
  end

  test "reports nothing for content with no fences or blank content" do
    assert_equal 0, MarkdownSketchAudit.call("# Just prose\n\nNo sketches here.").fence_count
    refute MarkdownSketchAudit.call("# Just prose").unrecognized?

    blank = MarkdownSketchAudit.call("")
    assert_equal 0, blank.fence_count
    refute blank.unrecognized?
    refute MarkdownSketchAudit.call(nil).unrecognized?
  end

  test "recognition matches what DocumentPlainText renders" do
    # The audit's contract: unrecognized? is true exactly when plain_text would
    # leave raw scene JSON visible instead of the semantic summary.
    good = valid_fence
    bad = "```excalidraw\n#{JSON.generate({ version: 1, scene: {} })}\n```"

    refute MarkdownSketchAudit.call(good).unrecognized?
    assert_includes DocumentPlainText.call(format: "markdown", content: good), "Sketch: Approval flow"

    assert MarkdownSketchAudit.call(bad).unrecognized?
    bad_plain_text = DocumentPlainText.call(format: "markdown", content: bad)
    assert_includes bad_plain_text, %("version") # raw scene JSON leaks through
    refute_includes bad_plain_text, "Sketch:"
  end

  test "accepts a scene at the size limits and flags one past them" do
    text = { type: "text", text: "Label" }
    stroke = ->(count) { { type: "freedraw", points: Array.new(count, [ 0, 0 ]) } }
    max_points = ThinkroomSketch::MAX_POINTS

    assert_not scene_flagged?(elements: [ text ] * ThinkroomSketch::MAX_ELEMENTS)
    assert scene_flagged?(elements: [ text ] * (ThinkroomSketch::MAX_ELEMENTS + 1))
    assert_not scene_flagged?(elements: [ stroke.call(max_points) ])
    assert scene_flagged?(elements: [ stroke.call(max_points), stroke.call(1) ]), "points are counted across elements"
  end

  test "flags scenes whose points or canvas settings the editor cannot load" do
    assert_not scene_flagged?(appState: { theme: "dark", gridSize: 20, gridStep: 5, zenModeEnabled: true })

    [
      { elements: [ { type: "line", points: "0,0" } ] },
      { elements: [ { type: "line", points: [ [ 0 ] ] } ] },
      { elements: [ { type: "line", points: [ [ "0", 0 ] ] } ] },
      { elements: "none" },
      { appState: [] },
      { appState: { theme: "sepia" } },
      { appState: { gridSize: "20" } },
      { appState: { gridStep: "5" } },
      { appState: { zenModeEnabled: "yes" } }
    ].each { |scene| assert scene_flagged?(**scene), scene.inspect }
  end

  private

  def scene_flagged?(**scene)
    payload = { id: "flow1", formatVersion: 1, scene: { type: "excalidraw", version: 2, elements: [], **scene } }
    MarkdownSketchAudit.call("```excalidraw\n#{JSON.generate(payload)}\n```").unrecognized?
  end

  test "counts fences wherever they are nested" do
    fence = valid_fence
    quoted = fence.gsub(/^/, "> ")
    listed = "- item\n\n" + "```excalidraw\n{broken\n```".gsub(/^/, "  ")
    result = MarkdownSketchAudit.call([ fence, quoted, listed, "```ruby\nexcalidraw\n```" ].join("\n\n"))

    assert_equal 3, result.fence_count
    assert_equal 1, result.unrecognized_count
  end
end
