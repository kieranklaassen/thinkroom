require "test_helper"

# What one frame may ask of the database. Every keystroke pays it, and reading
# the document row copies its whole state, so it is costly to add back.
class SyncWriteCostTest < ActionCable::Channel::TestCase
  tests SyncChannel

  def queries_during
    queries = []
    subscriber = ActiveSupport::Notifications.subscribe("sql.active_record") do |*, payload|
      queries << payload[:sql] unless payload[:name] == "SCHEMA" || payload[:sql].match?(/\A(BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)/i)
    end
    yield
    queries
  ensure
    ActiveSupport::Notifications.unsubscribe(subscriber)
  end

  def send_frame(type, update, seq)
    perform :receive, { "type" => type, "update" => Base64.strict_encode64(update), "cid" => "a",
                        "seq" => seq, "generation" => 0 }
  end

  setup do
    @document = Document.create!(title: "Frames", seed_state: "seeded")
    @ydoc = Y::Doc.new
    subscribe slug: @document.slug
    send_frame "update", edit("warm up "), 1 # caches schema lookups
  end

  def edit(text)
    before = @ydoc.encode_state_vector
    @ydoc.get_text("t") << text
    @ydoc.encode_state_as_update(before)
  end

  test "an update frame reads the document once, appends its row and counts the tail" do
    queries = queries_during { send_frame "update", edit("word "), 2 }

    assert_equal [ 'SELECT "documents"', 'INSERT INTO "yjs_document_updates"', "SELECT COUNT(*)" ],
                 queries.map { |sql| sql[/\A(SELECT "documents"|INSERT INTO "\w+"|SELECT COUNT\(\*\))/] || sql }
    assert_equal({ "type" => "ack", "seq" => 2 }, transmissions.last)
  end

  test "an empty sync-reply reads the document once and writes nothing" do
    queries = queries_during { send_frame "sync-reply", YjsPersistence::EMPTY_UPDATE, 2 }

    assert_equal 1, queries.size, queries.join("\n")
    assert queries.sole.start_with?('SELECT "documents".*')
    assert_equal({ "type" => "ack", "seq" => 2 }, transmissions.last)
  end

  test "that one read still sees access and content changed since the channel joined" do
    Document.where(id: @document.id).update_all(content_generation: 1)
    send_frame "update", edit("stale "), 2
    assert_equal true, transmissions.last["stale"]

    Document.where(id: @document.id).update_all(content_generation: 0, link_access: "view")
    send_frame "update", edit("locked "), 3
    assert_equal({ "type" => "write-denied", "locked" => true }, transmissions.last)
    assert_equal 1, @document.yjs_document_updates.count
  end
end
