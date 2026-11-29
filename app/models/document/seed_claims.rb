# Decides which client may seed an empty document from its source template.
module Document::SeedClaims
  # A stale seed claim (seeder crashed or never connected before its first
  # update persisted) is reclaimable after this window.
  SEED_CLAIM_TIMEOUT = 30.seconds

  SEED_CLAIM_TOKEN = /\A\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z\z/

  # Exactly one client seeds an empty document from its source template.
  # The atomic UPDATE claims it; the affected-row count picks exactly one
  # winner under concurrency. Shared by both grant paths — the HTTP page
  # render (documents#show, so a fresh doc seeds from props without waiting
  # for the WebSocket) and the SyncChannel subscribe handshake (fallback for
  # stale-claim reclaim when an HTTP-granted seeder never applied).
  def try_claim_seed
    return false if live_crdt? || seed_content.blank?
    # Read-side short-circuit: a fresh claim can't be won, so don't issue
    # a write per page load of a just-claimed doc. The conditional UPDATE
    # below remains the single source of truth under concurrency.
    return false if seed_state == "claimed" && seed_claimed_at&.after?(SEED_CLAIM_TIMEOUT.ago)

    claimed_at = Time.current
    won = self.class
      .where(id: id)
      .where(
        "seed_state = 'pending' OR (seed_state = 'claimed' AND seed_claimed_at < ?)",
        SEED_CLAIM_TIMEOUT.ago
      )
      .update_all(seed_state: "claimed", seed_claimed_at: claimed_at) == 1
    # In memory too: this value is the claim's token (see seed_claim_token).
    if won
      assign_attributes(seed_state: "claimed", seed_claimed_at: claimed_at)
      clear_attribute_changes(%w[seed_state seed_claimed_at])
    end
    won
  end

  # Identifies the current seed claim. The claimant returns it with its first
  # seed write, which marks that write as a seed: the first one stored wins,
  # whether or not its claim has since been taken over.
  def seed_claim_token
    seed_claimed_at&.utc&.iso8601(6)
  end
end
