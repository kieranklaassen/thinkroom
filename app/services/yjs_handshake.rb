# Serves the state a joining client needs: the full state, or only the delta
# its state vector is missing. A document with an unfolded tail is folded and
# encoded under both locks; otherwise the stored columns are read without them,
# and the locks are taken only to heal a corrupt state.
class YjsHandshake
  class << self
    # => [full_state_b64, state_vector_b64]
    #
    # The stored blob is exactly the previous fold's materialized snapshot
    # and the stored vector its state, so when both columns are present and
    # no unfolded tail exists the handshake is served from them directly —
    # no Y::Doc instantiation.
    # Documents written before yjs_state_vector existed (blob present,
    # vector nil) fall back to rebuilding; their next merge heals them.
    def state_b64(document)
      serve(document, folded_as: "fold", encode_folded: method(:encode_full)) do |payload|
        encode_stored(document, payload)
      end
    end

    # => [delta_or_full_b64, state_vector_b64]
    #
    # Computes only the missing Yjs delta relative to the client's state vector
    # via yrby's `encode_state_as_update(client_sv)`. Falls back cleanly to the
    # full state when `client_sv_b64` is absent, oversized, or invalid, and
    # serves the full state for the empty state vector so cold clients keep the
    # zero-Y::Doc column fast path.
    def diff_b64(document, client_sv_b64)
      client_sv = decode_client_state_vector(client_sv_b64)
      return state_b64(document) if client_sv.nil? || client_sv == YjsPersistence::EMPTY_STATE_VECTOR

      serve(document, folded_as: "diff_fold", encode_folded: ->(ydoc) { encode_diff(ydoc, client_sv) }) do |payload|
        encode_stored_diff(document, client_sv, payload)
      end
    end

    private

    # The block encodes a document that has no tail from its stored columns.
    def serve(document, folded_as:, encode_folded:, &encode_stored)
      ActiveSupport::Notifications.instrument("state.yjs", document_id: document.id) do |payload|
        encoded = begin
          if document.yjs_document_updates.exists?
            fold_and_encode(document, payload, folded_as, encode_folded)
          else
            # An empty tail may have been folded since this row was loaded.
            document.reload
            encode_stored.call(payload)
          end
        rescue YjsPersistence::CorruptStateError
          heal_and_encode(document, payload, &encode_stored)
        end
        # Outcome is assigned last so an exception leaves it unset and the
        # log subscriber's exception fallback classifies the event as a
        # failure rather than a success.
        payload[:outcome] = "ok"
        encoded
      end
    end

    # Serve a handshake that includes unfolded tail rows: acquire both
    # locks, fold, and encode from the materialized doc. The doc (not the
    # columns) is authoritative here so a degraded fold — one that could
    # not persist — still serves clients the complete state.
    def fold_and_encode(document, payload, folded_as, encode_folded)
      YjsPersistence.with_document_lock(document) do
        ydoc = YjsPersistence.perform_fold(document)
        payload[:served_from] = folded_as
        payload[:blob_bytes] = stored_bytes(document)
        encode_folded.call(ydoc)
      end
    end

    # The handshake fast path holds no locks, so corruption is healed here:
    # acquire both, re-check (another thread may have healed first), heal,
    # and rebuild the handshake from the restored state.
    def heal_and_encode(document, payload)
      YjsPersistence.with_document_lock(document) do
        begin
          yield payload
        rescue YjsPersistence::CorruptStateError => e
          YjsRecovery.heal_corrupt_state!(document, e)
          yield payload
        end
      end
    end

    def encode_stored(document, payload)
      payload[:blob_bytes] = stored_bytes(document)
      from_columns = document.yjs_state.present? && document.yjs_state_vector.present?
      payload[:served_from] = from_columns ? "columns" : "rebuild"
      return encode_full(YjsPersistence.load_ydoc(document)) unless from_columns

      YjsRecovery.verify_checksum!(document)
      # Legacy rows carry no checksum yet, so probe loadability before
      # serving — otherwise a corrupt pre-migration blob would be relayed
      # verbatim on every join with no heal. The probe cost lasts only
      # until the row's next merge stamps a checksum.
      if document.yjs_state_checksum.blank? && !YjsPersistence.blob_loadable?(document.yjs_state)
        raise YjsPersistence::CorruptStateError, "document #{document.id}: stored blob is not loadable"
      end
      encode_pair(document.yjs_state, document.yjs_state_vector)
    end

    def encode_stored_diff(document, client_sv, payload)
      payload[:blob_bytes] = stored_bytes(document)
      if document.yjs_state.blank?
        payload[:served_from] = "diff_empty"
        return encode_pair(YjsPersistence::EMPTY_UPDATE, YjsPersistence::EMPTY_STATE_VECTOR)
      end

      payload[:served_from] = "diff"
      encode_diff(YjsPersistence.load_ydoc(document), client_sv)
    end

    def encode_full(ydoc)
      encode_pair(ydoc.compacted_state_update, ydoc.encode_state_vector)
    end

    def encode_diff(ydoc, client_sv)
      encode_pair(ydoc.encode_state_as_update(client_sv), ydoc.encode_state_vector)
    rescue Y::Error
      encode_full(ydoc)
    end

    def encode_pair(update, state_vector)
      [ Base64.strict_encode64(update), Base64.strict_encode64(state_vector) ]
    end

    def stored_bytes(document)
      document.yjs_state&.bytesize || 0
    end

    def decode_client_state_vector(client_sv_b64)
      return nil if client_sv_b64.blank? || client_sv_b64.bytesize > YjsPersistence::MAX_STATE_VECTOR_B64_BYTES

      bytes = Base64.strict_decode64(client_sv_b64)
      return nil if bytes.empty? || bytes.bytesize > YjsPersistence::MAX_STATE_VECTOR_BYTES

      YjsDecoding.decode_state_vector(bytes)
      bytes
    rescue ArgumentError
      nil
    end
  end
end
