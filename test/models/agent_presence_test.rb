require "test_helper"

class AgentPresenceTest < ActiveSupport::TestCase
  test "losing the first-contact insert to a parallel call updates the winner's row" do
    document = Document.create!(title: "Busy")
    lookups = 0
    AgentPresence.define_singleton_method(:find_or_initialize_by) do |attributes|
      lookups += 1
      next super(attributes) if lookups > 1

      loser = new(attributes)
      # The parallel call commits after this one's validation and before its insert.
      loser.define_singleton_method(:save!) do
        self.class.create!(attributes.merge(status: "active", last_seen_at: 1.second.ago))
        save(validate: false)
      end
      loser
    end

    begin
      presence, newly_arrived = AgentPresence.touch!(document:, agent_name: "Scout", location_text: "Intro")
    ensure
      AgentPresence.singleton_class.remove_method(:find_or_initialize_by)
    end

    assert_equal [ presence ], document.agent_presences.to_a
    assert_equal "Intro", presence.reload.location_text
    assert_not newly_arrived, "the winner already announced the arrival"
  end

  test "a name that keeps colliding is reported instead of retried forever" do
    document = Document.create!(title: "Stuck")
    attempts = 0
    AgentPresence.define_singleton_method(:find_or_initialize_by) do |attributes|
      new(attributes).tap do |presence|
        presence.define_singleton_method(:save!) do
          attempts += 1
          raise ActiveRecord::RecordNotUnique, "taken"
        end
      end
    end

    begin
      assert_raises(ActiveRecord::RecordNotUnique) { AgentPresence.touch!(document:, agent_name: "Scout") }
    ensure
      AgentPresence.singleton_class.remove_method(:find_or_initialize_by)
    end

    assert_equal 2, attempts
  end
end
