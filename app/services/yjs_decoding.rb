# Byte-level readers for the lib0 encodings the server compares itself: Yjs
# state vectors and the delete sets of v1 updates. Plain bytes in, plain Ruby
# out; nothing here builds a Y::Doc or touches a document.
module YjsDecoding
  module_function

  # Yjs state vectors are lib0 varUint maps of client id => clock. Decode
  # them directly so the snapshot staleness gate stays zero-Y::Doc on the
  # fast path and handles multi-client vectors in any entry order.
  def decode_state_vector(bytes)
    count, index = decode_var_uint(bytes, 0)
    count.times.each_with_object({}) do |_entry, clocks|
      client_id, index = decode_var_uint(bytes, index)
      clock, index = decode_var_uint(bytes, index)
      clocks[client_id] = clock
    end
  end

  # Decode the delete-set portion of an empty-struct Yjs v1 update
  # (produced by encode_state_as_update(current_state_vector)) into an
  # order-independent { client_id => [[clock, len], ...] } map.
  def decode_delete_set(bytes)
    struct_clients, index = decode_var_uint(bytes, 0)
    raise ArgumentError, "unexpected structs in delete-set diff" unless struct_clients.zero?

    client_count, index = decode_var_uint(bytes, index)
    client_count.times.each_with_object({}) do |_entry, deletes|
      client_id, index = decode_var_uint(bytes, index)
      range_count, index = decode_var_uint(bytes, index)
      deletes[client_id] = range_count.times.map do
        clock, index = decode_var_uint(bytes, index)
        length, index = decode_var_uint(bytes, index)
        [ clock, length ]
      end
    end
  end

  def decode_var_uint(bytes, index)
    value = 0
    shift = 0
    loop do
      byte = bytes.getbyte(index)
      raise ArgumentError, "truncated state vector" if byte.nil?

      index += 1
      value |= (byte & 0x7f) << shift
      return [ value, index ] if (byte & 0x80).zero?

      shift += 7
      raise ArgumentError, "invalid state vector" if shift > 63
    end
  end
end
