require "test_helper"

# The log line lists payload keys, so their set is part of the contract; the
# statements show which reads happen inside the row lock.
class YjsHandshakeTest < ActiveSupport::TestCase
  STATE_COLUMNS = %i[document_id blob_bytes served_from outcome].freeze
  FOLD_COLUMNS = %i[document_id served_from blob_bytes outcome].freeze

  TAIL_PROBE = "SELECT 1 yjs_document_updates".freeze
  LOAD_ROW = "SELECT documents".freeze

  test "each way of serving a handshake reports its source and the stored bytes" do
    folded = folded_document
    bytes = folded.yjs_state.bytesize

    assert_served("columns", bytes) { YjsPersistence.state_b64(folded) }
    assert_served("diff", bytes) { YjsPersistence.diff_b64(folded, client_vector) }

    folded.update_columns(yjs_state_vector: nil)
    assert_served("rebuild", bytes) { YjsPersistence.state_b64(folded) }

    empty = Document.create!(title: "Empty")
    assert_served("rebuild", 0) { YjsPersistence.state_b64(empty) }
    assert_served("diff_empty", 0) { YjsPersistence.diff_b64(empty, client_vector) }
  end

  test "a handshake with a tail reports the bytes the fold stored" do
    full = tailed_document
    assert_served(
      "fold", -> { full.reload.yjs_state.bytesize }, keys: FOLD_COLUMNS
    ) { YjsPersistence.state_b64(full) }

    diff = tailed_document
    assert_served(
      "diff_fold", -> { diff.reload.yjs_state.bytesize }, keys: FOLD_COLUMNS
    ) { YjsPersistence.diff_b64(diff, client_vector) }
  end

  test "a handshake without a tail reads the tail, then the row, without a transaction" do
    document = folded_document

    [
      -> { YjsPersistence.state_b64(document) },
      -> { YjsPersistence.diff_b64(document, client_vector) }
    ].each do |read|
      assert_equal [ TAIL_PROBE, LOAD_ROW ], statements(&read)
    end
  end

  test "a handshake with a tail locks the row before reading the tail" do
    full, diff = tailed_document, tailed_document
    vector = client_vector

    [
      -> { YjsPersistence.state_b64(full) },
      -> { YjsPersistence.diff_b64(diff, vector) }
    ].each do |read|
      assert_equal [
        TAIL_PROBE, "SAVEPOINT", LOAD_ROW, "SELECT yjs_document_updates",
        "UPDATE documents", "DELETE yjs_document_updates", "RELEASE"
      ], statements(&read)
    end
  end

  test "a client state vector over the limit is answered from the stored columns" do
    document = folded_document
    limit = YjsPersistence::MAX_STATE_VECTOR_BYTES
    over = one_client_vector(limit / 2 - 1)
    assert_equal limit + 1, over.bytesize

    assert_served("columns", document.yjs_state.bytesize) do
      YjsPersistence.diff_b64(document, Base64.strict_encode64(over))
    end
  end

  test "a client state vector too long to encode the limit is refused before it is decoded" do
    document = folded_document
    vector = Base64.strict_encode64(one_client_vector(YjsPersistence::MAX_STATE_VECTOR_BYTES / 2))
    assert_operator vector.bytesize, :>, YjsPersistence::MAX_STATE_VECTOR_B64_BYTES

    original = Base64.method(:strict_decode64)
    Base64.define_singleton_method(:strict_decode64) { |*| raise "decoded an oversized vector" }
    begin
      assert_served("columns", document.yjs_state.bytesize) { YjsPersistence.diff_b64(document, vector) }
    ensure
      Base64.define_singleton_method(:strict_decode64, original)
    end
  end

  test "a delta the engine refuses is answered with the full state" do
    document = folded_document
    vector = client_vector

    replacing(Y::Doc, :encode_state_as_update, ->(*) { raise Y::Error, "refused" }) do
      delta, = YjsPersistence.diff_b64(document, vector)
      assert_equal "content", text_in(delta)
    end
  end

  test "corruption another thread healed first is served without healing again" do
    {
      state: ->(document) { YjsPersistence.state_b64(document) },
      diff: ->(document) { YjsPersistence.diff_b64(document, client_vector) }
    }.each_value do |read|
      document = folded_document
      healthy = document.yjs_state_checksum
      document.update_columns(yjs_state_checksum: "stale")

      events = nil
      before_lock(-> { Document.where(id: document.id).update_all(yjs_state_checksum: healthy) }) do
        events = capture_notifications("recovered.yjs") { assert_equal "content", text_in(read.call(document).first) }
      end
      assert_empty events
    end
  end

  test "corruption found by a handshake heals once inside the row lock" do
    document = folded_document
    document.update_columns(yjs_state_checksum: "stale")

    assert_equal [ TAIL_PROBE, LOAD_ROW, "SAVEPOINT", LOAD_ROW, "UPDATE documents", "RELEASE" ],
                 statements { YjsPersistence.state_b64(document) }
    assert_equal Digest::SHA256.hexdigest(document.reload.yjs_state), document.yjs_state_checksum
  end

  private

  def tailed_document
    Document.create!(title: "Handshake").tap do |document|
      ydoc = Y::Doc.new
      ydoc.get_text("t") << "content"
      YjsPersistence.merge_bytes(document, ydoc.encode_state_as_update, generation: document.content_generation)
      document.reload
    end
  end

  def folded_document
    tailed_document.tap do |document|
      YjsPersistence.fold!(document)
      document.reload
    end
  end

  def client_vector
    client = Y::Doc.new
    client.get_text("t") << "local"
    Base64.strict_encode64(client.encode_state_vector)
  end

  # A well-formed vector that repeats one client; the count takes three bytes.
  def one_client_vector(entries)
    count = [ 0x80 | (entries & 0x7f), 0x80 | ((entries >> 7) & 0x7f), entries >> 14 ]
    (count + ([ 1, 0 ] * entries)).pack("C*")
  end

  def text_in(state_b64)
    ydoc = Y::Doc.new
    ydoc.apply_update(Base64.strict_decode64(state_b64))
    ydoc.get_text("t").to_s
  end

  def assert_served(source, bytes, keys: STATE_COLUMNS, &read)
    event = capture_notifications("state.yjs", &read).sole
    assert_equal keys, event.payload.keys
    assert_equal source, event.payload[:served_from]
    assert_equal bytes.respond_to?(:call) ? bytes.call : bytes, event.payload[:blob_bytes]
    assert_equal "ok", event.payload[:outcome]
  end

  # Statements in order, reduced to what they do and which table they touch.
  def statements(&)
    capture_notifications("sql.active_record", &).filter_map do |event|
      next if event.payload[:name] == "SCHEMA"

      case event.payload[:sql]
      when /\ASELECT 1 .*FROM "(\w+)"/ then "SELECT 1 #{$1}"
      when /\A(SELECT|DELETE) .*?FROM "(\w+)"/ then "#{$1} #{$2}"
      when /\AUPDATE "(\w+)"/ then "UPDATE #{$1}"
      else event.payload[:sql][/\A\w+/]
      end
    end
  end

  # Stands in for a thread that held the lock just before this one.
  def before_lock(action)
    original = YjsPersistence.method(:with_document_lock)
    YjsPersistence.define_singleton_method(:with_document_lock) do |document, &block|
      action.call
      original.call(document, &block)
    end
    yield
  ensure
    YjsPersistence.define_singleton_method(:with_document_lock, original)
  end

  def replacing(klass, name, body)
    original = klass.instance_method(name)
    klass.define_method(name, body)
    yield
  ensure
    klass.define_method(name, original)
  end
end
