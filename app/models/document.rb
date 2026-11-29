class Document < ApplicationRecord
  include Rendering, SeedClaims, ProvenanceSummary, Tags

  class EditingLockedError < StandardError; end
  class CommentingLockedError < StandardError; end
  class NotOwnerError < StandardError; end
  DEFAULT_SEED = "# Untitled\n\nStart writing — everything you type is attributed to you.\n"
  DEFAULT_HTML_SEED = "<h1>Untitled</h1><p>Start writing — everything you type is attributed to you.</p>"
  CONTENT_FORMATS = %w[markdown html].freeze
  LINK_ACCESS_LEVELS = %w[edit comment view].freeze
  MAX_CONTENT_BYTES = 2.megabytes

  # Docs that must never be claimed: claiming's only power is delete, and
  # deleting the demo would take it away from everyone.
  UNCLAIMABLE_SLUGS = %w[demo].freeze

  # Raised when claiming a doc that is deliberately unclaimable — distinct
  # from a lost claim race so the UI never shows a phantom winner.
  class UnclaimableError < StandardError; end

  # Raised when another browser won the claim race — a domain event, kept
  # separate from RecordInvalid so real validation errors can't masquerade
  # as "already claimed".
  class ClaimRaceError < StandardError; end

  # Raised when a SyncChannel frame's known content_generation is behind the
  # document's current one — an owner CLI replacement (replace_content!) has
  # reset the live state since this client last synced. The frame must be
  # dropped, not merged, or it would resurrect the pre-replacement CRDT state
  # the replacement just wiped. Mirrors EditingLockedError's
  # raise-at-the-merge-boundary shape (see YjsPersistence.merge).
  class StaleGenerationError < StandardError; end

  # Raised when a seed write finds someone else's content already stored.
  # Storing both would double the text, and the client recovers as from any
  # stale session.
  class StaleSeedClaimError < StaleGenerationError; end

  attr_readonly :slug, :content_format

  has_many :suggestions, dependent: :destroy
  has_many :comments, dependent: :destroy
  has_many :activities, dependent: :destroy
  has_many :writing_passes, dependent: :destroy
  has_many :writing_findings, dependent: :delete_all
  has_many :agent_presences, dependent: :destroy
  has_many :document_assets, dependent: :destroy
  has_many :yjs_state_archives, dependent: :destroy
  has_many :yjs_document_updates, dependent: :delete_all
  has_many :document_pins, dependent: :delete_all
  belongs_to :user, optional: true

  before_validation :ensure_slug, on: :create
  before_validation :normalize_tags
  before_validation :sync_legacy_editing_lock

  validates :title, presence: true
  validates :slug, presence: true, uniqueness: true
  validates :content_format, inclusion: { in: CONTENT_FORMATS }
  validates :link_access, inclusion: { in: LINK_ACCESS_LEVELS }
  validate :content_format_is_immutable, on: :update
  # owner_name is broadcast to every client and served to agents — unbounded
  # names are an amplification vector, so cap it (deliberate exception to the
  # no-validation convention on author_name).
  validates :owner_name, length: { maximum: 255 }, allow_nil: true
  # seed_author_name travels to every doc opener via props and the channel
  # seed grant — same amplification surface as owner_name, same cap.
  validates :seed_author_name, length: { maximum: 255 }, allow_nil: true
  # The editor AI-attributes any non-nil, non-"human" kind, so an unrecognized
  # value written by a future code path would silently claim text as AI —
  # constrain the vocabulary at the model.
  validates :seed_author_kind, inclusion: { in: %w[human agent] }, allow_nil: true
  validate :tags_are_bounded

  def to_param = slug

  def html? = content_format == "html"

  def seed_content = seed_markdown

  def seed_content=(value)
    self.seed_markdown = value
  end

  def content_snapshot = content_markdown

  def content_snapshot=(value)
    self.content_markdown = value
  end

  def default_seed
    html? ? DEFAULT_HTML_SEED : DEFAULT_SEED
  end

  def current_content
    content_snapshot.nil? ? seed_content : content_snapshot
  end

  # True while the seed is still what every reader sees: no editor has pushed a
  # snapshot (content_snapshot nil) and no live CRDT exists (neither a folded
  # yjs_state blob nor unfolded rows in the update log). This is the only
  # state where overwriting the seed actually changes what humans and agents
  # read — once either is set, current_content shadows the seed, so a seed
  # write would be a silent no-op.
  def seed_stage?
    content_snapshot.nil? && !live_crdt?
  end

  # A live CRDT exists once anything durable has landed: a folded snapshot
  # blob or unfolded rows in the update log.
  def live_crdt?
    yjs_state.present? || yjs_document_updates.exists?
  end

  def claimed? = user_id.present? || owner_token.present?

  # Permanently shared documents (the demo) that must never be owned, claimed,
  # or replaced by a single party — claiming's only power is delete, and
  # deleting the demo would take it away from everyone.
  def unclaimable? = UNCLAIMABLE_SLUGS.include?(slug)

  def claimable? = !claimed? && !unclaimable?

  # Never true for blank tokens — the delete-authorization predicate must not
  # match an unclaimed doc against a missing cookie.
  def owned_by?(token, user: nil)
    return user.present? && user_id == user.id if user_id.present?

    token.present? && owner_token == token
  end

  def writable_by?(token, user: nil)
    link_access == "edit" || owned_by?(token, user:)
  end

  def commentable_by?(token, user: nil)
    link_access != "view" || owned_by?(token, user:)
  end

  def assert_write_access!(token: nil, user: nil)
    raise EditingLockedError, "This link does not allow editing." unless writable_by?(token, user:)

    self
  end

  def assert_comment_access!(token: nil, user: nil)
    raise CommentingLockedError, "This link does not allow commenting." unless commentable_by?(token, user:)

    self
  end

  def with_write_access(token: nil, user: nil)
    with_lock do
      reload
      assert_write_access!(token:, user:)

      yield
    end
  end

  # Set by the most recent replace_content! call — the number of pending
  # suggestions auto-rejected as a side effect (see
  # Suggestion.auto_reject_stale!). Callers that need to surface this
  # (Api::DocsController#update, for R6) read the attribute rather than
  # replace_content! changing its return shape away from `self`.
  attr_reader :auto_rejected_suggestions

  def replace_content!(source:, title: nil, seed_author_kind: nil, seed_author_name: nil)
    # Fold the unfolded update tail into the snapshot first so the
    # replacement archive below captures the complete pre-wipe state (the
    # fold takes the persistence mutex, so it must run before with_lock).
    YjsPersistence.fold!(self)
    with_lock do
      reload
      # Keep what this replacement is about to destroy — tagged with the
      # pre-bump generation so it is a manual-undo artifact only, never an
      # automatic restore candidate (see YjsStateArchive).
      YjsStateArchive.record!(self, kind: YjsStateArchive::REPLACEMENT, generation: content_generation) if yjs_state.present?
      # Any straggler rows appended between the fold above and this lock
      # belong to the wiped generation — delete them with it.
      yjs_document_updates.delete_all
      attributes = {
        seed_content: source,
        content_snapshot: nil,
        provenance_spans: [],
        yjs_state: nil,
        yjs_state_vector: nil,
        yjs_state_checksum: nil,
        seed_state: "pending",
        seed_claimed_at: nil,
        # Advances the generation so any SyncChannel client still holding a
        # pre-replacement Yjs doc has its next frame rejected by
        # YjsPersistence.merge instead of silently resurrecting this content
        # we just wiped. See StaleGenerationError.
        content_generation: content_generation + 1
      }
      attributes[:title] = title if title.present?
      if seed_author_kind.present?
        attributes[:seed_author_kind] = seed_author_kind
        attributes[:seed_author_name] = seed_author_name
      end
      update!(attributes)
      # Suggestions targeting text this replacement just removed would
      # otherwise sit pending forever, failing "missing"/"ambiguous" on
      # every future apply attempt with no explanation in the UI.
      @auto_rejected_suggestions = Suggestion.auto_reject_stale!(self, new_content: source)
    end
    self
  end

  def with_comment_access(token: nil, user: nil)
    with_lock do
      reload
      assert_comment_access!(token:, user:)

      yield
    end
  end

  # Compatibility predicate for clients that still understand the previous
  # binary field. Both Comment and View are "editing locked" in that vocabulary.
  def editing_locked? = link_access != "edit"

  def set_editing_locked!(locked:, token:, user: nil)
    set_link_access!(access: locked ? "view" : "edit", token:, user:)
  end

  def set_link_access!(access:, token:, user: nil)
    access = access.to_s
    unless LINK_ACCESS_LEVELS.include?(access)
      raise ArgumentError, "link access must be edit, comment, or view"
    end

    changed = false
    actor_name = user&.name || owner_name || "Anonymous"

    with_lock do
      reload
      raise NotOwnerError, "Only the owner can change link access." unless owned_by?(token, user:)
      next if link_access == access

      update!(link_access: access)
      activities.create!(
        actor_name:,
        actor_kind: "human",
        action: "changed_link_access",
        detail: "set link access to #{access}"
      )
      changed = true
    end

    if changed
      DocumentMetaChannel.broadcast_event(self, :activities)
      # Keep the established event name so clients mounted during a rolling
      # deploy still reload their ownership props. New payloads include access.
      DocumentMetaChannel.broadcast_event(self, :editing_lock, locked: editing_locked?, access: link_access)
    end
    self
  end

  # One normalization rule for display names: strip, cap, nil for blank.
  # nil matters — the identity endpoint clears the session on blank rather
  # than storing a fallback.
  def self.normalize_display_name(raw)
    raw.to_s.strip.first(255).presence
  end

  # Owner names additionally fall back to "Anonymous" (ownership rows always
  # carry a name).
  def self.normalize_owner_name(raw)
    normalize_display_name(raw) || "Anonymous"
  end

  # Atomic first-claim-wins, mirroring the seed-claim pattern: the conditional
  # UPDATE's affected-row count picks exactly one winner under concurrency.
  # Model owns the transition + activity + broadcast (Suggestion.propose!
  # convention). Re-claim by the owning token is a no-op success — checked
  # again after reload so even two same-token requests racing each other
  # (double-click, second tab) never surface a fake lost-race error.
  def claim!(token:, name:, user: nil)
    raise UnclaimableError, "This document cannot be claimed." if UNCLAIMABLE_SLUGS.include?(slug)
    raise ArgumentError, "token required" if token.blank? && user.nil?
    return self if owned_by?(token, user:)

    name = user&.name || self.class.normalize_owner_name(name)
    activity = nil
    # Ownership and its activity commit together: a failed activity insert
    # must not leave the doc silently claimed with no feed entry and no
    # broadcast. Broadcasts happen after commit — they can't be rolled back.
    transaction do
      attributes = {
        owner_name: name,
        claimed_at: Time.current,
        updated_at: Time.current
      }
      if user
        attributes[:user_id] = user.id
        attributes[:owner_token] = nil
      else
        attributes[:owner_token] = token
      end
      won = self.class.where(id: id, owner_token: nil, user_id: nil)
        .update_all(attributes) == 1

      reload
      unless won
        return self if owned_by?(token, user:) # lost to ourselves: another tab/click won

        raise ClaimRaceError, "already claimed"
      end

      activity = activities.create!(
        actor_name: name, actor_kind: "human",
        action: "claimed_document", detail: "#{name} claimed this document"
      )
    end

    DocumentMetaChannel.broadcast_event(self, :activities) if activity
    DocumentMetaChannel.broadcast_event(self, :ownership)
    self
  end

  def ownership_props(viewer_token, viewer_user: nil)
    {
      claimed: claimed?,
      claimable: claimable?,
      owner_name: owner_name,
      yours: owned_by?(viewer_token, user: viewer_user),
      link_access:,
      editing_locked: editing_locked?,
      can_write: writable_by?(viewer_token, user: viewer_user),
      can_comment: commentable_by?(viewer_token, user: viewer_user)
    }
  end

  private

  def sync_legacy_editing_lock
    self.editing_locked = link_access != "edit" if link_access.present?
  end

  def content_format_is_immutable
    errors.add(:content_format, "cannot be changed") if will_save_change_to_content_format?
  end

  def ensure_slug
    self.slug ||= SecureRandom.base58(10)
  end
end
