require "test_helper"

class YjsDecodingTest < ActiveSupport::TestCase
  test "a state vector decodes to the same clocks in any entry order" do
    entries = [ [ 1, 5 ], [ 127, 128 ], [ 4_142_641_551, 4_350_000 ] ]
    expected = entries.to_h

    assert_equal expected, decode_state_vector(vector(entries))
    assert_equal expected, decode_state_vector(vector(entries.reverse))
    assert_equal({}, decode_state_vector(vector([])))
  end

  test "a truncated state vector is refused at every cut" do
    bytes = vector([ [ 300, 5 ], [ 9, 1000 ] ])

    (0...bytes.bytesize).each do |length|
      error = assert_raises(ArgumentError) { decode_state_vector(bytes.byteslice(0, length)) }
      assert_equal "truncated state vector", error.message
    end
  end

  test "a var-uint may use ten bytes and no more" do
    longest = ("\x80".b * 9) + "\x01".b
    assert_equal({ 1 << 63 => 2 }, decode_state_vector("\x01".b + longest + "\x02".b))

    error = assert_raises(ArgumentError) { decode_state_vector(("\x80".b * 10) + "\x01".b) }
    assert_equal "invalid state vector", error.message
  end

  test "a delete set decodes every client and range" do
    bytes = uints(0, 2, 300, 2, 0, 1, 200, 3, 7, 1, 4, 6)

    assert_equal({ 300 => [ [ 0, 1 ], [ 200, 3 ] ], 7 => [ [ 4, 6 ] ] }, decode_delete_set(bytes))
    assert_equal({}, decode_delete_set(YjsPersistence::EMPTY_UPDATE))
  end

  test "a delete set cut short is refused" do
    error = assert_raises(ArgumentError) { decode_delete_set(uints(0, 1, 300, 2, 0, 1)) }
    assert_equal "truncated state vector", error.message
  end

  test "an update that carries structs is not read as a delete set" do
    ydoc = Y::Doc.new
    ydoc.get_text("t") << "content"

    error = assert_raises(ArgumentError) { decode_delete_set(ydoc.encode_state_as_update) }
    assert_equal "unexpected structs in delete-set diff", error.message
  end

  private

  def decode_state_vector(bytes) = YjsPersistence.send(:decode_state_vector, bytes)

  def decode_delete_set(bytes) = YjsPersistence.send(:decode_delete_set, bytes)

  def vector(entries) = uints(entries.length, *entries.flatten)

  def uints(*values) = values.map { |value| uint(value) }.join.b

  def uint(value)
    bytes = []
    while value > 0x7f
      bytes << ((value & 0x7f) | 0x80)
      value >>= 7
    end
    (bytes << value).pack("C*")
  end
end
