require "test_helper"

class WritingPackTest < ActiveSupport::TestCase
  def lens(name = "wander")
    { "key" => "acme/#{name}", "name" => name.titleize, "blurb" => "", "color" => 0, "skill_path" => "skills/#{name}/SKILL.md", "origin" => "sidecar",
      "questions" => [ { "id" => "q", "scope" => "sentence", "question" => "Does this sentence wander?" } ], "lexicon" => [] }
  end

  def pack(lenses:, **attributes)
    WritingPack.new(name: "acme", display_name: "Acme", source_locator: "acme/lenses", source_sha: "a" * 40, plugin_name: "acme", lenses:, **attributes)
  end

  test "a pack needs at least one lens and no more than the maximum" do
    empty = pack(lenses: [])
    assert_not empty.valid?
    assert_equal [ "must not be empty" ], empty.errors[:lenses]

    full = Array.new(CompoundWriting::Lens::MAX_LENSES_PER_PACK) { |index| lens("lens-#{index}") }
    assert_predicate pack(lenses: full), :valid?

    over = pack(lenses: full + [ lens("one-more") ])
    assert_not over.valid?
    assert_equal [ "must not exceed 40 lenses" ], over.errors[:lenses]
  end

  test "a lens that cannot be read makes the pack invalid with the lens's own reason" do
    broken = pack(lenses: [ lens, lens("bluff").merge("questions" => []) ])

    assert_not broken.valid?
    assert_equal [ "lens acme/bluff has no questions" ], broken.errors[:lenses]
  end

  test "as_props marks the lenses a subscriber switched off and reports when the pack was fetched" do
    stored = pack(lenses: [ lens, lens("bluff") ], fetched_at: Time.utc(2026, 3, 4, 5, 6, 7))
    stored.save!

    props = stored.reload.as_props(disabled_keys: [ "acme/bluff", "acme/gone" ])

    assert_equal({ "acme/wander" => true, "acme/bluff" => false }, props[:lenses].to_h { |entry| entry.values_at(:key, :enabled) })
    assert_equal [ "2026-03-04T05:06:07Z", "aaaaaaa" ], props.values_at(:fetched_at, :short_sha)
  end

  test "as_props of a pack that was never fetched has no fetch time" do
    assert_nil pack(lenses: [ lens ]).as_props[:fetched_at]
  end
end
