# Server-side sketch rendering for the static first-paint preview: the full
# <figure> the live node view builds (frame, washi tape, caption) holding an
# SVG port of the editor's lightweight renderer
# (app/frontend/editor/sketch/preview.ts renderSketchPreview), so first paint
# shows the actual drawing instead of a blank box. Figure structure mirrors
# view_elements.ts and the SVG must stay geometrically identical to preview.ts:
# same bounds math, same padding, same primitives — the live editor paints
# the same shapes over this at swap time and any drift reads as flicker.
#
# Input scenes come exclusively through ThinkroomSketch.parse, which validates
# element types, colors (SAFE_COLOR), and point shapes — so attribute values
# interpolated here are already constrained, and all text lands in Nokogiri
# text nodes (escaped).
class SketchPreview
  PADDING = 24 # SKETCH_PADDING in preview.ts

  class << self
    # The sketch <figure> matching the live node view: frame + deterministic
    # tape variation + preview area at the reserved height + caption.
    # parsed: a ThinkroomSketch::Parsed with a present (editor-valid) id.
    def figure(document, parsed, interactive:)
      figure = element(document, "figure",
        "class" => interactive ? "thinkroom-sketch is-editable" : "thinkroom-sketch",
        "data-sketch-id" => parsed.id,
        "style" => tape_style(parsed.id))

      preview = element(document, "div",
        "class" => "thinkroom-sketch-preview",
        "style" => "height: #{parsed.height}px")
      preview << svg(parsed.scene, document:)
      figure << preview

      caption_classes = [ "thinkroom-sketch-caption" ]
      caption_classes << "is-empty" if parsed.description.blank?
      caption_classes << "is-editable" if interactive
      caption = element(document, "figcaption", "class" => caption_classes.join(" "))
      title = element(document, "input",
        "class" => "thinkroom-sketch-title",
        "type" => "text",
        "value" => parsed.description,
        "readonly" => "",
        "tabindex" => "-1",
        "aria-label" => "Sketch title")
      title["placeholder"] = "Add a title…" if interactive
      caption << title
      figure << caption

      figure
    end

    # scene: a validated scene Hash (ThinkroomSketch::Parsed#scene).
    # Returns an SVG element (Nokogiri node) built in `document`'s context.
    def svg(scene, document:)
      live = scene.fetch("elements", []).reject { |element| element["isDeleted"] == true }
      bounds = content_bounds(live)
      frame = preview_frame(bounds)

      svg = element(document, "svg",
        "viewBox" => frame.values_at(:x, :y, :width, :height).map { |value| fmt(value) }.join(" "),
        "role" => "img",
        "preserveAspectRatio" => "xMidYMid meet",
        "class" => "sketch-preview-svg")
      svg << element(document, "rect",
        "x" => fmt(frame[:x]), "y" => fmt(frame[:y]),
        "width" => fmt(frame[:width]), "height" => fmt(frame[:height]),
        "fill" => "transparent")
      live.each { |el| svg << draw_element(document, el) }
      svg << empty_label(document, frame) if bounds.nil?

      svg
    end

    private

    # Mirrors contentBounds in preview.ts: rotated AABB over live elements.
    # Returns nil for an empty scene (the "Empty sketch" placeholder case).
    def content_bounds(live)
      content = live.reduce(min_x: Float::INFINITY, min_y: Float::INFINITY,
                            max_x: -Float::INFINITY, max_y: -Float::INFINITY) do |box, el|
        bounds = element_bounds(el)
        {
          min_x: [ box[:min_x], bounds[:min_x] ].min,
          min_y: [ box[:min_y], bounds[:min_y] ].min,
          max_x: [ box[:max_x], bounds[:max_x] ].max,
          max_y: [ box[:max_y], bounds[:max_y] ].max
        }
      end
      content[:min_x].finite? ? content : nil
    end

    def element_bounds(el)
      box = element_box(el)
      width = box[:width].abs
      height = box[:height].abs
      angle = number(el["angle"])
      rotated_width = (width * Math.cos(angle)).abs + (height * Math.sin(angle)).abs
      rotated_height = (width * Math.sin(angle)).abs + (height * Math.cos(angle)).abs
      {
        min_x: box[:center_x] - rotated_width / 2.0,
        min_y: box[:center_y] - rotated_height / 2.0,
        max_x: box[:center_x] + rotated_width / 2.0,
        max_y: box[:center_y] + rotated_height / 2.0
      }
    end

    def preview_frame(bounds)
      return { x: 0, y: 0, width: 640, height: 320 } unless bounds

      {
        x: bounds[:min_x] - PADDING,
        y: bounds[:min_y] - PADDING,
        width: [ 240, bounds[:max_x] - bounds[:min_x] + PADDING * 2 ].max,
        height: [ 140, bounds[:max_y] - bounds[:min_y] + PADDING * 2 ].max
      }
    end

    def empty_label(document, frame)
      label = element(document, "text",
        "x" => fmt(frame[:width] / 2.0), "y" => fmt(frame[:height] / 2.0),
        "text-anchor" => "middle", "fill" => "#8b867f",
        "font-size" => "18", "font-family" => "system-ui, sans-serif")
      label.content = "Empty sketch"
      label
    end

    # An element's unrotated box. Width and height are signed, as drawn.
    def element_box(el)
      x = number(el["x"])
      y = number(el["y"])
      width = number(el["width"])
      height = number(el["height"])
      { x:, y:, width:, height:, center_x: x + width / 2.0, center_y: y + height / 2.0 }
    end

    def element_paint(el)
      {
        "stroke" => stroke_color(el), "stroke-width" => fmt(stroke_width(el)),
        "fill" => string(el["backgroundColor"], "transparent"), "stroke-linecap" => "round"
      }
    end

    def stroke_color(el)
      string(el["strokeColor"], "#1b1b1f")
    end

    def stroke_width(el)
      number(el["strokeWidth"], 2)
    end

    def draw_element(document, el)
      box = element_box(el)
      opacity = number(el["opacity"], 100) / 100.0
      degrees = number(el["angle"]) * 180 / Math::PI

      group = element(document, "g",
        "opacity" => fmt(opacity),
        "transform" => "rotate(#{fmt(degrees)} #{fmt(box[:center_x])} #{fmt(box[:center_y])})")
      draw_shapes(document, el).each { |shape| group << shape }
      group
    end

    def draw_shapes(document, el)
      case el["type"]
      when "rectangle", "frame" then [ draw_rectangle(document, el) ]
      when "ellipse" then [ draw_ellipse(document, el) ]
      when "diamond" then [ draw_diamond(document, el) ]
      when "line", "freedraw" then [ draw_line(document, el) ]
      when "arrow" then [ draw_line(document, el), draw_arrowhead(document, el) ].compact
      when "text" then [ draw_text(document, el) ]
      else []
      end
    end

    def draw_rectangle(document, el)
      box = element_box(el)
      element(document, "rect",
        "x" => fmt(box[:x]), "y" => fmt(box[:y]),
        "width" => fmt(box[:width]), "height" => fmt(box[:height]),
        "rx" => "4", **element_paint(el))
    end

    def draw_ellipse(document, el)
      box = element_box(el)
      element(document, "ellipse",
        "cx" => fmt(box[:center_x]), "cy" => fmt(box[:center_y]),
        "rx" => fmt((box[:width] / 2.0).abs), "ry" => fmt((box[:height] / 2.0).abs),
        **element_paint(el))
    end

    def draw_diamond(document, el)
      box = element_box(el)
      right = box[:x] + box[:width]
      bottom = box[:y] + box[:height]
      corners = [
        [ box[:center_x], box[:y] ], [ right, box[:center_y] ],
        [ box[:center_x], bottom ], [ box[:x], box[:center_y] ]
      ]
      element(document, "polygon", "points" => points_list(corners), **element_paint(el))
    end

    def draw_line(document, el)
      open_line(document, el, line_points(el))
    end

    # Returns nil, so no head, for a line too short to have a direction.
    def draw_arrowhead(document, el)
      before, tip = line_points(el).last(2)
      return unless tip

      tip_x, tip_y = tip
      angle = Math.atan2(tip_y - before[1], tip_x - before[0])
      size = [ 8, stroke_width(el) * 4 ].max
      barb = ->(direction) { [ tip_x - Math.cos(direction) * size, tip_y - Math.sin(direction) * size ] }
      open_line(document, el, [ barb.(angle - 0.55), tip, barb.(angle + 0.55) ])
    end

    def open_line(document, el, points)
      element(document, "polyline", "points" => points_list(points), **element_paint(el), "fill" => "none")
    end

    # The points that have both coordinates, moved to the element's position.
    def line_points(el)
      box = element_box(el)
      points = el["points"].is_a?(Array) ? el["points"] : []
      points.select { |point| point.is_a?(Array) && point.length >= 2 }
            .map { |point| [ box[:x] + number(point[0]), box[:y] + number(point[1]) ] }
    end

    def points_list(points)
      points.map { |x, y| "#{fmt(x)},#{fmt(y)}" }.join(" ")
    end

    def draw_text(document, el)
      box = element_box(el)
      font_size = number(el["fontSize"], 20)
      text = element(document, "text",
        "x" => fmt(box[:x]), "y" => fmt(box[:y] + font_size),
        "fill" => stroke_color(el), "stroke" => "none",
        "font-size" => fmt(font_size), "font-family" => "system-ui, sans-serif")
      string(el["text"], "").split("\n", -1).each_with_index do |line, index|
        tspan = element(document, "tspan",
          "x" => fmt(box[:x]), "dy" => index.zero? ? "0" : fmt(font_size * 1.25))
        tspan.content = line
        text << tspan
      end
      text
    end

    # FNV-1a over the id's code points, matching syncTapeVariation in
    # app/frontend/editor/sketch/view_elements.ts so the washi tape sits at the
    # identical width/offset/angle across the preview → editor swap.
    def tape_style(id)
      hash = id.to_s.each_char.reduce(2_166_136_261) do |acc, character|
        ((acc ^ character.ord) * 16_777_619) & 0xFFFFFFFF
      end
      width = 86 + hash % 23
      offset = ((hash >> 8) % 21) - 10
      angle = (((hash >> 16) % 29) - 14) / 10.0
      "--sketch-tape-width: #{width}px; --sketch-tape-offset: #{offset}px; --sketch-tape-angle: #{fmt(angle)}deg"
    end

    def element(document, name, attrs = {})
      node = Nokogiri::XML::Node.new(name, document)
      attrs.each { |key, value| node[key] = value.to_s }
      node
    end

    def number(value, fallback = 0)
      value.is_a?(Numeric) && value.to_f.finite? ? value.to_f : fallback.to_f
    end

    def string(value, fallback)
      value.is_a?(String) ? value : fallback
    end

    # Match JavaScript number-to-string: integers without a trailing .0.
    def fmt(value)
      float = value.to_f
      float == float.truncate ? float.truncate.to_s : float.to_s
    end
  end
end
