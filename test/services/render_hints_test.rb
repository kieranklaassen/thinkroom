require "test_helper"

class RenderHintsTest < ActiveSupport::TestCase
  test "merging past the cap drops the oldest diagrams and keeps a re-measured one" do
    existing = { "mermaid" => (1..RenderHints::MAX_PER_NAMESPACE).to_h { |n| [ "k#{n}", 100 ] } }

    merged = RenderHints.merge(existing, { "mermaid" => { "k1" => 150, "fresh" => 200 } })["mermaid"]

    assert_equal RenderHints::MAX_PER_NAMESPACE, merged.size
    assert_not merged.key?("k2"), "the oldest diagram ages out"
    assert_equal 100, merged["k3"]
    assert_equal({ "k1" => 150, "fresh" => 200 }, merged.slice("k1", "fresh"))
  end
end
