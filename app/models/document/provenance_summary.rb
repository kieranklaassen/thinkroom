# How much of a document people and agents wrote, and how much is unreviewed.
module Document::ProvenanceSummary
  # Percentage breakdown derived from the latest client-pushed provenance snapshot.
  # Spans: [{ "kind" => "human"|"ai", "state" => ..., "chars" => N }, ...]
  def provenance_summary
    spans = Array(provenance_spans)
    total = spans.sum { |s| s["chars"].to_i }
    # Fallback only when no snapshot was ever pushed — a pushed snapshot with
    # degenerate zero-char spans must not resurrect the seed-based claim.
    return seed_authorship_summary if spans.empty?
    return { total: 0, human_pct: 0, ai_pct: 0, unreviewed_pct: 0 } if total.zero?

    human = spans.select { |s| s["kind"] == "human" }.sum { |s| s["chars"].to_i }
    ai = total - human
    unreviewed = spans.select { |s| s["kind"] == "ai" && s["state"] == "pending" }.sum { |s| s["chars"].to_i }

    {
      total: total,
      human_pct: (human * 100.0 / total).round,
      ai_pct: (ai * 100.0 / total).round,
      unreviewed_pct: (unreviewed * 100.0 / total).round
    }
  end

  private

  # Cold-read fallback: before any editor session pushes a snapshot, an
  # agent-seeded doc is 100% unreviewed AI prose — report that instead of
  # zeros. The total uses rendered plain text for either source format; the
  # first real snapshot replaces it. Human and legacy seeds keep returning
  # zeros (no behavior change).
  def seed_authorship_summary
    zeros = { total: 0, human_pct: 0, ai_pct: 0, unreviewed_pct: 0 }
    return zeros unless seed_author_kind == "agent" && seed_content.present?

    { total: plain_text.length, human_pct: 0, ai_pct: 100, unreviewed_pct: 100 }
  end
end
